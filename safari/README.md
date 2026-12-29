# Locke Extension for Safari

Safari takes a web extension only from inside a Mac app. There is no store
upload and no "load unpacked" that lasts. So the Safari form of this extension
is a small app extension, `Locke Extension.appex`, that the Locke desktop app
carries in `Contents/PlugIns`. This folder builds that piece. Everything the
browser runs is the same source as for Chrome, Edge and Firefox.

It is **not released**. Nothing here ships until the Mac desktop app carries it.

## Needs

- **Safari 18.4 or later.** It is the first version with every content-script
  setting the extension uses, and the first that runs an extension from a
  notarized app that is not from the App Store.
- **An Apple Developer ID** for anyone but a developer. Without one, Safari
  shows the extension only after Develop > "Allow unsigned extensions", and
  forgets that each time it quits.
  Tick that first. If the extension is still missing from Settings > Extensions,
  register it again while the box is ticked:
  `pluginkit -a "/Applications/Locke.app/Contents/PlugIns/Locke Extension.appex"`.

## Build

On a Mac with Xcode:

```sh
npm run package                 # writes dist/safari
safari/build-appex.sh           # ad-hoc signed
```

The desktop app's build does this and signs the extension the way it signs the
app (Desktop-Frontend `scripts/stage-safari.cjs` and `scripts/mac-sign.cjs`).
The app group starts with the Apple team id, because macOS then asks for no
provisioning profile, and does not ask the person whether Locke may "access data
from other apps". With an ad-hoc build it does ask, each time Locke is opened
after the extension has been used.

An ad-hoc build may not work on your own Mac at all: on macOS 26.6 the system
refuses the extension the group `unsigned.locke`, without asking. The extension
then holds every request and says that Locke is offline. Test on such a Mac with
a build signed by an Apple team. Hosted Macs do not enforce this.

## How a request reaches Locke

Safari does not start registered native hosts. `runtime.sendNativeMessage` goes
to `SafariWebExtensionHandler` in this app extension, whatever name it is given.
Safari runs that code in a sandbox, where it can neither reach Locke's sockets
nor start Locke's native host. What it shares with the app is one folder:

| | |
|---|---|
| App group | `<TEAMID>.locke`, an entitlement on both the app and the extension (`unsigned.locke` in an ad-hoc build) |
| Socket | `ext.sock` in that group's folder, `~/Library/Group Containers/<group>/` |
| Who listens | the desktop app, from a few seconds after Safari first runs the extension (which creates the folder) |
| Bytes | browser native-messaging framing: a 32-bit little-endian length, then JSON. One request and one answer for each connection |
| Limits | 16 MiB in, 1 MiB back, 190 s |

The app starts its existing native host for each connection and passes the bytes
through both ways. The native host sees what it sees from Chrome.

If the app is not running, or breaks off, or answers with something unreadable,
the handler says so in the native host's own error codes and the extension holds
the request, as it does in the other browsers.

## What is different in Safari

- **The person has to allow it on websites.** Turning the extension on is not
  enough: Safari asks for each website, or once for all of them ("Always Allow
  on Every Website"). On a site that is not allowed, no part of the extension
  runs, and it cannot tell that it is missing.
- **Private windows** need "Allow in Private Browsing" in Safari's settings.
- **No organisation policy.** Safari has no managed storage, so the settings in
  `docs/enterprise` do not reach it.
- **The Locke proxy keeps screening Safari.** The desktop app does not leave
  Safari's AI traffic to this extension the way it can for other browsers.

## Tests

```sh
node safari/test/relay.mjs       # the socket client, against a stand-in app
sudo safaridriver --enable       # once
node safari/test/browser.mjs     # masking and blocking in Safari itself
node safari/test/app.mjs /path/to/Locke.app   # the socket, with a built Locke app
```

The first two run on hosted Macs for every pull request
(`.github/workflows/safari.yml`), the last in Locke's own Mac build.
`browser.mjs` clicks through Safari's website-access question and `app.mjs`
opens Locke, so run them on a Mac nobody is using. No test covers it all at
once, from a page in Safari through this app extension to the desktop app:
Safari asks for the account password before it runs an unsigned one.
