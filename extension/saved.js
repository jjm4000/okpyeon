/**
 * Okpyeon — pure saved-words + settings logic.
 *
 * This module deliberately contains NO chrome.* API usage so that it can be
 * imported and unit-tested in plain Node (see test/lookup.test.mjs), exactly
 * like ./lookup.js. background.js is the only writer and is nothing but glue:
 * read storage -> call a function here -> write the returned state back.
 *
 * Every function takes state in and returns NEW state; input state is never
 * mutated. Implements SPEC.md "Saved words + settings (ADDENDUM)".
 */

import { nativeKoKeys } from "./lookup.js";

/** Schema version of the `okpSaved` record. */
export const SAVED_VERSION = 1;
/** Schema version of the `okpSettings` record. */
// 2 (2026-10-25): native words default on. A record from before 2 reads
// them as on once; the first write after that stores the user's choice.
export const SETTINGS_VERSION = 2;

/** The folder that always exists: it cannot be deleted or renamed to empty. */
export const DEFAULT_FOLDER_ID = "f0";
/** Name given to the default folder when storage carries none. */
export const DEFAULT_FOLDER_NAME = "Saved";

/**
 * Limits on what is ADDED to the list: a typed folder name, and what a backup
 * file brings. A list that already goes beyond them is left as it is.
 */
export const FOLDER_NAME_MAX = 100;
export const FOLDERS_MAX = 500;

/** Anki field tokens for word items. */
export const WORD_FIELDS = ["hanja", "hangul", "defs"];
/**
 * Anki field tokens for character items. `ja` and `zh` (sibling Sino readings
 * ADDENDUM) are always valid tokens, independent of the display toggles: the
 * checkset is its own per-field choice.
 */
export const CHAR_FIELDS = ["char", "eumhun", "readings", "defs", "lvl", "ja", "zh"];

/**
 * Korean language mode ADDENDUM: the languages the message tables exist for
 * (extension/_locales/<lang>/messages.json). Anything else normalizes to "en".
 */
export const LANGUAGES = ["en", "ko"];

/** SPEC defaults for `okpSettings`. */
export const DEFAULT_SETTINGS = Object.freeze({
  v: SETTINGS_VERSION,
  defaultFolderId: DEFAULT_FOLDER_ID,
  // Korean language mode ADDENDUM: the worker derives the first-run value
  // from the browser language when no record exists yet; this is only what
  // an existing record without the field reads as.
  language: "en",
  // Native words ADDENDUM: on by default since settings v2 (2026-10-25,
  // Jesse's call after the default-off setup showed 夜氣 for 이야기). Off is
  // still byte-identical to the pre-feature surfaces.
  nativeWords: true,
  // Sibling Sino readings ADDENDUM: two independent toggles, both off is
  // byte-identical on every surface.
  jaReadings: false,
  zhReadings: false,
  // Popup off per site ADDENDUM (2026-10-26): host names the page popup
  // stays off on, each covering its subdomains.
  offSites: Object.freeze([]),
  // Recent lookups ADDENDUM (2026-10-26): on by default.
  recentLookups: true,
  anki: Object.freeze({
    wordFront: "hanja",
    wordBack: Object.freeze(["hangul", "defs"]),
    charFront: "char",
    charBack: Object.freeze(["eumhun", "defs"]),
  }),
});

/**
 * The words the exports print, by their key in the message table. These are the
 * English ones (a Node test pins them to the table); the worker passes the set
 * of the interface language.
 */
export const EXPORT_TEXT = Object.freeze({
  level_m: "Middle school",
  level_h: "High school",
  level_a: "Advanced",
  level_r: "Rare",
  csv_kind: "kind",
  csv_key: "key",
  csv_hangul: "hangul",
  csv_eumhun: "eumhun",
  csv_readings: "readings",
  csv_definitions: "definitions",
  csv_level: "level",
  csv_japanese: "japanese",
  csv_chinese: "chinese",
  csv_folder: "folder",
  csv_added: "added",
  csv_kind_word: "word",
  csv_kind_char: "char",
  csv_kind_native: "native",
});

/** Columns of the CSV export, in order. */
export const CSV_COLUMNS = [
  "kind",
  "key",
  "hangul",
  "eumhun",
  "readings",
  "definitions",
  "level",
  "japanese",
  "chinese",
  "folder",
  "added",
];

/** Separator between the back fields of one Anki note. */
const FIELD_SEPARATOR = " · ";
/** Separator between the entries inside one multi-value field. */
const ENTRY_SEPARATOR = ", ";
/**
 * Separators inside one sino readings field, matching the display line's
 * rendering in plain text: the katakana middle dot between on'yomi, a spaced
 * middle dot between pinyin (ガク・ラク / yuè · lè).
 */
const JA_READING_SEPARATOR = "・";
const ZH_READING_SEPARATOR = " · ";

const hasOwn = (obj, key) =>
  obj !== null && typeof obj === "object" &&
  Object.prototype.hasOwnProperty.call(obj, key);

/**
 * What can be saved: a hanja word by its spelling, a character by its glyph,
 * and (native star ADDENDUM, 2026-12-29) a native word by its hangul.
 */
const SAVED_KINDS = ["word", "char", "native"];
const KIND_PREFIX = { word: "w", char: "c", native: "n" };

/** At most `max` characters of a text, never half of one. */
function clip(text, max) {
  return [...text.slice(0, max * 2)].slice(0, max).join("").trim();
}

/** The kind when it is one of the three, else null. */
function savedKind(kind) {
  return SAVED_KINDS.includes(kind) ? kind : null;
}

/** The `savedCheck` map key: "c:<glyph>", "w:<spelling>", "n:<hangul>". */
export function savedMapKey(kind, key) {
  return `${KIND_PREFIX[kind] ?? "w"}:${key}`;
}

/** Numeric tail of an "f12" / "i7" style id, or null when the id is not one. */
function idNumber(id, prefix) {
  if (typeof id !== "string" || !id.startsWith(prefix)) return null;
  const tail = id.slice(prefix.length);
  return /^\d+$/.test(tail) ? Number(tail) : null;
}

/** A counter must clear every id already in use, plus whatever storage stored. */
function counterFrom(stored, used) {
  const base = Number.isInteger(stored) && stored >= 0 ? stored : 0;
  return used.reduce((max, n) => (n >= max ? n + 1 : max), base);
}

/**
 * Coerce anything at all (missing record, older shape, hand-edited junk) into a
 * valid saved state. Items whose kind or key is unusable are dropped;
 * items pointing at a folder that no longer exists fall back to f0; duplicate
 * identities collapse to the first one (identity is (kind, key) by SPEC, so
 * duplicates are structurally impossible downstream).
 *
 * @param {*} raw whatever was in chrome.storage.local under "okpSaved"
 * @returns {{v:number, folders:object[], items:object[], nextFolder:number, nextItem:number}}
 */
export function normalizeSavedState(raw) {
  const src = raw !== null && typeof raw === "object" ? raw : {};

  const folders = [];
  const folderIds = new Set();
  for (const folder of Array.isArray(src.folders) ? src.folders : []) {
    if (folder === null || typeof folder !== "object") continue;
    const id = typeof folder.id === "string" ? folder.id : "";
    const name = typeof folder.name === "string" ? folder.name.trim() : "";
    if (id === "" || folderIds.has(id)) continue;
    // A nameless folder is unusable in every UI; f0 is instead renamed back to
    // its default, since it is the one folder that must always exist.
    if (name === "" && id !== DEFAULT_FOLDER_ID) continue;
    folderIds.add(id);
    folders.push({ id, name: name === "" ? DEFAULT_FOLDER_NAME : name });
  }
  if (!folderIds.has(DEFAULT_FOLDER_ID)) {
    folderIds.add(DEFAULT_FOLDER_ID);
    folders.unshift({ id: DEFAULT_FOLDER_ID, name: DEFAULT_FOLDER_NAME });
  }

  // Pass 1: keep the valid items, remembering which ids survived so the
  // counters can be seeded before any replacement id is minted.
  const kept = [];
  const itemIds = new Set();
  const identities = new Set();
  for (const item of Array.isArray(src.items) ? src.items : []) {
    if (item === null || typeof item !== "object") continue;
    const kind = savedKind(item.kind);
    const key = typeof item.key === "string" ? item.key.normalize("NFC") : "";
    if (kind === null || key === "") continue;
    const identity = savedMapKey(kind, key);
    if (identities.has(identity)) continue;
    identities.add(identity);
    const id = typeof item.id === "string" && idNumber(item.id, "i") !== null &&
      !itemIds.has(item.id)
      ? item.id
      : null;
    if (id !== null) itemIds.add(id);
    kept.push({
      id,
      kind,
      key,
      folderId: folderIds.has(item.folderId) ? item.folderId : DEFAULT_FOLDER_ID,
      addedAt: Number.isFinite(item.addedAt) && item.addedAt >= 0 ? item.addedAt : 0,
    });
  }

  const nextFolder = counterFrom(
    src.nextFolder,
    [...folderIds].map((id) => idNumber(id, "f")).filter((n) => n !== null)
  );
  let nextItem = counterFrom(
    src.nextItem,
    [...itemIds].map((id) => idNumber(id, "i")).filter((n) => n !== null)
  );

  // Pass 2: mint ids for the items that arrived without a usable one.
  const items = kept.map((item) => {
    if (item.id !== null) return item;
    const id = `i${nextItem}`;
    nextItem += 1;
    return { ...item, id };
  });

  return { v: SAVED_VERSION, folders, items, nextFolder, nextItem };
}

/**
 * Repaired saved keys ADDENDUM (2026-12-29): a data rebuild can re-spell an
 * entry, and the saved list stores spellings. 1.x filed 腦 under 匘, so a
 * saved 뇌졸중 is the key 匘卒中, which today's tables spell 腦卒中; 1.1 and 1.2
 * kept 黄 and 黃 apart. A word the tables no longer know, or a character they
 * file elsewhere, is re-spelled character by character; one that stays
 * unknown is left as it is (the saved view says so). A word that was filed
 * under another word's hanja (증인 under 証人) is in `moved`, which the build
 * writes from its corrections; some are native words now (대충). Two items that
 * come out the same keep the first.
 */
const RESPELLED = { 匘: "腦" };

/** What today's tables file an entry under, as {kind, key}. */
function currentEntry(kind, key, data) {
  const moved = data?.variants?.moved ?? {};
  if (kind === "word" && hasOwn(moved, key)) {
    const to = moved[key];
    return to.startsWith("n:") ? { kind: "native", key: to.slice(2) } : { kind, key: to };
  }
  return { kind, key: currentKey(kind, key, data) };
}

function currentKey(kind, key, data) {
  // A native word is its own hangul, which no rebuild re-spells.
  if (kind === "native") return key;
  const table = (kind === "char" ? data?.hanja?.chars : data?.words?.words) ?? {};
  // 匘 has a card of its own, but only 腦 could have been meant.
  if (hasOwn(table, key) && !hasOwn(RESPELLED, key)) return key;
  const map = data?.variants?.map ?? {};
  const next = [...key]
    .map((ch) => (hasOwn(RESPELLED, ch) ? RESPELLED[ch] : hasOwn(map, ch) ? map[ch] : ch)).join("");
  return hasOwn(table, next) ? next : key;
}

export function repairSavedKeys(state, data) {
  let changed = 0;
  const seen = new Set();
  const items = [];
  for (const item of state.items) {
    const { kind, key } = currentEntry(item.kind, item.key, data);
    if (key !== item.key) changed += 1;
    const identity = savedMapKey(kind, key);
    if (seen.has(identity)) continue;
    seen.add(identity);
    items.push(key === item.key ? item : { ...item, kind, key });
  }
  return { state: changed > 0 ? { ...state, items } : state, changed };
}

/** The same repair for the recent list, whose entries keep the spelling twice. */
export function repairRecentKeys(record, data) {
  let changed = 0;
  const items = normalizeRecent(record).items.map((item) => {
    const { kind, key: q } = currentEntry(item.kind, item.q, data);
    if (q === item.q) return item;
    changed += 1;
    return { ...item, kind, q, head: item.head === item.q ? q : item.head,
      sub: kind === item.kind ? item.sub : "" };
  });
  return { state: normalizeRecent({ items }), changed };
}

/** Schema version of a backup file (Backup of saved words ADDENDUM). */
export const BACKUP_VERSION = 1;
const BACKUP_KIND = "saved-words";

/** The backup file's text: every folder and every saved item. */
export function buildBackup(state, now) {
  const { folders, items } = normalizeSavedState(state);
  return `${JSON.stringify({
    app: "okpyeon",
    kind: BACKUP_KIND,
    v: BACKUP_VERSION,
    exportedAt: new Date(now).toISOString(),
    folders,
    items: items.map(({ kind, key, folderId, addedAt }) => ({ kind, key, folderId, addedAt })),
  }, null, 1)}\n`;
}

/**
 * The saved state a backup file holds, or why there is none: "newer" for a
 * file from a later Okpyeon, "invalid" for anything else.
 * @returns {{state:object|null, error:"newer"|"invalid"|null}}
 */
export function readBackup(text) {
  let file = null;
  try {
    file = JSON.parse(String(text).replace(/^\uFEFF/, ""));
  } catch {
    // Not JSON: invalid, below.
  }
  if (file === null || typeof file !== "object" || file.app !== "okpyeon" ||
      file.kind !== BACKUP_KIND || !Number.isInteger(file.v)) {
    return { state: null, error: "invalid" };
  }
  if (file.v > BACKUP_VERSION) return { state: null, error: "newer" };
  return { state: normalizeSavedState(file), error: null };
}

/** Whether the dictionary has an entry a saved item can name. */
function inDictionary({ kind, key }, data) {
  if (kind === "char") return hasOwn(data?.hanja?.chars, key) || hasOwn(data?.variants?.map, key);
  return hasOwn(kind === "native" ? data?.native?.words : data?.words?.words, key);
}

/**
 * Add a backup's words to the saved list. Nothing in the list is removed,
 * moved or renamed: an item already saved stays in its folder. A backup
 * folder is matched by name (the default folder by being the default), and
 * is made where the list has none, unless every item it held is saved
 * already. An item neither the list nor the dictionary has is left out and
 * counted: anybody can write such a file. A folder name over FOLDER_NAME_MAX is
 * shortened and counted. Past FOLDERS_MAX the words go to the default folder.
 * @returns {{state:object, added:number, already:number, unknown:number, shortened:number}}
 */
export function mergeBackup(state, backup, data) {
  const mine = normalizeSavedState(state);
  const seen = new Set(mine.items.map((item) => savedMapKey(item.kind, item.key)));
  const unseen = backup.items.filter((item) => !seen.has(savedMapKey(item.kind, item.key)));
  const fresh = unseen.filter((item) => inDictionary(item, data));
  const held = new Set(backup.items.map((item) => item.folderId));
  const needed = new Set(fresh.map((item) => item.folderId));
  const folders = mine.folders.slice();
  const folderFor = new Map([[DEFAULT_FOLDER_ID, DEFAULT_FOLDER_ID]]);
  let nextFolder = mine.nextFolder;
  let shortened = 0;
  for (const folder of backup.folders) {
    const { id } = folder;
    if (id === DEFAULT_FOLDER_ID) continue;
    const name = clip(folder.name, FOLDER_NAME_MAX);
    const same = folders.find((f) => f.name === folder.name || f.name === name);
    if (same) {
      folderFor.set(id, same.id);
      continue;
    }
    if (held.has(id) && !needed.has(id)) continue;
    if (folders.length >= FOLDERS_MAX) continue;
    folderFor.set(id, `f${nextFolder}`);
    folders.push({ id: `f${nextFolder}`, name });
    if (name !== folder.name) shortened += 1;
    nextFolder += 1;
  }
  const items = fresh.map((item, i) => ({
    ...item, id: `i${mine.nextItem + i}`, folderId: folderFor.get(item.folderId) ?? DEFAULT_FOLDER_ID,
  }));
  return {
    state: {
      ...mine, folders, items: [...mine.items, ...items],
      nextFolder, nextItem: mine.nextItem + items.length,
    },
    added: items.length,
    already: backup.items.length - unseen.length,
    unknown: unseen.length - items.length,
    shortened,
  };
}

/** The first valid token, else the default. */
function oneOf(value, allowed, fallback) {
  return typeof value === "string" && allowed.includes(value) ? value : fallback;
}

/** Valid tokens of a checkset, in the given order, deduped. A non-array resets. */
function manyOf(value, allowed, fallback) {
  if (!Array.isArray(value)) return [...fallback];
  const out = [];
  for (const token of value) {
    if (typeof token !== "string" || !allowed.includes(token) || out.includes(token)) {
      continue;
    }
    out.push(token);
  }
  // An emptied checkset is a legitimate user choice, so it is kept as-is.
  return out;
}

/**
 * Coerce anything into valid v1 settings (defaults + version fill).
 *
 * @param {*} raw whatever was in chrome.storage.local under "okpSettings"
 * @param {*} [savedState] when given, a defaultFolderId naming a folder that no
 *   longer exists resets to f0 (SPEC: deleting the default folder resets it)
 */
export function normalizeSettings(raw, savedState) {
  const src = raw !== null && typeof raw === "object" ? raw : {};
  const anki = src.anki !== null && typeof src.anki === "object" ? src.anki : {};

  let defaultFolderId =
    typeof src.defaultFolderId === "string" && src.defaultFolderId !== ""
      ? src.defaultFolderId
      : DEFAULT_FOLDER_ID;
  if (savedState !== undefined && savedState !== null) {
    const { folders } = normalizeSavedState(savedState);
    if (!folders.some((f) => f.id === defaultFolderId)) {
      defaultFolderId = DEFAULT_FOLDER_ID;
    }
  }

  return {
    v: SETTINGS_VERSION,
    defaultFolderId,
    language: oneOf(src.language, LANGUAGES, DEFAULT_SETTINGS.language),
    // A v2 record keeps its stored choice; anything older (every record
    // written while the default was off) and anything that is not a boolean
    // reads as the new default, on.
    nativeWords: src.v === SETTINGS_VERSION && typeof src.nativeWords === "boolean"
      ? src.nativeWords
      : DEFAULT_SETTINGS.nativeWords,
    // The readings toggles read on the same rule, independently.
    jaReadings: src.jaReadings === true,
    zhReadings: src.zhReadings === true,
    offSites: normalizeSites(src.offSites),
    // Anything but an explicit false reads as the default, on.
    recentLookups: src.recentLookups !== false,
    anki: {
      wordFront: oneOf(anki.wordFront, WORD_FIELDS, DEFAULT_SETTINGS.anki.wordFront),
      wordBack: manyOf(anki.wordBack, WORD_FIELDS, DEFAULT_SETTINGS.anki.wordBack),
      charFront: oneOf(anki.charFront, CHAR_FIELDS, DEFAULT_SETTINGS.anki.charFront),
      charBack: manyOf(anki.charBack, CHAR_FIELDS, DEFAULT_SETTINGS.anki.charBack),
    },
  };
}

/* ---------------------------------------------------------------------------
 * Popup off per site ADDENDUM (2026-10-26).
 * ------------------------------------------------------------------------- */

/** How many sites the list keeps. */
export const SITES_CAP = 500;

const HOST_NAME = /^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/;
const HOST_IPV6 = /^\[[0-9a-f:.]+\]$/;

/**
 * A typed site or URL as a bare host name, or "" when it is not one.
 * `https://www.Example.com/a`, `www.example.com` and `www.example.com:8080`
 * all give `www.example.com`. The URL parser decides, so a Korean domain
 * comes out in punycode, the form location.hostname has.
 */
export function normalizeSite(text) {
  if (typeof text !== "string") return "";
  let raw = text.trim().toLowerCase();
  if (raw === "" || /\s/.test(raw)) return "";
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(raw)) raw = `http://${raw}`;
  let host;
  try {
    host = new URL(raw).hostname;
  } catch {
    return "";
  }
  host = host.replace(/\.$/, "");
  return HOST_NAME.test(host) || HOST_IPV6.test(host) ? host : "";
}

/** A stored list, cleaned: usable hosts only, no duplicates, capped. */
export function normalizeSites(list) {
  const out = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const host = normalizeSite(entry);
    if (host === "" || out.includes(host)) continue;
    out.push(host);
    if (out.length >= SITES_CAP) break;
  }
  return out;
}

/** True when a listed site covers `hostname`: the host itself or a parent of it. */
export function siteIsOff(sites, hostname) {
  const host = typeof hostname === "string" ? hostname.toLowerCase() : "";
  if (host === "") return false;
  return (Array.isArray(sites) ? sites : []).some(
    (site) => typeof site === "string" && site !== "" &&
      (host === site || host.endsWith(`.${site}`))
  );
}

/**
 * Settings with `site` turned off (added to the list) or back on (removed).
 * Turning a site back on removes the entry that names it exactly.
 * @returns {{settings:object|null, site:string}} settings null when `site` is
 *   not a site name
 */
export function withSite(settings, site, off) {
  const host = normalizeSite(site);
  const current = normalizeSettings(settings);
  if (host === "") return { settings: null, site: "" };
  const sites = current.offSites.filter((entry) => entry !== host);
  if (off === true) sites.push(host);
  return { settings: { ...current, offSites: sites }, site: host };
}

/* ---------------------------------------------------------------------------
 * Recent lookups ADDENDUM (2026-10-26).
 * ------------------------------------------------------------------------- */

/** Schema version of the `okpRecent` record. */
export const RECENT_VERSION = 1;
/** How many entries the record keeps. */
export const RECENT_CAP = 20;
/** How many the empty sidebar lists. */
export const RECENT_SHOWN = 8;
/** The kinds an entry can be. */
export const RECENT_KINDS = ["word", "char", "native"];

function shortText(value, limit) {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

/** One entry, cleaned, or null when it has no usable kind or query. */
export function normalizeRecentEntry(raw) {
  if (raw === null || typeof raw !== "object") return null;
  if (!RECENT_KINDS.includes(raw.kind)) return null;
  const q = shortText(raw.q, 64).normalize("NFC");
  if (q === "") return null;
  return {
    kind: raw.kind,
    q,
    head: shortText(raw.head, 64) || q,
    sub: shortText(raw.sub, 120),
    gloss: shortText(raw.gloss, 240),
    at: Number.isFinite(raw.at) && raw.at >= 0 ? raw.at : 0,
  };
}

/** Anything into a valid record: usable entries, newest first, no repeats, capped. */
export function normalizeRecent(raw) {
  const src = raw !== null && typeof raw === "object" ? raw : {};
  const items = [];
  const seen = new Set();
  for (const entry of Array.isArray(src.items) ? src.items : []) {
    const clean = normalizeRecentEntry(entry);
    if (clean === null) continue;
    const identity = `${clean.kind}:${clean.q}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    items.push(clean);
    if (items.length >= RECENT_CAP) break;
  }
  return { v: RECENT_VERSION, items };
}

/**
 * The record with `entry` at the top, stamped `now`. A repeat (same kind and
 * q) moves up instead of appearing twice; the oldest fall off past the cap.
 * An unusable entry leaves the record as it was.
 */
export function addRecent(state, entry, now) {
  const current = normalizeRecent(state);
  const clean = normalizeRecentEntry(entry);
  if (clean === null) return current;
  clean.at = Number.isFinite(now) && now >= 0 ? now : 0;
  const rest = current.items.filter((item) => item.kind !== clean.kind || item.q !== clean.q);
  return { v: RECENT_VERSION, items: [clean, ...rest].slice(0, RECENT_CAP) };
}

/**
 * Save or unsave one identity. Identity is (kind, key): toggling an identity
 * that is already saved REMOVES it, wherever it sits, so duplicates cannot
 * exist. A new item lands in `defaultFolderId` (f0 when that folder is gone).
 *
 * @returns {{state:object, saved:boolean, item?:object}} `item` only on a save
 */
export function toggleItem(state, kind, key, defaultFolderId, now) {
  const next = normalizeSavedState(state);
  const validKind = savedKind(kind);
  const cleanKey = typeof key === "string" ? key.normalize("NFC") : "";
  if (validKind === null || cleanKey === "") return { state: next, saved: false };

  const index = next.items.findIndex(
    (item) => item.kind === validKind && item.key === cleanKey
  );
  if (index !== -1) {
    const items = next.items.filter((_, i) => i !== index);
    return { state: { ...next, items }, saved: false };
  }

  const folderId = next.folders.some((f) => f.id === defaultFolderId)
    ? defaultFolderId
    : DEFAULT_FOLDER_ID;
  const item = {
    id: `i${next.nextItem}`,
    kind: validKind,
    key: cleanKey,
    folderId,
    addedAt: Number.isFinite(now) && now >= 0 ? now : 0,
  };
  return {
    state: { ...next, items: [...next.items, item], nextItem: next.nextItem + 1 },
    saved: true,
    item,
  };
}

/**
 * Saved-state of a batch of identities, for the one batched savedCheck a
 * render pass sends. Every requested key gets a boolean.
 *
 * @param {object} state saved state
 * @param {Array<{kind:string, key:string}>} keys
 * @returns {Record<string, boolean>} keyed "c:<key>" / "w:<key>" / "n:<key>"
 */
export function checkKeys(state, keys) {
  const next = normalizeSavedState(state);
  const saved = new Set(next.items.map((item) => savedMapKey(item.kind, item.key)));
  const out = {};
  for (const entry of Array.isArray(keys) ? keys : []) {
    if (entry === null || typeof entry !== "object") continue;
    const kind = savedKind(entry.kind);
    const key = typeof entry.key === "string" ? entry.key.normalize("NFC") : "";
    if (kind === null || key === "") continue;
    const mapKey = savedMapKey(kind, key);
    out[mapKey] = saved.has(mapKey);
  }
  return out;
}

/** The error for a name over FOLDER_NAME_MAX; the saved view words it. */
export const FOLDER_NAME_LONG = "folder name too long";

/**
 * Add a folder. Ids come from the state's monotonic counter, so a deleted
 * folder's id is never reused.
 * @returns {{state:object, folder:object|null, error:string|null}}
 */
export function createFolder(state, name) {
  const next = normalizeSavedState(state);
  const clean = typeof name === "string" ? name.trim() : "";
  if (clean === "") return { state: next, folder: null, error: "folder name required" };
  if (clean !== clip(clean, FOLDER_NAME_MAX)) return { state: next, folder: null, error: FOLDER_NAME_LONG };
  const folder = { id: `f${next.nextFolder}`, name: clean };
  return {
    state: {
      ...next,
      folders: [...next.folders, folder],
      nextFolder: next.nextFolder + 1,
    },
    folder,
    error: null,
  };
}

/**
 * Rename a folder. f0 may be renamed, but never to an empty name — it is the
 * one folder that must always be nameable in the UI.
 * @returns {{state:object, folder:object|null, error:string|null}}
 */
export function renameFolder(state, id, name) {
  const next = normalizeSavedState(state);
  const clean = typeof name === "string" ? name.trim() : "";
  const index = next.folders.findIndex((f) => f.id === id);
  if (index === -1) return { state: next, folder: null, error: "no such folder" };
  if (clean === "") return { state: next, folder: null, error: "folder name required" };
  if (clean !== next.folders[index].name && clean !== clip(clean, FOLDER_NAME_MAX)) {
    return { state: next, folder: null, error: FOLDER_NAME_LONG };
  }
  const folder = { id: next.folders[index].id, name: clean };
  const folders = next.folders.slice();
  folders[index] = folder;
  return { state: { ...next, folders }, folder, error: null };
}

/**
 * Delete a folder and move its items to f0. f0 itself cannot be deleted.
 * @returns {{state:object, moved:number, error:string|null}} moved = items rehomed
 */
export function deleteFolder(state, id) {
  const next = normalizeSavedState(state);
  if (id === DEFAULT_FOLDER_ID) {
    return { state: next, moved: 0, error: "the default folder cannot be deleted" };
  }
  if (!next.folders.some((f) => f.id === id)) {
    return { state: next, moved: 0, error: "no such folder" };
  }
  let moved = 0;
  const items = next.items.map((item) => {
    if (item.folderId !== id) return item;
    moved += 1;
    return { ...item, folderId: DEFAULT_FOLDER_ID };
  });
  return {
    state: { ...next, folders: next.folders.filter((f) => f.id !== id), items },
    moved,
    error: null,
  };
}

/**
 * Move the given item ids into one folder.
 * @returns {{state:object, moved:number, error:string|null}} moved counts items
 *   whose folder actually changed (a move into the current folder counts 0)
 */
export function moveItems(state, ids, folderId) {
  const next = normalizeSavedState(state);
  if (!next.folders.some((f) => f.id === folderId)) {
    return { state: next, moved: 0, error: "no such folder" };
  }
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  let moved = 0;
  const items = next.items.map((item) => {
    if (!wanted.has(item.id) || item.folderId === folderId) return item;
    moved += 1;
    return { ...item, folderId };
  });
  return { state: { ...next, items }, moved, error: null };
}

/**
 * Remove the given item ids.
 * @returns {{state:object, removed:number}}
 */
export function removeItems(state, ids) {
  const next = normalizeSavedState(state);
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  const items = next.items.filter((item) => !wanted.has(item.id));
  return { state: { ...next, items }, removed: next.items.length - items.length };
}

/**
 * Resolve an export selection to items, in saved order. Explicit ids win over
 * folders, folders over `all`; an empty selection exports nothing (the caller,
 * not this module, decides that "nothing checked" means the current filter).
 *
 * @param {object} state saved state
 * @param {{ids?:string[], folderIds?:string[], all?:boolean}} selection
 * @returns {object[]} items
 */
export function resolveExportSelection(state, selection) {
  const next = normalizeSavedState(state);
  const sel = selection !== null && typeof selection === "object" ? selection : {};
  const ids = Array.isArray(sel.ids) ? sel.ids.filter((v) => typeof v === "string") : [];
  if (ids.length > 0) {
    const wanted = new Set(ids);
    return next.items.filter((item) => wanted.has(item.id));
  }
  const folderIds = Array.isArray(sel.folderIds)
    ? sel.folderIds.filter((v) => typeof v === "string")
    : [];
  if (folderIds.length > 0) {
    const wanted = new Set(folderIds);
    return next.items.filter((item) => wanted.has(item.folderId));
  }
  return sel.all === true ? next.items.slice() : [];
}

/** Merge the glosses of every homograph sense, in order, deduped. */
function mergeGlosses(senses) {
  const out = [];
  for (const sense of senses) {
    for (const gloss of Array.isArray(sense.glosses) ? sense.glosses : []) {
      if (typeof gloss !== "string" || gloss === "" || out.includes(gloss)) continue;
      out.push(gloss);
    }
  }
  return out;
}

/**
 * Korean language mode ADDENDUM: the ko.json entry for one key of one table,
 * riding WHOLE onto the row (the attachKo rule). The tables are empty unless
 * the caller loaded ko.json, which the worker does only under 한국어.
 */
function koEntryFor(table, key) {
  if (typeof key !== "string" || !hasOwn(table, key)) return null;
  const entry = table[key];
  return entry !== null && typeof entry === "object" ? entry : null;
}

/**
 * words.json entry -> display row, or null when the spelling is unknown. A
 * spelling with two readings has a card for each (經濟 is 경제, and 갱제 in
 * dialect), and the row is the first one's: its hangul with its own meanings.
 */
function joinWord(item, wordTable, koWords) {
  if (!hasOwn(wordTable, item.key)) return null;
  const raw = wordTable[item.key];
  const readings = (Array.isArray(raw) ? raw : [raw]).filter(
    (sense) => sense !== null && typeof sense === "object"
  );
  if (readings.length === 0) return null;
  const senses = readings.filter((sense) => sense.hangul === readings[0].hangul);
  const row = {
    ...item,
    hangul: typeof senses[0].hangul === "string" ? senses[0].hangul : "",
    glosses: mergeGlosses(senses),
  };
  // rare only when EVERY sense is rare, matching lookup.js's join semantics.
  if (senses.every((sense) => sense.rare === true)) row.rare = true;
  if (senses.every((sense) => sense.lessCommon === true)) row.lessCommon = true;
  const ko = koEntryFor(koWords ?? {}, item.key);
  if (ko !== null) row.ko = ko;
  return row;
}

/** hanja.json entry -> display row, or null when the glyph is unknown. */
function joinChar(item, charTable, variantMap, sinoTable, koChars) {
  let key = item.key;
  let entry = hasOwn(charTable, key) ? charTable[key] : null;
  if (entry === null && hasOwn(variantMap, item.key)) {
    // Saved keys are canonical, but a variant key from an older save (or a
    // data rebuild that moved a glyph) still resolves rather than going missing.
    key = variantMap[item.key];
    entry = hasOwn(charTable, key) ? charTable[key] : null;
  }
  if (entry === null || typeof entry !== "object") return null;
  const row = {
    ...item,
    eumhun: Array.isArray(entry.eumhun) ? entry.eumhun : [],
    readings: Array.isArray(entry.readings) ? entry.readings : [],
    glosses: Array.isArray(entry.glosses) ? entry.glosses : [],
  };
  if (typeof entry.lvl === "string" && entry.lvl !== "") row.lvl = entry.lvl;
  // Sibling Sino readings ADDENDUM: the sino entry rides WHOLE onto the row
  // (attachSino's rule), keyed by the same canonical glyph the char join
  // resolved. The table is empty unless the caller loaded sino.json.
  const sino = hasOwn(sinoTable, key) ? sinoTable[key] : null;
  if (sino !== null && typeof sino === "object") row.sino = sino;
  // The Korean entry keys by the same resolved canonical glyph.
  const ko = koEntryFor(koChars ?? {}, key);
  if (ko !== null) row.ko = ko;
  return row;
}

/**
 * native.json entries -> display row, or null when the headword is unknown.
 * The row's hangul is the word itself; a hybrid also carries its mixed
 * spelling (`mixed`: 願하다 for 원하다). A hangul that is several words has the
 * spelling of each (支援하다, 志願하다) and `words`: every spelling with its own
 * meanings, in card order.
 */
function joinNative(item, nativeTable, koNatives) {
  const raw = hasOwn(nativeTable, item.key) ? nativeTable[item.key] : null;
  const entries = (Array.isArray(raw) ? raw : []).filter(
    (entry) => entry !== null && typeof entry === "object"
  );
  if (entries.length === 0) return null;
  const koKeys = nativeKoKeys(item.key, entries);
  const mixedOf = (entry) => {
    const parts = Array.isArray(entry.parts) ? entry.parts : [];
    return parts.some((part) => typeof part?.hanja === "string")
      ? parts.map((part) => part?.hanja ?? part?.hangul ?? "").join("") : "";
  };
  const first = entries.map(mixedOf).find((mixed) => mixed !== "") ?? item.key;
  const words = new Map();
  entries.forEach((entry, i) => {
    // An entry without hanja is a word of its own when it is native or
    // borrowed, or not the first of its part of speech (the card's rule).
    const own = entry.origin === "native" || entry.origin === "loan" ||
      koKeys[i] !== `${item.key}|${entry.pos}`;
    const mixed = mixedOf(entry) || (own ? item.key : first);
    if (!words.has(mixed)) words.set(mixed, []);
    words.get(mixed).push({ entry, ko: koEntryFor(koNatives ?? {}, koKeys[i]) });
  });
  const joined = (rows) => {
    const out = { glosses: mergeGlosses(rows.map((row) => row.entry)) };
    // One Korean entry per row, in card order.
    const kos = rows.map((row) => row.ko).filter((ko) => ko !== null && Array.isArray(ko.d));
    if (kos.length > 0) out.ko = { ...kos[0], d: kos.flatMap((ko) => ko.d) };
    return out;
  };
  const row = { ...item, hangul: item.key, ...joined([...words.values()].flat()) };
  if (words.size > 1 || first !== item.key) row.mixed = [...words.keys()].join(ENTRY_SEPARATOR);
  if (words.size > 1) {
    row.words = [...words].map(([mixed, rows]) => ({ mixed, ...joined(rows) }));
  }
  return row;
}

/**
 * Join identity-only saved items against live data (the worker's cache), the
 * same shape background.js's getData() returns. An item whose entry is gone
 * from the dictionary becomes a `{missing:true}` row rather than vanishing —
 * the saved view says so, and the exporter skips and counts it.
 *
 * `data.sino` is optional (sibling Sino readings ADDENDUM): when the caller
 * loaded sino.json, char rows carry their whole sino entry; without it the
 * rows simply have none, and every sino field renders empty.
 *
 * `data.ko` is optional too (Korean language mode ADDENDUM): when the caller
 * loaded ko.json, word and char rows the tables know carry their whole
 * Korean entry, and the definitions field emits it; without it the field
 * emits the English definitions.
 *
 * @param {object[]} items saved items
 * `data.native` is optional the same way: the caller loads native.json only
 * when a native word is saved.
 *
 * @param {{hanja:object, words:object, variants:object, native?:object, sino?:object, ko?:object}} data
 * @returns {object[]} display rows, one per item, in the given order
 */
export function joinItems(items, data) {
  const charTable = data?.hanja?.chars ?? {};
  const wordTable = data?.words?.words ?? {};
  const variantMap = data?.variants?.map ?? {};
  const sinoTable = data?.sino?.chars ?? {};
  const koWords = data?.ko?.words ?? {};
  const koChars = data?.ko?.chars ?? {};
  const nativeTable = data?.native?.words ?? {};
  const koNatives = data?.ko?.natives ?? {};
  const out = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (item === null || typeof item !== "object") continue;
    const row =
      item.kind === "char"
        ? joinChar(item, charTable, variantMap, sinoTable, koChars)
        : item.kind === "native"
          ? joinNative(item, nativeTable, koNatives)
          : joinWord(item, wordTable, koWords);
    out.push(row === null ? { ...item, missing: true } : row);
  }
  return out;
}

/**
 * Sibling Sino readings ADDENDUM: one language's readings as text, exactly
 * what the display line shows minus its markers and eum tooltips: the pairs'
 * readings in baked order (the cap and the order live in sino.json; nothing
 * here sorts or trims), joined with the language's separator. A char without
 * readings in the language renders empty, never a placeholder.
 */
function sinoReadingsText(sino, lang) {
  const pairs =
    sino !== null && typeof sino === "object" && Array.isArray(sino[lang])
      ? sino[lang]
      : [];
  return pairs
    .map((pair) => (Array.isArray(pair) && typeof pair[0] === "string" ? pair[0] : ""))
    .filter((reading) => reading !== "")
    .join(lang === "ja" ? JA_READING_SEPARATOR : ZH_READING_SEPARATOR);
}

/** SPEC: definitions render as one numbered string over ALL glosses. */
function numberedDefs(glosses) {
  return (Array.isArray(glosses) ? glosses : [])
    .filter((gloss) => typeof gloss === "string" && gloss !== "")
    .map((gloss, i) => `${i + 1}. ${gloss}`)
    .join("; ");
}

/** Korean language mode ADDENDUM: the Korean senses joined with " / ". */
const KO_SENSE_SEPARATOR = " / ";

/**
 * The definitions field: what the card shows. The Korean senses when the row
 * carries a usable Korean entry (only rows joined under 한국어 can), the
 * English definitions otherwise. A hangul that is several words has each
 * word's spelling before its meanings.
 */
function definitionsText(row) {
  if (Array.isArray(row.words)) {
    return row.words.map((word) => `${word.mixed} ${definitionsText(word)}`)
      .join(KO_SENSE_SEPARATOR);
  }
  const senses = row.ko !== null && typeof row.ko === "object" && Array.isArray(row.ko.d)
    ? row.ko.d.filter((sense) => typeof sense === "string" && sense !== "")
    : [];
  return senses.length > 0 ? senses.join(KO_SENSE_SEPARATOR) : numberedDefs(row.glosses);
}

/** One Anki field token rendered from a joined row. */
function fieldValue(row, token, text) {
  switch (token) {
    // "key" is not an Anki token: it is how the CSV asks for the same value
    // under a kind-neutral name. A native word stands in the hanja field as
    // itself, a hybrid in its mixed spelling (願하다), and two words written
    // alike as both (支援하다, 志願하다).
    case "hanja":
      if (typeof row.mixed === "string") return row.mixed;
      return typeof row.key === "string" ? row.key : "";
    case "char":
    case "key":
      return typeof row.key === "string" ? row.key : "";
    case "hangul":
      return typeof row.hangul === "string" ? row.hangul : "";
    case "eumhun":
      return (Array.isArray(row.eumhun) ? row.eumhun : [])
        .map((e) => `${e?.hun ?? ""} ${e?.eum ?? ""}`.trim())
        .filter((text) => text !== "")
        .join(ENTRY_SEPARATOR);
    case "readings":
      return (Array.isArray(row.readings) ? row.readings : [])
        .filter((r) => typeof r === "string" && r !== "")
        .join(ENTRY_SEPARATOR);
    case "defs":
      return definitionsText(row);
    case "lvl":
      return typeof row.lvl === "string" ? text[`level_${row.lvl}`] ?? row.lvl : "";
    case "ja":
    case "zh":
      return sinoReadingsText(row.sino, token);
    default:
      return "";
  }
}

/**
 * CSV-style quoting: a field carrying a tab, a newline or a double quote is
 * wrapped in double quotes with the inner quotes doubled. Anki's TSV importer
 * reads exactly this.
 */
function tsvField(value) {
  return /[\t\n\r"]/.test(value) ? `"${value.split('"').join('""')}"` : value;
}

/**
 * The folder's name, falling back to its id so nothing silently disappears.
 * Shared by both exporters.
 */
function folderName(folderId, folders) {
  const found = (Array.isArray(folders) ? folders : []).find(
    (folder) => folder !== null && typeof folder === "object" && folder.id === folderId
  );
  if (found && typeof found.name === "string" && found.name !== "") return found.name;
  return typeof folderId === "string" ? folderId : "";
}

/**
 * A folder name as an Anki tag: whitespace separates tags in Anki, so every
 * whitespace run collapses to a single underscore ("HSK words  2" ->
 * "HSK_words_2"). Leading and trailing whitespace goes first, so a name never
 * turns into a tag that starts or ends with "_".
 */
function ankiTag(name) {
  return name.trim().replace(/\s+/g, "_");
}

/**
 * Build the Anki import file: three header directives, then Front TAB Back TAB
 * Tag per item. The tag is the item's folder, so the folders survive the trip
 * into Anki. Missing rows are skipped (the caller counts them for the
 * "skipped" report). Back fields are joined with " · ", empty ones dropped.
 *
 * @param {object[]} joinedRows rows from joinItems
 * @param {*} settings settings record (normalized here, so raw is fine)
 * @param {Array<{id:string, name:string}>} [folders] folder list, for the tag
 * @param {object} [text] EXPORT_TEXT in the interface language
 * @returns {string}
 */
export function buildAnkiTsv(joinedRows, settings, folders, text = EXPORT_TEXT) {
  const { anki } = normalizeSettings(settings);
  const lines = ["#separator:tab", "#html:false", "#tags column:3"];
  for (const row of Array.isArray(joinedRows) ? joinedRows : []) {
    if (row === null || typeof row !== "object" || row.missing === true) continue;
    const isChar = row.kind === "char";
    const front = fieldValue(row, isChar ? anki.charFront : anki.wordFront, text);
    const back = (isChar ? anki.charBack : anki.wordBack)
      .map((token) => fieldValue(row, token, text))
      // A native word's hanja and hangul fields are the same text; the back
      // does not repeat the front.
      .filter((value) => value !== "" && !(row.kind === "native" && value === front))
      .join(FIELD_SEPARATOR);
    const tag = ankiTag(folderName(row.folderId, folders));
    lines.push(`${tsvField(front)}\t${tsvField(back)}\t${tsvField(tag)}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * A spreadsheet runs a cell that starts with = + - or @ (Excel in East Asia
 * also takes the wide forms), so such a cell gets an apostrophe in front. A
 * cell that already starts with apostrophes and one of those gets one more,
 * so taking one off always gives the text back.
 */
const FORMULA_START = /^'*[=+\-@＝＋－＠\t\r]/;

/**
 * RFC-4180 quoting: a field carrying a comma, a quote or a line break is
 * wrapped in double quotes with the inner quotes doubled.
 */
function csvField(value) {
  const cell = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(cell) ? `"${cell.split('"').join('""')}"` : cell;
}

/**
 * addedAt -> YYYY-MM-DD, the day it was where the reader is (the filename's
 * day too). A missing or unusable stamp renders empty.
 */
function isoDate(addedAt) {
  if (!Number.isFinite(addedAt) || addedAt <= 0) return "";
  const date = new Date(addedAt);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Build the CSV export: a full-data spreadsheet, independent of the Anki field
 * settings — every column is always written, so the file is a complete record
 * of what was saved. Header row first, then one row per item in CSV_COLUMNS
 * order. Missing rows are skipped (the caller counts them), exactly like
 * buildAnkiTsv. Lines end with LF, like the Anki file. The japanese/chinese
 * columns hold values only when the caller joined sino data in (the worker
 * loads sino.json for an export only when a charBack field asks for it).
 *
 * @param {object[]} joinedRows rows from joinItems
 * @param {Array<{id:string, name:string}>} folders folder list, for the name column
 * @param {object} [text] EXPORT_TEXT in the interface language
 * @returns {string}
 */
export function buildCsv(joinedRows, folders, text = EXPORT_TEXT) {
  const lines = [CSV_COLUMNS.map((column) => csvField(text[`csv_${column}`])).join(",")];
  for (const row of Array.isArray(joinedRows) ? joinedRows : []) {
    if (row === null || typeof row !== "object" || row.missing === true) continue;
    const cells = [
      text[`csv_kind_${savedKind(row.kind) ?? "word"}`],
      fieldValue(row, "key", text),
      fieldValue(row, "hangul", text),
      fieldValue(row, "eumhun", text),
      fieldValue(row, "readings", text),
      fieldValue(row, "defs", text),
      fieldValue(row, "lvl", text),
      // The sino columns follow the full-data rule like every other column:
      // always written, empty when the row carries no loaded sino entry.
      fieldValue(row, "ja", text),
      fieldValue(row, "zh", text),
      folderName(row.folderId, folders),
      isoDate(row.addedAt),
    ];
    lines.push(cells.map(csvField).join(","));
  }
  return `${lines.join("\n")}\n`;
}
