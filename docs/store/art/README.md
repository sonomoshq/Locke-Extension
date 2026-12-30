# Store pictures

`render.mjs` draws every picture in `docs/store/assets/`:

```sh
node docs/store/art/render.mjs         # all of them, a few seconds
node docs/store/art/render.mjs safari  # only files with "safari" in the name
```

It needs Playwright installed globally (`npm i -g playwright`, then
`npx playwright install chromium`). It is not a dependency of this repository,
and nothing in this folder ships in the extension.

## Rules

- One idea in each picture, a few big words, one thing to look at. People see
  these small and for a second. No app windows, no small text, no product words.
- One logo: the Sonomos traffic light. Not the old padlock.
- The extension needs the Locke app, and the set says so.
- The popup in the fourth picture is the real one (`popup/`, running). Only the
  browser's and the app's answers are supplied. The message with green labels is
  an illustration: in a chat, a hidden name reads like `[Name#k3m9]`.
- The second picture says which computers Locke runs on. When that changes,
  change the line in `art.js` and draw again.
