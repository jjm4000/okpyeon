/**
 * Okpyeon: the worker's Firefox paths (SPEC "Firefox and the English name").
 *
 * Runs in its own process because the worker wires its listeners when the
 * module is first evaluated: the stubs below must exist before the import,
 * and test/lookup.test.mjs imports the same module with no browser globals at
 * all. The stubs model Firefox: `chrome` without sidePanel, and `browser`
 * with sidebarAction. Run: node test/firefox.test.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  FAIL ${name}\n       ${err && err.message ? err.message : err}`);
  }
}

const listeners = {};
const tabCalls = [];
const menuItems = [];
const installed = [];
const stored = {};
const firstLines = [];
globalThis.chrome = {
  runtime: {
    onMessage: { addListener(fn) { listeners.message = fn; } },
    onInstalled: { addListener(fn) { installed.push(fn); } },
    getURL: (path) => `moz-extension://okpyeon/${path}`,
    sendMessage: () => Promise.resolve(),
  },
  omnibox: {
    setDefaultSuggestion({ description }) { firstLines.push(description); },
    onInputChanged: { addListener(fn) { listeners.changed = fn; } },
    onInputEntered: { addListener(fn) { listeners.entered = fn; } },
  },
  action: { onClicked: { addListener(fn) { listeners.clicked = fn; } } },
  contextMenus: {
    onClicked: { addListener(fn) { listeners.menu = fn; } },
    removeAll(done) { menuItems.length = 0; done(); },
    create(item, done) { menuItems.push(item); done(); },
  },
  storage: { local: {
    get: async (key) => ({ [key]: stored[key] }),
    set: async (patch) => { Object.assign(stored, patch); },
  } },
  tabs: {
    create(options) { tabCalls.push(["create", options]); },
    update(options) { tabCalls.push(["update", options]); },
  },
  windows: {
    WINDOW_ID_NONE: -1,
    getLastFocused(done) { if (focused) done(focused); },
    onFocusChanged: { addListener(fn) { listeners.focus = fn; } },
  },
};
// The window in front: ordinary, and with no id, so that nothing below opens a
// panel by it.
let focused = { id: null, incognito: false };
const focus = (win) => { focused = win; listeners.focus(win ? win.id : 9); };

// open() behaviour is swapped per test; toggles are counted.
let openImpl = () => Promise.resolve();
let openCalls = 0;
let toggles = 0;
globalThis.browser = {
  sidebarAction: {
    open: () => { openCalls += 1; return openImpl(); },
    toggle: () => { toggles += 1; return Promise.resolve(); },
  },
};

// The package's own files.
globalThis.fetch = async (url) => ({
  ok: true,
  json: async () => JSON.parse(fs.readFileSync(
    new URL(`../extension/${String(url).replace("moz-extension://okpyeon/", "")}`, import.meta.url), "utf8")),
});

const bg = await import("../extension/background.js");
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

await test("firefoxSidebar finds sidebarAction when chrome.sidePanel is absent", () => {
  assert.equal(bg.firefoxSidebar(), globalThis.browser.sidebarAction);
});

await test("firefoxSidebar is null whenever chrome.sidePanel exists (Chrome)", () => {
  globalThis.chrome.sidePanel = {};
  try {
    assert.equal(bg.firefoxSidebar(), null);
  } finally {
    delete globalThis.chrome.sidePanel;
  }
});

await test("the worker wires the toolbar and omnibox listeners", () => {
  assert.equal(typeof listeners.clicked, "function");
  assert.equal(typeof listeners.entered, "function");
});

await test("toolbar click toggles the sidebar synchronously", () => {
  const before = toggles;
  listeners.clicked();
  assert.equal(toggles, before + 1);
});

await test("omnibox Enter opens the sidebar synchronously with the query pending", async () => {
  await bg.handleGetPendingQuery();          // start clean
  tabCalls.length = 0;
  const before = openCalls;
  openImpl = () => Promise.resolve();
  listeners.entered("국민", "currentTab");
  assert.equal(openCalls, before + 1, "open() ran inside the handler, before any await");
  await settle();
  const pending = await bg.handleGetPendingQuery();
  assert.equal(pending.query, "국민");
  assert.equal(tabCalls.length, 0, "no tab when the sidebar opened");
});

await test("a rejected open() clears the query and opens the search tab", async () => {
  await bg.handleGetPendingQuery();
  tabCalls.length = 0;
  openImpl = () => Promise.reject(new Error("not a user action"));
  listeners.entered("국민", "newForegroundTab");
  await settle();
  const pending = await bg.handleGetPendingQuery();
  assert.equal(pending.query, null);
  assert.equal(tabCalls.length, 1);
  assert.equal(tabCalls[0][0], "create");
  assert.match(tabCalls[0][1].url, /^moz-extension:\/\/okpyeon\/sidepanel\/sidepanel\.html\?q=/);
  assert.equal(tabCalls[0][1].active, true);
});

await test("a throwing open() falls back the same way, honouring currentTab", async () => {
  await bg.handleGetPendingQuery();
  tabCalls.length = 0;
  openImpl = () => { throw new Error("no gesture"); };
  listeners.entered("하늘", "currentTab");
  await settle();
  const pending = await bg.handleGetPendingQuery();
  assert.equal(pending.query, null);
  assert.deepEqual(tabCalls.map((c) => c[0]), ["update"]);
  assert.match(tabCalls[0][1].url, /q=%ED%95%98%EB%8A%98$/);
});

await test("the popup's Settings entry opens the sidebar on Settings, once", async () => {
  await bg.handleGetPendingQuery();
  tabCalls.length = 0;
  const before = openCalls;
  openImpl = () => Promise.resolve();
  const answered = bg.MESSAGE_HANDLERS.openSettings({ type: "openSettings" }, { tab: { windowId: 3 } });
  assert.equal(openCalls, before + 1, "open() ran before any await");
  assert.deepEqual(await answered, { ok: true });
  assert.deepEqual(await bg.handleGetPendingQuery(), { ok: true, query: null, view: "settings" });
  assert.deepEqual(await bg.handleGetPendingQuery(), { ok: true, query: null });
  assert.equal(tabCalls.length, 0);
});

await test("where the sidebar will not open, Settings opens in a tab", async () => {
  tabCalls.length = 0;
  openImpl = () => { throw new Error("no gesture"); };
  await bg.MESSAGE_HANDLERS.openSettings({ type: "openSettings" }, undefined);
  assert.deepEqual(tabCalls, [["create",
    { url: "moz-extension://okpyeon/sidepanel/sidepanel.html?view=settings" }]]);
  assert.deepEqual(await bg.handleGetPendingQuery(), { ok: true, query: null });
});

await test("with no sidebar at all (Chrome before 114), the toolbar button opens the page in a tab", async () => {
  tabCalls.length = 0;
  const { browser } = globalThis;
  delete globalThis.browser;
  try {
    listeners.clicked();
  } finally {
    globalThis.browser = browser;
  }
  assert.deepEqual(tabCalls, [["create", { url: "moz-extension://okpyeon/sidepanel/sidepanel.html" }]]);
});

const click = (selectionText, tab) =>
  listeners.menu({ menuItemId: menuItems[0].id, selectionText }, tab);

await test("the right-click item is made on install, for selected text", async () => {
  for (const fn of installed) fn();
  for (let i = 0; i < 20 && menuItems.length === 0; i += 1) await settle();
  assert.equal(menuItems.length, 1);
  assert.deepEqual(menuItems[0].contexts, ["selection"]);
  assert.equal(menuItems[0].title, bg.MENU_FALLBACK);
});

await test("a right-click lookup opens the sidebar synchronously, in All words when native words are on", async () => {
  await bg.handleGetPendingQuery();
  tabCalls.length = 0;
  openImpl = () => Promise.resolve();
  for (const [nativeWords, want] of [[true, { ok: true, query: "국민", scope: "all" }],
    [false, { ok: true, query: "국민" }]]) {
    stored.okpSettings = { v: 2, nativeWords };
    const before = openCalls;
    click(" 국민\n", { id: 1, windowId: 7, incognito: false });
    assert.equal(openCalls, before + 1, "open() ran inside the handler, before any await");
    assert.deepEqual(await bg.handleGetPendingQuery(), want);
  }
  click("  ", { id: 1, windowId: 7 });
  assert.equal((await bg.handleGetPendingQuery()).query, null, "an empty selection asks nothing");
  assert.equal(tabCalls.length, 0);
});

await test("in Chrome it opens the clicked tab's window, or a search tab when there is none", async () => {
  const opened = [];
  globalThis.chrome.sidePanel = { open: (where) => { opened.push(where); return Promise.resolve(); } };
  stored.okpSettings = { v: 2, nativeWords: true };
  try {
    tabCalls.length = 0;
    click("국민", { id: 1, windowId: 7 });
    assert.deepEqual(opened, [{ windowId: 7 }]);
    assert.equal((await bg.handleGetPendingQuery()).query, "국민");
    // The PDF viewer can report a tab with no window.
    click("하늘", { id: -1, windowId: -1 });
    for (let i = 0; i < 20 && tabCalls.length === 0; i += 1) await settle();
    assert.equal(opened.length, 1);
    assert.match(tabCalls[0][1].url, /\?q=%ED%95%98%EB%8A%98&scope=all$/);
    assert.equal((await bg.handleGetPendingQuery()).query, null);
  } finally {
    delete globalThis.chrome.sidePanel;
  }
});

await test("a private lookup that falls back to a tab says nothing in the address, and is not recorded", async () => {
  openImpl = () => Promise.reject(new Error("not a user action"));
  const lookups = {
    "the address bar of a private window": () => {
      focus({ id: null, incognito: true });
      listeners.entered("비밀", "currentTab");
    },
    "the address bar before the browser has said which window it is": () => {
      focus(null);
      listeners.entered("비밀", "currentTab");
    },
    "a right-click in a private window": () => {
      focus({ id: null, incognito: false });
      click("비밀", { id: 1, windowId: 7, incognito: true });
    },
    "a right-click in a private window's PDF viewer": () => {
      focus({ id: null, incognito: true });
      click("비밀", { id: -1, windowId: -1, incognito: false });
    },
  };
  for (const [name, look] of Object.entries(lookups)) {
    await bg.handleGetPendingQuery();
    tabCalls.length = 0;
    stored.okpRecent = undefined;
    look();
    for (let i = 0; i < 20 && tabCalls.length === 0; i += 1) await settle();
    const url = "moz-extension://okpyeon/sidepanel/sidepanel.html?private=1";
    assert.deepEqual(tabCalls, [["create", { url }]], name);
    // The page fetches the query, once, and its lookup leaves nothing.
    assert.equal((await bg.handleGetPendingQuery()).query, "비밀", name);
    const answer = await bg.MESSAGE_HANDLERS.recentAdd(
      { type: "recentAdd", entry: { kind: "word", q: "祕密" }, private: false },
      { url, tab: { id: 2, incognito: false } });
    assert.deepEqual(answer, { ok: true, added: false }, name);
    assert.equal(stored.okpRecent, undefined, name);
  }
  focus({ id: null, incognito: false });
});

await test("the address bar's suggestions are plain text, which is how Firefox shows them", async () => {
  assert.equal(firstLines[0], "Search Okpyeon");
  stored.okpSettings = { language: "ko", nativeWords: true };
  const type = (text) => new Promise((resolve) => listeners.changed(text, resolve));
  const rows = await type("국민");
  assert.ok(rows.length > 0 && rows[0].description.startsWith("國民 국민"), JSON.stringify(rows[0]));
  const all = [...rows, ...await type("방화")].map((row) => row.description).concat(firstLines).join("\n");
  assert.ok(!/<|%s|&(amp|lt|gt|quot|apos);/.test(all), all);
  assert.equal(firstLines.at(-1), "옥편에서 검색", "in the interface's language");
  assert.equal(bg.plainSuggestion("<match>a</match> &lt;b&gt; <dim>&amp;lt; it&apos;s</dim>"), "a <b> &lt; it's");
  delete stored.okpSettings;
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
