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

- One idea in each picture, few words, one real piece of the product shown
  large. People see these small and for a second.
- Flat, and made of what sonomos.ai and the app are made of: the site's black
  and green horizon and headline face, the app's white cards. No 3D, no
  illustrations, no props, no grain.
- LOCKE in capitals is the wordmark, beside the logo, and nothing else. In a
  sentence the name is Locke.
- Beside the name, the logo is exactly as tall as the L.
- One logo: the Sonomos traffic light. Not the old padlock.
- The extension needs the Locke app, and the set says so.

## What is real

- The popup in picture 2 is `popup/`, running. Only the browser's and the app's
  answers are supplied.
- The list in picture 4 is `app-latest.png`, a picture of the "Latest" list in
  the app's demo build (Desktop-Frontend, `npm run demo:dev`,
  `/?app=1&as=individual&show=everyday#locke/home`, 920 px wide, scale 4).
- The messages are simplified. In a chat a hidden name reads `[Name#k3m9]`; here
  it reads `Name`. The colours are the extension's own.
- Picture 2 says which computers Locke runs on. When that changes, change the
  line in `art.js` and draw again.
