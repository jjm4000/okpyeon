/*
 * What both screenshot pages share: the real worker behind the
 * __hanjaHoverTestRuntime stub that the product's scripts accept in place of
 * chrome.runtime, and the product's scripts loaded in the manifest's order.
 */
export const params = new URLSearchParams(location.search);
export const lang = params.get("lang") === "ko" ? "ko" : "en";
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Start the worker over a storage area that holds the scene's settings and,
 * for the sidebar, saved words. ?set=jaReadings,zhReadings turns settings on;
 * everything else is as a new user has it.
 */
export async function startStage(saved, scripts) {
  const okpSettings = { language: lang };
  for (const key of (params.get("set") || "").split(",").filter(Boolean)) okpSettings[key] = true;

  const worker = new Worker("/pipeline/screenshots/worker.js", { type: "module" });
  const waiting = new Map();
  let next = 0;
  worker.onmessage = (e) => {
    waiting.get(e.data.id)(e.data.reply);
    waiting.delete(e.data.id);
  };
  worker.postMessage({ lang, store: saved ? { okpSettings, okpSaved: saved } : { okpSettings } });
  const send = (message) => new Promise((resolve) => {
    waiting.set(++next, resolve);
    worker.postMessage({ id: next, message });
  });
  globalThis.__hanjaHoverTestRuntime = {
    __isStub: true,
    sendMessage(message, cb) {
      const reply = send(message);
      if (typeof cb !== "function") return reply;
      reply.then(cb);
    },
  };

  for (const src of ["i18n.js", ...scripts]) {
    await new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "/extension/" + src;
      s.onload = resolve;
      s.onerror = reject;
      document.head.appendChild(s);
    });
    // The Korean table goes in before anything is drawn.
    if (lang === "ko" && src === "i18n.js") {
      globalThis.__okpyeonI18n.init((await send({ type: "messagesGet", lang })).messages, lang);
    }
  }
  return send;
}
