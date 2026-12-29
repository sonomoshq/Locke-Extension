// Copyright © 2026 Sonomos, Inc. All rights reserved.
//
// One browser start, in its own process: the real service worker against a stub
// browser that has open tabs. The worker and the modules it imports are
// singletons per process (shared/browser.js reads `chrome` once), so a scenario
// per process is the only honest way to model "the browser started".
// tests/tab-sweep-worker.test.js runs this and reads the JSON it prints.
//
//   node tests/helpers/sweep-worker-run.mjs '<options as JSON>'
//
// options: { tabs, incognito, lock, noHost, storage, session, queryThrows,
//            reloadThrows: [ids], pageCannotRunScripts: [ids], reloadNeverHappens: [ids],
//            settleMs, beat, start }
//   settleMs: how long nothing may happen before the start counts as finished
//             (default 525; a reload that never happens is judged after 3 s).
//   start: 'browser' | 'install' | 'update': the event the browser fires for that
//         kind of start. None when the extension is switched on.
//   beat: after the start has settled, fire the 30 s alarm once, as the browser
//         does, and let that settle too.
//   lock: what the helper's ack says: true | false | null (an ack with no
//         team_locked field, an older Locke) | 'none' (never acks). Default true.
//   noHost: connectNative throws (no Locke installed).
//
// The stub browser behaves like one WITHOUT the `tabs` permission: a tab shows
// its id, `incognito`, `status` and `discarded`, and no address. A reload makes
// the tab start loading (`tabs.onUpdated` says so), finish, and gain its page
// script (unless told it cannot, or that the reload never happens).

function makeBrowser({
  tabs = [], incognito = true, lock = true, noHost = false, queryThrows = false,
  reloadThrows = new Set(), pageCannotRunScripts = new Set(), reloadNeverHappens = new Set(),
  storage = {}, session = {}
} = {}) {
  const events = [];                       // everything that happened, in order
  const store = { local: { ...storage }, session: { ...session } };
  const model = tabs.map((t) => ({ status: 'complete', discarded: false, incognito: false, hook: false, ...t }));
  const registered = {};                   // name -> [listeners]
  const on = (name) => ({ addListener: (fn) => { (registered[name] ||= []).push(fn); } });
  const updatedListeners = new Set();
  const areaFor = (name) => ({
    get: async (keys) => {
      const bag = store[name];
      if (typeof keys === 'string') return { [keys]: bag[keys] };
      if (Array.isArray(keys)) { const out = {}; for (const k of keys) if (bag[k] !== undefined) out[k] = bag[k]; return out; }
      return { ...bag };
    },
    set: async (obj) => { Object.assign(store[name], obj); },
    remove: async (key) => { delete store[name][key]; }
  });
  const view = (t) => ({ id: t.id, incognito: t.incognito, status: t.status, discarded: t.discarded });
  const pings = [];
  const fire = (id, changeInfo) => { for (const fn of [...updatedListeners]) fn(id, changeInfo, view(model.find((x) => x.id === id))); };
  const chrome = {
    runtime: {
      id: 'locke-extension-id',
      lastError: null,
      getManifest: () => ({ version: '2.0.0' }),
      onMessage: on('message'), onInstalled: on('installed'), onStartup: on('startup'),
      sendMessage: () => Promise.resolve(),
      connectNative: () => {
        events.push('connectNative');
        if (noHost) throw new Error('Specified native messaging host not found.');
        const messages = new Set();
        const port = {
          posted: [],
          closed: false,
          onMessage: { addListener: (fn) => messages.add(fn), removeListener: (fn) => messages.delete(fn) },
          onDisconnect: { addListener: () => {}, removeListener: () => {} },
          disconnect() { this.closed = true; },
          postMessage(payload) {
            if (payload.type === 'extension-live') events.push(`live private_allowed=${payload.private_allowed}`);
            port.posted.push(payload);
            let response = { type: 'status', connected: true };
            if (payload.type === 'extension-live') {
              if (lock === 'none') return;
              response = { type: 'extension-live-ack', v: 1, ...(lock === null ? {} : { team_locked: lock }) };
            }
            queueMicrotask(() => { for (const fn of [...messages]) fn(response); });
          }
        };
        browser.ports.push(port);
        return port;
      }
    },
    extension: { isAllowedIncognitoAccess: async () => incognito },
    permissions: { onAdded: { addListener: () => {} }, onRemoved: { addListener: () => {} } },
    storage: { local: areaFor('local'), session: areaFor('session'), managed: { get: async () => { throw new Error('no managed schema'); } }, onChanged: on('storageChanged') },
    alarms: { create: async () => {}, get: async () => undefined, onAlarm: on('alarm') },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
    tabs: {
      create: async () => ({}),
      onUpdated: {
        addListener: (fn) => { updatedListeners.add(fn); events.push('onUpdated+'); },
        removeListener: (fn) => { updatedListeners.delete(fn); events.push('onUpdated-'); }
      },
      query: async (filter) => {
        events.push('tabs.query');
        browser.queries.push(filter);
        if (queryThrows) throw new Error('tabs.query failed');
        // `ai: true` marks a tab on an AI site: what a filter by address returns.
        return model.filter((t) => !filter.url || t.ai === true).map(view);
      },
      get: async (id) => { const t = model.find((x) => x.id === id); if (!t) throw new Error('No tab with id'); return view(t); },
      sendMessage: async (id, message, options) => {
        events.push(`ping ${id}`);
        pings.push({ id, message, options });
        const t = model.find((x) => x.id === id);
        if (!t || !t.hook) throw new Error('Could not establish connection. Receiving end does not exist.');
        return { ok: true, run: message.run };
      },
      reload: async (id) => {
        events.push(`reload ${id}`);
        if (reloadThrows.has(id)) throw new Error('cannot reload');
        if (reloadNeverHappens.has(id)) return;
        const t = model.find((x) => x.id === id);
        t.status = 'loading';
        t.hook = false;
        setImmediate(() => fire(id, { status: 'loading' }));
        setTimeout(() => { t.status = 'complete'; t.hook = !pageCannotRunScripts.has(id); fire(id, { status: 'complete' }); }, 5);
      }
    }
  };
  const browser = { chrome, events, pings, model, registered, store, updatedListeners, ports: [], queries: [] };
  return browser;
}

async function startWorker(options) {
  const b = makeBrowser(options);
  globalThis.chrome = b.chrome;
  await import('../../background/service-worker.js');
  if (options.start === 'browser') for (const fn of b.registered.startup) fn();
  else if (options.start) for (const fn of b.registered.installed) fn({ reason: options.start });
  // Let the start-up work (the ack, the sweep and the messages) finish: wait
  // until nothing has happened for a while.
  const settle = async () => {
    let seen = -1;
    let quiet = 0;
    const need = Math.ceil((options.settleMs || 525) / 15);
    for (let i = 0; i < 2000 && quiet < need; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 15));
      if (b.events.length === seen) quiet += 1; else { quiet = 0; seen = b.events.length; }
    }
  };
  await settle();
  if (options.beat) {
    for (const fn of b.registered.alarm || []) fn({ name: 'sonomos-extension-live' });
    await settle();
  }
  return b;
}

const raw = JSON.parse(process.argv[2] || '{}');
const lines = [];
for (const level of ['warn', 'debug', 'log', 'info', 'error']) console[level] = (...args) => { lines.push(args.map(String).join(' ')); };
const b = await startWorker({
  ...raw,
  reloadThrows: new Set(raw.reloadThrows || []),
  pageCannotRunScripts: new Set(raw.pageCannotRunScripts || []),
  reloadNeverHappens: new Set(raw.reloadNeverHappens || [])
});
process.stdout.write(JSON.stringify({
  events: b.events, pings: b.pings, queries: b.queries, model: b.model, lines,
  store: b.store, listeners: b.updatedListeners.size
}));
process.exit(0);
