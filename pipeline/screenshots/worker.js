/*
 * The real worker for the screenshot pages. It runs extension/background.js
 * unmodified in a Web Worker, over a chrome object that has only what the
 * worker needs: file addresses, the message listener and a storage area held
 * in memory. Every answer in a picture is the product's own.
 *
 * The first message is { lang, store }: the browser's language and what the
 * storage holds. Every later one is { id, message }, answered by { id, reply }.
 */
let store = {};
let lang = "en";
let listener = null;
const pick = (keys) => Object.fromEntries(
  [].concat(keys).filter((k) => k in store).map((k) => [k, structuredClone(store[k])]));

self.chrome = {
  runtime: {
    getURL: (path) => new URL("/extension/" + path, self.location.origin).href,
    onMessage: { addListener: (fn) => { listener = fn; } },
  },
  i18n: { getUILanguage: () => lang },
  storage: { local: {
    get: async (keys) => pick(keys),
    set: async (items) => { store = { ...store, ...structuredClone(items) }; },
  } },
};

const ready = import("/extension/background.js");
self.onmessage = async (e) => {
  if (e.data.store) {
    ({ lang, store } = e.data);
    return;
  }
  await ready;
  const answer = (reply) => self.postMessage({ id: e.data.id, reply });
  if (listener(e.data.message, {}, answer) === false) answer({ ok: false, error: "unknown message type" });
};
