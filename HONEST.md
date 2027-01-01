# Honest assessment

This document catalogs every known limitation of the Sonomos Desktop
Connector browser extension that a sophisticated buyer, security
researcher, or auditor might discover. We publish it because we'd
rather you find these limits here than in a procurement bake-off, a
pen-test report, or a customer-facing incident.

If a limitation is missing from this list, that's a documentation
bug — file an issue. We don't want there to be daylight between what
we know and what we say.

**Last updated:** 2026-09-08. Reviewed every release pass.

---

## What this product is NOT

- **It has no SOC 2 report, and no SOC 2 engagement exists.**
  `[corrected 2026-08-21]` — this used to say "not audited *yet*",
  which reads as an engagement running somewhere. There isn't one:
  no auditor has been selected, no gap assessment has been done, no
  observation window has opened, and no date is set for any of that.
  Nor is there an ISO 27001 certificate or any other independent
  attestation. Every security claim in this repository is
  self-asserted and evidenced by a file you can open.
- **It is not pen-tested by a third party yet.** Internal red-team
  activity exists; an independent engagement is unscheduled.
- **It does not have a live bug bounty.** The program is fully
  designed in [`docs/security/BUG-BOUNTY.md`](docs/security/BUG-BOUNTY.md)
  with safe-harbour and rules of engagement, but paid submissions
  are not yet accepted. Currently kudos + acknowledgement only on
  [`docs/security/DISCLOSURE-LOG.md`](docs/security/DISCLOSURE-LOG.md).
- **Store-listing status is not evidenced in this repository, and this
  document no longer asserts it in either direction.**
  `[corrected 2026-09-08]` — this used to say flatly that the extension
  "is not listed on the Chrome Web Store, Edge Add-ons, or Mozilla AMO",
  maintainer-deferred until the product was more built out. That
  absolute is not a claim this repo can support: publishing is a manual
  `workflow_dispatch` of `release.yml` driven by credentials held
  deliberately outside the tree (`~/.config/sonomos/release.env` —
  `scripts/lib/creds.mjs`), and **no store item ID or listing URL is
  recorded anywhere here.** `docs/enterprise/DEPLOYMENT.md` carries URL
  templates with `<EXTENSION_ID>` placeholders,
  `docs/store/CREDENTIALS.md` carries dummy IDs,
  `docs/store/LISTING.md` calls its AMO slug "suggested", and
  `docs/enterprise/templates/firefox-policies.json` still says in its own
  comment that the AMO install URL "does not resolve today". A reader
  must therefore take neither the old sentence nor its absence as
  evidence of what is or is not live. **This is an open documentation
  bug** by this file's own standard: whoever holds the store consoles
  needs to land the real item IDs and listing URLs here and in
  `firefox-policies.json`. Until they do, this is the honest answer
  rather than the useful one. **True regardless of listing status:** the
  deployment path this repo documents end to end is force-install via
  managed policy + signed self-hosted artifact (see
  [`docs/enterprise/DEPLOYMENT.md`](docs/enterprise/DEPLOYMENT.md)), and
  most large enterprise IT teams treat sideload-only as a friction
  point.
- **It is not OSI-licensed in the public repo.** `LICENSE-MIT` and
  `LICENSE-APACHE` were deliberately removed; the repository is
  under PolyForm Strict 1.0.0 (`LICENSE`). External contributors who require certainty about
  licensing terms should reach out before submitting non-trivial
  changes.
- **It does not yet have a registered trademark.** "Sonomos" is used
  as a brand without a TM filing. No trademark policy exists.

## Legal docs are DRAFT

Every legal artifact in this repo is a **draft pending revision and
review by the legal reviewer**. Do not present any of these to a
customer as binding before that review:

- [`docs/legal/DPA-template.md`](docs/legal/DPA-template.md)
- [`docs/legal/DPIA-template.md`](docs/legal/DPIA-template.md)
- [`docs/legal/RETENTION.md`](docs/legal/RETENTION.md)
- [`docs/legal/SUB-PROCESSORS.md`](docs/legal/SUB-PROCESSORS.md)
- [`EXPORT_CONTROL_NOTICE.md`](EXPORT_CONTROL_NOTICE.md)

Indemnification language in the DPA is a placeholder. The MSA the
DPA references is not yet a public artifact. Cyber-liability
insurance status is undisclosed.

## Threat model — acknowledged residuals

See [`SECURITY.md`](SECURITY.md) for the fuller threat model with
mitigations. The most important thing to understand about this
extension is what it is *for*: it is a **hold-and-enforce capture
surface** for every website (the desktop app classifies each request and
screens the AI-shaped ones). The shim holds an in-scope request until
the desktop app returns a verdict and then sends it, sends the app's
rebuilt (redacted) request, or blocks it — **fail-closed**: no
verdict means no send. The residuals we accept and document:

- **The extension enforces the verdict; it does not detect.** All
  scanning and redaction happen in the Locke desktop app; the shim
  only applies the result. If the host or the desktop app is
  unavailable, bodied requests — on every website, since the discovery
  gate — are **blocked** (the fetch rejects / the XHR aborts) — the
  availability of the web degrades rather than data leaking
  silently. There is no "send unmasked / cancel" prompt in the
  extension; fail-open is a per-user toggle the desktop app applies,
  not something the extension decides.
- **Every website is in scope now, and the classifier — not a list —
  decides what gets screened.** `[added 2026-10-08, super PR #15]` The shim
  is injected on every http(s) page and holds every bodied fetch/XHR. The
  Locke desktop app's guard classifies each one on-device and screens only
  what it calls AI traffic; a request it calls not-AI comes back a plain
  `allow` and leaves **unscreened**. The catalog still ships, but now only
  sets a `coverage` hint: a catalog host's prompt path (and an upload a
  catalog page started) is `capture_path` and screened whatever the
  classifier says; everything else is classified first. Several entries
  below were written for the old host list — read them through this one:

  - *The classifier can be wrong.* An AI request it calls not-AI on an
    unlisted site, or on a catalog host off its prompt paths, leaves
    unscreened. Before the gate those paths left unscreened unconditionally
    (the next entry); now they at least get classified. Uploads to a
    catalog host's own origin off its prompt paths (`claude.ai`'s
    attachment upload) are in that bucket, and file bytes do not look like
    an AI request.
  - *An outage now costs availability everywhere, not just on AI sites.*
    With the desktop app down, every bodied request on every website is
    **blocked** — Google Maps, a checkout POST, a login form — unless the
    user opened a fail-open window in the desktop app. This is the default
    by decision (fail closed), and it is the biggest user-facing cost of the
    gate. The `web_screening: "none"` search hosts no longer get their old
    passthrough on their own pages: they are `catalog_host`, classified,
    and blocked in an outage like everything else.
  - *Before the desktop app has ever been seen, the extension screens
    nothing — AI sites included.* A fresh install in a browser profile that
    has never reached Locke (no connected health check and no screening
    receipt, ever), and that IT did not install or configure by policy, is
    **not set up**: no native host is registered, or (Firefox, Edge) data
    sharing has not been allowed yet. In that state every request goes out
    untouched — ChatGPT, Claude, Gemini, Google AI Mode, uploads, local
    model servers, everything — and nothing is sent to the desktop app. This
    is a product decision: without the app nothing can screen, and holding
    AI traffic would only break the sites without protecting anything. The
    extension says so instead: the popup reads **Get the Locke app**, says
    that until then this browser isn’t protected, and links to
    sonomos.ai/downloads; the toolbar shows the red `!`. The worker
    records the state as `lockeNotSetUp` and the shim reads it as a flag
    (`content/shim.js` "NOT SET UP IS NOT SCREENING AT ALL"); a
    `locke-not-set-up` relay answer for a request made before the flag
    arrived is sent too, as `locke-not-set-up-pass`. **The cost:** a user
    who installs the extension and never installs the app is unprotected
    and is told so only by the popup and the toolbar mark, not on each
    send. The moment this profile reaches Locke once, the flag is cleared
    for good and everything above applies — a missing host is then an
    outage and blocks. Installs that predate this rule (updated from an
    earlier version), and admin- or policy-managed installs, are never in
    this state and keep the full fail-closed posture from the first request.
  - *Latency on every bodied request.* Each one now makes a native-messaging
    round trip and a classification before it leaves, on every site.
  - *What cannot be held cannot be classified, so off a capture path it is
    let through.* `sendBeacon`, `fetchLater()` and synchronous XHR are still
    refused on catalog prompt paths, and sent untouched everywhere else —
    refusing them on every site would break analytics and unload-saves
    across the web. An AI request riding one of those off a catalog path
    leaves unscreened. *Except a beacon to a screened AI host*: off the prompt
    paths it is re-sent through the `fetch` hook, held and screened, because
    Perplexity copies the typed prompt into one (`/rest/event/analytics`). A
    beacon fired as the page closes can be lost that way, never sent readable.
    Beacons to other sites, `fetchLater()` and synchronous XHR are unchanged,
    and so is an AI host's deny-listed path (sign-in, telemetry).
  - *Without data-sharing consent* (where the browser requires it) nothing
    is relayed: catalog prompt paths are refused as before, and every other
    request leaves untouched and unclassified.
  - *A hostile page can no longer forge `coverage` or any other message to
    the extension* (the private-channel entry below). It can still go
    around the hook with a pristine `fetch`, and then nothing is screened.

- **On three hosts, only a short list of PATHS is screened; every other
  bodied request on those hosts leaves unscreened — attachment uploads
  included.** `[added 2026-09-08; superseded 2026-10-08 by the discovery gate above — those requests are now classified, not skipped]` This is the biggest single gap between
  what the rest of this repo reads like and what the extension does, and
  it went undocumented here from the day the mechanism landed.

  A host in the catalog's `web_hosts` is *injected* wholesale, and the
  shim used to hold every bodied request on it. That is only survivable
  where the whole hostname carries prompts, and `chatgpt.com` and
  `claude.ai` do not: each serves sign-in, billing, telemetry and
  sentinel proof-of-work on the same name as chat. Holding those hands a
  field-agnostic redactor traffic it must not touch, and an item that
  cannot be screened becomes a **block** — which reads to the user as
  "ChatGPT is down". So the catalog gained a per-host
  `capture_path_allowlist`, the generator bakes it into
  `content/web-surfaces.generated.js` as `SONOMOS_CAPTURE_PATHS`, and
  `content/shim.js` (`isScreenedPath` / `isScreenedUrl`) composes the
  decision as `allowlistAdmits(host, path) && !skipPathSegments(path)`.

  A host with **no** entry is unchanged: every bodied request on it is
  still held. A host **with** an entry is narrowed to exactly the paths
  listed, matched segment-by-segment with `*` as a single-segment
  wildcard (no prefix matching, no trailing-slash tolerance). As of this
  release these hosts are narrowed:

  | Host | Paths screened — and nothing else on that host |
  | --- | --- |
  | `chatgpt.com` | `/backend-api/conversation`, `/backend-api/f/conversation`, `/backend-anon/conversation`, `/backend-anon/f/conversation`, `/unauth-mweb/conversation/updates`, `/backend-api/codex/responses`, `/backend-api/files` |
  | `claude.ai` | `/api/organizations/*/chat_conversations/*/completion`, `/api/organizations/*/chat_conversations/*/retry_completion`, `/api/*/upload`, `/api/organizations/*/convert_document`, `/api/organizations/*/conversations/*/wiggle/upload-file`, `/api/organizations/*/chat_conversations/*/title`, `/claudeai-rpc/*/performaction`, `/v1/code/channels/*/messages`, `/v1/code/channels/*/messages/*`, `/v1/code/channels/*/draft`, `/v1/code/sessions`, `/v1/code/sessions/*/events` |
  | `copilot.microsoft.com` | `/c/api/chat` |
  | `muse.ai` | `/chat/stream` (inside Muse's own encrypted channel; see "Muse" below) |
  | `www.google.com` | `/async/folif`, `/async/folwr`, `/search?udm=50` (Google AI Mode; the last is the search-bar navigation, screened before it leaves) |
| `www.perplexity.ai` | `/rest/sse/perplexity_ask` |

  The narrowing applies to subdomains too (most specific entry wins), so
  it cannot be dodged by addressing a subdomain of a narrowed host.

  A fourth kind of entry is an **empty** list, and it means narrowed to
  *nothing*. The generator emits one for every `web_hosts` entry of a
  provider the catalog declares `web_screening: "none"` — today
  `www.bing.com`, `search.brave.com`, `duckduckgo.com` and `you.com` — because those surfaces have no screened submission
  path at all (see "navigation-borne prompts" below). On their own
  pages the extension holds **no** bodied request: not a Maps or
  Flights XHR, not an account POST, not a telemetry beacon. Until this
  was done every one of those was held, relayed through the desktop
  app, and blocked whenever the app was not running. `kagi.com` is in
  the same catalog entry but is deliberately *not* narrowed:
  `assistant.kagi.com` (Kagi Assistant, a screened chat) sits under it
  with no list of its own and would inherit the empty one. The empty
  list is honoured only when the *page* is one of those surfaces — a
  bodied request from a screened page to one of these hosts (Duck.ai's
  chat XHRs target `duckduckgo.com`) is still held.

  **The consequence, stated plainly.** On those four hosts a
  same-origin bodied request whose path is not in the list above is
  **not held, not screened, and not blocked** — it goes out exactly as
  the page issued it. Until this release that included **same-origin
  attachment uploads**: `claude.ai`'s own `POST /api/<org>/upload` and
  `POST /api/organizations/<org>/convert_document` were not in the list,
  so an attachment a user dragged into Claude's web app on `claude.ai`
  left this machine unscreened. The 2026-09-08 catalog revision adds
  both, so they are now held like a completion. `chatgpt.com`'s
  attachment create call, `/backend-api/files` (it carries the file
  name), was added on 2026-10-06; its bytes go to
  `files.oaiusercontent.com` as a `PUT`, which the upload rule below
  holds. `www.perplexity.ai`'s create call is still NOT listed (it
  carries no file), and its bytes go to S3 or Cloudinary as a form
  POST, which the upload rule below holds since 2026-10-06. **And since
  2026-10-06 an unlisted same-origin request that carries a FILE is not
  passed any more:** the upload rule holds a `POST` or `PATCH` whose
  body is a file (or a form with a file in it) wherever it is aimed,
  the AI host's own unlisted paths included, so an upload endpoint the
  catalog has not named fails closed instead of leaving unscreened.
  Earlier revisions of this document
  said flatly that same-origin `multipart/form-data` uploads back to
  the AI host "are captured as they always were", and `README.md` said
  any bodied fetch to an AI web surface is held. Both were written
  before the allow-list existed and neither was corrected when it
  landed; both are corrected as of 2026-09-08.

  Note what the gap is *not*: it is not a fail-open in the enforcement
  path. Nothing here weakens "no verdict, no send" — a request the
  allow-list declines is never held in the first place, so there is no
  verdict to miss. It is a **coverage** gap, and coverage gaps are
  invisible in exactly the way this bullet exists to prevent: a declined
  path never leaves the browser's own logs either, so from any file log
  an operator can read, "we deliberately did not screen this" and "this
  was never our host" are the same silence. The shim emits a
  `path-not-screened` `console.debug` line for precisely that reason.

  **Where paths are added.** Not here. The list lives in the shared
  surface catalog — `ai-surfaces.json` in Service-Mesh's `sonomos-vocab`
  — under each provider's `capture_path_allowlist.hosts`; this repo
  carries a vendored copy at `shared/ai-surfaces.json` and regenerates
  the baked files with `npm run generate`. **Do not hand-edit
  `content/web-surfaces.generated.js`.** The catalog change adding
  `claude.ai`'s two attachment paths (`/api/*/upload`,
  `/api/organizations/*/convert_document`) landed in the vendored copy
  on 2026-09-08; the fifth, `/api/organizations/*/conversations/*/wiggle/upload-file`,
  landed 2026-10-16 after SP14 found that claude.ai had MOVED its attach
  button there and every `.txt` attachment was leaving unredacted. The
  next two landed 2026-12-26 (LOCKE-379): `PerformAction` is how
  `claude.ai` sends a turn since 2026-11-11, and `title` repeats the
  first prompt. The last five landed 2026-12-28: project chats (send,
  edit, unsent draft) and Code sessions (start, continue). The
  twelve paths in the table are the whole of what `claude.ai` screens by
  path — and since 2026-10-16 a file-bearing POST to a catalog host on a
  path the list does not name is upload scope too (`isUploadScope`), so a
  future rename is screened by the body rule rather than missed. This table is
  regenerated from the vendored copy whenever the catalog changes, and
  `tests/honest-capture-paths.test.js` fails until it is, because it
  compares the table above with `SONOMOS_CAPTURE_PATHS` at run time. So
  this document cannot silently drift from the code again — in either
  direction, including by promising a fix ahead of it shipping.
- **A surface the user switched off in the desktop app is not
  screened, and that is the point.** The desktop app writes
  `~/.sonomos/surfaces.local.json`; the native host reads its
  `disabled_web_hosts` field and returns it on the `status` reply the
  service worker already polls, which stores it and pushes it to each
  shim. A host in that set is treated as out of scope: its requests
  are never held, never sent for screening, and pass through untouched.
  Three things about this are deliberate. It is **subtractive** — the
  set can only remove a host from the scope the published manifest
  already declares, so nothing in that file, from any author, can
  make us inject into or screen a host we do not already ship.
  It **survives the desktop app being down**: the set is kept in
  `storage.local` and a host we cannot reach leaves it standing,
  because "off" has to keep meaning "Locke leaves this site alone" —
  otherwise the site the user took out of scope is the one that
  starts failing closed the moment the app stops. And it is
  **applied late**: the set arrives after `document_start`, so a
  request issued in the first moments of a page load can still be
  held and screened on a surface that is switched off. That error is
  in the over-screening direction and self-corrects on the next
  request.
- **An enterprise policy can now narrow screening too, and nothing
  tells the user it did.** `[added 2026-09-01]` The managed key
  `allowedProviders` (`managed-schema.json`) was declared, merged into
  settings and read by nothing for a long time — an admin could set it,
  a deployment review could count it as a control, and every catalog
  surface carried on being screened regardless. It is wired now: a
  non-empty list of **catalog provider ids** (`openai`, `anthropic`,
  `google`, … — the `id` values in `shared/ai-surfaces.json` that have
  `web_hosts`) means only those providers' surfaces are screened.
  Empty or unset still means all of them.

  It is subtractive for the same reason and by the same mechanism as
  the disable set above — it runs through the one `isScreenedHost`
  chokepoint, and no value in it can reach a host the published
  manifest does not already declare. The honest part is the cost: a
  provider an admin leaves out **is not screened at all**, so prompts
  to it leave the machine unexamined, and **no surface says so**. The
  popup reports whether the desktop app is reachable and whether
  screening is answering; it has no notion of scope, so a policy that
  excluded everything looks exactly like a healthy one. The only signal
  is a `config-applied` line on the page console, which needs
  `debugLogging`. A typo in a policy — the old schema suggested
  `claude-ai` where the catalog says `anthropic` — costs coverage
  silently, which is why the schema's enum is now the catalog's own ids
  and `tests/shim.test.js` fails if the two ever drift.

  Two of its neighbours are still in the state `allowedProviders` was
  in, and are named here rather than left to look live:
  **`telemetryEnabled`** is consulted by nothing (the service worker's
  `handleTelemetry` logs unconditionally), and **`lockedSettings`** has
  nothing to lock, because the popup has no settings UI. Neither was
  wired or removed in the same change; the enterprise deployment docs
  say plainly which keys are enforced and which are accepted and inert.
- **The page↔shim channel is private now. The page can still go around the
  shim.** `[changed 2026-12-16; this entry used to say the channel was
  forgeable — review finding R9-1]` The shim runs in the page's own
  JavaScript world, so anything running in the page shares its globals. The
  settings, the verdicts and the "sent unchecked" tally used to travel on
  `window.postMessage`, which every script in the page can call. A site
  script, a bookmarklet or the DevTools console could post a fake settings
  message and switch screening off for that tab.

  What happens now. At the start of the page, before any page script runs,
  the extension's content script hands the shim a private connection (a
  `MessagePort`) in one message. The shim keeps it in a closure and swallows
  that message so no page listener sees it. It only binds an offer that is a
  real browser event (`isTrusted`): a page can build and dispatch its own
  `MessageEvent` with itself as `source` and a port of its own, but it can
  never make that flag true. `[added after review finding R12-1: this used to
  be accepted, and a page could hand the shim its own port and then send its
  own settings and verdicts.]` The shim keeps ONE window listener for the life
  of the page, and it only knows two things: it swallows any later copy of the
  offer (the content script repeats the offer a few times while it waits for
  the shim's answer, and a repeat must never reach a page listener with a live
  port on it; review note R12-4), and it understands "give up" (below). It
  takes no settings, verdicts or anything else from `window`; the page can post
  whatever it likes. The browser functions the shim uses on that path
  (and `JSON`, timers, `btoa`/`atob`) were captured at the same moment, so a
  page that replaces them later changes nothing. Messages are copied into
  plain objects first, so a page that writes to `Object.prototype` cannot
  fill in a field a real message left out. The catalog lists the shim reads
  are copied once and removed from the page's globals. The per-request state
  of the XHR hook lives in a private table, not on the page's XHR object.
  Both the Chromium and the Firefox build use the same code. If the
  connection never arrives, the shim holds the request and then blocks it
  (`verdict-channel-failed`); if the settings never arrive it keeps the
  screening defaults. Nothing in the failure paths turns screening off.

  **Why the shim cannot check WHO made the offer, and what it does instead.**
  There is no secret the content script could show the shim that a page could
  not also copy, because both live in the same page world and the only link
  between them is a message anyone in that world can post. What separates the
  real offer from a forged one is `isTrusted`, and that the content script posts
  its offer at the start of the page, so a page's own real `window.postMessage`
  (the one way to make a trusted message) is always queued behind it. If that
  ordering ever fails (a frame the page scripts before the extension is
  injected into it), the shim could bind the page's port. The net for that
  case: if the content script's own port is never answered, it waits, then
  tells the shim ("give up") and the service worker. A shim that holds a port at
  that moment blocks every in-scope request in that frame until it is reloaded,
  and throws away whatever settings that port gave it ("Locke is not set up",
  "this site is off", a consent answer). The worker only records it: the
  extension has no permission to block requests, so it cannot stop traffic itself.
  Until the content script gives up (about 4.5 seconds, longer if the page was
  busy) the page's port would still be in charge. A busy page that delays the
  answer for longer than that is blocked too, and a reload fixes it.

  **The red-to-green highlight** (`content/swap-highlight.js`) runs in the
  same page world and is cosmetic. The shim hands it copies of the bytes,
  never the ones it releases. Marking the page for it is scheduled after the
  request has been released or refused, so on an allow or a block it runs
  none of the page's code on the enforcement path. **A redaction is
  different:** the request is deliberately held while the highlight is shown,
  and the highlight reads and writes the page during that hold. What the page
  can do there: by replacing `Promise` or `setTimeout` it can make its own
  redacted requests wait the full 3.5 s cap; it can spoil the highlight; and,
  because the highlight parses its copy of the body with built-ins looked up
  at the time, it can watch that parsing of text the page itself wrote. None
  of that changes what is released. The user can switch the highlight off in
  the desktop app (Settings); the switch reaches the browser on the next
  `status` reply. While it is off a redacted request is not held for it,
  nothing is drawn, and the page keeps showing what was typed although the
  placeholder is what was sent.

  What this does **not** do:
  - *DevTools can still reach the extension's own context.* In Chrome, Edge
    and Firefox the DevTools console can switch to the extension's content
    script and run code there, with the extension's own powers, and a person
    at DevTools can pause scripts. That is the same as being the extension.
    Nothing inside the extension can prevent it. On a team-locked PC the
    installer can optionally turn DevTools off by browser policy; that is a
    separate switch, off by default.
  - *The hook can still be walked around.* The `fetch`, XHR and WebSocket
    hooks sit in the page. A page can take an untouched `fetch` from a new
    iframe, or use a transport we do not hook. That has always been so.
  - *A frame the page creates and scripts before the extension is injected
    into it* is not covered by the "before any page script" argument. In such
    a frame the page already holds that frame's untouched `fetch`.
  - *Workers and service workers are not hooked at all.* The shim runs in the
    page's own world. It is not injected into a `Worker`, `SharedWorker` or
    `ServiceWorker`. A page can start a worker, even from a `blob:` address it
    writes itself, and call `fetch` there. That request is **not screened**
    and is not blocked. A reviewer showed it (a blob worker posting a
    request the screener would have blocked: it reached the server). The same
    is true of a service worker a site installs. This is a gap, not a
    limitation we accept quietly; closing it needs a hook inside the worker,
    which this extension cannot add, or screening that does not depend on the
    page, which is the proxy's job on a team-locked PC.
  - *Built-ins a page replaces after load.* `[changed 2026-12-16]` This line
    used to say the rest of the shim "can break or confuse" if a page replaced
    `Map`, `Set`, `Promise`, `URL` and so on. That was too mild: a reviewer
    replaced `String.prototype.endsWith` so every host looked like Sonomos's
    own (nothing was held), and replaced `Map.prototype.set` to grab the
    function that resolves a held request and answer "allow" for itself. Both
    worked. Now the shim's own steps use copies of the built-ins taken when
    the shim loads: which host and path are screened, the table of held
    requests, how a verdict is applied, how a body is read. There is no `Map`
    or `Set` in that path, no `for…of` or spread, no `.then` or `await` on
    anything the shim did not make itself, no `instanceof`. Over 120 tests
    replace each built-in after load with a function that lies, and a test
    tool (`SONOMOS_TRIPWIRES=1 npm test` runs the whole shim suite under it)
    reports any call the shim makes through a place a page could have
    changed; it reports none. `[changed 2026-12-16, R15-1]` This line used to
    say "every decision" was safe that way. It was not: copied built-ins do
    not help when the shim reads the page's own VALUE twice. See the next
    line. What this does **not** mean: it is only as good as the paths the
    tests drive, so a path no test runs could still read something a page
    planted on `Object.prototype` or `Array.prototype`; the shim still uses
    `console` for its diagnostics (a page can silence them; since R15-1 what
    is sent is the shim's own copy, so a hooked `console` cannot change it
    either); and the hooks themselves (`fetch`, XHR, WebSocket) can still be
    walked around as the other lines say.
  - *Each value a page hands a hooked call is read once.* `[added 2026-12-16,
    R15-1]` A reviewer showed four ways a page could show the screener one
    thing and the network another, all of which reached a real server in
    Brave 159 and Firefox 162: an XHR URL object whose `.url` named Sonomos
    while its `toString()` named another host; an XHR body whose `toString()`
    said "hello" and then "BLOCKME"; fetch headers whose getter answered
    differently the second time; and an XHR header value converted twice. The
    shim read the value for its decision and then handed the page's ORIGINAL
    object to the browser, which read it again. Now each hook reads each
    argument once, at the call, and turns it into something no page code can
    change. That one snapshot is what is screened and what the browser is
    handed:
    - URL: one `String()` (a real `Request` is read through its internal
      slots). It is resolved against the document's base URL, as the browser
      resolves it, and the browser is handed the ABSOLUTE URL. So a `<base>`
      tag moves the request and its screening together.
    - Method, `credentials`, `mode`, `cache`, `redirect`, `referrer`,
      `referrerPolicy`, `integrity`, `duplex`, `priority`: one `String()`
      each. `keepalive` and `browsingTopics`: true or false. `activateAfter`
      (`fetchLater`): one `Number()`. `attributionReporting` is copied.
      `signal` and `window` are passed as given; the browser reads those
      through internal slots, not page code. Each field is read once, and a
      field the browser's own `RequestInit` does not have is not read at all.
    - Headers (fetch, `fetchLater`): copied once into a `Headers` the shim
      builds, from a `Headers`, a `Map`, an array of pairs, any other
      iterable (walked once), or a plain object or Proxy (one read per key).
      XHR header names and values: one `String()` each; a header set twice is
      screened joined, as the browser sends it.
    - Body: a string, `Blob` or `File` is kept (a Blob's bytes cannot change).
      `FormData`, `URLSearchParams`, `ArrayBuffer` and typed arrays are
      copied. Anything else (a plain object, a Proxy) becomes one `String()`,
      which is what the browser would send. An allowed XHR sends the screened
      bytes themselves.
    - XHR `open()`: the async flag counts as the browser counts it, so
      `open(m, u, undefined)` is a synchronous request and is refused when it
      carries a body. `withCredentials` cannot be changed while a request is
      held, which is the browser's own rule after `send()`.
    - `WebSocket.send()`: a buffer is copied, a Blob kept, anything else one
      `String()`; that frame is what is sent, also when nothing needed
      screening.

    Where this still falls short, exactly: a `ReadableStream` body can only
    be read once, so it is never screened; it is refused wherever it would
    need screening, as before. A typed array on a `SharedArrayBuffer` is
    refused with the browser's own error (another thread could change it at
    any time). A value whose conversion throws is the page's own error, as in
    the browser, and nothing is sent. Before consent the shim decides on
    header NAMES and the body's type only, and does not copy the body; a
    request it does not refuse is decided again on its own copy of the
    headers and sent with that copy. The WebSocket URL and protocols,
    `EventSource` and form posts are not hooked, so this says nothing about
    them. It does not stop a page that takes an untouched `fetch` from a new
    iframe (on Firefox, an empty frame used before its first document), or a
    request from a Worker or service worker, or DevTools.
  - `SONOMOS_DEBUG = true` in the page still turns on the shim's debug log
    lines. It changes no decision.
- **On a team-locked PC the extension tells Locke it is running, and whether
  it may run in private windows. The member can still forge that.**
  `[added 2026-12-16]` The extension keeps one open connection to the Locke
  helper (the native host) on the same PC and says, every 25 seconds: "I am
  running, and I am (or am not) allowed in private windows." The message has
  no page data, no settings and no browser name. On Windows the
  helper writes it to a small file. The message only matters on a team-locked
  PC whose administrator has turned on Locke's live-extension check
  (`RequireLiveExtension`); with the check off, which is the default, the proxy
  does not look at it. With the check on, the proxy reads that file to
  decide whether to leave a browser's AI traffic to this extension. No file,
  an old file, or "not allowed in private windows" means the proxy does not
  leave it to us. What this does not do: **that file is one the member's own
  account can write.** With the check on, it stops the easy ways round (opening
  a private window the extension is not allowed in, or pointing Firefox at a
  fake helper). It does not stop a member who forges Locke's own files. Two
  more limits.
  The message is part of screening, so it is sent under the same data consent
  that lets the extension send a request for screening (on Firefox an
  organisation's `orgDataConsent` counts), on every build and store copy; it
  does not wait for the optional "technical" consent. With no data consent
  nothing is sent, and, where the check is on, the proxy then does not hand
  that browser's traffic to us. And this extension cannot make Chrome or Edge run in
  private windows: only the member can, in the browser's own extension
  settings. So when the helper's latest answer says the PC is team-locked and
  the extension is not allowed in private windows, the popup says so, with
  the two steps for that browser. The toolbar icon does not change for this: its
  one alert means "disconnected". No answer, or an answer from an older Locke that does
  not say, shows nothing. Nothing is drawn in the page, and nothing about
  screening depends on that answer.
- **AI tabs that were open while the extension was off are reloaded once when it
  is switched on or installed, on any PC.** `[added 2026-12-29]` Until then such
  a tab sent its messages unmasked. Only tabs on the AI sites in
  `shared/ai-tabs.js` whose page script does not answer are reloaded, about two
  seconds after the extension starts, and unsent text in them is lost. Tried in
  Chromium. *Not covered:* a message sent in those first seconds; AI answers on
  a search engine's own page (Google, Bing, DuckDuckGo, Brave, Kagi); an AI
  frame inside another site; a page the member keeps open by answering No to
  "leave this page?"; and an update that was installed while the extension was
  off, because nothing is reloaded after an update.
- **A tab that was open before the extension arrived has no page script. On a
  team-locked PC the extension reloads the ones that need it, once, before it
  says private windows are allowed.** `[added 2026-12-16, redesigned the same
  day]` A browser puts an extension's page script into a page only when the page
  loads. A private window opened before "Allow in Incognito" was ticked, and a
  tab open while the extension was still being force-installed, run with
  nothing hooked. That is a hole once the proxy hands the browser to us. (A tab
  left over from an update or reload of the extension is different. Its old
  script is cut off from the extension, and it blocks that page's requests with
  "Locke was reloaded or updated after this page was opened" until the page is
  reloaded. That was seen in Brave. **Firefox is different, and this check
  does not fix it:** in a Firefox 162 test, after an extension reload, a tab
  that was hooked before keeps its old script, and about 4.5 seconds later that
  script stops holding requests to sites outside the known AI list (the
  known AI paths stay refused with "needs your permission"). It does not turn
  back on until the page is reloaded. The same happened before this change.
  The cause looks like the give-up step setting the Firefox "no data consent"
  default in the old script, but that was read from the code, not proved. A
  page reload fixes it.) So, **only when the Locke helper's answer
  says the PC is team-locked**, the extension pings the top frame of the tabs
  that can have no script, and reloads one that does not answer. Anything the
  member typed in that tab and did not send is lost.
  - *Which tabs.* First time the extension sees the lock (this includes the
    first install on a locked PC): every tab. First time private windows are
    allowed on a locked PC: the private tabs only, and no normal tab is
    reloaded. Any other start (browser start, update, the worker waking up,
    a manual reload): none.
  - *Nothing on a PC that is not locked.* The extension opens the connection
    and says `private_allowed: false` first (unless it already knows that no
    check can be owed). If the helper's answer says `team_locked: false`, or has
    no such field (an older Locke), it lists no tab and reloads none, and the
    next message says what the browser says about private windows. If no answer
    arrives at all, it does nothing to any tab and the message stays `false`
    when a check could have been owed; a helper that never answers is not
    something this check can work with.
  - *Order.* The real value is sent only after the check has finished clean.
    If tabs cannot be listed, a reload fails, or a reload does not happen (the
    page asked "leave this page?" and the member said no), it keeps saying
    `private_allowed: false`, and tries again after 30 seconds. A reload that
    was refused is not asked for again for five minutes.
  - *Once per tab.* Which tabs were already reloaded is kept by tab id in
    session storage, which survives the worker sleeping and is forgotten when
    the browser closes or the extension itself is reloaded or updated. A
    restart of the worker reloads nothing.
  - *No address, no permission.* The extension never reads a tab's address,
    title or icon, and this check needs no permission. That is why it works from what changed, not from which sites a tab
    is on, so it also pings tabs that are on pages we do not screen.
  - *Pages the browser will not script.* A settings page, the new-tab page, a
    store page, a PDF viewer, `view-source:`, an error page, an extension page,
    a `file:` page without file access, a site the browser blocks extensions
    from (`runtime_blocked_hosts`), and a site where the member set the
    extension to "on click", cannot answer, before or after a reload. The
    extension accepts such a tab only if some other tab has shown that our
    scripts run in this browser; if none has, it says false. **It cannot tell a
    page the browser will not script from a page whose script was removed on
    purpose, so a prompt typed into one of those pages is not screened by the
    extension.** It pings those tab ids again before each message and never
    reloads them again.
  - *Not covered.* Iframes: only the top frame of each tab is checked, so a
    screened site inside an iframe of a page that was already open is not. The
    back/forward cache: a page frozen there from before the extension arrived
    comes back without our script. A copy the member turns off and on again:
    only AI tabs are checked then (above).
    A copy the member installed themself before the PC was locked: covered only
    when the lock is first seen. Tabs the browser has discarded are left alone;
    they load fresh when they wake.
  - *Firefox.* Firefox puts the extension's script into already-open tabs
    itself when the extension starts, private tabs included. In a Firefox 162
    test a private tab that was open before private windows were allowed
    needed no reload, so the check reloaded nothing for it. The reload step
    was only seen to run on a `view-source:` tab, which can never be scripted.
    It was not tested on a Firefox that does not re-inject.
- **Capture coverage is `fetch`, `XMLHttpRequest` and outgoing
  `WebSocket` frames.** Each frame a page passes to `WebSocket.send()` is
  held and screened like a fetch body (Grok web sends every prompt that
  way), released per socket in the order it was sent; a frame the guard
  refuses closes the socket with an `error` event and close code 4403.
  Frames the *server* sends back are not screened, and there is no
  `EventSource` hook; traffic a site sends over those is not screened or
  gated. Two APIs cannot be *held*
  at all — both answer synchronously and the browser then sends on its
  own schedule, so there is no point at which a verdict could be
  applied — and an in-scope call carrying data on either is **refused**
  rather than let through: `navigator.sendBeacon` (returns `false`) and
  `fetchLater()`, the Deferred Fetch API (throws a `TypeError`, which is
  what its callers already handle for a stream body or an exceeded
  quota). Each is refused with its own API's failure signal; neither is
  ever silently dropped.
  **The rest of the outbound sweep, and why each is where it is:**
  `WebTransport` is a bidirectional stream transport — unhooked, and its
  streams would need a design of their own rather than a refusal. **Background Fetch**
  (`registration.backgroundFetch.fetch`) can carry an upload body and is
  **not hooked**: it is a download-oriented API, no catalog surface uses
  it, and the only thing we could do with it is refuse — so this one
  fails toward "we did not look", deliberately and on the record rather
  than by omission. `<a ping>`, `<form method="POST">`, top-level
  navigations and CSP/reporting endpoints are not script calls and are
  out of reach of any hook in this file.
  **Microsoft Copilot in the browser is screened.** Copilot
  (copilot.microsoft.com) sends your messages over a WebSocket, and each
  outgoing frame is held and screened like any other. Files and images you
  attach there are uploaded separately and are not screened. The Copilot
  desktop app is screened by the Locke desktop app, subject to supported
  request types, platform and settings. GitHub Copilot in VS Code and
  Visual Studio is a different product and is screened too.
  **Muse is screened inside the page, for typed messages only.** Muse
  (muse.ai) encrypts everything it sends inside the page, so the `fetch` and
  WebSocket hooks see nothing readable. On muse.ai the extension therefore
  also holds the page's own `crypto.subtle.encrypt` call: a message you type
  is screened there, and the page encrypts the masked text. A message Locke
  refuses is sent empty, so Muse shows an error. One over 64 KB, or one whose
  format Locke does not recognise, is not sent. **Not screened on Muse:**
  files and images you attach, dictation, voice calls, and anything else in
  the channel that is not a chat message. This was built from public
  descriptions of Muse's format and tested on a stand-in page. The Muse apps
  are not reached by this extension; the Locke desktop app masks the message
  box of the Mac app.
  **Images are not screened.** Images and screenshots you send to an AI
  service aren't screened, and NSFW filtering isn't in this release. An
  image is sent as it is, with a notice from the desktop app, unless you or
  your Teams admin set images to Block. We plan to add this in a future release.
  **Photo metadata is not removed.** Photo metadata, such as location,
  isn't removed from pictures you send. We plan to add this in a future
  release.
  **Perplexity desktop app uploads are not screened.** File uploads from the
  Perplexity desktop app aren't screened (this extension covers the
  Perplexity website only). We plan to add this in a future release.
  Within the hooked transports, bodies are captured as exact bytes
  (strings, Blob, ArrayBuffer, TypedArray, URLSearchParams, FormData —
  including the multipart boundary as serialized); what can't be
  captured faithfully (a ReadableStream body, a synchronous XHR,
  anything over the 8 MiB shim cap) is **blocked**, never sent
  unscreened.
- **The hooks only exist where the shim runs, which is the page's own
  MAIN world.** A MAIN-world content script is not injected into
  `Worker`, `SharedWorker` or `ServiceWorker` scopes, so a request a
  site issues from one of those has an unwrapped `fetch` and is neither
  screened nor gated. The same is true of a plain `<form method="POST">`
  submission and of top-level navigations, which are not script calls at
  all.
- **Which frames get hooks, stated precisely — the old wording here was
  wrong.** This file used to say "`all_frames` is on, so same- and
  cross-origin iframes on a covered page each get their own hooks". That
  is not what `all_frames` means. `all_frames` injects into every frame
  **whose own URL matches `content_scripts.matches`** — not into every
  frame of a matching tab. So a cross-origin iframe to a host outside
  the catalog gets no hooks (it is also unreachable from the parent, so
  it is not a bypass), and — the part that *was* a bypass — a frame with
  no matchable URL of its own got none either. A page could
  `document.createElement('iframe')`, leave it at `about:blank`, and use
  `frame.contentWindow.fetch`: a pristine, unhooked `fetch` in the
  parent's own origin. `srcdoc` and `blob:` frames were the same hole.
  The manifest now declares `match_origin_as_fallback` (Chrome 99+,
  Firefox 128+ — both at or below the minimums this extension already
  requires) and `match_about_blank`, which extend injection to frames
  **created by an already-matching origin** whose own URL is `about:`,
  `data:`, `blob:` or `filesystem:`. No host permission and no catalog
  entry was added to do it: the reach is exactly the frames a page we
  already cover made for itself. Inside `about:blank`, `about:srcdoc`
  and `blob:` frames the shim resolves relative URLs and its own page
  identity against the base the frame inherited from its creator, so
  both the AI-host scope and the initiator-scoped upload path work there
  rather than degrading to `scope-unresolvable`. **A `data:` frame gets
  only half of that** — this file used to claim it got both. A `data:`
  document does not inherit its creator's base URL the way
  `about:blank` and `about:srcdoc` do (`document.baseURI` is the `data:`
  URL itself), so the shim has no initiator to read there: `PAGE_HOST`
  is empty, the frame is not treated as an AI surface, and the
  cross-origin upload scope — which is defined *on* the initiator —
  cannot fire in it. The AI-host scope still does, because that one
  reads the request's own host. **What is still open:** Firefox does not
  inject into empty iframes at `document_start`, so a frame that issues
  a request before its first document is committed can still slip past
  there; a browser older than those versions ignores the keys silently;
  and none of this is a defence against a *hostile* page, which can
  always reach a pristine `fetch` (see the private-channel bullet
  above) — it is a defence against a cooperative site whose upload or
  worker-ish path happens to live in one of these frames.
- **Injecting into a frame is not the same as being able to ask about
  it, and for a while it wasn't.** Everything above buys nothing unless
  the shim can reach the extension, and that hop is a
  `window.postMessage` back into its own window. It named
  `location.origin` as the target, which is the origin of the *frame's
  URL*, not of its *document* — and those differ in exactly the frames
  the keys above opt into. In an `about:blank`, `about:srcdoc` or
  `data:` frame `location.origin` reads the string `"null"`, which is
  truthy (so the `|| '*'` fallback never fired) and is not a parseable
  URL, so `postMessage` threw and every held request in the frame was
  refused as `verdict-channel-failed` — a fail-CLOSED refusal, so
  nothing leaked, but its advice was to reload a frame whose origin is
  opaque by construction. In a *sandboxed* frame at a catalog URL the
  same call read the real origin, matched the frame's opaque document
  origin against it, and silently dropped the message: the request hung
  for the full enforce ceiling (45 s when this bug existed; 200 s
  today) and was then refused as
  `verdict-timeout`, blaming a desktop app that had never been asked.
  Both posts now name no origin at all, which is the only spelling that
  works in every frame and gives nothing away — the message never leaves
  the window, both ends already reject any `event.source` that is not
  it, and `targetOrigin` filters by the receiving document's origin
  rather than by listener, so the page could read these posts whatever
  we passed.
- **The extension and the catalog used to disagree about what a
  protected surface is, and the extension lost.** The catalog's rule is
  that an entry means itself *and every subdomain of it*,
  case-insensitively, trailing dots stripped. The
  shim's `isAiHost` has always enforced that rule, but
  `content_scripts.matches` was generated with the catalog's exact
  spellings only — so on a surface served from a subdomain
  (`www.perplexity.ai` is the live example; `perplexity.ai` redirects
  there) the shim was never *injected*, and coverage was not partial, it
  was nil. `matches` is now generated as the match-pattern spelling of
  the same rule (`https://<h>/*` **and** `https://*.<h>/*`), and
  `tests/manifest.test.js` checks every catalog spelling against the
  real catalog file mechanically. This
  widens **where we inject** and nothing else: the shim's scope test was
  already `host_matches`, so every request this now screens is one it
  would already have screened had it been running. What bounds it is the
  catalog's own care — it lists `www.google.com`, not `google.com`,
  precisely so a wildcard cannot swallow all of Google. `isAiHost` also
  now strips trailing dots, closing an absolute-FQDN evasion
  (`chatgpt.com.`).
- **Cross-origin attachment uploads are now screened, by initiator
  rather than by destination — but only the shapes we can recognise.**
  Several AI web apps do not upload attachment bytes to their own
  origin: they mint a pre-signed URL and `PUT` the file to object
  storage on an unrelated host. Scoping on the request's *destination*
  missed all of it. The shim now also holds a **cross-origin object
  write initiated by a catalog AI surface**: an `https` request with a
  body, whose method is `PUT`, or whose method is `POST` and which
  declares an object write in its own headers (`x-goog-upload-*`,
  `x-ms-blob-*`, the S3 object-write headers, `x-bz-file-name`).
  Nothing was added to the surface catalog to do this and no host
  permission was added: the shim already runs in the page, so the
  request's initiator is not inferred, it is the document we were
  injected into — and `content_scripts.matches` is generated from the
  same catalog, so the blast radius is exactly the surfaces we already
  covered. What the extension holds is bounded by the page, never by
  the destination; a `PUT` from any other page is untouched.
  **POST-shaped uploads (added 2026-10-06).** A `POST` or `PATCH` from
  a screened AI page is also held when its BODY says "file": a `File`,
  a `FormData` with a `File`/`Blob` entry (the S3 POST-policy form
  Perplexity's documents go to `ppl-ai-file-upload.s3.amazonaws.com`
  with, and its images to Cloudinary), a `Blob` whose type is a file
  media type, a stream we cannot look inside (held, then refused as
  uncapturable), or a declared multipart / file media type such as the
  tus `PATCH`'s `application/offset+octet-stream`. Only types are read
  to decide this — no value, no byte — so the same test runs before
  data-sharing consent and blocks such an upload there. A beacon whose
  data is a file is refused. Search pages the catalog marks
  `web_screening: "none"` keep their old behaviour (only a `PUT` or a
  declared object write is held there). A storage provider's SIGNED
  form (an S3 POST policy, a Cloudinary or GCS signed upload) carries its
  credential and signature as form fields; those fields are left out of
  what is screened, by name, exactly as a pre-signed URL's query string
  is, because they are minted for that one upload and the screener masks
  them as keys and identifiers, after which the provider refuses every
  upload. Everything else in the form — the file, its filename, the
  object `key` — is screened; a clean `allow` ships the page's own form;
  and a `redact` on a signed form is a block (`upload-signed-form`),
  because a rebuilt body would no longer carry the signature.
  **Audio and voice are the exception (decided 2026-10-06, "Allow audio,
  disclose").** Locke cannot screen audio until V2. The extension still
  holds and relays an audio upload (dictation, a voice clip) like any
  other file, and obeys the desktop app's answer: by default the app
  allows it with a notice, so a voice upload leaves **unscreened**; if the
  device setting (Controls) or a Teams policy says Block, the app
  blocks it and the extension refuses it. Video, archives and unknown
  formats are always blocked. The extension never decides
  this itself, and when the desktop app cannot answer, audio is blocked
  like everything else.
  **PDF, Word, Excel, PowerPoint and iWork files are the same (decided
  2026-12-30).** Locke cannot read them yet, so by default they leave
  **unscreened**, with a notice from the desktop app; set to Block, they
  are refused. Desktop apps before 1.0.4 always block them.
  **Images are the same (decided 2026-10-06, images and NSFW are V1.X).**
  Locke cannot screen images in this release (no text reading, no NSFW
  filtering). The extension relays an image upload like any file and obeys
  the desktop app's answer: by default the app allows it, so an image leaves
  **unscreened**; if the device setting or a Teams policy says Block, the
  app blocks it and the extension refuses it. A file whose content is
  another format (a document or archive with an image extension, or an image
  with a document appended) is judged by what it really is, by the app.
  **What is still not covered:** a raw `POST` of file bytes that
  declares no type at all — an untyped `ArrayBuffer` or a plain string
  — is indistinguishable from telemetry by anything the page hands us,
  and still leaves unscreened. Each chunk of a **chunked or
  multipart** upload is screened independently, so a value split across
  a chunk boundary can be missed. Files over the shim's 8 MiB cap are
  **blocked**, not sent unscreened — an availability change on a path
  that previously always succeeded. Same-origin uploads (a
  `multipart/form-data` POST back to the AI host, which is what
  Claude's web app does) are captured as they always were **only if
  their path is one the catalog's capture-path allow-list admits.** On
  `claude.ai` the two upload endpoints were added by the 2026-09-08
  catalog revision and are now admitted; on a narrowed host whose upload
  path is NOT listed — `chatgpt.com` today — a same-origin upload still
  leaves unscreened. See the capture-path allow-list bullet above, which
  is the limit that governs here, and the upload-specific refusals two
  bullets down.
- **On the upload path, an unexaminable file is blocked rather than
  withheld, and a checksum-committed body is never rewritten.**
  Withholding replaces an attachment the screener could not examine with
  an inert 1×1 placeholder so the rest of a chat prompt still ships —
  the right trade in a multipart POST. On a raw object write the
  attachment *is* the whole body, so withholding would `PUT` a 69-byte
  placeholder into the bucket, the site would record a successful
  upload of the user's file, and the model would be shown a blank
  square with nobody told. So a withhold on this path is a **block**
  (`upload-withheld`) — nothing left the machine either way, and this
  way we can say so. Only an image is ever withheld, and since images
  are V1.X (2026-10-06) the only reason is the file-type setting: the
  sentence the user reads is "this image was blocked by your file-type
  setting, so it was not sent" (it used to be decision D-30's "too large
  to screen", which is dormant until image screening returns). Likewise, if the request commits to its exact
  bytes (`Content-MD5`, a real `x-amz-content-sha256`, `x-goog-hash`)
  we cannot recompute the checksum for a redacted body, so a `redact`
  becomes a block (`upload-integrity-locked`) rather than an upload the
  storage provider rejects with an error the user reads as "the site is
  broken". A clean `allow` always ships the original bytes untouched,
  checksum intact.
- **A pre-signed URL's query string is a credential, and it does not
  cross the seam.** On the upload path the synthesized raw request
  carries the path only — the `X-Amz-Signature` / `X-Goog-Signature` /
  Azure `sig=` bearer capability is dropped before anything is sent for
  screening, and the object key (very often the user's filename) is kept
  off the console too, so an upload diagnostic names the host and
  `scope=upload` and nothing else. Enforcement is unaffected: the
  release or re-issue always goes out on the page's own original URL.
- **Only requests with a BODY are screened, and a prompt that arrives
  on a URL is not one.** This is the largest coverage hole in the
  extension, and it is worth stating exactly, because its shape is not
  "a few sites are missing".

  *What is screened:* the body of a script-issued `fetch` /
  `XMLHttpRequest` on a catalog `web_host`. That is what a chat box
  does — the prompt *is* the POST body — and it is held, screened and
  enforced as described above.

  *What is not screened:* a prompt that reaches the provider as a
  top-level **navigation**. Four everyday ways of doing that, none of
  them hooked: typed into the browser's **address bar**; sent to
  whatever engine the user set as their **default search engine** (the
  address bar again, one step removed); followed as a **`?q=` deep
  link** from another page or app; or submitted by a **`<form>`** —
  including `method="post"`, which looks bodied but is a browser
  navigation rather than a script call, and is unhooked exactly like a
  `GET`.

  The address-bar case bounds what any future page-side fix could
  achieve, so it gets its own sentence: **a query typed into the
  address bar never touches the page at all.** No content script — no
  matter how early it runs or how many transports it wraps — can
  observe a request the renderer is never asked to make. Even a
  perfect page-side interceptor would miss it. Closing this needs a
  browser-level observer (`webRequest` / `webNavigation` /
  `declarativeNetRequest`), permissions this extension deliberately
  does not hold and whose absence is itself a documented property (see
  `docs/security/PERMISSIONS.md`), or capture below the browser.

  *This is a property of the transport, not of a list of sites.* It is
  as true on `chatgpt.com` as on `www.google.com`: any surface that can
  be registered as a browser search engine, or reached by a `?q=` link,
  can be prompted this way. The catalog records that Perplexity, Kagi
  and DuckDuckGo all publish OpenSearch descriptors, so they can be
  made a browser's default engine outright. No per-site list can
  express this, so we no longer keep one that implies otherwise.

  *Where the catalog now stands.* `ai-surfaces.json` used to say the
  search surfaces were treated "like chat surfaces (page-side
  masking)". They were not, and that claim is gone. Each provider now
  carries a `web_screening` field answering one narrow question — does
  this surface have a screened submission path *at all*? — and the
  surfaces whose only submission path is a navigation are marked
  `none`: `www.google.com`, `www.bing.com`, `search.brave.com`,
  `duckduckgo.com`, `kagi.com` and `you.com`. Consumers must present
  those as unscreened and must not offer a protection toggle for them.
  Note what `web_screening: body` does *not* mean: not "everything you
  type here is screened", only "there is a submission path we screen".
  The navigation hole above is open on those hosts too.

  *Those hosts stay in the injection list, deliberately.* `web_hosts`
  is not only the injection list — it is also the shim's request-
  **target** scope set, and the target is not always the page you are
  looking at. `duck.ai`'s chat XHRs target `duckduckgo.com`, and Kagi
  Assistant is reached through `kagi.com`, so dropping either
  "unscreened" host would silently delete real screening on a
  different surface.

  *What the extension does with `none`.* The catalog's own text says
  `web_screening` "moves the claim, never the capture", and on the
  proxy side that is still true. In the extension it now also moves
  the capture, on the unscreened surface's **own pages only**: the
  generator narrows those hosts to an empty path list (see "only a
  short list of PATHS is screened" above), so a bodied `fetch`, `XHR`
  or beacon issued *by* `www.google.com`, `www.bing.com`,
  `search.brave.com`, `duckduckgo.com` or `you.com` is not held.
  Holding them bought no screening — nothing a user types there
  travels as a body — and cost a native-host round trip per request,
  or a block per request when the desktop app was down. A bodied
  request from a *screened* page to one of those hosts (`duck.ai` →
  `duckduckgo.com`) is still held, and `kagi.com` is not narrowed at
  all while `assistant.kagi.com` has no path list of its own. The one
  consequence worth stating: a chat that DuckDuckGo embeds on
  `duckduckgo.com` itself (rather than on `duck.ai`) is on an
  unscreened page and is not held; the catalog can restore that by
  giving `duckduckgo.com` an explicit `capture_path_allowlist`, which
  the generator honours over the empty list.

  *Screening navigation-borne prompts is deferred to 1.x*, and the
  reason is product design, not plumbing. For chat, masking preserves
  utility: the model still answers the masked question. For search the
  PII often *is* the query — searching for `<PERSON_1> <ADDRESS_1>`
  returns nothing useful — so mask-and-forward, the primitive this
  whole product rests on, does not transfer. It needs a different
  interaction model (warn-and-confirm before the navigation commits,
  an override verdict path, "sent anyway" event semantics), which is a
  feature with its own design doc rather than another capture hook.
  Until that ships, treat these surfaces as **awareness/UI scope, not
  enforcement scope** — the long-standing instinct in this file, now
  stated precisely.
- **The extension cannot independently verify that screening happened.**
  It acts on the verdict it is handed. A verdict of `allow` is trusted
  as "screened and clean" unless it is marked `unchecked` or carries
  `unscreened` items. If a hop below the shim were to answer `allow`
  when the screener was unreachable, the extension would send. That is
  why the `unchecked` flag is relayed end to end and surfaced. The
  extension depends completely on the desktop app blocking, rather
  than allowing, when the screener behind it errors.
- **An outage costs availability, not confidentiality.** There is no
  durable spool and no retry: while the desktop app is down, in-scope
  requests are blocked and the toolbar icon shows the red alert.
- **"Connected" is not "protected", and the popup does not say it is.**
  `[changed 2026-12-29]` The popup used to show connection and screening as
  two rows. It now shows one word: **Connected** says the
  app answered, and claims no more. The screening evidence described below is
  still collected, and decides two things: evidence that screening is down
  turns the popup and icon to **disconnected**, and evidence that one message
  was held or went out unchecked is named under "Connected". What was given
  up for the shorter text: "Not yet confirmed" is no longer shown as a state,
  so before the first checked message the popup says only that it is connected
  and to reload pages that were already open. A block about one request the app
  could not read, or that was too large, is no evidence either way; it is
  still held. The row names below are the internal states. A bare connection to the desktop app proves nothing about
  whether the screener behind it can screen. Screening has a
  genuine **"Active"** state, earned exactly one way and never
  assumed: **a real verdict on real traffic**, within a bounded
  freshness window (`SCREENING_EVIDENCE_TTL_MS`, 10 minutes). Absence
  of that — an old desktop app, a truncated reply, or simply nothing
  sent yet — reads **"Not yet confirmed"**, never "Active" by default.

  It was briefly earned a second way, and that was a mistake worth
  writing down here rather than quietly deleting. The desktop app
  answers a live reachability probe, and a successful one was rendered
  as "Locke confirmed screening is active". But the probe reaches only
  the app's connection endpoint, not the screener behind it:
  screening can be down, crashed, or not yet ready while the app
  admits the probe's connection exactly as a healthy one
  would. That is the routine state of the first stretch after the
  desktop app starts — so opening the popup then showed a confident
  green while every request in the chain was being held back. The same
  "connected means protected" defect this bullet is about, displaced
  one hop inward. The probe is now read in one direction only: it can
  take the answer **down** the instant the app becomes unreachable,
  which is what catches a screener that dies between sends, and it can
  never take it up. So
  does a verdict marked `unchecked`: an `allow` or `redact` that
  shipped content nobody examined, under the user's own time-boxed
  fail-open window, is a receipt that proves the app is alive AND
  that this send was not fully screened. It used to render "Active" —
  a green row for the one kind of send where unexamined bytes had just
  reached the provider. It reads "Not yet confirmed" now, the popup
  names it as a send rather than a block, and the session note still
  counts it. It is deliberately NOT "Unavailable": the app answered
  and honoured a setting the user chose, so blaming the infrastructure
  would be a different wrong answer. A
  screener that dies between requests is caught by the next live probe
  rather than only surfacing when the next send is blocked — the gap
  this bullet used to describe as open. Recovery is the asymmetric
  half: it is signalled by traffic, because the probe cannot see the
  screener and so cannot report that screening came back.
- **The probe does not get to overrule the traffic, and a capture that
  failed is never silence.** Two rules added after the failure-UX
  audit, both about the same defect from opposite directions. First:
  the probe and a capture measure different things — the probe asks
  the app whether it accepts a connection, a capture asks whether a
  real request got screened — so a live positive cannot short-circuit
  a capture that just failed. This was originally arbitrated by a
  60-second window (`SCREENING_CONTRADICTION_WINDOW_MS`); it is now
  structural, since a live positive is not evidence of screening at
  all, which is the same protection without an expiry date. The popup
  names the failure as the same event the page already showed, rather
  than leaving a user to triage two of our own surfaces contradicting
  each other; that naming is what the window still bounds. A live
  *negative* still wins outright.
  Second: a relay that could not deliver, an empty or undecodable
  reply, and a half-parsed receipt that fail-closed to `block` with no
  reason used to produce **no evidence at all**, which left the last
  good receipt standing — so a browser on which every capture was
  failing kept reading "Active" for the full ten-minute TTL. Each of
  those is now first-class "cannot tell" evidence. `receipt-too-large`
  is deliberately excluded: the screener *did* screen that request, and
  the shim already tells the user it is a size limit, so downgrading
  the popup would manufacture a doubt the page never raised.
  **What is still open:** the evidence is browser-global, not per-tab
  — a failure on one AI surface downgrades the popup for all of them —
  and failures the service worker never sees (the content script's own
  `relay-rejected` / `relay-threw` / `extension-reloaded`, and the
  shim-local `verdict-timeout` / `verdict-missing`) still cannot reach
  the popup, because by definition the worker was unreachable when they
  happened. Both fail toward "we cannot tell", never toward green.

  `[added 2026-09-17]` One of those unreachable failures is now at
  least *explained*, on the surface that can explain it. An extension
  reload, update or re-enable orphans the content script in every tab
  that was already open: that tab keeps relaying on a channel belonging
  to an extension generation that no longer exists, so every in-scope
  request in it blocks — correctly, fail-closed — for the life of the
  tab, until the page is reloaded. Retrying cannot clear it. The block
  was right and the sentence was boilerplate ("the Locke extension
  restarted while this request was waiting. Reload the page and try
  again", the same line a sleeping service worker produces), so a
  healthy install was indistinguishable from a broken one and the
  user's own next moves — retry, restart the app, reinstall the
  extension, which orphans more tabs — ranged from useless to worse.
  The content script now recognises the browser's own "Extension
  context invalidated" and hands the shim `extension-reloaded`, whose
  copy names the cause, says it is not a sensitive-data block, gives
  the one action that works, and says plainly that retrying will not.
  What is **not** claimed: this is still not detection by the popup.
  The popup cannot see a dead channel and does not pretend to — its
  "nothing sent yet" line carries the same remedy as standing advice
  that is always true, not as an observation. Per-tab evidence remains
  open, and the match is on a browser-authored message string, which is
  not a contract: an unrecognised wording falls back to the old
  unattributed block rather than guessing.
- **The popup's STATUS row is now as careful as its screening row, and
  was not.** `[added 2026-09-01]` Two corrections, both the same defect
  as the bullets above, displaced from "is anything screening" to "is
  the app there" and to "what is being held back".

  First: the popup opens on the service worker's *initial* state
  (`STATUS.UNKNOWN`), and renders that literal value whenever the worker
  cannot be reached at all. That used to display as **Offline — "The
  Locke desktop app isn't running… Open it to resume."** Nobody had
  asked anything. It is an assertion about somebody else's process made
  from having checked nothing, with a remedy attached, and on a machine
  where the app is running and screening it is simply false — while our
  own toolbar badge, correctly, showed a grey `?` for the same moment.
  It reads **"Checking…"** now, says only that nothing has answered yet,
  and blames nothing. The window is milliseconds when the worker is
  healthy and permanent when it is not, which is exactly when a wrong
  sentence does the most damage.

  Second: every outage sentence said "requests to the AI apps and search
  engines Locke screens are being held back", which reads as *all* of
  them. Only bodied requests are ever screened, and a prompt that
  arrives as a top-level navigation is not screened on any host — the
  gap documented at the top of this file. So a user reading that during
  an outage concluded nothing of theirs was leaving, while an address-bar
  search left anyway. The popup no longer says what is held during an outage
  (`[changed 2026-12-30]`, for a shorter popup): it says Disconnected
  and how to fix it, and makes no claim about what leaves. `popup/copy.js` is pure and every state it shows is
  pinned by test in `tests/connection.test.js`.
- **A blocked send says which KIND of block it is.** "We refused your
  content" and "our screener is down" are different sentences, and
  telling a user the first when the second is true sends them hunting
  for PII they never sent. Every block is classed `policy`,
  `unavailable`, `too-large` or `unsupported`, and the class and reason ride
  on the thrown error as well as the console line, so a site that
  surfaces the error message shows something actionable. All four
  classes are fail-closed; the class describes the cause, never
  whether the content left.
- **A block is attributable to us on every transport — but there is no
  in-page surface, and a site can still hide it.** `fetch` and
  `fetchLater` reject with the sentence in the error; an XHR block
  stamps `sonomosBlocked` / `sonomosBlockReason` / `sonomosBlockKind` /
  `sonomosBlockMessage` on the request object before firing `error`,
  because an event carries no message; `sendBeacon` has only its
  `false` return and nothing else. On all of them the same sentence
  goes to the page's console at `warn`, unconditionally. What we do
  **not** do is draw anything in the page: this extension hooks four
  APIs and writes nothing into the document, which is what makes its
  footprint auditable — and a banner injected into someone else's page
  is one the page can remove, restyle or forge. The residual is real
  and we state it plainly: a site that catches its own failure and
  renders "Something went wrong" will show you that, not us, and short
  of the console or the popup there is nothing on the page that says
  otherwise.
- **Content leaves unscreened in exactly one sanctioned case:** the
  user's own explicit, time-boxed fail-open window, which lives in
  the desktop app's configuration and is never a decision the
  extension makes. When the desktop app exercises it, the verdict is marked
  `unchecked` and the extension logs it at `console.warn`
  unconditionally **and counts it in the popup** — "N requests went out
  this session without a full screen, under your fail-open setting."
  A bypass the user cannot see is indistinguishable from a clean
  screen, which is the whole reason the flag exists; the wording is
  deliberately factual rather than alarmed, because it is a state they
  opted into. An attachment the screener could not examine but that the
  desktop app **withheld** (bytes replaced with an inert placeholder, so
  nothing unexamined left the machine) is counted and worded
  separately — "stayed on this machine", not "went out" — and must not
  be confused with it.
- **Large redactions fail closed.** Chrome caps a native-messaging
  reply at 1 MB; a rebuilt (redacted) request bigger than that can't
  round-trip and the request is blocked instead.
- **Insider with local user privileges** is out of scope for the
  extension's defenses (an endpoint-level concern). The native host
  and the desktop app speak over a user-only `0600` UDS; a user
  who can already run code as themselves can read their own socket.

## Engineering — what we haven't done yet

- **Reproducible-build verification by an independent third party.**
  The build is deterministic (`scripts/zip.mjs`, sorted entries, fixed
  timestamps; `SOURCE_DATE_EPOCH` pins mtimes for a release rebuild),
  and as of 2026-09-01 that is checked on every push rather than
  asserted: `quality.yml::reproducible-build` builds twice and fails
  unless the zips are byte-identical. `LICENSE` (PolyForm Strict 1.0.0)
  permits noncommercial use, so an outside reviewer is free to rebuild
  and compare. What we still don't have is anyone outside the project
  who has actually done it and published the result.
- **No two-person release rule — it was withdrawn on 2026-08-31 and has
  not come back.** `[restated 2026-09-01]` Publishing is now a manual
  dispatch: somebody runs `release.yml` on `main`, and that submits to
  Chrome Web Store, Edge Add-ons and AMO with **no human approval step**
  ([`docs/security/RELEASE-POLICY.md`](docs/security/RELEASE-POLICY.md)).
  Merging no longer publishes, which is a real improvement over the
  automatic-on-merge model it replaced — an unrelated merge can no longer
  ship a build, and a mistake caught between merging and dispatching is
  still fixable. It is **not** separation of duties: the same person can
  review, merge and dispatch, minutes apart, and nothing checks that the
  workflows which ran on that commit passed. [`CODEOWNERS`](CODEOWNERS)
  names reviewers, but branch protection is not configured, so
  pull-request review remains a process commitment rather than a rule. Do
  not answer a separation-of-duties question from this project's docs
  with a yes.
- **First management review hasn't happened yet.**
  [`docs/security/MANAGEMENT-REVIEW.md`](docs/security/MANAGEMENT-REVIEW.md)
  defines the cadence; the first quarterly review is pre-staged in
  the appendix waiting for the human meeting.
- **Test coverage is strongest at the shim and the host**, not the
  full live pipeline. The end-to-end scan/redaction tests live
  downstream, in the desktop app's own suites, not here. The
  extension's suite covers shared utilities, host-matching, the
  shim's raw-request synthesis and verdict enforcement (run against
  the real `shim.js` in a vm sandbox), and the native host's relay
  round-trip. The popup's **wording** is pinned by test (`popup/copy.js`
  is pure, so what the user is told about screening availability is
  assertable). Its **rendering** is now checked too, but only by a
  developer-run harness that **is not in CI and gates nothing**:
  `npm run smoke` (`tests/smoke/`) loads the built `dist/` trees
  unpacked in a real browser, visits one catalog host, and asserts the
  shim's `fetch` hook is installed, that the extension reports
  `NO_BRIDGE` cleanly, and that it logs no console errors — reading the
  popup's DOM back against the strings `popup/copy.js` produces. The
  last recorded run
  ([`docs/testing/BROWSER-SMOKE.md`](docs/testing/BROWSER-SMOKE.md))
  covers **Chromium fully** and **Firefox partially**: on Firefox the
  fetch hook, the `NO_BRIDGE` block and the console are observed, but
  the popup's DOM is **not**, because WebDriver BiDi refuses to
  navigate to a `moz-extension://` URL. So the popup's rendering is
  verified on Chromium only, by hand, on one machine, on the day that
  file says — not on every change, and not by anything that can stop a
  release.
- **No formal performance benchmarks for the shim on a reference page
  set.** Anecdotal observation only — and because the shim holds
  in-scope requests for the verdict round-trip, slow screening shows up as
  AI-site latency or blocked requests, not as silent pass-through. The
  binding deadline in practice is the native host's **180 s**
  (`CAPTURE_DEADLINE`, Bridge `src/extension/messages.rs`) so the user
  gets our reason rather than a generic failure; the service worker's
  **190 s** (`NATIVE_CALL_TIMEOUT_MS`) sits above it so the worker owns
  the specific `native-timeout` diagnosis, and the shim's **200 s**
  ceiling (`DEFAULT_ENFORCE_TIMEOUT_MS`) is the last resort behind both.
  All three are informed by one machine's observations of real screening
  times, not by a benchmark: on slower hardware, or under heavy
  concurrency, they may still be too low. `enforceTimeoutMs` raises the
  shim's without a rebuild; the other two need one.
  `[updated 2026-09-08]` — the whole chain was raised on 2026-09-07
  (host 25 s → 180 s, worker 30 s → 190 s, shim 45 s → 200 s) so one
  cold pass over a long conversation can finish. This document went on
  quoting the old numbers until now.
- **The browser-side lifetime premise is implemented and documented,
  but the full 190 s native round trip is not measured here.**
  `shared/native-client.js` opens an independent `connectNative` port
  for every request and closes it on a response, error, or timeout;
  `tests/native-client.test.js` exercises those cleanup paths. Chrome's
  [extension service-worker lifecycle documentation](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)
  says that a `connectNative()` connection keeps the worker alive
  (Chrome 105+). The old text here described `sendNativeMessage`, which
  the capture path no longer uses. What remains unmeasured in this
  repository is a real browser, native host, and desktop app sustaining
  one screening call through the 180/190/200 s chain. An early port
  close or worker eviction still fails closed as a blocked request.
  `[corrected 2026-09-09]`

## Browser-coverage gaps

- **MV3 only.** No MV2 fallback. Firefox ESR 128+ supports MV3 in
  some configurations; older Firefox releases may not work even
  though `browser_specific_settings.gecko.id` is set. We don't
  test against pre-128 Firefox.
- **`minimum_chrome_version: 120`.** The manifest pin is the floor
  (MAIN-world content scripts + managed-storage semantics). Edge /
  Brave / Arc / Vivaldi inherit Chromium's baseline.
- **Safari is not released.** The extension builds for Safari 18.4
  and later and has been tried in Safari on hosted Macs
  ([`safari/README.md`](safari/README.md)), but Safari takes an
  extension only from inside a Mac app, and no released Locke app
  carries it. Even then it covers only the websites the person allows
  it on: Safari asks, and on a site that was not allowed no part of
  the extension runs. Safari also has no organisation policy for
  extensions, so managed settings do not reach it.

## What we measure honestly

`[corrected 2026-08-21; restated 2026-09-01]` — this list used to read
as a set of published measurements. Three of the four were not
measurements, they were intentions, and the README badges asserting them
have been removed. Every workflow now carries real triggers, which is
not the same as having produced a result: **this repository is newly
public and no workflow run has completed in it**. What is actually true:

- **OpenSSF Scorecard:** **no published score.** `scorecard.yml` now
  runs weekly, on push to `main`, and on `branch_protection_rule` — but
  no run has completed, and `publish_results` is still `false` in that
  file, so even once it runs the result goes to a SARIF artifact rather
  than to the public OpenSSF dataset. The README carries no Scorecard
  badge, and should not until there is a published score.
- **CII Best Practices:** **not submitted, and not eligible.** The
  badge is for open-source projects, and this repository is published
  under PolyForm Strict 1.0.0, which is not an open-source licence. Checklist pre-filled at
  [`docs/security/CII-CHECKLIST.md`](docs/security/CII-CHECKLIST.md);
  no project ID has been assigned, and the README carries no CII badge.
- **CycloneDX + SPDX SBOMs:** **none published.** `sbom.yml` now runs on
  push to `main` and monthly, and `release.yml` generates both formats
  per release, but no run has completed here and **no SBOM is bound to a
  version anyone can download**, because no release has been published.
- **Sigstore signatures + SLSA L3 attestations:** **none exist.**
  `release.yml` holds the `Sign artifacts` and `SLSA build provenance
  attestation` steps and runs when a person dispatches it on `main`
  (`workflow_dispatch`-only since 2026-09-01), but no release has been
  published through it, so nothing shipped is signed by us or attested. The verification recipe
  in [`docs/enterprise/DEPLOYMENT.md`](docs/enterprise/DEPLOYMENT.md)
  describes what a release *will* produce, not what you can check
  today.

Two things on this page *are* now checkable rather than asserted, and
they are checked by jobs that fail rather than by scanners that report:

- **No outbound request except loopback.** `quality.yml::payload-audit`
  runs `scripts/audit-payload.mjs` over the staged payload and fails on
  any absolute URL that is not `http://127.0.0.1`, `http://localhost` or
  the `https://sonomos.ai/` and `https://my.sonomos.ai/` links the popup
  opens in a tab — and on
  `eval`, `new Function`, remote dynamic `import()`, `document.write`
  and `innerHTML` built by concatenation. `tests/audit-payload.test.js`
  (14 tests) shows the check catches an exfiltration endpoint and a
  lookalike of the allowed link, so this is a gate rather than a
  gesture. Before 2026-09-01, the central privacy claim of this product
  was maintained by review and by a manifest tripwire; nothing looked at
  the shipped code.
- **Reproducible builds.** `quality.yml::reproducible-build` builds
  twice under a fixed `SOURCE_DATE_EPOCH` and fails unless the zips are
  byte-identical.

The honest caveat on both: they will run from the first push, no run has
completed yet, and branch protection does not require them — so today
they fail a run without blocking a merge.

## Coverage ratings (out of 10, our own assessment)

These are point-in-time snapshots and will drift as the product
evolves. Re-rated each quarterly review.

| Area | Rating | Why |
|---|---|---|
| Least privilege | 9 | `host_permissions` for loopback and named AI sites only and a `connect-src` CSP pinned to one origin; the capture path is native messaging, not the network; no off-machine egress. `[re-rated 2026-09-01, was 10]` — the old cell claimed "no host permissions" (there is one, loopback) and credited a "CI-tripwired host name" check that was withdrawn on 2026-08-31 when the native-messaging host left this repository. What replaces it is stronger than either: `quality.yml::payload-audit` fails the build on any non-loopback endpoint anywhere in the shipped payload, not just in the manifest |
| Capture scoping | 8 | content scripts pinned to the AI web-surface list, not `<all_urls>`; generated from a single catalog; cross-origin attachment uploads now screened by initiator without widening that catalog or asking for a host permission. Still short of 9: only recognisable upload shapes are covered, and **no navigation-borne prompt is screened on any surface** — an address-bar query, a default-search-engine query, a `?q=` link or a `<form>` submit reaches the provider unscreened, deferred to 1.x; see the residuals above |
| Transport isolation | 9 | native messaging → the same-user native host → `0600` UDS; no HTTP daemon, no URL a policy can redirect |
| Page-page defenses | 9 | extension-page CSP, `frame-ancestors 'none'`; no injected page UI |
| Supply chain | 6 | **Re-rated 2026-09-01, was 5; was 9 before 2026-08-21 on "sigstore, SLSA L3, SBOM, SHA-pin, version-pin".** Still unexercised: `release.yml` carries the cosign and `attest-build-provenance` steps and runs when a person dispatches it on `main`, but **no release has been published through it**, so no artifact is signed or attested and no SBOM is bound to a version. That is what keeps this out of the 8s. What earned the point: the SHA-pinning claim and the determinism claim stopped being assertions. `quality.yml::actions-pinned` fails the run if any `uses:` is not a 40-character SHA (51 references, all pinned), and `quality.yml::reproducible-build` fails unless two builds are byte-identical — and PolyForm Strict permits a noncommercial reviewer to rebuild and check that themselves. Also real and load-bearing: **zero JS dependencies in what ships** — `dependencies` and `devDependencies` are both empty in the root `package.json`, checkable by opening the file, and `ci.yml::lint-js` fails the build if either fills up. One qualification, stated rather than left for a reader to find: since 2026-09-01 `tests/smoke/package.json` declares a single pinned devDependency (Puppeteer) for the opt-in in-browser harness. It is nested, gitignored once installed, never staged into a zip (`scripts/store-build.mjs` copies only `background/`, `content/`, `popup/`, `shared/` and `icons/`), and a developer who never runs `npm run smoke` never installs it — but "this repository contains no third-party JS at all" is no longer the right sentence; "nothing third-party ships" is. It goes up again the day a release actually publishes. Note what this rating cannot cover: the native messaging host is installed by the desktop app rather than shipped from here, and its Rust dependency graph is not published in this repository, so nobody reading this repository can audit it |
| CI enforcement | 4 | `[added 2026-09-01]` Eight of the nine workflows now have real triggers — lint, tests, SAST, secret scanning, SCA, SBOM, Scorecard, and seven `quality.yml` jobs — where previously all were manual-dispatch-only. The ninth, `release.yml`, stays `workflow_dispatch`-only on purpose: publishing to three stores is the one thing that should never happen as a side effect of a merge. Two reasons this is a 4 and not higher: **no run has completed in this repository**, so nothing here has actually been checked by any of them; and **branch protection is not configured**, so a failing job does not block a merge — and while a merge no longer publishes (`release.yml` became dispatch-only on 2026-09-01), the release dispatch does not read those checks either, so a red `main` can still be released from. The wiring is done; the enforcement is not |
| ISMS / process | 7 | scaffolding present, first review unrun |
| Legal docs | 5 | drafted, pending legal review |
| Vendor maturity | 3 | v1.0, small team, and **no independent assurance of any kind** — no SOC 2, no ISO 27001, no third-party pen test, and no engagement started for any of them. Was 4 until 2026-08-21, when "no SOC 2" turned out to mean "none started" rather than "none finished" |
| Distribution | 5 | sideload + force-install only, no store listings |

The areas where we score highest (least privilege, capture scoping,
transport isolation, page-page defenses) are also the areas where
IT/cyber teams care most. The areas where we score lowest (legal,
vendor maturity, distribution) are also the areas least responsive to
engineering effort. `[corrected 2026-08-21; updated 2026-09-01]` —
supply chain used to be named in that first list on the strength of a 9.
It is a 6, and the two cheapest things that would move it are landing
one version bump on `main` (which is now all it takes to run
`release.yml` end to end and produce the first signed, attested, SBOM'd
release) and configuring branch protection so the checks that exist
actually gate the merge that ships.

---

## How to use this doc

- **Procurement / customer security teams:** if a question on your
  questionnaire isn't answered here or in
  [`docs/security/`](docs/security/) or
  [`docs/legal/`](docs/legal/), email `info@sonomos.ai`.
- **Researchers:** scope and safe-harbour at
  [`docs/security/BUG-BOUNTY.md`](docs/security/BUG-BOUNTY.md).
- **Maintainers:** when you discover or close a limitation, update
  this file in the same commit.
