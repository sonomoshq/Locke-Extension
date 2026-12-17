# Permission justifications

Every entry in `manifest.json`'s `permissions`, `host_permissions`,
and `content_scripts` is documented here. This file is the ground
truth for store-listing submissions and IT vendor reviews.

## API permissions

### `storage`
**Why:** `storage.local` holds settings, the last applied disabled-site
configuration and a 100-entry diagnostic audit buffer. `storage.session`
holds connection/screening state, counters and retry/scheduling metadata;
it survives worker eviction but is cleared on browser restart. Managed
policy uses `storage.managed` (see `managed-schema.json`). See the
[retention inventory](../legal/RETENTION.md) for exact keys and lifetimes.

The audit log captures seven event kinds: `daemon-down`,
`daemon-recovered`, `bridge-missing`, `policy-loaded`,
`csp-violation`, `screening-unavailable` and `screening-restored`.
(Corrected 2026-08-21: this listed five; the two `screening-*` kinds
were added to `AUDITED_KINDS` without the count following.) Entries contain
event/error metadata, not captured request bodies. CSP events can include
URLs and source-file information, so “shape-only” is not an anonymity
guarantee. Adding a new kind requires updating `AUDITED_KINDS` in
`background/service-worker.js`.

**Could we do without it?** No — without it the extension would lose
connection state on every service-worker restart (MV3 workers are
ephemeral) and admins would lose both the policy channel and the
audit trail.

### `alarms`
**Why:** drives the periodic health check that keeps the toolbar
badge accurate (empty when connected and screening, a glyph when
not — the badge is also re-derived from each capture's own evidence,
so an outage or a fail-open send marks it without waiting for the
next beat) and the loopback presence beacon to the Locke desktop app. The default
cadence is 30 s with exponential backoff on failure, exposed via
`chrome.storage.managed` for admins who want it tighter or looser.
A second alarm, every 30 s and never backed off, carries the "extension
live" message below (it can be re-created if a sleeping worker lost it).
No new permission was added for it.

**Could we do without it?** Not without using a more aggressive
mechanism (a persistent worker, polled via `setInterval`) which MV3
doesn't allow service workers to do.

### `nativeMessaging`
**Why:** this is *the* core capability. Each held AI-website request
travels to the local native messaging host over the OS
native-messaging channel (stdin/stdout JSON frames), which relays it
to the Sonomos desktop app for scanning and returns the verdict the
shim enforces. The transfer includes body/file bytes and request metadata
(method, destination, path/query and page-set headers), plus a provider ID
when available. It crosses the browser-process boundary on the same device;
it is still data handling and must be disclosed. The
`ai.sonomos.desktop` host name is pinned across the manifest
templates, the host, `shared/constants.js`, and
`tests/constants.test.js`.

It also keeps **one long-lived port** to the same host, over which the
extension says `{ "type": "extension-live", "v": 1, "private_allowed":
true | false }`: as soon as the port opens, whenever the private-window
setting could have changed, and then every 25 s while the port is open (a
timer inside the extension; the 30 s alarm is the backstop). It carries no
request, no page data, no settings and nothing about the browser, and it goes
only to the Locke app on the same PC. On a team-locked Windows PC the host
turns it into a small file the Locke proxy reads, to decide whether to leave a
browser's AI traffic to this extension. It is part of screening, so it is sent
under the same data consent that lets the extension send a request for
screening (on Firefox, `orgDataConsent` from policy counts), on every build and
store copy. It does not wait for the optional "technical" consent that gates
the presence beacon. With no data consent it is not sent. An older host that does not know the message is
tolerated: it is asked again no more than every five minutes. That file is
one the member's own account can write, so this closes the easy paths (a
private window the extension is not allowed in), not a determined member.

**Could we do without it?** No — this is the entire point of the
extension. Removing it would mean the extension has nothing to do.

### `declarativeNetRequestWithHostAccess`
**Why:** Google AI Mode started from the search bar sends the prompt as a
top-level navigation (`www.google.com/search?…&udm=50&q=<prompt>`). No page
script runs before that request leaves, so the shim cannot hold it. One
dynamic rule per query-qualified capture path in the catalog
(`background/navigation-screen.js`) redirects exactly those main-frame GETs
to the extension's own `screen/navigation.html`, which has the URL screened
by the local guard over native messaging and then continues to the original
or redacted URL. Plain search (no `udm=50`) never matches.

**Why the `WithHostAccess` variant?** It carries no install warning and acts
only on hosts the extension also holds a host permission for — here, only
`https://www.google.com/*`. The plain `declarativeNetRequest` permission
would add a "block content on any page" warning for no extra capability.

**Could we do without it?** Only by leaving AI Mode's first prompt
unscreened; MV3 has no other way to hold a navigation.

### `tabs`
**Why:** the tab sweep (`shared/tab-sweep.js`). A browser puts an extension's
content scripts into a page only when the page loads. A tab that was open before
the extension arrived (a fresh profile before the force-install finished, an
update that orphaned the old scripts, a private window opened before "Allow in
Incognito" was ticked) has no page script, so a prompt typed there would leave
unscreened. On a team-locked PC the Locke proxy hands a browser's AI traffic to
this extension once the extension says it is live and allowed in private
windows, so such a tab is a hole. Before the first `extension-live` of a start
that would say `private_allowed: true`, the worker lists the open tabs, pings
the top frame of each tab on a screened site with this run's random id, and
reloads the ones that do not answer. Only the `tabs` permission makes the
browser show us each tab's address: we checked in Brave 159 that with only
the content-script match patterns and the two host permissions below, `tab.url`
is empty for every site except 127.0.0.1 and www.google.com. Without the address
we could not tell a screened site from a page we must not reload.

**What it reads and keeps.** It reads each tab's address and loading state to
decide whether to ping or reload. The address is not stored, logged or sent
anywhere (the diagnostics line carries counts and a reason word only). It does
not read page titles or favicons for anything, never touches a tab it does not
need to reload, and never reloads a tab that answers, a tab on a page we do not
screen, or a tab that has no document yet (discarded).

**Why not a narrower grant.** Host permissions for the screened sites would
show us only those tabs, but the shim screens every web site (the catalog is a
list of AI sites we know, not the only ones screened), so the grant would be
`<all_urls>`, which is wider than `tabs`. `activeTab` only covers a tab the
member clicks. `scripting` would let us inject, but a page that is already
running keeps its own untouched `fetch`, so only a reload puts our script
first. `tabs.reload` and `tabs.sendMessage` need no permission of their own.

**Store text.** Chrome Web Store and Edge Add-ons ask for a justification for
`tabs`; AMO shows "Access browser tabs". Whether the install prompt shows an
extra line depends on the browser, because the all-sites content scripts
already ask for access to all sites; this was not checked on the store
dashboards. Suggested justification text: "When the browser starts or the
extension is updated, the extension checks that every open tab on a screened
site has the extension's page script, and reloads a tab that does not. The
browser only shows a tab's address to an extension that holds the tabs
permission. The address is used on the spot and is never stored or sent."

**Could we do without it?** Only by accepting that tabs opened before the
extension are unscreened while the proxy has handed the browser to us, or by
never reporting `private_allowed: true`, in which case the proxy screens the
browser itself and the extension's private-window path never turns on.

## Host permissions

### `https://www.google.com/*`
**Why:** declarativeNetRequest may redirect a request only on a host the
extension holds a permission for. This is that host, and nothing else: it
lets the rule above send AI Mode's search-bar navigation to
`screen/navigation.html`. It is **not** a send path: the extension-pages CSP
still pins `connect-src` to `http://127.0.0.1:18795`, so no extension
context can fetch Google, and the prompt reaches the guard over native
messaging. Chrome shows no new install warning (the all-sites content
scripts already imply access to this host). `screen/navigation.html` is
web-accessible to this host only, because a redirect target must be.
`scripts/store-build.mjs` refuses any non-loopback entry not in
`NAVIGATION_SCREEN_HOSTS`.

### `http://127.0.0.1/*`
**Why:** the only outbound network endpoint the extension can reach,
and it is loopback-only. The pattern carries no port because Firefox
treats match patterns with an explicit port as matching **nothing**
(Bugzilla 1362809 and 1468162) — Chrome accepts a port here and
matches it correctly, so Firefox is the binding constraint, and
narrowing this to `http://127.0.0.1:18795/*` would silently drop the
permission on AMO builds and start failing the presence beacon there.
The control that actually bounds the port is the extension-pages CSP,
which pins `connect-src` to `http://127.0.0.1:18795`, so in practice
only that port is reachable; both the portless pattern and the pinned
CSP are asserted by `tests/manifest.test.js`.
`[reviewed again 2026-09-08]` The Locke desktop app runs a presence
listener on port
18795; on a fixed 30-second presence tick — its own alarm, NOT the
health check's, which backs off to 5 minutes when the desktop app is
down — the service worker POSTs `/heartbeat` with `{ "browser":
"<id>", "version": "<manifest version>" }` so the app can show
install/connected state per browser. For 20 minutes after a fresh install
it also carries `"justInstalled": true` (a plain yes, never a time or an
identifier; absent from every other beacon), so the app can come back in
front of the browser once the extension is installed. The two were one tick until the
backoff was found silencing "I am installed" for up to five minutes
against a listener that calls a heartbeat stale at 45 seconds. The heartbeat
JSON contains exactly those fields, not page content; the browser also
sends its extension Origin header. The call is fire-and-forget: the app not
running is the normal case and every failure is swallowed
(`sendPresenceBeacon` in `background/service-worker.js`).

**Registration metadata.** On a missing/refused native-host connection,
Chromium also POSTs `{ id, browser, version }` to `/register-extension`.
The `id` is the extension ID, not a Sonomos account ID. This is a separate
local connection-repair request, not the two-field heartbeat or the content
screening channel (`requestHostRegistration`).

**How the desktop app knows it is us.** Both POSTs on this origin
(`/heartbeat` and `/register-extension`) are identified by the
request's `Origin` header — `chrome-extension://<id>` or
`moz-extension://<uuid>` — which the browser sets and a page cannot
forge, and the app answers CORS for that exact origin rather than with
a wildcard. Neither call sets a `fetch` `mode`, which is what keeps
the header present: `mode: "no-cors"` would strip it, silently, while
the fire-and-forget calls carried on looking fine. The header itself is
the browser's to attach and no test in this repo can observe it; what
`tests/service-worker.test.js` pins is that neither request's options
grow a `mode`, `credentials`, or a second header.

**Could we do without it?** Only by giving up the desktop app's
"extension connected" UI — the app would have no way to know the
extension exists. Held requests do NOT use this channel; they go
through native messaging.

**Why this and nothing else?** The extension is loopback-only by
deliberate design — see `SECURITY.md` A1. There is no remote
`host_permissions` entry and no HTTP daemon for page data.

**Firefox note.** From Firefox 127 MV3 host permissions are shown in
the install prompt and granted on install, but a user can revoke them
later from `about:addons`. Nothing breaks if they do: the beacon is
fire-and-forget, so the only consequence is that the desktop app stops
showing "extension connected" for that browser. Screening is
unaffected — held requests never use this channel.

## Data collection declaration (Firefox / AMO)

**Unresolved before a future release:** the source still declares
`browser_specific_settings.gecko.data_collection_permissions` as
`{ "required": ["none"] }`, supports Firefox 128+, and has no data-consent UI.
The earlier rationale that native messaging stays on-device and therefore
justifies `none` is withdrawn. Mozilla's
[Add-on Policies](https://extensionworkshop.com/documentation/publish/add-on-policies/#data-collection-and-transmission-disclosure-and-control)
explicitly apply data-transmission disclosure and user controls to native-app
transfers. The extension transfers request content and metadata that may
contain personal information.

The [store checklist](../store/LISTING.md#store-specific-privacy-review-checklist)
requires an approved, implemented and verified consent/disclosure solution
covering the supported Firefox versions before the next AMO submission.
Manifest tests pinning `none` check the current artifact, not compliance.
This documentation correction does not change manifest permissions, consent
behavior or store-console declarations.

## Content script matches

### MAIN-world `shim.js` — every http(s) page: `http://*/*`, `https://*/*`
**Why:** wraps `fetch` / `XMLHttpRequest` on every web page, holding bodied
requests until the desktop app returns a verdict. Since the discovery gate
(super PR #15) the extension does not decide which sites are AI sites: the
desktop app's on-device classifier does, the same one the Proxy defers to.
A host list always lags the AI features people actually use — new chat
sites, assistants embedded in ordinary sites — and the traffic it misses is
precisely the traffic nobody knew to list. So every bodied request is held
and classified; a request classified not-AI is released unchanged and
unscreened.

The surface catalog (`shared/ai-surfaces.json` → `web_hosts`) still ships,
generated into `content/web-surfaces.generated.js` by
`scripts/generate-surfaces.mjs`, but it no longer decides where we inject. It
decides the `coverage` hint each capture carries (`content/shim.js`
`coverageFor`): `capture_path` (a catalog host's prompt path, or an upload a
catalog page started — screened regardless of the classifier), `catalog_host`
(a catalog host off its prompt paths) or `open_web` (anything else) — the
last two classified first. The generator writes the two match patterns;
`tests/manifest.test.js` pins them, and `scripts/store-build.mjs` refuses any
match that reaches past http(s) (`<all_urls>`, `*://`, `file://`).

**What still bounds it.** No new host permission (loopback only, below); the
user's disabled-site list and an admin's `allowedProviders` policy still take
catalog sites out; where the browser requires data-sharing consent, nothing
off a catalog prompt path is relayed until it is given; and the unholdable
transports (`sendBeacon`, `fetchLater`, synchronous XHR) are refused only on
catalog prompt paths — elsewhere they cannot be classified, so they pass.

**Which frames?** `all_frames` injects into every frame whose *own* url
matches — not every frame of a matching tab. `match_about_blank` and
`match_origin_as_fallback` extend that to frames an already-matching
origin created but which have no matchable url of their own
(`about:blank`, `about:srcdoc`, `blob:`, `data:`). Neither key reaches
any origin that is not already in the list above: they widen *frames*,
never *hosts*, and add no `host_permissions`.

**Why not `<all_urls>`?** It adds `file://` and `ftp://` pages, which no web
prompt travels over. Every http(s) page is the ceiling. See
[DATA-FLOW.md](../architecture/DATA-FLOW.md) for the distinction between
injection, local input snapshots and native-app transfers.

**What about the cross-origin uploads it screens?** A `matches` entry
governs *where the script runs*, not which destinations the page it runs
in may address. Once injected, the shim is page JavaScript wrapping that
page's own `fetch`/`XHR`, so it observes every request the page makes
regardless of destination — no host permission is involved, because the
extension is not the one making the request. That is what lets the shim
hold a pre-signed `PUT` to object storage **without** adding a storage
host to `matches`, to `host_permissions`, or to the surface catalog. The
upload scope (screened regardless of the classifier) is bounded by the
initiating page (`pageIsAiSurface` in `content/shim.js`), which is the
catalog list; every other cross-origin request is ordinary capture, held and
classified like any other.

### Isolated-world `content-script.js` — the same patterns
**Why:** receives the held request from `shim.js` over a private
`MessagePort` (page world → content script bridge; the port is handed
over once, in a single `window.postMessage` at `document_start`; the
page script accepts that offer only as a real browser event, and nothing
else on `window` is read), round-trips it through the service
worker, and answers the shim with the verdict. Must match the shim's
host list exactly.

## What we deliberately don't have

| Permission | Why not |
|---|---|
| `cookies` | Never needed — the extension doesn't manipulate user sessions. |
| `webRequest` / `declarativeNetRequest` | The shim intercepts at the page-world `fetch`/`XHR` layer, not the network layer. Less invasive. |
| `activeTab` | Not needed: the tab sweep uses `tabs` (above); nothing is granted on a click. |
| `scripting` | All content scripts are static manifest entries; nothing is injected at runtime. |
| `history` / `bookmarks` / `downloads` | No use case. |
| `debugger` | Massive privilege; never needed. |
| `clipboardRead` / `clipboardWrite` | The screening flow is page-bound; clipboard is out of scope. |
| `notifications` | All user-facing UI is the toolbar badge and the popup. |
| `geolocation` / `unlimitedStorage` / `system.cpu` | No use case. |
| `<all_urls>` host permission | Unnecessary for the supported-host scope; not requested. |

This list exists so a reviewer (or store-listing maintainer) can
scan a single doc to understand why every privilege is justified.
