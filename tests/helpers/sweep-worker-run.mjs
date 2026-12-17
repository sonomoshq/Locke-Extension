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
// options: { tabs, incognito, queryThrows, reloadThrows: [ids], pageCannotRunScripts: [ids],
//            hideAddresses, storage }

function makeBrowser({ tabs = [], incognito = true, queryThrows = false, reloadThrows = new Set(), pageCannotRunScripts = new Set(), hideAddresses = false, storage = {} } = {}) {
  const events = [];                       // everything that happened, in order
  const store = { local: { ...storage }, session: {} };
  const model = tabs.map((t) => ({ status: 'complete', discarded: false, hook: false, ...t }));
  const registered = {};
  const on = (name) => ({ addListener: (fn) => { registered[name] = fn; } });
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
  const view = (t) => ({ id: t.id, url: hideAddresses ? undefined : t.url, status: t.status, discarded: t.discarded });
  const pings = [];
  const chrome = {
    runtime: {
      id: 'locke-extension-id',
      lastError: null,
      getManifest: () => ({ version: '2.0.0' }),
      onMessage: on('message'), onInstalled: on('installed'), onStartup: on('startup'),
      sendMessage: () => Promise.resolve(),
      connectNative: () => {
        events.push('connectNative');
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
            const response = payload.type === 'extension-live' ? { type: 'extension-live-ack', v: 1 } : { type: 'status', connected: true };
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
      query: async (filter) => {
        events.push('tabs.query');
        browser.queries.push(filter);
        if (queryThrows) throw new Error('tabs.query failed');
        return model.map(view);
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
        const t = model.find((x) => x.id === id);
        t.hook = !pageCannotRunScripts.has(id);
      }
    }
  };
  const browser = { chrome, events, pings, model, registered, ports: [], queries: [] };
  return browser;
}

async function startWorker(options) {
  const b = makeBrowser(options);
  globalThis.chrome = b.chrome;
  await import('../../background/service-worker.js');
  // Let the start-up work (the sweep and the first message) finish.
  for (let i = 0; i < 600; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 15));
    if (b.events.some((e) => e.startsWith('live '))) break;
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  return b;
}


const raw = JSON.parse(process.argv[2] || '{}');
const lines = [];
for (const level of ['warn', 'debug', 'log', 'info', 'error']) console[level] = (...args) => { lines.push(args.map(String).join(' ')); };
const b = await startWorker({
  ...raw,
  reloadThrows: new Set(raw.reloadThrows || []),
  pageCannotRunScripts: new Set(raw.pageCannotRunScripts || [])
});
process.stdout.write(JSON.stringify({ events: b.events, pings: b.pings, queries: b.queries, model: b.model, lines }));
process.exit(0);
