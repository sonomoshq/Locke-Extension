# Changelog

All notable changes to the Locke Extension (formerly Sonomos Desktop
Connector) will be
documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/);
this extension follows the Sonomos Desktop release cadence rather than
strict SemVer.

## [Unreleased]

**Fixed**
- Perplexity copies the typed question into a background beacon
  (`navigator.sendBeacon` to `/rest/event/analytics`), and that copy left
  readable while the question itself was masked. A beacon to a screened AI host
  off its prompt paths is now held, screened and sent masked, through the same
  path as `fetch`. Beacons on prompt paths are still refused, and beacons to
  other sites are still sent untouched. A beacon fired as the page closes can be
  lost.

## [2.3.0] — 2026-12-31

**Summary.** 2.3.0 makes the toolbar icon and popup simpler, and closes gaps in
what is screened on claude.ai, Muse, Google AI Mode and already open tabs.

- **Clearer toolbar icon.** No more count. The only alert is a red flashing `!`
  when the extension is not connected to the Locke app.
- **Shorter popup, with the Locke app's look.** It shows the connection, one
  thing to know and one button. On an AI site it says whether the page is
  connected, and offers a reload if not.
- **After a fresh install**, one tab leads back to the Locke app if the app is
  already on the computer.
- **Highlights by severity.** Before it is masked, the most sensitive data shows
  in red, and names and contact details in yellow. Both turn green once masked.
  A switch in the Locke app turns highlighting off.
- **More of claude.ai is screened:** project chats and Code sessions.
- **Muse, by Meta:** typed messages on muse.ai are screened. Attachments,
  dictation and voice calls are not.
- **AI tools Locke doesn't know yet.** On such a site the extension tells the
  Locke app on the same computer what the page shows: its address without the
  search part, title, description, headings, button labels and the hints inside
  its text boxes. This helps the app recognize an AI tool. It never includes
  what you typed.
- **PDF, Office, image and audio files** are sent as they are, with a notice from
  the Locke app, because Locke cannot read them yet. Locke's Controls can block
  them instead. This needs Locke 1.0.4.
- **Google AI Mode:** a masked question no longer stays readable in the page's
  own address.
- **AI tabs that were already open** when the extension is switched on reload
  once, so they are screened too.
- **Host permissions now name the AI sites** already covered by the content
  scripts. They are used only to find those open tabs. There are no new
  permission warnings. Request content still goes only to the Locke app on the
  same computer.
- **New logo and typeface.** The Geist font is bundled; nothing is downloaded.

<!-- store-notes-end -->

**Added — AI tools that are on no list**
- On a site Locke doesn't know, the extension now tells the desktop app what the
  page shows: its title, headings, button labels, the hints inside its boxes. The
  app uses it to recognize AI tools it has never heard of. It never sends what
  was typed or the page's text this way, and the consent page says so.

**Added: Muse**
- muse.ai is an AI service of its own. Muse encrypts its messages inside the
  page, so the extension screens a typed message just before that. Attachments,
  dictation and voice calls are not screened (HONEST.md).
- The manifest names muse.ai among the AI sites the extension may reload. The
  extension already runs on every site, so browsers ask for nothing new.

**Changed — the wordmark is LOCKE**
- Beside the logo, at the top of the popup and of every page of the extension,
  the name is in capitals, in the lettering of SONOMOS, with the logo exactly as
  tall as the L. In sentences it is still Locke.

**Changed — plain store descriptions**
- The short description in the manifest and the text for each store
  (`docs/store/listing/`) are rewritten in plain words. They say that the
  extension runs on every website, which the published text gets wrong, and that
  closing the app stops sending on every website.

**Added — new store pictures**
- Four simple screenshots, promo tiles and icons for Chrome, Edge, Firefox and
  Safari, in `docs/store/assets/`. They carry only the Sonomos traffic light and
  say that the extension needs the Locke app. `docs/store/art/render.mjs` draws
  them.

**Fixed — red stays with the text it marks**
- ChatGPT clears its message box and draws the sent message while Locke is
  showing what it found. The red mark went with the box and left only its label
  floating, then green appeared. Red now moves to the sent message.

**Changed — the extension looks like the Locke app**
- The popup, the setup and data-sharing pages and the "checking this search"
  page share the app's colors, typeface and buttons, in light and dark. The
  Geist typeface is in the package (`shared/fonts/`); nothing is downloaded.
  The pages' content security policy gained `font-src 'self'` for it.
- The popup says **Locke by Sonomos** and the connection at the top, then one
  thing to know (this session's masked count, or what needs fixing) with one
  button, then a short list of links. The notes about held messages while
  disconnected are gone. **Get help** opens the support center and replaces
  **Submit a ticket** and **Support center**.
- On an AI site, the popup says whether that page is connected to Locke. If it
  is not, for example because it was open before the extension started, a
  **Reload** button fixes it. No new permission, and the page's address is
  never read.
- The data-sharing page's text is unchanged.
- Highlights in a chat use the app's own red, yellow and green, with dark text
  so they read on dark pages.

- **A way back to Locke after installing.** When the Locke app is already on
  the computer, a fresh install opens one tab that says Locke is in the browser,
  with a button back to the app, which also comes forward by itself. It opens
  once, and never on a browser managed by IT.

- **Safari, in preparation (not released).** The extension now builds for
  Safari 18.4 and later, with the small Mac app extension that connects it to
  the Locke app (`safari/`). It reaches people only when the Mac app carries it.
  Chrome, Edge and Firefox behave as before.
- **Project chats and Code sessions on claude.ai are screened.** Messages,
  edits and unsent drafts in a project chat, and the messages of a Code
  session, went out unread before.
- **Open AI tabs are reloaded when the extension is switched on.** A tab that
  was open while the extension was off has no page script, so its messages went
  out unmasked until it was reloaded. Only AI tabs that are not masking reload,
  once; unsent text in them is lost. The manifest now names the AI sites in
  `host_permissions`, to find those tabs. Chrome shows the same permission
  warnings as before.
- **A question asked in Google AI Mode no longer follows in the page's
  address.** The question went out masked, but Google's page kept it as typed in
  its own address, which the browser then sent to Google with later requests.
  The address bar still shows it as typed.

**Changed — highlights are red or yellow by severity**
- Before a message is masked, IDs, card and bank details, passwords and keys,
  health details, birth dates and children are marked red. Names, contact
  details, places, companies and device numbers are marked yellow. Everything
  still turns green once it is masked. What gets masked is unchanged.

**Added — highlighting follows the switch in the Locke app**
- Turning off "Highlight masked text" in Locke's Settings also turns off the
  red-to-green highlight in the browser, within about 30 seconds. Masking is
  unchanged, and masked messages are no longer held while it shows.

**Added — help links and the logo in the popup**
- The popup links to a support ticket form and to the support center, both on
  sonomos.ai, so they work without the Locke app. The extension sends nothing
  itself. **Something not masked?** opens the same form for reporting a miss.
- The version number shows beside Privacy and EULA.
- The Sonomos traffic light sits next to the name.

**Changed — the toolbar icon and the popup**
- **No more number on the toolbar icon.** The icon showed how many requests had
  been blocked for ten seconds after each block, which read as a notification.
  The count is in the popup only.
- **One alert on the toolbar icon: disconnected.** A red `!` flashes when the
  extension is not connected to a working Locke, and stays until it is. It
  replaces `!`, `off`, `?` and `…`. It clears within a minute of Locke coming
  back (`backoffMaxSeconds` now defaults to 60, was 300).
- **A much shorter popup that says what to do**, in single lines. Never had
  Locke here: download it. Closed: open it. Removed from this computer: download
  it again. **Open Locke** opens the app, and the connected popup links to
  my.sonomos.ai.
- **One unreadable or oversized request no longer counts as an outage.** It is
  still held, but it does not turn the popup and icon to disconnected.
- **Larger text on the extension's full pages.** Chrome was shrinking it to 12px;
  it is now 16px.

**Changed — the Sonomos traffic light is the extension's logo**
- `icons/icon-{16,32,48,128}.png` show the Sonomos traffic light, on a white
  rounded tile so its dark outline shows on dark toolbars. They replace the
  Locke padlock, so the extension, the Locke app and sonomos.ai carry one
  logo. Sizes are unchanged. `icons/action.svg` is the master for the PNG icons again.
- `docs/store/assets/store-listing-logo.png` and `edge-logo-300x300.png` match.
  Published listings keep the old art until the next version is submitted.

## [2.2.0] — 2026-12-23

**Summary.** 2.2.0 shows people what was masked, makes screening harder for a
page to get around, and supports PCs managed by an organisation.

- **See what was masked.** When a message contains personal data, the text is
  marked red in the prompt box, then turns green as it is replaced with a
  harmless placeholder. The message is held for up to 3.5 seconds while this
  shows.
- **A page can no longer switch off or mislead screening** by posting its own
  messages, replacing browser built-ins, or showing the extension one request
  and sending another. If the extension's own connection to the page is
  missing, requests are blocked, not sent.
- **Organisation consent, Firefox only.** An enterprise policy can grant the
  data-sharing consent for managed PCs. Everyone else still gets the consent
  page. Edge and Chrome are unchanged.
- **Managed, locked PCs.** The extension tells the Locke app on the same PC
  that it is running and whether it is allowed in private windows. On a locked
  PC, tabs opened before the extension arrived may reload once. The popup says
  when private windows are not covered.
- **Clearer first-install page and popup**, with less to read.
- **No new permissions.** Request content still goes only to the Locke app on
  the same computer.

<!-- store-notes-end -->

- **claude.ai's new send route and its title request are on the list of paths
  always screened** (catalog v15, LOCKE-379). The extension already held both:
  it screens a claude.ai request it does not recognise when the classifier says
  it is an AI prompt. They are now screened by name, so that no longer rests on
  the classifier's answer.

- **On a team-locked PC, tabs that were open before the extension arrived are
  checked, and reloaded once if they have no page script, before the extension
  reports private windows allowed** (reviews R14-1, R15-2, R15-3). A browser puts
  an extension's page script only into pages that load after it. A private
  window opened before "Allow in Incognito" was ticked, and a tab open during
  the force-install, have none. Now the extension opens its connection, says
  `private_allowed: false`, and does nothing else until the Locke helper's
  answer says `team_locked: true`. On a PC that is not locked, with no answer,
  or with an older Locke, no tab is listed and none is reloaded. On a locked PC:
  private-window tabs reload once when Locke is first allowed in private
  windows; all tabs reload once when the lock is first seen (a first install on
  a locked PC counts); every other start reloads nothing. Only a tab whose page
  script does not answer a ping is reloaded, and only once per browser session
  (the list is kept in session storage, so a restart of the worker does not
  reload it again; an extension reload or update clears it). The real value of
  `private_allowed` is sent only after the
  check has finished clean. **No permission was added**: the extension never
  reads a tab's address, and `tests/manifest.test.js` pins every build's
  permissions to what they were before the check. A page the browser will not
  script (settings, new tab, a store page, a PDF viewer, error pages) stays
  silent after its reload and is accepted only if some other tab shows scripts
  do run here. Frames and back/forward-cache pages are not covered; HONEST.md
  says so.
- **A page can no longer show the screener one thing and the network
  another** (review R15-1). The shim read a page's value to decide, then gave
  the browser the page's original object, which the browser read again. A
  reviewer used that four ways, and each reached a server in Brave and
  Firefox: an XHR URL object, an XHR body, fetch headers with a getter, and
  an XHR header value. Now each hook reads each URL, method, header, option
  and body once, at the call. That copy is what is screened and what the
  browser gets. The same fix covers fetch before consent, `fetchLater`,
  `sendBeacon` and `WebSocket.send`. Side effects: relative URLs are resolved
  against the page's `<base>`, as the browser does; `open(m, u, undefined)`
  counts as synchronous, as the browser counts it; `withCredentials` cannot
  change while a request is held; an allowed XHR sends the exact screened
  bytes; a typed array on a `SharedArrayBuffer` is refused with the
  browser's own error; a value whose conversion throws now fails with the
  page's own error. `ReadableStream` bodies are still refused where they
  would need screening. HONEST.md says what is and is not covered.
- **A page can no longer change the shim's decisions by replacing a built-in
  after the shim has loaded** (review R12-2). A reviewer replaced
  `String.prototype.endsWith` so that every host looked like one of Sonomos's
  own, and nothing was held. A second one replaced `Map.prototype.set` to grab
  the function that resolves a held request and answer "allow" for the page.
  Both worked. The shim's own steps now use copies of the built-ins taken
  when the shim loads. Over 120 new tests replace each built-in after load with a
  function that lies; a test tool reports any call the shim still makes
  through a place a page could change. HONEST.md no longer says a replaced
  built-in can only "break or confuse" the shim, and now names Workers and
  service workers among the things the shim does not hook (a request from a
  blob Worker is not screened).
- **On a team-locked PC the extension tells Locke it is running, and whether
  it may run in private windows.** It keeps one connection open to the Locke
  helper on the same PC and says so when it starts, when the private-window
  setting could have changed, and then every 25 seconds while the connection
  is open (`extension-live`; a yes/no about private windows and nothing else:
  no browser name, no page data, no settings). It matters only on a team-locked
  PC whose administrator has turned on Locke's live-extension check
  (`RequireLiveExtension`). With the check off, which is the default, the proxy
  does not look at it. With the check on, the proxy uses it to decide whether
  to leave a browser's AI traffic to the extension. **It is part of screening,
  not an optional indicator,** so it is sent whenever the extension
  may talk to Locke for screening, that is under the same data consent that
  lets it send a request for screening (on Firefox, an organisation's
  `orgDataConsent` counts), on every build and store copy. It does not wait for
  the optional "technical" consent (`orgTechnicalConsent`). With no data
  consent it is not sent. The presence beacon and the other optional
  indicators are gated exactly as before. An older helper that does not know
  the message is left alone and asked again at most every five minutes. A
  helper that answers and then dies at once is counted as a failure too: a
  port counts as healthy only after it has lived 30 seconds, so it is started
  a few times and then at most once every five minutes, not every two seconds.
  The message itself needs no new permission. Plainly: the file the helper writes can be edited by the
  member; this closes the easy paths, not a determined member.

- **The popup and the toolbar badge say when private windows are not
  covered.** When the helper's latest answer says the PC is team-locked and
  the extension is not allowed in private windows, the popup shows a short
  hint with the two steps for the browser (Chrome: Allow in Incognito; Edge:
  Allow in InPrivate; Firefox: Run in Private Windows) and the toolbar badge
  shows the amber `!`. Both clear as soon as it is allowed or the helper says
  the PC is not locked. No answer, or an answer from an older Locke, shows
  nothing. Nothing is drawn in web pages, and screening does not depend on it.

- **A page can no longer switch the extension off for its own tab.** The
  extension used to take its settings, and the screening verdicts, from
  `window.postMessage`, which any script in the page can call. Someone with
  the DevTools console open, or a `javascript:` bookmarklet, could post a fake
  "off" message to a chat site and stop screening in that tab (review finding
  R9-1). Now the extension hands its page script one private connection when
  the page starts and the page script listens to nothing else. If the
  connection does not arrive, requests are held and then blocked, never sent.
  Chrome, Edge and Firefox use the same code. **Follow-up (review round 12):**
  the page script now accepts the connection only from a real browser event,
  not from a message the page built itself (a page could hand the script its
  own connection before the real one and send its own settings and verdicts);
  repeats of the offer can no longer reach a page listener; and if the content
  script is never answered it tells the page script and the service worker, and
  the page script then blocks every request in that frame until it is reloaded.
  Not fixed, and said plainly in
  `HONEST.md`: DevTools can still run code inside the extension's own
  context, and a page can still go round the hook with an untouched `fetch`.

- **Org-granted data-sharing consent (Firefox).** New managed keys
  `orgDataConsent` and `orgTechnicalConsent`. When enterprise policy sets
  `orgDataConsent` to true (read only from `storage.managed`), the Firefox
  consent tab is not opened and the consent page and popup say the
  organisation granted it. Anything else, including a failed or slow read,
  keeps today's explicit consent. Edge keeps the click flow (Edge Add-ons policy
  has no enterprise exemption); Chrome is unchanged.
  The Edge consent now follows the extension copy (Edge Add-ons id), not the
  browser: the Chrome Web Store copy running in Edge, unpacked builds and unknown
  ids behave like Chrome. The content script honours
  the same rule (one shared, test-pinned block), the managed read is cached
  (60 s, dropped on a managed change), the grant is tied to the disclosure
  version (`orgDataConsentVersion`), and on pre-140 Firefox the user can still
  switch the optional indicators off.

- **After a fresh install, Locke comes back in front of the browser.** For
  20 minutes after install the presence beacon to the desktop app also says
  `justInstalled: true`, and Locke (Desktop-Frontend) brings its window back,
  so the person isn't left on the store page. It works however the extension
  was installed, not only from a store page Locke opened. The first-install
  page no longer says signing in is required.

- **Less to read: no sign-in, works with the Locke app, then forget it.**
  The popup's subtitle says "No sign-in. Works with the Locke app." Once
  connected it says you can forget about the extension. The first-install
  page is cut to two steps (install the app and open it; the extension
  connects on its own) and one line saying nothing is checked until then.
  The not-connected lines no longer say to sign in. The popup's
  "Screening" row is now "Protection". Copy and CSS only; no behaviour
  change.

- **HONEST.md: Microsoft Copilot in the browser is listed as screened.** It
  said browser Copilot was "not verified" and that the Copilot Windows app
  wasn't screened, which contradicted the desktop app and the website. The
  WebSocket hook screens Copilot's outgoing frames; files and images
  attached there are still not screened. Documentation only; no code change.

## [2.1.0] — 2026-11-23

**Summary.** 2.1.0 makes the extension usable before the Locke desktop app
is installed, and screens more of what is sent to AI services once it is.

- **Before the desktop app is installed, the extension blocks nothing.**
  It tells the user it is not connected (toolbar mark, popup, and a
  one-time page on first install) and links to the free desktop app.
  Screening turns on once the app is installed.
- **Google AI Mode is screened.** A prompt typed into Google's search bar in
  AI Mode is checked on-device before it is sent.
- **Stricter handling when screening is unavailable.** If the desktop app's
  user has opened a temporary "fail-open" window, only plain chat messages
  are let through unchecked; attachments and anything unrecognised are held.
- **New permissions, both for Google AI Mode only:**
  `declarativeNetRequestWithHostAccess` and the host permission
  `https://www.google.com/*` are used solely to redirect the AI Mode search
  navigation (`/search?…udm=50…`) to the extension's own screening page.
  Ordinary Google search is untouched. The extension makes no network
  requests to Google or anywhere else: its pages' content security policy
  still allows connections only to the local desktop app on 127.0.0.1, and
  request content goes only to that app, over native messaging.

<!-- store-notes-end -->

**Changed — until the desktop app is installed, the extension stays out of
the way and says it isn't connected.** Installed from a store with no Locke
desktop app behind it, the extension used to hold every request with a body
on every site. Now, until this browser profile has reached Locke once (and
when IT did not install it), the extension screens nothing: every request,
AI sites included, goes out untouched, and nothing is sent anywhere. On
Firefox and Edge this also holds before data sharing has been allowed. The
popup reads "Not connected" with Screening "Off", says plainly that nothing
is being screened, and links to sonomos.ai/downloads; the toolbar shows `!`
and its tooltip says Locke is not connected. As soon as the desktop app is
reached, screening turns on for good in that profile. Admin-installed and
policy-configured extensions, and every install updated from an earlier
version, keep the full fail-closed posture. See `HONEST.md`.

**Added — a one-time "Locke isn't connected yet" page.** On a fresh install,
when the first check finds no desktop app (and IT did not install the
extension), a tab opens once explaining that nothing is screened yet and
linking to the download. It never opens on an update, a managed install, or
when the app is already there. Firefox and Edge open their data-sharing page
on install instead, which carries the same link; its text no longer says
prompts are held back in a browser that has never reached the app.

**Fixed — fail-open is default deny (zh#370).** With the desktop app's
fail-open window on, a request that could not be screened (the screener timed
out, the channel failed, the relay errored, the body could not be read) was
sent as-is, including requests carrying an attached file. Now only a known,
prompt-only chat turn fails open: a catalogued host and route whose body
parses into that surface's chat schema with no attachment anywhere
(`releasableUnderFailOpen`, the same rule as the Proxy and the Bridge).
Everything else (an unknown host or route, an upload, multipart, a body that
does not parse, anything with an attachment-looking field, a WebSocket frame
that is not a known chat frame, a body over 6 MiB, and every body we cannot
read, beacons, deferred fetches and synchronous XHR) is held with the reason
`fail-open-file-held`. The extension also no longer trusts an unchecked
pass: an `allow` or `redact` receipt marked `unchecked` is re-checked against
the same rule and held when it is not a known chat turn, with the window on or
off (the user's pause is not re-judged).
The rule also refuses a duplicate JSON key anywhere, an attachment-looking or
base64 query string, non-ASCII keys, inline-data and `{mimeType, data}` blobs
inside tool inputs, tool definitions and Gemini function calls, and bounds
each message's settings separately; Codex tool outputs carrying
`internal_chat_message_metadata_passthrough` are no longer held.
A plain-text send now goes through end to end under fail-open: the
content-free calls around the turn are released under exact shapes too
(ChatGPT's sentinel `prepare` / `finalize`, `conversation/init` and its
`ws.chatgpt.com` presence frames; Gemini web's settings RPCs, `Waa/Create` and
`RotateCookies`). Before, ChatGPT showed "Unknown error" because its sentinel
calls were held. Every `fail-open-file-held` console line now carries the
request's `route` as the rule names it (its own template, `-` for a route it
does not read; never the path's text). claude.ai's Connect RPC send (since
2026-11-11) now goes through under fail-open too: a protobuf `PerformAction`
carrying only the prompt, its reply stream and the page's content-free calls
are read field by field and released; one carrying an attachment, any
unlisted field, or sent as JSON is held. Gemini web's WebChannel send
(`processSession`, since 2026-11) goes through too: its base64 protobuf
frames are read field by field (the prompt the only free text; a file or
image reference holds), its push channel and settings RPCs go out, and the
trailing `&` Gemini now puts on its forms no longer holds them. A Gemini
form with more than one `at` token is held (repeated, it could carry any
amount of text). A Gemini send whose request metadata names an id (a
short word; the first captures had it empty) goes through as well, and five
more settings calls the page makes as it loads are listed.

**Added — Google AI Mode from the search bar is screened.** Typing a prompt
into Google's search box in AI Mode and pressing enter loads
`/search?…&udm=50&q=<prompt>` as a page navigation, which left unscreened.
The extension now redirects exactly those navigations (`udm=50`; plain search
is untouched) to its own `screen/navigation.html`, has the URL screened by the
local guard, and continues to the original or redacted URL. The follow-up
fetch `/async/folwr` is now a catalog prompt path too.

**Permissions.** Adds `declarativeNetRequestWithHostAccess` and the host
permission `https://www.google.com/*` (redirect-only; the CSP still pins
every extension context's `connect-src` to loopback). See
`docs/security/PERMISSIONS.md`, `SECURITY.md` A1 and `RISK-REGISTER.md` R-01.

## [2.0.4] — 2026-11-12

**Summary.** 2.0.4 closes four places where a prompt could leave the browser
without being screened, and stops the extension from blocking sign-in to
Locke itself. No permission, host permission or popup change: `host_permissions`
is still loopback-only (`http://127.0.0.1/*`) and request content still goes
only to the local Locke desktop app over native messaging.

**Changed — what the page shim screens**
- **WebSocket sends.** `WebSocket.prototype.send` now holds each outgoing frame
  and screens it on-device the same way as `fetch` bodies, releasing frames per
  socket in their original order. Grok's web app sends prompts this way and
  was previously unscreened.
- **Bodyless requests with a query.** A `fetch` GET that carries a query string
  is now passed to the local guard (with an empty body); a redaction is applied
  only to the same origin and path, otherwise the request is blocked. Google AI
  Mode sends prompts as `GET /async/folif?…&q=<prompt>`. Ordinary page GETs
  are unaffected if the guard is unavailable.
- **Firefox `Request` bodies.** Firefox has no `Request.prototype.body`, so
  `fetch(new Request(url, {method: 'POST', body}))` was read as bodyless and
  skipped (every Gemini prompt on Firefox). Such requests are now read and
  screened.

**Fixed**
- Requests to `sonomos.ai` and its subdomains are never held or screened, so
  signing in to Locke works while the desktop app is off or starting.

**Data** — `shared/ai-surfaces.json` and `shared/vocab.json` re-vendored from
upstream (Google AI Mode capture path, Microsoft Copilot, ChatGPT regional
upload hosts).

<!-- store-notes-end -->

The engineering log for this release follows. Only the summary above the
marker is sent to the stores.

### Fixed — Chrome publishing: a staged revision always blocks, and blocked-on-warnings says why

Two things the 2.0.3 release (2026-11-03) showed:

- **Reverted the 2.0.3 "stale STAGED" shortcut.** `classifyStatus` treated a
  `STAGED` submitted revision at the live crxVersion as stale and uploaded over
  it. CWS refused: `FAILED_PRECONDITION … You may not edit or publish an item
  that is in review (NOT_UPDATEABLE)`. The staged revision was an approved
  listing edit (same 2.0.1 package, new listing text) waiting for Publish. A
  `STAGED` revision now always blocks, as a `deferred` skip that tells the
  operator to publish or cancel it in the dashboard. The 2.0.3 alerting stays,
  so the skip still fails the step and opens an issue.
- **`:publish` warnings are no longer dropped.** When `blockOnWarnings` stops a
  publish, CWS answers `FAILED_PRECONDITION` (`MANUAL_CONFIRMATION_REQUIRED`)
  and puts the warnings in `error.details` as a `WarningsInfo` entry, not in
  `warningInfo`. The publisher read only `warningInfo`, so the 2.0.3 report
  said `warnings: []`. `publishWarnings()` reads both, prints each warning to
  the job log, and the failure message says the package is uploaded as a draft
  and should be submitted from the dashboard rather than re-run.

## [2.0.3] — 2026-11-03

**Summary.** 2.0.3 changes the extension's icon to the Locke logo. The package
differs from 2.0.2 only in the four icon PNGs and the version number; no
script, permission, host or popup markup changes. For reviewers, since the 2.0.2 notes understated it: from
2.0.2 onward the content scripts match every `http://` and `https://` page (they
previously matched a fixed list of AI sites) so each bodied request can be
classified on-device by the Locke desktop app. `host_permissions` is still
loopback-only (`http://127.0.0.1/*`), no permission was added, and the
extension sends request content only to the local desktop app over native
messaging. 2.0.3 is unchanged from 2.0.2 in this respect.

**Changed — Locke logo on the extension icon and store listing**
- `icons/icon-{16,32,48,128}.png` are re-rendered from the Locke padlock mark
  (transparent background), replacing the charcoal-tile version. Sizes are
  unchanged, so `manifest.json` and the store-build size checks are untouched.
- `docs/store/assets/store-listing-logo.png` (the Locke mark on white, with
  padding) and its 300x300 downscale `edge-logo-300x300.png` are the store
  listing logo. Published listings keep the old art until the next version is
  submitted. `icons/action.svg` is no longer the master for the PNG icons.

<!-- store-notes-end -->

The engineering log for this release follows. Only the summary above the
marker is sent to the stores.

### Fixed — v2.0.2 never reached the Chrome Web Store, and nothing said so

The 2026-10-18 release shipped 2.0.2 to Edge and Firefox and skipped Chrome:
`:fetchStatus` answered `published = PUBLISHED 2.0.1, submitted = STAGED 2.0.1`
weeks after 2.0.1 went live, and `classifyStatus` read every `STAGED`
submitted revision as a reviewed-but-unreleased build an upload would discard.
The skip was `ok: true`, so the step went green, `publish-failure-notice` never
ran, and no issue was opened. Every later release would have skipped the same
way.

- `scripts/publish/chrome.mjs`: a `STAGED` or `PUBLISHED` submitted revision
  whose crxVersion is the live crxVersion is stale (`staleSubmission`) and no
  longer blocks the upload. A `STAGED` build newer than what is live, and a
  `PENDING_REVIEW`/`REJECTED` revision at any version, still block.
- Skips that leave a store behind the release version — Chrome in review or
  holding a real staged build, Edge `InProgressSubmission` — now carry
  `data.deferred: true`. `scripts/publish.mjs` exits non-zero on them, so the
  `store-publish` step reports failure (the job is still continue-on-error;
  `main` stays green) and the failure issue is opened. "Already at this
  version" skips stay exit 0, so a re-run over a finished release is quiet.
- `release.yml`'s run summary prints those as `NOT SHIPPED (store busy —
  re-drive needed)` rather than `skipped`, and the failure issue lists the
  busy-store case.
- Chrome skips 2.0.2 and goes from 2.0.1 to 2.0.3. A forced 2.0.2 re-drive
  from `main` would have rebuilt the package with this release's new icons,
  sent Chrome a "2.0.2" unlike the one on Edge and Firefox, and clobbered the
  attested `v2.0.2` GitHub release assets.

## [2.0.2] — 2026-09-08

**Summary.** 2.0.2 raises the fail-closed verdict ceiling so a cold screen of a
long conversation can finish instead of being blocked for taking too long, and
documents a coverage limit that had gone unstated since it landed: on
`chatgpt.com`, `claude.ai` and `www.perplexity.ai` only a short list of paths is
screened, so other bodied requests on those hosts are not held. The same
catalog revision closes the worst of that gap by adding `claude.ai`'s two
attachment-upload paths. For reviewers: nothing here weakens fail-closed, no
permission was added or widened, outbound requests are still loopback-only, the
Firefox data-collection declaration is still `none`, and `HONEST.md` now states
the path limit in full.

**Fixed**
- A blocked `XMLHttpRequest` left `readyState` at `OPENED` and fired no
  `readystatechange`, so a page driving XHR through `onreadystatechange` — the
  older of the two idioms, and still common — waited forever on a request we had
  already refused. A refused XHR now transitions to `DONE` and fires
  `readystatechange` before `error` and `loadend`, which is what the page sees
  from a network failure.
- `HONEST.md` and `README.md` both claimed a same-origin bodied request to a
  covered AI host is held. On the three hosts the catalog narrows by path, it is
  not. Both documents now say which paths are screened and what that leaves
  unscreened; a test fails if either drifts from the generated file again.
- Three native-host failure codes (`host-panic`, `bridge-protocol-mismatch`,
  `native-timeout`) told the user "the Locke desktop app could not be reached.
  Start it." Nothing was unreachable in any of them. Each now says what actually
  happened, and the first two no longer leave the popup reading "Active" off a
  receipt from before the failure.

**Added**
- `claude.ai` attachment uploads (`/api/*/upload`,
  `/api/organizations/*/convert_document`) are now held and screened.
- The popup reports how many requests were **blocked** this session beside the
  count of items redacted, and the toolbar badge shows the blocked count for ten
  seconds after a block. A block was previously visible only as a failed request
  on the page and a line on a console nobody has open. The badge stays empty when
  healthy and every existing badge state still wins over the count.

**Changed**
- The fail-closed verdict ceiling is 200 s (was 45 s), behind the service
  worker's 190 s native-call timeout and the native host's 180 s capture
  deadline, so a slow-but-valid screen is no longer refused for being slow and
  each hop still reports its own specific reason. The managed
  `enforceTimeoutMs` range is 1000–300000, default 200000.
- Native host requests are cancellable, and live browser connection status
  recovers rather than staying stuck after a failed round trip.

<!-- store-notes-end -->

### Also in 2.0.2 — merged after the bump, released to the stores 2026-10-18

The entries below sat under `[Unreleased]` until the 2.0.3 bump, but they were
merged before the 2026-10-18 release run and are in the 2.0.2 package
(commit `edfd815`). They are recorded here so the changelog matches what each
version shipped. They were not in the store-facing 2.0.2 notes above, which
were written when the version was bumped on 2026-09-08 — including the
every-website content-script scope, which that summary's "no permission was
added or widened" does not cover. 2.0.3's notes state it for reviewers.

**Fixed — claude.ai attachments left unredacted after Anthropic moved the upload (SP14, 2026-10-16)**
- claude.ai's attach button now POSTs to
  `/api/organizations/{org}/conversations/{conv}/wiggle/upload-file`. The
  vendored catalog named only `/api/{org}/upload`, so the shim filed the
  upload as `catalog_host`, the guard's classifier read a 300-byte multipart
  as not-AI, and the file reached Anthropic raw while the completion beside it
  was masked. The vendored `shared/ai-surfaces.json` now carries the new path
  (sonomos-vocab catalog v12).
- `isUploadScope` keeps the promise its own comment made on 2026-10-06: a
  file-bearing POST to a catalog host on a path the allow-list does not name
  is upload scope (`capture_path`, provider borrowed from the page), not a
  classifier call. Listed paths and bodiless or JSON POSTs on a catalog host
  are unchanged.


**Changed — every website goes to the classifier (super PR #15)**
- Content scripts now match every http/https page (`http://*/*`,
  `https://*/*`; still no `<all_urls>`, no new host permission). Every bodied
  fetch/XHR is held and relayed to the Locke desktop app, whose guard
  classifies it on-device and screens only AI traffic; a request classified
  not-AI comes back a plain `allow`. The extension no longer decides what is
  an AI site.
- Each capture carries a `coverage` hint from the catalog — `capture_path`
  (a catalog prompt path, or an upload a catalog page started: screened
  regardless), `catalog_host` or `open_web` (classified first). Unknown or
  absent words are dropped, which the native host reads as `capture_path`.
- Path allow-lists no longer stop a request being held; they demote it to
  `catalog_host`. The `web_screening: "none"` search hosts' own pages are
  classified too, instead of passed through.
- Fail-closed applies on every site, with one narrow exception: when Locke is
  DELIBERATELY SIGNED OUT, a request is sent as it was (reason
  `locke-unreachable-unclassified`). The signal is the new relay code
  `locke-signed-out`, which the native host sends only when it could not
  connect to Locke AND the desktop app's capture lease
  (`~/.sonomos/capture-lease.json`) says `signed-out` AND the machine has no
  team lock. `no-bridge` and `bridge-unreachable` BLOCK again: "unreachable"
  cannot be told from "Locke crashed mid-screen", and a pass keyed on it
  leaked uncataloged AI. Even on `locke-signed-out` the request is sent only if
  ALL hold: it is `open_web`; the generated API-host list loaded and the
  destination is not a catalog AI web or API host (api.openai.com,
  api.anthropic.com, openrouter.ai, generativelanguage, bedrock-runtime...);
  the page has a readable host (an opaque `data:` frame refuses), is not itself
  an AI surface or API host (chatgpt.com, claude.ai, aistudio, openrouter.ai/chat
  can hand a prompt to Sentry, Segment, S3 or Google's clients6 RPC) and has no
  AI-surface ancestor frame (`location.ancestorOrigins` where the browser has
  it: an artifact or sandbox frame inside claude.ai or chatgpt.com; where it
  does not, i.e. older Firefox, any framed page (`window.top !== window`, or
  reading it throws) refuses the pass, because a referrer names only the
  direct parent; a top-level page is unaffected);
  the target is not loopback, private or a local-network name (self-hosted
  models, e.g. Ollama :11434). Covered exactly: IPv4 127/8, 10/8, 172.16/12,
  192.168/16, 169.254/16, 0/8 and CGNAT 100.64/10; IPv6 `::`, `::1`, ULA
  fc00::/7, link-local fe80::/10, site-local fec0::/10, NAT64 64:ff9b::/96 and
  RFC 8215 64:ff9b:1::/48 (wholly private), and the forms that embed an IPv4
  address, judged by that address: `::a.b.c.d`, `::ffff:a.b.c.d` (mapped),
  `::ffff:0:a.b.c.d` (SIIT) and 6to4 2002::/16; single-label hosts; and the
  suffixes `.localhost` `.local` `.lan` `.internal` `.intranet` `.localdomain`
  `.home.arpa` `.ts.net` `.corp` `.home` `.private`. A public name that merely
  resolves to a private address (`127.0.0.1.nip.io`) cannot be seen from here.
  The scope must also not be an upload. Without it, Locke being signed
  out blocked every login and form on the web, including Locke's own sign-in.
  Everything else blocks, as does every outcome where Locke was reached or
  signed-out is unproven (`screening-timeout`, plain timeouts, guard blocks, an
  unknown code). `locke-signed-out` that does not pass shows "Locke is signed
  out. Sign in to the Locke desktop app, then try again." The user's fail-open
  window is unchanged. The native host reports `locke-signed-out` only for a
  deliberate sign-out: a signed-out lease that names a vault still on disk with
  no `.signed-out` tombstone is a signed-in user whose keyring is unavailable,
  and reads `bridge-unreachable` (blocks).
- Copy: `bridge-unreachable` now says the browser connector could not connect to
  Locke's screening service (it used to say the desktop app answered, which is
  `bridge-dropped`). The popup shows "Locke is signed out. Sign in to the Locke
  desktop app to resume screening." when the last capture failure is
  `locke-signed-out`, instead of the offline / held-back text.
- Native host relay codes: the failure after Locke was reached (`bridge-error`
  in the previous build) is now `bridge-dropped`, because `bridge-error` is the
  service worker's own catch-all. It shows the "answered, but could not reach
  its screening service, try again shortly" message `bridge-unreachable` used to.
- `sendBeacon`, `fetchLater()` and synchronous XHR are refused only on
  catalog prompt paths and sent elsewhere (they cannot be held, so cannot be
  classified). Without data-sharing consent, only catalog prompt paths are
  refused; everything else is released untouched.
- Off-catalog captures claim no provider, even from a catalog page; only the
  upload path borrows the page's provider.
- Bodyless requests no longer wait for the page-start config window.
- Manifest description, store listing, permission justifications, DPIA scope,
  risk register R-07 and popup copy updated to match. Chrome/Edge will ask
  users to re-approve the broader access on update.

**Changed**
- Images are V1.X (2026-10-06): the extension holds and relays an image upload like any file and obeys the desktop app, which sends it unscreened by default and blocks it when the file-type setting says Block. A blocked image is refused with "this image was blocked by your file-type setting, so it was not sent" (it was D-30's "too large to screen"). NSFW filtering is not in V1; we plan to add this in a future release.

**Documentation**
- Correct privacy disclosures to describe local native-app transfer of
  request content, files and metadata, plus actual browser retention and
  request scope. Remove blanket no-data/no-PII claims from the listing and
  permission guidance. Add separate Chrome, Edge and Firefox review steps;
  Firefox's `none` declaration and missing consent experience remain an
  explicit release-review blocker. No manifest or runtime behavior changed.

**Changed**
- Audio and voice uploads (dictation, a voice clip) are no longer blocked by
  default. Locke cannot screen audio until V2, so the desktop app allows them
  unscreened unless the device setting or a Teams policy says Block; the
  extension holds and relays them as before and follows that answer. Video and
  other unreadable formats stay blocked. Decided 2026-10-06 ("Allow audio,
  disclose"); listed in the known limitations.

**Fixed**
- Uploads that declared nothing in a header left unscreened: Perplexity's
  attachments (an S3 POST-policy form to `ppl-ai-file-upload.s3.amazonaws.com`,
  images the same way to Cloudinary), a tus `PATCH`, and a file POSTed to an
  AI host's own path that its capture-path allow-list does not name. A `POST`
  or `PATCH` from a screened AI page is now held when its body is a file, a
  form with a file in it, a file-typed Blob, an unreadable stream, or a
  declared multipart/file media type; only types are read to decide, so the
  same test blocks such an upload before data-sharing consent. A beacon
  carrying a file is refused. Telemetry shapes (strings, JSON/text Blobs,
  form-encoded data) still pass untouched. A signed form's credential and
  signature fields (S3 POST policy, Cloudinary, GCS) are left out of what is
  screened, as a pre-signed URL's query string already was, so a clean
  upload is not masked into one the storage provider refuses; a `redact` on
  a signed form is refused (`upload-signed-form`) rather than re-sent.
- On the raw-upload path a withheld image is refused with decision D-30's
  notice ("this image was too large to screen, so it was not sent"), the
  desktop app's wording, instead of the generic "could not be examined".
- Re-vendored the surface catalog: `chatgpt.com` admits `/backend-api/files`
  (the attachment create call, which carries the file name).
- A tab that was already open when the extension was reloaded, updated or
  re-enabled blocked every in-scope request with a generic reason, so a
  healthy install looked broken. The block itself was correct and stays
  exactly as it was: that reload orphans the content script in the tab, which
  goes on relaying on a channel belonging to an extension generation that no
  longer exists, and fail-closed means every request in that tab is blocked
  until the page is reloaded. What was wrong is what the user was told — the
  same "the Locke extension restarted while this request was waiting. Reload
  the page and try again" a merely-sleeping service worker produces, which
  named no cause and implied that retrying would help. It never does here, and
  the user's own next moves (retry, restart the desktop app, reinstall the
  extension — which orphans more tabs) range from useless to worse. The
  content script now recognises the browser's "Extension context invalidated"
  and reports `extension-reloaded`, whose copy names the cause, says it is not
  a sensitive-data block, gives the one action that works, and says that
  retrying without it will keep failing. A sleeping worker ("Receiving end
  does not exist") keeps the old unattributed block, because for that one
  retrying *is* the fix. The popup's "nothing sent yet" line — the state a
  user lands in seconds after a reload, since that event clears
  `storage.session` — carries the same remedy, as standing advice rather than
  a detection: a dead channel never reaches the service worker, so the popup
  cannot observe it and does not claim to.
- Bodied requests on the search hosts the catalog declares
  `web_screening: "none"` — `www.google.com`, `www.bing.com`,
  `search.brave.com`, `duckduckgo.com`, `you.com` — are no longer held. The
  catalog has said since 2026-08-18 that nothing a user types on those
  surfaces travels as a body, but `scripts/generate-surfaces.mjs` never read
  the field, so the shim held every Maps / Flights / account XHR and every
  telemetry beacon on them: a native-host round trip each while the desktop
  app ran, and a **block** each while it did not. The generator now emits an
  empty `SONOMOS_CAPTURE_PATHS` entry for those hosts (narrowed to nothing),
  which `content/shim.js` honours on the unscreened surface's own pages only.
  The hosts stay in `web_hosts`, in the manifest and in the shim's scope set:
  a bodied request from a screened page to one of them (`duck.ai`'s chat XHRs
  target `duckduckgo.com`) is still held, and `kagi.com` is left un-narrowed
  because `assistant.kagi.com` (a screened chat) sits under it with no path
  list of its own. No manifest match pattern changes. The `path-not-screened`
  debug line now says which rule declined a request
  (`by=deny-list|paths|unscreened`) instead of a bare `narrowed=true`.
  `HONEST.md`, `README.md` and `docs/security/PERMISSIONS.md` no longer say
  bodied requests on those hosts are "screened normally".

**Removed**
- `TODO.md`. The task list is now kept internally rather than in the public
  repository, and the documents that pointed to it say the item is tracked
  internally. No code or package change.

**Changed**
- The extension icon is now the Locke product mark — a padlock with a green
  dot on a charcoal tile — replacing the Sonomos traffic light that had stood
  in for it. `icons/icon-{16,32,48,128}.png` are re-rendered from the new
  `icons/action.svg` master; `icons/brand.svg` is the bare mark. Nothing else
  in the package changes: no permission, no host, no script, no popup markup.
  The published store listings keep the old icon until the next version is
  submitted — an icon change is a package change, and every store rejects a
  re-upload of an existing version, so it ships with the next `npm run bump`.


### Fixed — codes that landed with no entry in either table

`host-panic` and `bridge-protocol-mismatch` are recent additions to the native
host's wire vocabulary. Neither was in `RELAY_FAILURES_PROVING_NO_SCREEN` nor
`RELAY_FAILURES_PROVING_NO_VERDICT`, so `evidenceFromRelayFailure` returned
`null` — no evidence — and the popup's last good receipt kept speaking for every
failure after it. A browser panicking the host on every capture read Active
indefinitely. Both are now PROVING_NO_VERDICT (UNCONFIRMED): the send was
blocked and no verdict was produced, but neither code implicates the screener,
so UNAVAILABLE would send the user to restart the one component that was working.

Neither was in the shim's `RELAY_BLOCK_REASON` either, so both inherited
`native-call-failed`'s "could not be reached. Start it". They now have their own
reasons — `connector-crashed` and `bridge-version-mismatch` — whose copy says the
request was blocked because Locke's own helper failed, that nothing was sent,
that it is not a sensitive-data block, and asks for a report with the wire code
interpolated.

A drift pin added with them (`tests/shim.test.js`) asserts every code either
relay-failure list keeps evidence for has a `RELAY_BLOCK_REASON` entry and a
`BLOCK_KIND` sentence, or is a documented intentional fallback. It immediately
found a third: `native-timeout` was falling through too, telling users to start
a host the browser had already started and which was merely hung. It now maps to
`connector-no-answer`, kept distinct from the shim's own `verdict-timeout` so a
support log can tell which hop gave up.

- A provider label supplied by the page is validated against the trusted
  catalog copy before a capture is relayed, so a hostile page cannot mislabel
  which surface its traffic is attributed to.
- Vendored `sonomos-vocab` v7: the screening-progress envelope (v6) and the
  `claude.ai` attachment paths (v7).

### Fixed — the documentation the ceiling raise left behind

`HONEST.md` and `docs/architecture/DATA-FLOW.md` still quoted the pre-2026-09-07
45 s / 25 s numbers, and two Group Policy templates were not merely stale but
unusable: `Sonomos.admx` capped `enforceTimeoutMs` at 120000, below the 200000
the extension now ships, so an admin using the supplied template could not
express the shipped default. The adml and the Chrome plist still advertised
45000. All corrected; the historical mentions are kept and marked as history.

### Fixed — a refused XHR no longer leaves the page waiting

`blockXhr` aborted before `send()` was ever forwarded, which per spec fires
nothing at all, and then dispatched `error` + `loadend` by hand. That is the
right pair of events, but it left `readyState` at `1`: a page whose only
completion signal is `onreadystatechange` never learned the request was over.
The transition is now made explicitly — own `readyState` of `4` shadowing the
prototype getter, then `readystatechange`, then `error`, then `loadend` — which
is the order and the state a network-failed XHR presents. Still deliberately
NOT synthesized: `status`, `statusText`, `responseText`. Making our refusal look
like a response from the site's own server attributes it to them.

### Added — a block is now visible somewhere other than a console

`tallyFromReceipt` counts a `block` decision, the service worker accumulates it
in the session screening state beside the redacted and unchecked counts, and the
popup renders it. The badge shows the count for `BLOCK_BADGE_MS` (10 s) after
the most recent block, derived from a timestamp rather than a timer so an
evicted worker cannot leave a stale number on the toolbar.

Scope, stated precisely: this counts blocks the desktop app **decided** — a
receipt with `decision: 'block'`. A request blocked because the chain was broken
(no verdict, a relay failure, a timeout) is not a policy block and is already
surfaced by its own machinery, `lastCaptureFailure`, which names the failure
instead of counting it.

### Changed — host_permissions still carries no port, deliberately

Reviewed again this release and left as it is. `http://127.0.0.1/*` cannot be
narrowed to `http://127.0.0.1:18795/*`: Firefox treats a match pattern with an
explicit port as matching **nothing** (Bugzilla 1362809, 1468162), so the
narrower spelling would silently remove the host permission on one of the three
targets. The extension-pages CSP pins `connect-src` to
`http://127.0.0.1:18795`, which is the control that actually bounds the port,
and it is asserted by test. Two new tests additionally pin that neither the
presence POST nor the self-registration POST sets a `fetch` `mode`,
`credentials`, or a second header — `mode: 'no-cors'` would strip the `Origin`
header the desktop app authenticates the extension by. The header itself is the
browser's to attach and no test here can observe it; what is pinned is that
nothing in our own request options prevents it.

## [2.0.1] — 2026-09-04

**Summary.** 2.0.1 makes the extension work on Firefox (2.0.0 blocked every
in-scope AI request there), closes the remaining ways a request could leave the
browser unscreened, and stops the popup and toolbar badge reporting "Active" on
anything short of a real screened request. For reviewers: the Firefox
data-collection declaration is `none`, the privacy policy is the
extension-specific one, the only outbound requests are to loopback, and the
source is published under a view-only licence.

**Fixed**
- Firefox: every in-scope AI request was blocked because the content-script
  relay expected a promise from `chrome.runtime.sendMessage`; both messaging
  dialects are now handled, and settings (including admin policy) are read the
  same way.
- Attachments an AI web app uploads to object storage on another host were
  never seen; a cross-origin object write from a covered page is now held and
  screened, with no host permission added.
- The popup and badge could show "Screening: Active" from a connection alone, a
  reachability probe, or a fail-open send; "Active" now requires a real
  screened-request receipt.
- Frames with no URL of their own (`about:blank`, `srcdoc`, `blob:`) and
  subdomains of catalog hosts got no hooks; the manifest now covers them.
- A blocked request looked like the site breaking and often carried wrong
  advice; every block now names Sonomos, its kind, and a remedy that is true.
- Popup status no longer claims the desktop app is down before asking, and the
  enforce timeout is back to 45 s. `[amended 2026-09-08: this was true of the
  v2.0.1 tag, where the shim shipped 45_000 and the worker 30_000. It stopped
  being true of main on 2026-09-07 and was left standing here in the block store
  reviewers read. 2.0.2 ships 200 s — see that entry.]`
- On a managed profile, a request fired before the admin policy arrived was
  screened even for an excluded provider; and a redacted resend of
  `fetch(new Request(url), init)` dropped `init`.

**Added**
- Source published as `sonomoshq/Locke-Extension` under a view-only licence.
- `data_collection_permissions: { required: ["none"] }` under
  `browser_specific_settings.gecko`.
- The `allowedProviders` managed policy is enforced (subtractive).
- In-scope `navigator.sendBeacon` and `fetchLater()` requests carrying a body
  are refused rather than sent unscreened.
- The popup reports how many items of personal information were redacted this
  session and how many requests went out under the user's fail-open setting.

**Changed**
- Privacy policy URL is now `https://sonomos.ai/locke/privacy`.
- Injection host list resynced from the catalog: removed `phind.com`,
  `www.phind.com`, `chat.lechat.fr`, `leo.brave.com`, `brave.com`,
  `grok.x.ai`; added `copilot.microsoft.com`, `grok.com`, `duck.ai`,
  `assistant.kagi.com`.
- Store packages ship PNG icons only and exclude build inputs; the Firefox
  package drops the Chrome-only `storage.managed_schema` pointer.
- Publishing is a manual `workflow_dispatch`, not a side effect of merging.

<!-- store-notes-end -->

The detailed engineering log for everything above follows. Only the summary
above the marker is sent to the stores.

### Fixed — AMO rejected 2.0.1's release notes at 3000 characters; a re-drive rebuilds the attested bytes

The first automated release shipped to Chrome and Edge and failed at Firefox
with `{"release_notes":["Ensure this field has no more than 3000
characters."]}`. The 4,739-character reviewer summary above fit Edge's
self-imposed 5000 but not AMO's undocumented ceiling, which nothing in the
publisher knew about. Two changes, and the summary above was tightened to fit.

- **`scripts/publish/firefox.mjs` caps release notes at 3000 characters**,
  cutting at the last line break before the limit so the public listing ends
  on a whole bullet, and records `notesTruncated` in the publish report the way
  Edge already did.
- **A `--force` re-drive pins `SOURCE_DATE_EPOCH` to the tagged commit, not
  `HEAD`.** The store zip holds only the runtime payload, so when a re-drive
  follows a tooling-only fix (this one), the failed store now receives the
  byte-identical zip the `v2.0.1` release attested, rather than the same
  files under fresh timestamps.

### Fixed — the page-start config wait re-checked only half the chokepoint

`content/shim.js` runs at `document_start`; `SONOMOS_CONFIG` cannot. For the
first moments of a page load the disable set is empty and the admin allowlist
is unrestricted, so an in-scope request may wait once for the first config
and ask again. The comment above that wait says it exists for a surface the
user switched off "or one an admin policy excluded" — but the re-check after
the wait called `isDisabledHost` alone, never `isProviderAllowed`. On a
managed profile with `allowedProviders: ["anthropic"]`, the first bodied POST
on `chatgpt.com` was held and screened anyway, and with the desktop app down
it was blocked: the site broke in the one configuration the admin had told
Locke to leave alone. Both the fetch and the XHR wait now re-ask
`isScreenedHost`, the whole chokepoint. Strictly subtractive, as before.

### Fixed — a redacted resend of `fetch(Request, init)` dropped `init`

`fetch(new Request(url), { method: 'POST', body })` is a legal call shape:
`init` overrides the Request. `resendFetch` rebuilt the redacted request from
the Request alone, so a GET-shaped Request plus a POST `init` came back as a
GET with a body, which throws — outside the hook's `try`, so no `[sonomos]`
line named the failure and the user saw the site's own error. When it did not
throw, the page's `signal`, `credentials`, `mode` and `keepalive` were silently
lost on the resend. The Request branch now spreads `init` exactly as the
non-Request branch always did.

### Fixed — release notes were discarded whenever the bump placeholder sat above them

`npm run bump` inserts its `<!-- TODO -->` placeholder directly under the new
version heading, which puts it **on top of** whatever was under `[Unreleased]`.
`scripts/publish.mjs` judged a section by its first four characters, so a
version whose author had written a thousand lines of notes before bumping
shipped with *no* release notes at AMO and a bare `Locke Extension X.Y.Z` as
Edge certification notes, and nothing said so: the publish report recorded
`releaseNotes: false` and the run summary never printed it. This release
would have been the first casualty.

- **Leading HTML comments are stripped before the section is judged**, so a
  forgotten placeholder can no longer hide real notes; a section that is only
  comments is still "no notes".
- **A line containing only `<!-- store-notes-end -->` ends the store-facing
  notes.** Everything below it stays in the changelog and is never sent. The
  whole section used to go verbatim: AMO shows release notes on the public
  listing and Edge cuts certification notes at 5000 characters, so a 74,000
  character engineering log was the wrong thing to send either of them.
- **Edge now records `notesTruncated` on a real submission**, not only on a
  dry run, and logs the cut.
- **The run summary labels a `skipped` store as skipped**, not "shipped", and
  says outright when no release notes were sent.

### Added — `store-credentials-check` workflow

`release.yml` has no dry-run input on purpose, which left no way to confirm the
ten store secrets and the `EDGE_API_KEY_ISSUED` variable short of a real
publish. A new `workflow_dispatch`-only workflow runs the same preflight and
`scripts/publish.mjs --dry-run` under the `store-publish` environment with the
same secret mapping, and writes a per-store result to the run summary. Nothing
is uploaded. Documented in `docs/store/AUTOMATED-RELEASE.md`.

### Changed — `INFRASTRUCTURE_REASONS` is generated from the shared vocabulary, not declared here

`shared/constants.js` declared the six prose fragments that separate "screening
is down, retry" from "this request was held back". Rust declared them too, in
`sonomos_vocab::INFRASTRUCTURE_REASON_FRAGMENTS`, and the only thing holding the
two together was a test in a third repo — Extension-Bridge opened a
`constants.js` off the filesystem and regexed the array out of it.

- **The list is now vendored and generated.** Canonical lives in
  `Service-Mesh/sonomos-vocab/vocab.json`, pinned entry-for-entry and in order
  against the Rust. Locke's `scripts/sync-surfaces.sh` vendors it to
  `shared/vocab.json`; `scripts/generate-vocab.mjs` (`npm run generate`) compiles
  that into `shared/vocab.generated.js`; `shared/constants.js` re-exports it.
  This repo holds no literal of its own to drift.
- **The old pin could not survive a fresh clone.** No repo can declare, version
  or fetch `../<Neighbour>`, so it was green only on a machine with the whole
  fleet checked out side by side. No cargo dependency could replace it either —
  what it reached for was JavaScript.
- **It was also reading the wrong repo.** The path was
  `../Depreciated-Desktop-Extension/shared/constants.js`, this extension's home
  before the 2026-08-31 rename, after which only the native-messaging host
  stayed there. It had been comparing Rust against a copy in a repo that ships
  no browser extension: passing, and protecting nothing that runs.
- **Two tests replace it**, both in `tests/constants.test.js`: the export equals
  the vendored JSON (catches a hand-edit of the generated file, or a `generate`
  nobody re-ran), and the values are still the six we expect (catches canonical
  changing and arriving here unreviewed). Locke's `vendored-vocab` fleet pin
  fails a push if `shared/vocab.json` ever stops matching canonical.
- **`shared/vocab.json` is a build input, not payload** — excluded from store
  zips alongside `shared/ai-surfaces.json`. The generated file ships.
- **`content/shim.js` keeps its inlined copy.** A MAIN-world classic script
  cannot import an ES module, generated or not; it stays pinned to
  `INFRASTRUCTURE_REASONS`, so it is now transitively pinned to canonical.

None of this makes the set harder to delete, which `constants.js` still says is
the plan once every peer sends a real `blockCause`: it is one import, one
generated file, two tests and one Locke sync target, with no consumer to rewrite.

### Changed — publishing is a deliberate act again, not a side effect of merging (Sonomos #190)

- **`.github/workflows/release.yml` is `workflow_dispatch`-only.** It ran on
  every push to `main` and submitted to the Chrome Web Store, Edge Add-ons and
  AMO with no human step at all, which meant an ordinary merge with a version
  bump in it reached three public review queues unattended. Merging now ships
  nothing; a release is somebody opening Actions → Release → "Run workflow" on
  `main`. Every job and step name is unchanged — `RELEASE-POLICY.md`,
  `CONTROL-CATALOG.md` and `ASVS-MAPPING.md` cite them verbatim.

  **This is not an approval gate and the docs say so in those words.** The same
  person can review, merge and dispatch. What it buys is that shipping is a
  decision rather than a side effect, and that a mistake caught between merging
  and dispatching is still fixable.

- **The release gate now asks a question a dispatch can answer.**
  `scripts/release-gate.mjs` compared `manifest.json`'s version against the
  *parent commit's* — exactly right for a push trigger, and wrong for a
  dispatch, where the tip of `main` is routinely not the bump commit. That gate
  would have answered "unchanged, nothing to publish" on a perfectly good
  release, making `force: true` the way every release was cut. An override used
  every time is not an override; it is the normal path with a warning label on
  it, and it would have silently disabled the one check standing between a
  dispatch and three stores.

  It now asks whether this repository already has a `v<version>` release tag —
  a fact about the repository, true whenever it is asked. `release.yml` creates
  that tag as part of publishing, and the local tag-push route
  (`scripts/hooks/pre-push`) leaves the same mark, so the two publish paths
  compose instead of racing.

- **Fail-closed in four directions, all tested.** Already tagged; a **shallow**
  clone, where a missing tag proves nothing rather than proving "not released"
  (the `gate` job now checks out at `fetch-depth: 0` so this branch is not
  taken); git unavailable or the tag list unreadable; and a dispatch on **any
  ref but `main`**. The last is new with dispatch — unlike a push trigger, a
  dispatch lets the operator pick the branch, and a release built from an
  unreviewed one would be signed under a sigstore identity that does not match
  the verification recipe `RELEASE-POLICY.md` publishes. `--force` deliberately
  does **not** override that one: it is an override for the version question,
  never a licence to ship a branch.

- **`tests/release-gate.test.js` now asserts that no workflow in the repository
  pairs a `push`, `pull_request` or `schedule` trigger with a store publish.**
  Reinstating the old behaviour takes one line of YAML in a file nobody diffs
  closely, so it is asserted rather than remembered. Parsed with a
  purpose-built reader, because this repository ships zero dependencies.

- **Every document that described the old model was corrected**, not just the
  policy: `RELEASE-POLICY.md`, `AUTOMATED-RELEASE.md`, `RELEASE-PIPELINE.md`,
  `CREDENTIALS.md`, `ASVS-MAPPING.md`, `CONTROL-CATALOG.md`, `CII-CHECKLIST.md`,
  `RISK-REGISTER.md` (R-04 narrowed, R-15 explicitly **not** mitigated — one
  person can still merge and dispatch), `MANAGEMENT-REVIEW.md`, `README.md` and
  `HONEST.md`. "Merging is the release" appeared in eight places; leaving any of
  them would have made the claim true somewhere.

- **What dispatch-only does *not* fix, stated rather than smoothed over:** the
  gate does not read the status of the checks that ran on the commit it is
  building, so a red `main` can still be released from, and branch protection is
  still not configured.

### Added — `managed-schema.json`'s `allowedProviders` now does something

- **It was a policy knob that did nothing.** The key was declared in the schema,
  merged into settings by the service worker, shipped in every enterprise
  template and documented in `DEPLOYMENT.md` — and read by no runtime code. Its
  enum was worse than inert: `claude-ai`, `gemini`, `phind`, `openai-api`,
  `bedrock-us-east-1` and thirty more, none of which the catalog has ever used,
  so every value the schema suggested named a provider that does not exist. A
  knob that does nothing is worse than an absent one, because a deployment
  review counts it as a control.

- **Wired, because the wiring was cheap.** `content/shim.js` already generates a
  host → catalog-id map into the page world (`SONOMOS_WEB_PROVIDERS`) and
  already decides scope in one place (`isScreenedHost`, which the user's
  subtractive `disabledWebHosts` set runs through). `allowedProviders` joins
  `SHIM_SETTING_KEYS`, rides the same config push, and is applied at the same
  chokepoint. The enum is now the catalog's own provider ids, and
  `tests/shim.test.js` fails if the schema and `shared/ai-surfaces.json` ever
  disagree again.

- **Semantics, chosen deliberately.** Empty or unset means every catalog surface
  is screened — reading an empty allowlist as "screen nothing" would turn a
  cleared policy into a total, silent loss of coverage. A non-empty list is
  **subtractive**: nothing in it can screen a host the manifest does not already
  declare. Matching is case-insensitive and trimmed, because managed policy is
  hand-authored JSON pushed by an MDM. A host the catalog cannot attribute stays
  **in** scope — an allowlist may only exclude what it can name.

- **The cost is stated, in `HONEST.md` and in the schema.** A provider an admin
  leaves out is not screened at all, so prompts to it leave the machine
  unexamined — and no surface reports that. The popup has no notion of scope, so
  a policy that excluded everything looks exactly like a healthy one.

- **Two neighbouring keys are inert and are now documented as inert rather than
  wired or removed:** `telemetryEnabled` (nothing consults it — the service
  worker's `handleTelemetry` logs unconditionally) and `lockedSettings` (the
  popup has no settings UI, so there is nothing to lock).

### Fixed — the popup asserted the desktop app was down before it had asked

- **`STATUS.UNKNOWN` read as "Offline — The Locke desktop app isn't running…
  Open it to resume."** That status is the service worker's *initial* state and
  the literal value `popup/popup.js` renders when the worker cannot be reached
  at all, so every popup open passed through it — and on a machine where Locke
  is running and screening, the sentence is simply false, with a remedy
  attached. It also contradicted our own toolbar badge, which has always shown a
  grey `?` for the same moment, and replaced `popup.html`'s honest "Checking…"
  placeholder with a claim. It is a **`checking`** view now: it says nothing has
  answered yet, and blames nothing. Same defect as the `NO_BRIDGE` correction
  before it, one status over.

- **`offline` said "isn't running" where it had only observed "isn't
  answering".** That branch is reached from a host reporting `connected: false`
  *and* from a bridge timeout, and a timeout is silence — the app may be running
  and wedged, or merely slower than `bridgeTimeoutMs`.

- **Every outage line overstated what was being held back.** "Requests to the AI
  apps and search engines Locke screens are being held back" reads as all of
  them. Only bodied requests are ever screened, and a prompt arriving as a
  top-level navigation is not screened on any host — so a user reading that
  during an outage concluded nothing of theirs was leaving, while an address-bar
  search left anyway. The sentences now name the subset.

- **"Screening is confirmed the first time you send"** became "the first time
  you send something it screens": an out-of-scope send confirms nothing.

### Added — a developer-run, in-browser smoke matrix (Sonomos #205)

- **`npm run smoke`** builds `dist/`, loads the unpacked extension in Chrome and
  Firefox, visits one catalog host, and asserts that `content/shim.js` installed
  its `fetch` hook and that the extension reported `NO_BRIDGE` cleanly with no
  console errors. Results land in
  [`docs/testing/BROWSER-SMOKE.md`](docs/testing/BROWSER-SMOKE.md).

- **It is not a workflow and it gates nothing.** Nothing in
  `.github/workflows/` runs it, and `HONEST.md` says so where it used to say
  there were no in-browser tests at all.

- **Zero runtime dependencies stays zero, and so does the root manifest.** The
  harness lives in a nested, opt-in `tests/smoke/package.json` with one pinned
  devDependency; its install and its lockfile are gitignored, so
  `ci.yml::lint-js`'s two tripwires stay true and Puppeteer's transitive closure
  never enters the dependency graph `dependency-review.yml` diffs. Nothing there
  can reach a store zip.

- **A missing browser, a missing driver or no network is a SKIP, never a
  failure**, and the "Setup" state an unauthorised unpacked ID produces is
  asserted as the *expected* result — the claim being tested is that the
  extension is honest about not being connected, not that it connects.

- **What the harness cannot see is recorded as "not observable", not as a
  pass.** Firefox's popup DOM and background state are unreadable over WebDriver
  BiDi, and its console attribution is weaker than Chromium's; the results table
  says so on the row it affects.

### Fixed — the enterprise and contributor docs described a product from before 2.0.0

- **`docs/enterprise/DEPLOYMENT.md` documented two things that no longer
  exist**: "observe mode", and a `keystrokeGuardEnabled` managed key. Both were
  removed in 2.0.0. The deployment guide is what an IT team reads before a
  fleet rollout, so it described a passive-observation mode and a keystroke
  guard that an admin could believe they were turning on.

- **The managed-settings table now matches `MANAGED_KEYS` exactly**, and says
  which keys are *enforced* (`allowedProviders`, `heartbeatSeconds`,
  `debugLogging`, `enforceTimeoutMs`) and which are **accepted and inert**
  (`telemetryEnabled`, `lockedSettings`), with an instruction not to cite the
  inert ones in a deployment review or a compliance answer.
  `managed-schema.json`'s own descriptions for those two said they worked; they
  now say they do not, and why.

- **Every enterprise template was corrected.** They shipped fictional
  `allowedProviders` values, a dead `keystrokeGuardEnabled`, and
  `lockedSettings` — a key that copies cleanly, applies cleanly, and shows
  green in `chrome://policy` while doing nothing. The inert keys are removed
  from the templates rather than annotated, because a comment does not survive
  a copy-paste of the value; each template names them in its header as
  deliberately absent instead. `debugLogging` and `enforceTimeoutMs` were in no
  template at all and now are. The ADMX/ADML pair lost `KeystrokeGuardEnabled`
  and `TelemetryEnabled`, gained the two missing enforced keys, and picked up
  the `presentationTable` it never had — without which `heartbeatSeconds`'
  input box would not render in GPMC.

- **`DEPLOYMENT.md` also claimed the extension makes no outbound network
  request.** It makes one: the loopback presence beacon, plus the
  self-registration POST on the same origin.

- **`CONTRIBUTING.md` said nothing runs in CI.** Eight of the nine workflows
  now do; it enumerates them with verbatim job names, and keeps "running is not
  gating" attached, because branch protection is still not configured. It also
  still asserted the withdrawn two-person release rule, and a `preflight`
  `native-host` check that was removed when the host manifest left this
  repository.

### Added — the extension's source is now published

- **The extension source is published as a separate public repository,
  `sonomoshq/Locke-Extension`, under a view-only licence.** Readers may read
  the source; the licence grants no permission to use, build, modify or
  redistribute it. The native messaging host and the Locke desktop app are not
  part of that publication.

### Changed — the documentation no longer describes the backend it talks to

The docs drew the topology of the services behind the native host, named
them, and cited files in their repositories. They no longer do.

- **The integration notes moved off `docs/architecture/`.** Their subject was
  the other side of the seam rather than this extension, so they are no longer
  on the public path.
- **`docs/architecture/DATA-FLOW.md` was scrubbed, not deleted.** It is cited
  as evidence by `ASVS-MAPPING.md` (four rows), `CONTROL-CATALOG.md`,
  `CII-CHECKLIST.md`, `RISK-REGISTER.md` R-19, `SUB-PROCESSORS.md`,
  `DPIA-template.md`, `SECURITY.md`, `CONTRIBUTING.md`, `TODO.md` and the PR
  template; deleting it would break all of them. What went is the named
  service chain, the wire types and cross-repository source paths. What
  stayed is everything a user or an auditor needs: scope,
  the per-hop content table, the block classes and their reason tokens, and
  what never leaves the device.
- **README, SECURITY, HONEST and the compliance and legal docs** now describe
  the boundary the extension can actually see — it hands a held request to
  the Locke desktop app and applies the verdict — instead of the chain behind
  it. That is the vocabulary `popup/copy.js` already uses with users.
- **Reason tokens are untouched.** `no-bridge` and `bridge-unreachable` are
  strings shipped code prints to the page console; renaming them in prose
  would make the prose wrong.
- **Not done here:** the internal names that remain in code identifiers. Those
  need a code change, which this one is not.

### Removed — three README badges asserting ratings this project has not earned

- **The SLSA Level 3 badge is gone**, along with the OpenSSF Scorecard and
  CII Best Practices badges. All three published a third-party rating that
  does not exist, and a supply-chain badge is the first thing a security
  reviewer clicks:
  - **SLSA L3.** `release.yml` holds the cosign `Sign artifacts` and
    `SLSA build provenance attestation` steps and is `workflow_dispatch`-only.
    Checked against the Actions API: **zero runs, ever**, and the repo has no
    git tag and no GitHub release. Nothing shipped is signed by us or carries
    an attestation, at L3 or any level.
  - **OpenSSF Scorecard.** 13 runs through 2026-06-18, **all failed**;
    `publish_results` needs a public repo. There is no published score.
  - **CII Best Practices.** The badge URL carried a literal `/0` project ID;
    the checklist has never been submitted.

  `docs/security/ASVS-MAPPING.md` had already recommended the SLSA badge come
  down on 2026-08-12 and nobody acted on it; that row now records that it was.
  The README states the gap in prose rather than leaving a silent blank where
  a badge was, so the same question does not get re-asked in six months.

### Fixed — the security docs said "never run" about seven workflows that did run

- **Checked every "dispatch-only, never run" claim against the GitHub Actions
  run history instead of against the workflow files.** The 2026-08-12 audit
  read the `on:` blocks and concluded nothing had ever executed. The history
  says otherwise: 98 runs, and `ci.yml`, `sbom.yml`, `semgrep.yml`,
  `gitleaks.yml`, `codeql.yml`, `scorecard.yml` and `dependency-review.yml`
  all ran on `push`/`pull_request`/`schedule` from 2026-05-10 until commit
  `6caa2a0` commented their triggers out on 2026-06-18. Trivy and Semgrep
  passed on all 15 CI runs; `sbom.yml` uploaded CycloneDX and SPDX artifacts
  on all 13 of its; CodeQL (17) and dependency-review (4) failed every time
  for want of GitHub Advanced Security on a private repo.

  So the honest posture is **"clean at a 2026-06-18 baseline, unscanned
  since"** — not "never scanned", which understates what is known, and not
  "clean", which overstates it. **`release.yml` is the one workflow that has
  genuinely never run**, and that is the one the supply-chain claims rested
  on. Corrected across `README.md`, `SECURITY.md`, `HONEST.md`,
  `CONTRIBUTING.md`-adjacent docs, `docs/security/{ASVS-MAPPING,
  CONTROL-CATALOG,CII-CHECKLIST,MANAGEMENT-REVIEW,RISK-REGISTER,
  RELEASE-POLICY}.md`, `docs/store/RELEASE-PIPELINE.md` and
  `docs/legal/DPIA-template.md`.

- **`HONEST.md` supply-chain rating cut from 9 to 5.** The 9 was scored on
  "sigstore, SLSA L3, SBOM, SHA-pin, version-pin", two of which have never
  executed. The 5 reflects what is real without CI: zero JS dependencies, a
  SHA-pinned Actions graph, and a genuinely deterministic build. Supply chain
  was also removed from the list of areas the doc names as its strongest.

- **`RISK-REGISTER.md` R-04 re-rated.** It credited "Sigstore keyless signing
  + SLSA L3 provenance" as live mitigations for a poisoned release. They have
  never run. Likelihood stays 1 because CI does not publish releases at all —
  a human runs the local pre-push gate — not because signing is in place.

### Fixed — on Windows an unpacked load had no supported fix at all

- **An unpacked load can now be authorised on Windows.** A Chromium load whose
  ID is derived from its absolute load path — every unpacked checkout — matched
  no ID the Locke desktop app had registered for the native messaging host. The
  browser refused the host ("access to the specified native messaging host is
  forbidden"), the extension sat in Setup, and the remedy the extension itself
  printed pointed at a step that had no answer for the state the user was in.
  Windows now authorises and remembers extension IDs the way macOS and Linux
  already did, protecting the stored list with a user-only ACL, so the fix the
  extension names is one that exists.

### Fixed — an authorised extension ID did not survive the next re-install

- **The extension IDs you authorise are now remembered.** Authorising an
  unpacked load wrote its ID nowhere durable, so the next re-install of the
  native messaging host — what the setup docs, the Inspector's "install native
  host" button and every repair path invoke — silently dropped it. The browser
  refused the host again ("access to the specified native messaging host is
  forbidden"), the extension fell back to Setup, and the remedy every surface
  names reproduced the drop. Authorised IDs now survive a re-install, and the
  list is capped rather than growing on its own: each entry is an origin
  allowed to start the native host, so it is a trust surface.

### Fixed — the catalog claimed search surfaces were masked; nothing typed on them is

- **Re-synced `shared/ai-surfaces.json` from the canonical catalog** and
  regenerated the manifest and the two host globals from it. Eleven
  "web_hosts" were presented as protected while the extension screens nothing
  a user types on them.

  The mechanism, stated once because it is a property of the transport rather
  than of any site: the shim hooks `fetch`, `XMLHttpRequest`,
  `navigator.sendBeacon` and `fetchLater`, and screens request **bodies**. A
  prompt that arrives on a URL instead — typed in the **address bar**, sent to
  the browser's default search engine, followed as a `?q=` deep link, or
  submitted by a `<form>` (a navigation, and `method="post"` is unhooked
  exactly like `method="get"`) — is disclosed before any page-side code runs.
  This manifest holds no `webRequest` / `webNavigation` /
  `declarativeNetRequest` permission, so such a request cannot be observed at
  all. A query typed into the address bar never touches the page, so even
  page-side form interception would miss it. That is true on **every** host in
  the catalog, the `body` ones included — no list can express it, and none is
  attempted.

  **Screening navigation-borne prompts is deferred to 1.x**, for a
  product-design reason rather than a plumbing one: for chat, masking
  preserves utility because the model still answers the masked question, but
  for search the PII often *is* the query, and searching for
  `<PERSON_1> <ADDRESS_1>` returns nothing useful. Mask-and-forward does not
  transfer; it needs a different interaction model (warn-and-confirm, an
  override verdict path, "sent anyway" event semantics), with its own design
  doc. `HONEST.md` now states the hole plainly and the catalog carries the
  deferral, so it is not rediscovered as a bug.

- **The injection list changed in both directions, and the removals matter
  more than the additions.** Dropped `phind.com` and `www.phind.com` (Phind
  shut down 2026-01-16), `chat.lechat.fr` (no DNS record), `leo.brave.com`
  (no DNS; Brave Leo is a browser-native sidebar no content script can reach),
  `brave.com` (marketing site, whose `*.brave.com` pattern bought injection
  across Brave's entire web estate for zero screening) and `grok.x.ai`
  (301s to marketing). A dead hostname in a shipped MAIN-world injection list
  is worse than dead weight — whoever registers that name next inherits a
  content script on their pages, from us.

  Added, and these **increase** screening: `copilot.microsoft.com` (absent
  entirely, while `www.bing.com/chat` redirects to it — we covered Bing's
  unscreenable half and missed the screenable one), `grok.com`,
  `duck.ai` and `assistant.kagi.com`. `duckduckgo.com` and `kagi.com` stay
  listed and stay declared unscreened: their own search boxes are navigations,
  but those hostnames also carry the chat traffic of the two entries above,
  and the shim scopes on the request **target**, so removing either would
  silently delete real screening on a different page. 27 hosts → 24.

- **Pinned the drift direction nothing was watching.** `manifest.test.js`
  checked that every catalog host is injected on; nothing checked the reverse,
  so a host deleted from the catalog but left in the manifest kept being
  injected on indefinitely — which is how a shut-down service stayed in the
  shipped list for seven months. Two tests now fail if the manifest or either
  generated host list names a host the catalog does not, i.e. if someone syncs
  the catalog and forgets `npm run generate`. Both were confirmed to fail when
  deliberately broken.

- **Removed a stale comment in `scripts/generate-surfaces.mjs`** describing an
  `<all_urls>` "keystroke guard" that does not exist and never did. The
  manifest declares exactly two content scripts, both scoped to the catalog
  match patterns. A comment claiming a capability we do not have, sitting next
  to the code that decides where we inject, reads as a coverage claim.

  Nothing about fail-closed behaviour changed, and no request that was
  screened before is unscreened now.


### Fixed — the popup claimed confirmed screening off a probe that stops one hop short

- **"Active — Locke confirmed screening is active" no longer comes from a
  reachability probe.** The probe established only that the Locke desktop app
  accepted a connection. The native host promoted that to
  `screening: "available"`, `shared/screening.js` ranked it above stored
  capture evidence, and the popup rendered it as a confirmed green.

  Accepting a connection is not screening. The desktop app accepts the probe
  the same way whether or not it is in a state to screen anything, so the
  popup could report confirmed screening while every real capture was
  fail-closing with `engine unavailable`. The same "connected means protected"
  defect the probe was built to fix, displaced one step inward — and worst in
  precisely the state the fail-closed posture exists for.

  The probe is now read in one direction only, which is the only direction it
  can support:

  - The native messaging host answers a reachable guard with `unknown`, never
    `available`; it can no longer emit a positive at all. Its 5s
    staleness bound went with it — the bound existed to stop a stale `true`
    reading as "reachable now", and no `true` at any age asserts anything now.
  - `shared/health-client.js`'s `screeningFromStatus` forwards only
    `unavailable`, and explicitly demotes a legacy `available` from an older
    host — the host is installed natively while the extension updates through
    a store, so that skew outlives the fix.
  - `shared/screening.js`'s `screeningFor` has no branch a positive can reach.
    AVAILABLE now has exactly one source: a real capture receipt.
  - The popup's reassuring line names its evidence — "Locke screened a recent
    request, so screening is confirmed active" — because it now always has
    some.

  Nothing about which requests are screened changed, and nothing fails open:
  every state here is a report. A live `unavailable` still travels instantly,
  which is what catches a guard that died between sends. The 60-second
  contradiction window that used to stop a probe overruling a failed capture
  is retired as redundant — the guarantee is structural now, with no expiry —
  and the constant stays on for its other job, bounding which recent capture
  event the popup may name. One deliberate consequence: **recovery is
  signalled by traffic**, not by the probe, so after an outage receipt the
  popup stays "Unavailable" until something is actually screened.

### Fixed — the app told users to install an extension that was installed

- **The presence beacon no longer rides the health-check backoff.** It was
  fired from exactly three places — `onInstalled`, `onStartup` and the
  health alarm — and that alarm backs off to `backoffMaxSeconds` (5 min)
  while the desktop app is unreachable. So the beacon's real cadence was
  set by whether the *guard* could be reached, and the moment the backoff
  is widest is precisely the moment Locke comes up: the browser has been
  open with the extension installed while Locke was down, the user starts
  Locke, opens Controls to flip a per-site toggle, and is told **"Locke
  Extension required — Install the Locke Extension"** for up to five
  minutes while the extension is installed and screening every send on the
  page. The desktop listener calls a heartbeat stale at 45 s and starts
  each app run having never heard from any browser, so four and a half of
  those five minutes read as absent. It is a first-thirty-seconds-of-a-demo
  failure that points the user at a fix which is not the problem.

  The two signals answer different questions and now keep different
  cadences. "Am I installed?" is a fact this extension always knows, costs
  one loopback POST that is refused instantly when nothing is listening,
  and is never in doubt — it gets its own alarm (`sonomos-presence`) at a
  fixed 30 s that never backs off. "Can I reach the guard?" is a
  native-messaging round trip that may launch a host process and reach the
  desktop app behind it — it keeps the backoff it was given, unchanged,
  because an app that is down should not be hammered with that. The beacon
  also fires when the popup asks for a check, which is the cheapest
  possible moment to be seen by an app that started since the last tick.

  Presence still means **installed, and nothing more**. It is not evidence
  that anything was screened: it carries the same two fields it always did
  (`{ browser, version }`), it is deliberately absent from the capture path
  so real traffic can never quietly promote "installed" to "screening", and
  an extension whose guard is down still reports itself present — answering
  a screening outage with an install instruction is the wrong fix aimed at
  the wrong user. Nothing about which requests are screened, or about
  fail-closed behaviour, changed.

  Re-arming is idempotent by asking first (`alarms.get`), because
  `alarms.create` replaces by name and restarts the countdown — an
  unconditional re-create on a worker that wakes constantly would starve
  the tick it exists to protect. The worker re-arms on every evaluation, so
  any wake at all restores a presence alarm lost to an extension update.
  The beacon cadence and the desktop listener's staleness window are a
  contract between two processes that nothing else checked, and getting it
  wrong does not fail loudly — it just quietly reports absence.

### Fixed — the frames we widened injection into could not answer

- **The shim↔content-script channel is no longer dead in an opaque-origin
  frame.** All three posts of the `SONOMOS_*` protocol named
  `location.origin` as their `postMessage` target. That is the origin of
  the frame's *URL*, not of its *document*, and the two differ in exactly
  the frames `match_about_blank` / `match_origin_as_fallback` opt us into.
  In an `about:blank`, `about:srcdoc` or `data:` frame it reads the string
  `"null"` — truthy, so the `|| '*'` fallback never fired, and not a
  parseable URL, so `postMessage` threw: every bodied request in the frame
  was refused as `verdict-channel-failed`, whose copy asks for a page
  reload that could not help, because the origin is opaque by construction.
  In a *sandboxed* frame at a catalog URL it reads the real origin, which
  the frame's opaque document origin never matches, so the message was
  silently dropped and the request hung the full 45 s before being refused
  as `verdict-timeout` — advice to check a desktop app that was never
  asked. Both ends now post to the window without naming an origin, which
  is the only spelling that works in every frame and gives nothing away:
  the message never leaves this window, both listeners already reject any
  `event.source` that is not it, and `targetOrigin` filters by the
  receiving document's origin rather than by listener, so the page could
  read these posts whatever we passed. Fail-closed is untouched — every
  path here refused rather than sent — and nothing changed about which
  requests are screened. `tests/constants.test.js` pins the two copies of
  the rule together, and both test harnesses now enforce the browser's real
  `targetOrigin` semantics (throw on unparseable, silent drop on mismatch)
  instead of ignoring the argument.

- **`HONEST.md` overstated what a `data:` frame gets.** It claimed both the
  AI-host scope and the initiator-scoped upload path work in every frame the
  widening reached. A `data:` document does not inherit its creator's base
  URL (`document.baseURI` is the `data:` URL itself), so `PAGE_HOST` is
  empty there, the frame is not an AI surface, and the upload scope — which
  is defined on the initiator — cannot fire. The host scope still does. The
  claim is corrected and pinned by a test.

### Fixed — a refusal the user could not tell from the site breaking

- **Every XHR-path block now names Sonomos.** `blockXhr` aborted the request
  and dispatched a bare `ProgressEvent('error')` — byte-for-byte what a
  dropped connection looks like — so a guard outage, a policy block and a
  too-large attachment all reached the user as the SITE's own network-error
  copy, and our refusals were filed as ChatGPT bugs. A `fetch` block never had
  this problem: it rejects with a `TypeError` carrying the sentence. XHR has no
  such channel, so the reason now rides on the object — `sonomosBlocked`,
  `sonomosBlockReason`, `sonomosBlockKind`, `sonomosBlockMessage`, set before
  the event fires — and the human sentence is emitted on the page's console for
  EVERY transport (fetch, XHR, `sendBeacon`, `fetchLater`) from one place, at
  `warn`, unconditionally. Deliberately NOT done: an in-page banner (this
  extension writes nothing into the document, and a page can remove or forge
  what it does write) and a synthesized `status`/`responseText` (which would
  attribute our refusal to the site's own server). The residual — a site that
  swallows its own error still shows its own copy — is stated in `HONEST.md`.

- **Four relay-failure codes stopped telling users to start an app that was
  running.** `no-bridge`, `bridge-empty`, `bridge-unknown-response`,
  `capture-error` and `bad-request` all inherited the fallback sentence "the
  Locke desktop app could not be reached. Start it, then try again." Each now
  has copy that is true of it — `no-bridge` points at re-registering the
  native messaging host rather than at starting the app (the browser starts
  the host itself, from a manifest a running app does not write, so "start the
  app" cannot fix any shape of it),
  `capture-error` names the page reload (it is OUR service worker that threw,
  not the app). `bridge-error` keeps the original sentence, which is true
  there.

- **The capture path and the health check stopped disagreeing about one
  error.** `captureViaHost` carried a second copy of the health check's
  native-messaging pattern list, and the copies had drifted in both directions
  — the capture path missed Chrome's actual "Native host has exited." while
  the health check missed the bare "Native host exited". So one event produced
  two codes and two sentences: the page said "the desktop app could not be
  reached, start it" while the popup correctly said the connector had not
  started. The worker now calls `classifyLastError` (screening evidence is
  UNCONFIRMED under either code, so nothing about enforcement moves).

- **The popup answers `NO_BRIDGE` with the install step, not "open the app".**
  A new `setup` view: with no native-messaging manifest there is no channel, so
  whether Locke is running is something the extension cannot see — and
  "Offline… Open it to resume" asserted it anyway, in the configuration where
  the app is usually already open. Chrome's `allowed_origins` rejection now
  classifies as `NO_BRIDGE` too.

- **The toolbar badge no longer lags an outage by a heartbeat, and marks a
  fail-open send.** `applyScreening` never touched the badge, so a guard that
  died between beats left the toolbar clean for up to 30 s while the page was
  already being refused; the badge is now re-derived from the evidence each
  capture produces. And `UNCONFIRMED` no longer keeps a blank badge for
  `sent-unscreened`: a request that shipped unexamined bytes was the one state
  the toolbar said nothing about, while an outage — where nothing leaked —
  wore the amber `!`. It is the same `!`, it clears on the next clean receipt,
  and the popup carries the sentence that tells the two apart — the badge
  split an earlier change had left open.

- **A beacon to a surface the user switched off is no longer refused.** The
  `sendBeacon` and `fetchLater` hooks tested the catalog (`isAiHost`) instead
  of the catalog minus the user's own disable set (`isScreenedHost`), so a
  disabled host still had every beacon blocked — enforcement the user had
  explicitly turned off.

- **`receipt-too-large` names both real numbers.** The shim's 8 MiB capture cap
  is ten times the native-messaging reply cap a redacted request must come back
  through, so "send a smaller attachment" was unactionable advice. The message
  now states the request's actual size and the reply ceiling
  (`REDACT_REPLY_BODY_LIMIT`). Deliberately NOT done: refusing large bodies
  before the round trip — that cap only binds when the guard rewrites the
  request, so pre-refusing would block the clean 2 MB attachment that succeeds
  today.

- **The native host's stderr has somewhere to go.** It is now written to
  the native messaging host's log under `~/.sonomos/logs/` (appended, rotated at 1 MiB) — the path
  the desktop app's diagnostics card already tells support to ask for. stdout
  is untouched: it is the native-messaging channel.

### Fixed — the popup called a fail-open send "Screening: Active"

- **An `allow` or `redact` marked `unchecked` no longer reads as protected.**
  `shared/screening.js::evidenceFromReceipt` decided on `decision` alone and
  never read `receipt.unchecked` — the field the native host emits on every
  receipt precisely so the browser can tell the two identical-looking outcomes
  apart (`unchecked = false` + `unscreened[]` ⇒
  the bytes were withheld; `unchecked = true` ⇒ the unexamined bytes DID
  leave). So the single kind of send where unexamined content had just reached
  the AI provider rendered a confident green "Screening: Active". Every other
  surface already had this right — the shim warns `allow-unchecked` in the
  page console, `tallyFromReceipt` counts it in the session note — which made
  the popup the one surface contradicting the rest about the same request.

  The receipt now yields **UNCONFIRMED**, not UNAVAILABLE. The guard is
  demonstrably alive (it answered) and it honoured a window the user opened
  themselves, so "screening isn't answering" would blame the infrastructure
  for a user's choice, write a `screening-unavailable` audit entry on a
  healthy machine, and claim requests were "being held back" when the opposite
  had just happened. UNCONFIRMED is the state this repo already keeps for "a
  real capture happened and it does not entitle us to claim a screen", and it
  brings the two behaviours this case needs: a live reachability probe can no
  longer overwrite it inside the contradiction window (a hello with the guard
  does not un-send what already left), and one clean receipt restores "Active"
  immediately, so nothing is stuck penalised for a window since closed.

  The pairing rule now lives in one predicate, `shippedUnscreened`, read by
  both `evidenceFromReceipt` and `tallyFromReceipt` — the count the popup
  shows and the state it renders can no longer disagree about one receipt. An
  ABSENT `unchecked` key still reads `false`, matching the host's
  `#[serde(default)]`: absent means "a bridge too old to have the field", and
  reading it as `true` would report every request on such a bridge as a leak.
  A withheld `redact` (`unchecked: false` + `unscreened[]`) keeps reading
  Active, because holding bytes back IS screening working.

- **The popup says it was sent, not held back.** `sent-unscreened` rides along
  as the evidence code, and `popup/copy.js` gives it its own detail line. The
  generic unconfirmed-after-a-failure sentence ends "so nothing was sent
  unscreened" — the precise inverse of this case — and inheriting it would
  have swapped one false sentence for its mirror image.

### Merged — main's store-acceptance pass, over the top of this branch's relay work

`main`'s store pass (the entry below) and this branch's honesty pass both
rewrote the same eight lines of `content/content-script.js`, for different
reasons. `main` was fixing Firefox: `chrome.runtime.sendMessage(msg)` returns
`undefined` there rather than a promise, so the relay answered `null` and the
shim's fail-closed path blocked every in-scope request. This branch was making
that same relay *say* which hop failed (`relay-rejected`, `relay-no-promise`,
`relay-threw`) and carrying the shim's settings across the world boundary.

Both survive. `main`'s `askWorker()` dialect branch is the mechanism, and the
reason-coded warnings hang off its two failure paths. `relay-no-promise` keeps
its own reason code and its comment: `askWorker()` always hands back a promise
on the Chromium path, so that branch is now reachable only when the Gecko
namespace answers with something that is not thenable — which is precisely the
trap `main` documented. The settings read moved onto the same `api` namespace
pick, because a promise-style `chrome.storage.local.get()` on Firefox yields
`undefined` for exactly the reason `sendMessage` did: left alone, every Firefox
profile would have silently fallen back to `SHIM_DEFAULTS`, admin policy
included. The two `tests/content-script.test.js` files that arrived from both
sides are one file now, running every case against both dialects — 20 tests,
with Firefox's Chrome-compat namespace present and useless in the fixture so
the settings cases fail if either read wanders back to `chrome.*`.

This branch's own entries follow main's.

Store-acceptance pass over the 2.0.0 packaging: two submission blockers, one
Firefox functional bug, and a mechanical gate so none of them can come back.

### Fixed
- **Store uploads were rejected on Windows.** `scripts/package.mjs` shelled out
  to PowerShell `Compress-Archive`, which writes entry names with BACKSLASH
  separators — a violation of §4.4.17.1 of the ZIP spec. Chrome Web Store,
  Edge, and AMO either reject such an archive ("manifest file not found") or
  flatten its directories. Replaced with `scripts/zip.mjs`, a dependency-free
  deterministic ZIP writer: forward-slash names, fixed timestamps and entry
  order, so the same tree produces byte-identical artifacts on any OS (which
  also makes the AMO source review reproducible).
- **Firefox blocked every in-scope AI request.** `content/content-script.js`
  called `chrome.runtime.sendMessage(msg)` and expected a promise back.
  Firefox's Chrome-compat namespace is callback-only and returns `undefined`,
  so the relay answered `null`, which the shim correctly reads as fail-closed —
  the extension was unusable on Firefox. The relay now prefers `browser` and
  handles both dialects (`tests/content-script.test.js` pins both).

### Added
- **`data_collection_permissions: { required: ["none"] }`** under
  `browser_specific_settings.gecko`. AMO has required a data-collection
  declaration from every new add-on since 2025-11-03 and shows it in the
  install prompt; `none` is the accurate answer for a loopback-only extension.
  Reasoning in `docs/security/PERMISSIONS.md`.
- **`npm run validate`** (`scripts/store-build.mjs`, also gating
  `npm run package`) — checks the staged tree against the strictest rule of
  the three stores: field limits, version format and manifest/package.json
  agreement, icon files whose pixels match their declared size, every manifest
  reference actually shipping, auto-reject keys (`update_url`, `key`),
  remote-code smells (`eval`, `new Function`, remote `<script src>`), CSP
  hygiene, per-family key stripping, and the AMO gecko/data-collection rules.
  `npm run package` refuses to write a zip that fails it.
- `tests/store-build.test.js` and `tests/content-script.test.js` — 31 cases
  covering the staging transforms, each validation rule, zip round-trip and
  determinism, and both messaging dialects.
- **Automated store publishing.** `scripts/publish/{chrome,edge,firefox}.mjs`
  submit the built artifacts to the Chrome Web Store (API v2 — v1 stops
  working 2026-10-15), Edge Add-ons (API v1.1; the Azure AD auth it replaced
  was retired 2025-01-10) and AMO (API v5, JWT signed per request because a
  token may not outlive 300 seconds and validation polling routinely does).
  Each returns a per-store result rather than throwing, so one store being
  down cannot stop a release to the other two, and each distinguishes
  *skipped* from *failed*: an item already in review cannot accept an upload,
  and republishing during Edge certification restarts its seven-business-day
  clock. `scripts/publish.mjs` drives all three and writes
  `dist/publish-report.json`.
- **`npm run preflight`** — everything that must hold before a byte is
  uploaded: the release version agreeing across all five files that carry it,
  the store validation above, the native-messaging host name pinned in
  `shared/constants.js` and in the host's manifest templates, store credentials
  present, and listing assets accounted for.
- **`npm run bump`** — one command for a version bump, which otherwise means
  four hand edits (`manifest.json`, `package.json`, both sites in
  `package-lock.json`) plus a dated `CHANGELOG.md` heading. A store rejects
  a re-upload of an existing version, so a half-applied bump is a failed
  release.
- **A pre-push gate and the workflows to replace it.**
  `scripts/hooks/pre-push` (installed by `npm run install-hooks`, also npm's
  `prepare`) validates every push and, on a `v*` tag, publishes to all three
  stores. `.github/workflows/` carries CI, release, CodeQL, Semgrep,
  Gitleaks, dependency-review, SBOM and Scorecard — every one
  `workflow_dispatch`-only with its real triggers commented out, because
  Actions minutes on a private repo are billable. `release.yml` calls the
  same `scripts/publish.mjs` the hook does, so opening the repo changes
  triggers rather than logic.
- `docs/store/RELEASE-PIPELINE.md` and `docs/store/CREDENTIALS.md`.

### Changed
- **Privacy policy URL is now `https://sonomos.ai/locke/privacy`** — the
  extension-specific policy. The company-wide policy at `sonomos.ai/privacy`
  does not cover the extension, so linking it from the popup misstated what
  users were consenting to. Updated in `popup/popup.html`,
  `docs/store/LISTING.md`, `docs/security/CONTROL-CATALOG.md`,
  `docs/enterprise/DEPLOYMENT.md`, and the DPA's privacy pointer; the two
  corporate-operations references (DPA sub-processor list,
  `docs/legal/RETENTION.md`) still point at the company policy, which is
  correct for those. `npm run validate` now fails the build if a shipped page
  links the company policy or links no policy at all.
- Store zips now carry PNG icons only (the `icons/*.svg` design masters were
  shipping unreferenced) and drop `shared/ai-surfaces.json`, a build input with
  no runtime consumer that put unrelated API-host entries in front of a
  reviewer.
- The firefox zip additionally drops the Chrome-only `storage.managed_schema`
  pointer and `managed-schema.json`; Firefox delivers managed storage through a
  native manifest, so both only earned an addons-linter warning.
- Corrected README's "no host permissions" claim — 2.0.0 added the loopback
  `http://127.0.0.1/*` entry for the presence beacon.
- **The security documentation asserted a CI pipeline that did not exist.**
  `docs/security/MANAGEMENT-REVIEW.md` recorded seven workflows as green and
  `ASVS-MAPPING.md` marked five controls Met citing workflow jobs, at a time
  when `.github/` was not in the repository at all. Each is corrected to
  state what actually runs today: a local pre-push hook plus workflows that
  are committed but have never executed. Nothing shipped so far is signed or
  attested.
- `scripts/zip.mjs` honours `SOURCE_DATE_EPOCH` when it is set, so an
  auditor can check out a tag, rebuild, and compare against the published
  bytes — the reproducibility `docs/security/RELEASE-POLICY.md` promises.
  Unset, it keeps the fixed timestamp, so a local build is still
  deterministic without anyone exporting anything.
- `scripts/store-build.mjs::validate` also enforces the two invariants the
  compliance documents cite by name but no store reviewer checks:
  loopback-only `host_permissions`, and no wildcard content-script host in
  any of its spellings. They are checked against the staged trees, so the
  claim holds for the artifact that ships rather than for the source tree.
  Staging no longer follows symlinks, which could otherwise embed a file
  from outside the repo into a store zip under an innocuous name.

### Fixed — a failure-UX audit: three of five confirmed findings closed, two documented as blocked

A twelve-lens audit produced 73 findings across the stack; five landed in this
repo. Two were already closed by prior work on this branch (the
policy/infrastructure block split, and the two-row Status/Screening split that
keeps "connected" from ever rendering as "protected") — re-verified rather
than re-fixed. Three were real and are fixed here:

- **A reachable desktop app was told apart from a reachable one that answered
  "I can't reach my own screening service."** `content/shim.js`'s `decide()`
  collapsed every non-timeout relay failure — a native-messaging host that
  never launched (`no-bridge`) *and* one that launched, answered the browser,
  and only then failed to reach its screening service (`bridge-unreachable`) —
  into the same `native-call-failed` reason and the same sentence: *"the Locke
  desktop app could not be reached. Start it, then try again."* That is
  correct for the first case and wrong for the second, and it is the literal
  mechanism behind the audit's own complaint: *"Sonomos blocks my 1 MB
  attachment saying 'the Locke desktop app could not be reached' — but Locke
  IS running and the popup says Online / Active at the same time."*
  `bridge-unreachable`
  now gets its own reason and its own sentence — *"the Locke desktop app
  answered, but it could not reach its screening service... try again
  shortly; if it keeps happening, restart Locke"* — that stops giving advice
  ("start it") which is wrong when the app just answered, and stops
  contradicting a Status row fed by that same reachable native host.
  Mutation-tested: `tests/shim.test.js`.
- **"AI sites" claimed a category a plain search page visibly does not belong
  to.** The popup's four "held back" sentences all said requests were held
  back for "AI sites" — but `shared/ai-surfaces.json`'s `search` provider
  deliberately covers search engines with AI-generated answers too
  (`www.google.com` among them, "Search queries routinely contain PII; the
  extension treats them like chat surfaces"). "AI site" asserts a property of
  the page a user can correctly dispute (*"Locke is blocking requests on
  google.com — since when is Google an AI site?"*); naming it as the coverage
  list that actually governs interception — "the AI apps and search engines
  Locke screens" — says what decides scope instead of asserting something
  about the site. Mutation-tested: `tests/screening.test.js`.
- **A redacted send and a clean send looked identical everywhere, including
  the popup** — *"There is no way to tell whether Locke actually redacted
  anything."* The evidence already reached the popup on every receipt
  (`redactedCount`, the guard's own count of PII spans it removed) —
  it was read for connection/screening evidence and fail-open tallies and
  then discarded. `shared/screening.js`'s `tallyFromReceipt` now also tracks
  it; `background/service-worker.js` accumulates it in session storage the
  same way it already does for the fail-open counts; `popup/copy.js`'s note
  now leads with *"N item(s) of personal information were redacted from what
  you sent this session"* when it is nonzero. No new plumbing crossed a repo
  boundary — every input was already on the wire. Mutation-tested:
  `tests/screening.test.js`.

Two more are written down rather than built, because closing them needs a
change this repo cannot make on its own or is a materially larger feature than
a copy fix: the desktop app's own "couldn't screen" refusals (a request too
large or too complex to screen, or unparseable) currently degrade to the
*policy* wording rather than an outage wording, by a **deliberate, tested**
design; and the popup has no way to point to a specific blocked send, only
aggregate session state.

### Added — screening can now say "Active" on live evidence, not just a past send

The Locke desktop app shipped the reachability probe this repo's own docs
asked for: a probe request that rides the existing host connection — not a
capture, never queued for screening, never counted — answered with a live
reachability result. An older build on either side still decodes the frame it
understands.

The native messaging host gains the call, and its `status` reply gains a
real `"available"` value for its `screening` field, earned only when the probe
just confirmed the guard is up — bounded by a new, explicit staleness check
(5 s) on top of the answer's own "always live, never cached" guarantee, so a
reply that somehow sat queued cannot be read as "reachable now". A reachable
desktop app reporting the guard down now earns its own distinct
`"unavailable"` too — previously indistinguishable from "reachable,
unconfirmed". `shared/screening.js` takes the live answer as a third kind of
evidence, ranked above stored capture evidence when it is definite: a live
`unavailable` overrides a recent `available` receipt (the guard just went
down), and a live `available` overrides a recent `unavailable` receipt (the
guard just recovered) — closing the "a guard that dies between requests goes
unnoticed until the next send is blocked" gap named when this split first
shipped.

The popup's "Active" sentence no longer claims a specific request was
screened (`popup/copy.js`) — it can now be earned by the live probe alone,
before any request exists to point to, so the old wording would have been a
lie on that path. Every branch this whole split exists to protect is
unchanged: a bridge too old to understand the probe, a truncated reply, or a
stale timestamp all still read `"unknown"`, and `"unknown"` still asserts
nothing on its own — the host keeps its own test pinning exactly that, the
direct descendant of the test this repo pinned specifically so this upgrade
could not happen by accident.

### Fixed — four holes at the edge of the capture boundary

Everything in `content/shim.js` only runs where `content_scripts` puts it, so
the last two rounds of care inside the shim were bounded by a manifest nobody
had audited. Four findings, each with the direction it now fails in:

**A frame with no url of its own got a pristine `fetch`.** `all_frames` injects
into every frame whose *own* url matches — not every frame of a matching tab.
So an `about:blank`, `srcdoc` or `blob:` iframe got no hooks, and three lines of
page script reached an unhooked `fetch` in the page's own origin. `HONEST.md`
asserted the opposite, which was the worse half. The manifest now declares
`match_origin_as_fallback` (Chrome 99+, Firefox 128+ — both under the minimums
we already require) and `match_about_blank`, and the shim resolves its own
identity and its request base against the base such a frame inherited from its
creator, so both scopes work there instead of degrading to a
`scope-unresolvable` block. No host permission, no catalog entry. Fails toward
holding a request in a frame our own covered page created.

**The catalog said a subdomain is the same host; `matches` did not.** The
canonical catalog treats an entry and every subdomain of it as one host, and
`isAiHost` has always enforced that — but `matches` listed exact spellings
only, so on `www.perplexity.ai` the shim was never injected and enforced
nothing. Not partial coverage: none. The generator now emits that rule in
match-pattern syntax and `tests/manifest.test.js` checks every catalog
spelling against the real catalog file. `isAiHost` also strips trailing dots
now, closing the absolute-FQDN evasion. This widens *where we inject* and
nothing else — the scope test already applied the subdomain rule — and the
negative direction is pinned too.

**`fetchLater()` was the `sendBeacon` hole one API later.** A deferred fetch
answers synchronously and the browser sends on its own schedule, so no verdict
can be applied. In-scope with a body, it is now refused with a `TypeError` —
the failure signal that API's callers already handle — rather than leaving
unscreened. Unlike a beacon it can be a `PUT` and carry object-write headers,
so the initiator-scoped upload path applies to it as well. The rest of the
outbound sweep is now stated in `HONEST.md`: WebTransport is the WebSocket
class; **Background Fetch is deliberately not hooked** and fails toward "we did
not look", on the record.

**The two files at the ends of the relay had no tests.** `content-script.js`
and `background/service-worker.js` now have them, aimed at the branches whose
failure direction is *send* or *trust*: `isTrustedSender` rejecting other
extensions, an empty native answer never reading as a verdict, a missing host
told apart from a broken one, every relay failure ending in a null verdict the
shim reads as block, only the two shim settings crossing into the page world,
and no diagnostic on either side carrying the payload.

### Fixed — the attachment that never went to the AI host went unscreened

Scope was the request's **destination**, so the densest PII on the page walked
out of the only gap left in the browser path. An AI web app that attaches a
file often does not post the bytes to its own origin: it mints a pre-signed URL
and `PUT`s the file straight to object storage on an unrelated host. That host
is not in the surface catalog, so the shim never saw the request as AI traffic,
and a CV or a customer list left the machine while the popup said screening was
Active.

The obvious fix was the dangerous one. The surface catalog is shared and
nothing user-supplied may ever add to it, so putting `s3.amazonaws.com` there
to catch one AI web app reaches well beyond this extension — every bucket
every application on this machine talks to. The catalog is untouched, and the
earlier request to add it is withdrawn with the reasoning recorded so it is
not reopened.

Scope is now the **initiator** as well as the destination, which is a thing
only the extension can do. The shim runs inside the page, so a request's
initiator is not inferred from a packet — it is the document we were injected
into, and `content_scripts.matches` is generated from the same catalog. A
cross-origin object write from a catalog surface is therefore held and screened
with the blast radius bounded by the pages we already covered, and **no host
permission was added** (a MAIN-world hook on the page's own `fetch` needs
none). A `PUT` from any other page is untouched; `PAGE_IS_AI_SURFACE` makes
that structural in the code rather than a property of the manifest.

Recognition is conjunctive and deliberately narrow, because the failure to
avoid on this side is holding traffic we had no business holding: `https`, plus
a body, plus either the method `PUT` — a cross-origin PUT from a web page is
very nearly only ever a write to storage, while analytics, error reporting,
auth and payments are all POSTs — or a `POST` whose own headers declare an
object write (`x-goog-upload-*`, which is how Gemini's attachment path works,
`x-ms-blob-*`, the S3 object-write headers, `x-bz-file-name`). Header *names*
only. `x-amz-date` and `authorization` are deliberately absent: SigV4 signs
every AWS call including analytics ones, so they say "signed", not "object
write". Sentry, Stripe, Segment and a Kinesis `PutRecords` are pinned by test
as traffic that must pass through untouched.

Two refusals exist only on this path, and both are strictly more closed than
the branch they replace:

- **`upload-withheld`.** Withholding swaps an unexaminable attachment for an
  inert 1×1 placeholder so the rest of a chat prompt still ships — the right
  trade in a multipart POST. Here the attachment *is* the whole body, so
  withholding would `PUT` a 69-byte image into the bucket, the site would
  record a successful upload of the user's file, and the model would be shown a
  blank square with nobody told. Nothing left the machine either way; this way
  we can say so.
- **`upload-integrity-locked`.** If the request commits to its exact bytes
  (`Content-MD5`, a real `x-amz-content-sha256`, `x-goog-hash`), a redacted
  body cannot be re-signed, and shipping it earns the storage provider's own
  error, which reads to a user as "the site is broken". `UNSIGNED-PAYLOAD`
  commits to nothing and is not treated as a commitment. A clean `allow` always
  ships the original bytes, checksum intact.

A pre-signed URL's query string **is** a credential, so on this path the
synthesized raw request carries the path only — the signature never crosses
into the desktop app, and the query is stripped before a path is examined
anyway. The object key is very often the user's filename, so it is kept off
the console too: an upload diagnostic names
the host and `scope=upload` and nothing else. Enforcement is unaffected — a
release or a re-issue always goes out on the page's own original URL.

Costs, stated rather than buried, and all now in [`HONEST.md`](HONEST.md): a
POST-shaped upload declaring nothing we recognise is still unscreened; each
chunk of a chunked upload is screened independently, so a value straddling a
boundary is missed; and a file over the shim's 8 MiB cap is now **blocked**
where it previously always succeeded. `Capture scoping` in the coverage table
goes 7 → 8.

### Fixed — the popup could say "protected" while nothing was screening

The native host's reachability probe proves the Locke desktop app is running;
it proves nothing about whether it can screen. The popup read that one signal
as "Locke is protecting your AI chats in the background" — a false assurance
the user acts on, in exactly the state where the fail-closed posture is doing
the most work and they can see it the least.

Connection and screening are now two separate rows, with separate evidence:

- The host's `status` reply carries a `screening` field that has **no
  `available` value at all**. A reachable desktop app yields `unknown`; an
  unreachable one yields `unavailable` — no path to the app is no path to
  screening, and that is the one negative the extension can assert on its own.
- The only thing that earns "Active" is first-hand evidence from real traffic.
  Every capture receipt is testimony from the guard itself: a verdict that
  could only follow a real screen (`allow`, `redact`, or a `block` for a policy
  reason) proves it answered; a `block` carrying an infrastructure reason
  proves it did not. Evidence is timestamped and expires after 10 minutes,
  because a verdict from an hour ago is not a claim about now.
- With the app up and nothing observed yet, the popup says **"Not yet
  confirmed"** and "Screening is confirmed the first time you send to an AI
  site" — the honest sentence rather than the comfortable one.

A real screening-reachability probe is the proper fix and needs a change on
the desktop side. The host's refusal to say "available" until then is pinned
by test.

### Added — the native host owns a deadline, and expiry is a block

The native messaging host waited on the desktop app forever, so the browser's
own patience ran out first: an MV3 service worker is terminated after 30 s
idle, and when it dies mid-flight the user is told "the Locke extension
restarted while this request was waiting" — true about the symptom, useless
about the
cause. The posture was already closed; what was missing was the explanation.

The host now gives up at **25 s** (`CAPTURE_DEADLINE`) and answers
`screening-timeout`, which the shim maps to a block with an outage message and
retry advice — never to "start the desktop app", since the app is what just
answered. 25 s sits below the browser's 30 s window (leaving the reply frame
5 s to land), well above the slowest real screen, and under the desktop app's
own read timeout, so the host is always the layer that speaks first. The probe
gets a 3 s deadline on the same principle — under the extension's 4 s
`bridgeTimeoutMs`. The shim's 45 s ceiling is unchanged and is now the last
resort behind both.

### Added — an outage is no longer reported as a refusal of your content

Because everything here fails closed, "the guard was down" and "your content
was refused" both arrive as `decision: block`; only the guard's `reason`
separates them. The shim showed both with the policy wording, so a user whose
guard had died was told "screening stopped this request" and went looking for
PII they never sent.

The shim now classifies the reason before showing it, against a closed set of
fragments matching the text the desktop app emits (`guard unreachable —
blocked (fail-closed)` among them). An infrastructure reason blocks as
`screening-unavailable` (class `unavailable`, retry advice); anything
unmatched keeps the policy wording and still blocks — degradation is
one-way, so drift costs a worse message, never an unscreened send. The set
lives in `shared/constants.js`, is inlined in `content/shim.js` (a MAIN-world
classic script cannot import a module), and a test fails if the two drift.

### Added — fail-open sends are counted where a human can see them

`unchecked` / `unscreened` reached the console and stopped there. A sanctioned
bypass nobody can see is indistinguishable from a clean screen, which is the
whole reason the flag exists. The service worker now tallies them and the popup
reports "N requests went out this session without a full screen, under your
fail-open setting" — factual rather than alarmed, because it is a state the
user opted into. Withheld attachments are counted and worded separately
("stayed on this machine", never "went out"), since they are the opposite
outcome and the pairing is the only thing that separates them. Screening
outages and recoveries also enter the audit ring-buffer, with a fragment from
our own closed set — never a string echoed back from upstream.

### Fixed — the remaining ways a send could go out unscreened

An audit of the whole interception path, against a July gap-register claim that
the extension "fails open on file uploads and on large scans". That claim was
**true when written and is no longer true**: the fail-open enforce path was
closed on 2026-07-03 (#22), exact-byte body capture landed on 2026-08-09 (#28),
and the 45 s ceiling was restored on 2026-08-10. Uploads, oversized bodies and
timeouts all block today, and there are tests pinning each. What the audit did
find:

- **`navigator.sendBeacon` was an unscreened hole.** A beacon cannot be held —
  it answers synchronously and the browser sends on its own schedule — so an
  in-scope beacon carrying data is now **refused** (`sendBeacon` returns
  `false`, reason `uncapturable-beacon`). Same reasoning as a synchronous XHR:
  in scope, unholdable, therefore unscreenable. Bodiless and out-of-scope
  beacons are delegated untouched.
- **A bodied request whose target would not resolve was passed through.** The
  shim runs on AI surfaces and nowhere else, so that is a "couldn't check"
  state on a surface we are responsible for. Now blocked in `fetch`, `XHR` and
  `sendBeacon` alike, reason `scope-unresolvable`. Bodiless ones still pass
  through — the hard rule about out-of-scope traffic is unchanged.
- **A withheld attachment was indistinguishable from a fail-open send.** The
  guard marks a verdict `unchecked` when the user's time-boxed fail-open window
  let something ship unexamined, and leaves it `false` when it *withheld* an
  attachment instead (bytes replaced with an inert placeholder, nothing
  unexamined leaving the machine). The native messaging host relayed
  `unscreened` but **dropped `unchecked`**, so the extension could not tell the
  two apart. It is now mirrored, emitted to the browser always (including when
  false), and surfaced as `allow-unchecked` / `redact-unchecked` versus
  `redact-withheld` — all at `console.warn`, unconditionally. Because a
  withhold always rebuilds the request, unscreened items on an `allow` are read
  as *shipped* whatever the flag says, which keeps the reading honest against a
  bridge too old to send it.
- **A blocked XHR left the page waiting forever.** `abort()` fires no events at
  all when the send was never forwarded, so the site spun with the explanation
  only on a console nobody had open. The shim now dispatches `error` +
  `loadend` itself.

### Changed — a blocked send says which KIND of block it is

"We refused your content" and "our screener is down" are different sentences,
and telling a user the first when the second is true sends them hunting for PII
they never sent. Every block is now classed `policy` / `unavailable` /
`too-large` / `unsupported` — the same distinction HTTP makes with
403 / 503 / 413 — and both the class and the reason ride on the **thrown
error** as well as the console line, so a site that surfaces the message shows
something actionable. All four classes are fail-closed; the class describes the
cause, never whether the content left. The oversize message names the real byte
counts and says in words that it is a size limit, not a sensitive-data block.

### Documented — two coverage gaps that are not fail-open branches

Both now in [`HONEST.md`](HONEST.md), with the fixes recorded as pending
because they cannot be made here:

- **Scope is the request's host**, so an AI web app that `PUT`s attachment
  bytes to pre-signed object storage on an unrelated host uploads them
  unscreened. Same-origin `multipart/form-data` uploads are captured, screened
  and withheld-where-unexaminable exactly as intended. Closing this means
  adding the upload hosts to the canonical catalog; the copy here is vendored.
- **Only bodied requests are screened**, so a prompt carried entirely in a
  query string is not. The search surfaces in the catalog are described as
  treated "like chat surfaces" and today are not — a search is a bodyless GET,
  usually a top-level navigation the shim does not hook. `Capture scoping` in
  the coverage table drops 9 → 7 to say so.

### Fixed — the capture path now explains itself
- **Every fail-closed branch reports its own reason.** `content/shim.js` had no
  console output at all and `background/service-worker.js` had one line, so a
  blocked send was indistinguishable from a working one: the user saw only the
  AI site's generic "Something went wrong", and there was no way to tell "we
  caught PII" from "the desktop app never answered". Each branch now emits a
  stable, greppable `[sonomos] reason=<branch> … action=block` line —
  `console.warn` for anything that blocks or would ship unscreened,
  `console.debug` for the healthy path. Reasons: `not-in-scope`, `no-body`,
  `uncapturable-stream`, `uncapturable-document`, `uncapturable-oversize`,
  `uncapturable-unreadable`,
  `uncapturable-request-clone`, `uncapturable-sync-xhr`, `verdict-timeout`,
  `verdict-missing`, `verdict-malformed`, `verdict-channel-failed`,
  `native-call-failed`, `decision-block`, `decision-missing`,
  `decision-unknown`, `redact-missing-request`, `redact-undecodable`,
  `redact-malformed`, `redact-ct-conflict`, `redact-ct-set-failed`,
  `internal-error`, `internal-error-out-of-scope`, `config-applied`, plus the
  content script's `relay-rejected` / `relay-threw` / `relay-no-promise`
  and `bridge-empty` / `bridge-error` /
  `bridge-unknown-response` / `no-bridge` / `capture-error` from the worker.
- **Diagnostics are shape-only, by construction.** Host, path (never
  `url.search` — a query string can carry the prompt), method, byte counts,
  media type (parameters stripped), decision, elapsed ms. Request bodies and
  header values never appear, and a test asserts that across the block, allow
  and redact paths.
- **The enforce ceiling went back to 45 s** (`ENFORCE_TIMEOUT_MS` → the
  `enforceTimeoutMs` setting, default `45_000`). The v3 raw-relay rewrite had
  silently dropped it from the deliberate `45 * 1000` — chosen "so a
  slow-but-valid scan isn't false-blocked" — to `5000`. A real screen of a
  large agent-shaped request routinely takes longer than that, so 5 s sat
  *under* the floor and a perfectly healthy setup blocked browser sends purely
  because the shim gave up first. A timeout now reports
  `blockedBecause=no-verdict-arrived-not-pii`.
- **Verbosity is configurable**: `debugLogging` and `enforceTimeoutMs` are new
  settings (defaults, `storage.local`, and `storage.managed` — see
  `managed-schema.json`). The MAIN-world shim cannot read storage, so
  `content/content-script.js` reads them with the worker's precedence and pushes
  them over the new `PAGE_MSG.CONFIG` channel, re-pushing on change. Typing
  `SONOMOS_DEBUG = true` in the page console works too. Pushed values are
  clamped, since a hostile page can post on that channel as well.
- Tests: `tests/shim.test.js` 38 → 57, asserting each reason string against its
  own branch, that the timeout path reports the timeout (not a generic block),
  and that no diagnostic leaks body, query-string, or header content.

## [2.0.0] — 2026-08-10

Renamed the extension to **Locke Extension** and prepped it for store
submission (Chrome Web Store, Edge Add-ons, Firefox AMO). The Firefox
`gecko.id` stays `desktop-connector@sonomos.ai` — changing it would orphan
existing installs, and the id is invisible to users.

### Added
- **Desktop presence beacon.** On every heartbeat tick the service worker
  fires a fire-and-forget `POST http://127.0.0.1:18795/heartbeat` to the
  Locke desktop app's loopback presence listener with `{ browser, version }`
  (browser classified by the new `shared/browser-info.js`). Failures are
  silent — the app not running is the normal case. Requires the new
  `host_permissions` entry `http://127.0.0.1/*` (portless because Firefox
  ignores match patterns with an explicit port) and a matching CSP
  `connect-src`; no page data ever rides this channel.
- **Per-browser store packaging** (`scripts/package.mjs`, `npm run package`):
  stages runtime files only and emits
  `dist/locke-extension-<version>-chromium.zip` (Chrome Web Store + Edge
  Add-ons; strips `background.scripts` and `browser_specific_settings`) and
  `dist/locke-extension-<version>-firefox.zip` (AMO; strips
  `background.service_worker` and `minimum_chrome_version`).
- `docs/store/LISTING.md` — submission copy for all three stores.

### Changed
- **Renamed to Locke Extension** — manifest `name`/`short_name`/
  `description`/`action.default_title`, popup header and status copy,
  `package.json` name, README, and the native messaging host manifest
  templates' human-readable descriptions. The native-messaging host name
  `ai.sonomos.desktop` and all extension ids are unchanged.
- `docs/security/PERMISSIONS.md` rewritten to match the real manifest
  (it documented the retired daemon/keystroke-guard architecture).

Moved the capture chain to the **v3 "raw relay" wire** (the parse-and-reconstruct
redesign) and made the shim **hold-and-enforce, fail-closed**: an in-scope
bodied request leaves the browser only after an `allow` or `redact` verdict;
anything short of that blocks it.

### Changed (v3 raw relay)
- `content/shim.js` captures the **exact body bytes** (strings as UTF-8;
  Blob/ArrayBuffer/TypedArray/URLSearchParams/FormData serialized once via
  `new Response(body)`, keeping the generated multipart boundary and its matching
  Content-Type), synthesizes a raw HTTP/1.1 request (request line + `Host` + the
  page-set headers + body), and ships it base64 through the message chain. On
  `redact` it splits the receipt's whole rebuilt request at the first CRLFCRLF and
  re-issues the held fetch/XHR with the rebuilt body **as bytes** and the rebuilt
  Content-Type; everything else about the call stays as the page issued it.
- Message shapes along the chain: `{ requestB64 }` outward;
  `{ decision, reason, redactedCount, requestB64? }` back (decision absent ⇒
  block). `content/content-script.js` and `background/service-worker.js` relay
  those; the v2 record-building (provider map, `query_kind`, `messages[]`
  placeholders, `raw_body`) is gone — the extension parses nothing. The vendored
  web-hosts scoping stays.
- The native messaging host speaks envelope version 3: `ExtensionRecord` =
  `{"request": <base64 raw request>}` out, the guard's `Receipt` back, both
  forwarded verbatim (the host never decodes the request). Its receipt mirror
  fails closed on a missing decision, and an over-1 MB rebuilt request still
  yields the compact `receipt-too-large` error (→ block).
- Bodies that can't be captured faithfully — ReadableStream, synchronous XHR,
  over the 8 MiB cap, unreadable — now **block** instead of passing unscreened
  as metadata-only records.
- Tests: `tests/shim.test.js` runs the real shim in a vm sandbox — raw-request
  synthesis (string / FormData boundary / binary), receipt handling
  (allow/redact/block), and the fail-closed paths.

---

Previous unreleased train: simplified the extension to an
**observe-and-forward capture feed**. It now
observes AI web-app requests and reports a *copy* to the Locke desktop app for
downstream scanning; it no longer holds, blocks, redacts, or alters any request.
All redaction happens in the desktop app, never in the extension. This is a
behaviour-narrowing change and a candidate for a major version bump when it
ships.

### Removed
- **ENFORCE mode / page-side masking.** No hold → verdict → substitute/block
  round-trip. The shim reports a copy and the original request always proceeds
  untouched. Removed `shared/enforce-policy.js` and the `enforce` storage flag,
  the popup "Mask on websites" toggle, and the acted-upon verdict path.
- **Layer-1b `scan_paths` scoping** (`shared/content-scoping.js`). The shim no
  longer computes or sends `scan_paths`; per-provider structured parsing is left
  entirely to the downstream engine.
- **Keystroke-guard subsystem** (`content/keystroke-guard/`, tracker-domain lists,
  the anti-keylogging feature) and the `keystrokeGuardEnabled` managed setting.
  Removed the corresponding key from the enterprise policy templates and
  `managed-schema.json`.
- **HPKE request-body encryption.** Design and client scaffolding removed;
  `docs/architecture/HPKE-DESIGN.md` deleted.
- **`WebSocket` / `navigator.sendBeacon` / `EventSource` capture hooks.** The shim
  now observes `fetch` and `XMLHttpRequest` only.
- Deleted docs describing removed subsystems: `docs/architecture/HPKE-DESIGN.md`,
  `docs/architecture/page-side-masking.md`, `docs/architecture/web-masking-followups.md`,
  `docs/security/KEYSTROKE-GUARD-AUDIT.md`.

### Changed
- `content/shim.js` reduced to pure observation of `fetch` + `XHR` on AI web
  surfaces (`shared/ai-surfaces.json` → `web_hosts`, baked into
  `content/web-surfaces.generated.js` as `SONOMOS_WEB_HOSTS`). On a host match it
  builds an `ExtensionRecord` and posts a copy to the content script; otherwise it
  does nothing.
- `content/content-script.js` is now a fire-and-forget relay to the service worker;
  it does not await or act on any reply.
- The bridge `Receipt` is treated as a landing acknowledgement only — the extension
  never acts on any verdict it may carry.
- Rewrote `README.md`, `HONEST.md` and `docs/architecture/DATA-FLOW.md` to the
  observe-only model.

## [1.0.0] — 2026-05

### Added
- Per-install HMAC handshake for local authentication
  (`background/service-worker.js`, `content/content-script.js`, and the native
  messaging host). See [SECURITY.md](SECURITY.md) for the full threat model.
- CI workflows: `.github/workflows/ci.yml` (JS + Python lint, manifest
  validation, host-permissions tripwire, native-messaging host name pin),
  `gitleaks.yml` (secret detection), `semgrep.yml` (SAST: `p/javascript`,
  `p/browser`, `p/secrets`), `sbom.yml` (CycloneDX + SPDX), `release.yml`
  (sigstore-signed release artifacts on tag push).
- `README.md`, `SECURITY.md`, `CHANGELOG.md`.
- Enterprise hardening:
  - MAIN-world content scripts scoped to a fixed AI-provider host list
    (no longer `<all_urls>`); CI tripwire keeps manifest matches in
    sync with `shim.js`'s `ADAPTER_REGISTRY`.
  - `managed-schema.json` + `storage.managed` integration so admins can
    push policy via Chrome `ExtensionSettings` / Firefox managed-storage
    (`daemonUrl`, `allowedProviders`, `failMode`, `keystrokeGuardEnabled`,
    `telemetryEnabled`, `heartbeatSeconds`, `lockedSettings`). Managed
    `daemonUrl` is rejected at runtime if not loopback.
  - In-page toast UI moved into a closed shadow DOM so a hostile page
    can't restyle, observe, or DOM-inspect it.
  - Deployment templates under `docs/enterprise/templates/` for Chrome
    (JSON, plist, ADMX/ADML), Edge (JSON), and Firefox (policies +
    managed-storage).
  - `docs/enterprise/DEPLOYMENT.md`, `docs/architecture/DATA-FLOW.md`,
    `docs/legal/DPA-template.md`.
  - Privacy link in popup footer.
- All third-party GitHub Actions pinned by SHA; gitleaks and semgrep
  pinned to specific releases instead of `latest`.
- Site-list alignment with the desktop app's canonical site list:
  - `shim.js` `ADAPTER_REGISTRY` rewritten so gateway adapters mirror
    the desktop app's canonical API-host list (35 entries) and internal
    adapters mirror its browser-surface list (17 entries — AI chat
    surfaces + 11 search engines).
  - `manifest.json` `content_scripts.matches` is the unified browser-
    domain list (17 entries). API-only hosts (api.openai.com etc.) are
    no longer in matches — they were never page-load locations.
  - Search engines now in scope: google.com, bing.com, duckduckgo.com,
    duck.ai, kagi.com, you.com, search.brave.com, brave.com,
    leo.brave.com, phind.com, www.phind.com. Body-based interception
    works on the AI-chat endpoints these sites expose; full query-
    string masking on GET search submissions is a follow-up.
  - Adapters dropped (not in desktop's canonical list): Copilot, Poe,
    Mistral chat, DeepSeek chat, HuggingFace chat, Qwen, Meta AI, the
    OpenAI/Anthropic/Google playground UIs.
  - New CI tripwire fails the build if `manifest.json` drifts from the
    desktop's browser-surface list (when both are checked
    out side-by-side; skipped silently on hosted CI).
- Round-2 IT-friendliness pass:
  - OpenSSF Scorecard workflow + README badge — automated 0–10 posture
    rating, published to GitHub Security tab and the OpenSSF public
    dataset where vendor risk-rating tools pick it up.
  - CodeQL workflow (`security-extended` query suite, JS + Python).
    Complements Semgrep with cross-file taint analysis.
  - `dependency-review-action` on every PR — fails on moderate+
    severity vulns and enforces a permissive-license allowlist.
  - `release.yml` now emits SLSA Level 3 build provenance attestations
    via `actions/attest-build-provenance`. Verifiable with
    `gh attestation verify`.
  - Release zip built reproducibly (`SOURCE_DATE_EPOCH`-pinned mtimes,
    sorted entry list). Independent rebuilds of a tag produce
    byte-identical hashes.
  - `docs/security/security.txt` (RFC 9116) for deployment to
    `sonomos.ai/.well-known/`.
  - `docs/security/PERMISSIONS.md` — per-permission justification doc,
    reusable for store-listing submissions.
  - `docs/security/ASVS-MAPPING.md` — OWASP ASVS L1/L2 met/N/A/roadmap
    table; pre-answers most vendor questionnaires.
  - `docs/security/CII-CHECKLIST.md` — Linux Foundation Best Practices
    badge form pre-filled for submission.
  - `docs/architecture/HPKE-DESIGN.md` — design doc for the X25519/ECDH
    layer that closes the SECURITY.md A2 first-request residual risk.
    Coordinated daemon + extension change; not yet implemented.
  - `SECURITY.md` threat model expanded: A4 (compromised dependency),
    A5 (compromised CI), A6 (insider with local user privileges).
  - Cached HMAC token now expires after 1 hour (was browser-process
    lifetime). Limits blast radius if the token leaks.
  - Audit-log ring buffer (100 entries, `chrome.storage.local`)
    capturing `daemon-down`, `daemon-recovered`, `bridge-missing`,
    `policy-loaded`, `policy-rejected`, `hmac-proof-failed`,
    `coverage-gap`. Exportable as JSON via the popup's "Audit log"
    link for IT incident response. Shape-only — no PII, no bodies,
    no auth tokens.
  - `minimum_chrome_version` bumped 116 → 120 for cleaner managed-
    storage semantics.
  - All new GitHub Actions pinned by SHA.
- Gateway coverage widened from 5 providers to 35: the extension's
  gateway adapters can now reach every public-hostname provider the
  Locke desktop app supports, not just OpenAI / Anthropic / OpenRouter /
  Google / xAI.

### Changed
- Mask requests now carry a token and a nonce header, and mask responses are
  validated against a proof header. Any verification failure → fail-closed
  (existing user-prompted "send unmasked / cancel" UI fires).
- Version bumped from `0.2.0` → `1.0.0` to reflect production readiness
  for enterprise pilots.

## [0.2.0] — 2026-04

### Changed
- Mask path moved from the native-messaging chain to a direct content-script
  HTTP call to the local mask endpoint. Removed the byte/char-offset hazards
  of the old Python slicing path.

## [0.1.0] — Initial

- MV3 manifest, native-messaging bridge, page-world fetch/XHR/WebSocket
  interception, ARIA DOM observer for streaming chat UIs, keystroke-guard,
  per-tab attack-surface badge.
