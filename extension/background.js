/**
 * Okpyeon: the MV3 service worker.
 *
 * Thin chrome.* glue only: all lookup logic lives in ./lookup.js so it stays
 * unit-testable in plain Node. Registered with "type": "module" in
 * manifest.json so this import works.
 */

import {
  buildFullCompounds,
  buildNativeEntryMatches,
  buildOmniboxSuggestions,
  buildReadingIndex,
  buildUsedIn,
  isLevel,
  lookup,
  nativeKoKeys,
  toErrorMessage,
  wordAt,
} from "./lookup.js";
import {
  DEFAULT_FOLDER_ID,
  DEFAULT_FOLDER_NAME,
  EXPORT_TEXT,
  FOLDER_NAME_LONG,
  FOLDER_NAME_MAX,
  SETTINGS_VERSION,
  addRecent,
  buildAnkiTsv,
  buildBackup,
  buildCsv,
  checkKeys,
  createFolder,
  deleteFolder,
  joinItems,
  mergeBackup,
  moveItems,
  normalizeRecent,
  normalizeRecentEntry,
  normalizeSavedState,
  normalizeSettings,
  readBackup,
  removeItems,
  renameFolder,
  repairRecentKeys,
  repairSavedKeys,
  resolveExportSelection,
  toggleItem,
  withSite,
} from "./saved.js";

const DATA_FILES = {
  hanja: "data/hanja.json",
  words: "data/words.json",
  variants: "data/variants.json",
  // Decomposition ADDENDUM: display glyph + click target per character.
  decomp: "data/decomp.json",
};
// Romanized search v2 ADDENDUM: rr.json is gone from the load set. The
// romanization interpreter is a generator (extension/deromanize.js) reached
// through lookup.js; the worker fetches no index for it.

/**
 * Native words ADDENDUM: native.json is NOT in DATA_FILES on purpose. It has
 * its own lazy cache below and is fetched on the first native-flagged request
 * only: never at startup, never for an unflagged request, so the Sino path
 * never pays for it.
 */
const NATIVE_DATA_FILE = "data/native.json";

/**
 * Sibling Sino readings ADDENDUM: sino.json follows native.json's lazy
 * pattern, not DATA_FILES. It is fetched on the first sino-flagged request
 * only (flag set by the client when either readings toggle is on; the worker
 * stays stateless about the toggles), so unflagged traffic never pays for it.
 */
const SINO_DATA_FILE = "data/sino.json";

/**
 * Korean language mode ADDENDUM: ko.json follows the same lazy pattern. It
 * is fetched on the first ko-flagged request only (the client sets the flag
 * exactly when the language setting is 한국어; the worker stays stateless
 * about the setting), so English-mode traffic never pays for it.
 */
const KO_DATA_FILE = "data/ko.json";

/**
 * Firefox ADDENDUM: ko.json's natives table lives in its own file, because
 * Mozilla's store linter refuses text files over 5 MB and the combined file
 * was 6.5 MB. getKo fetches the files and merges them, so guardKo and everything
 * after it see the one object they always did.
 */
const KO_NATIVES_DATA_FILE = "data/ko-natives.json";
/**
 * The definitions of the words that have no English one, in a third file. The
 * English interface shows these and reads no other.
 */
const KO_WORDS_DATA_FILE = "data/ko-words.json";
/** The people of words.json, apart from it because of Firefox's 5 MB. */
const KO_PEOPLE_DATA_FILE = "data/ko-people.json";

/**
 * Shape guard for native.json: a bundle without the file must leave flagged
 * lookups working, with the native table simply empty. `maxLen` passes
 * through only as an integer; lookup.js falls back otherwise.
 * The `words` table is the file's own object, entries untouched, so a
 * field the guard was never taught about (pos "name", `origin`, the lemma
 * frequency `f` the deconjugation gate orders by) reaches lookup.js as
 * written. Deconjugation ADDENDUM: a native match's `form` (the conjugated
 * surface a lemma was reached through) is minted by lookup.js from the
 * run's own syllables, never read off an entry, so a `form` field on a
 * table entry never reaches the wire; the response path below carries the
 * match objects as lookup.js built them.
 */
export function guardNative(raw) {
  const n = raw !== null && typeof raw === "object" ? raw : {};
  const words = n.words !== null && typeof n.words === "object" ? n.words : {};
  const out = { version: 1, words };
  if (Number.isInteger(n.maxLen)) out.maxLen = n.maxLen;
  return out;
}

/**
 * Shape guard for sino.json, with guardNative's lesson applied: the raw
 * record is SPREAD through, never rebuilt field by field, so every schema
 * field, the per-char [reading, eum] pair arrays above all, survives the
 * one path only the real worker exercises (a guard that rebuilds the object
 * drops fields there and nowhere a fixture-driven test would look). Only
 * `chars` is defended: a bundle without the file, or with junk in it, leaves
 * flagged lookups working with the table simply empty.
 */
export function guardSino(raw) {
  const s = raw !== null && typeof raw === "object" ? raw : {};
  const chars = s.chars !== null && typeof s.chars === "object" ? s.chars : {};
  // Word-level sibling readings ADDENDUM: the `words` table is defended the
  // way `chars` is, so junk there costs only the word lines.
  const words = s.words !== null && typeof s.words === "object" && !Array.isArray(s.words)
    ? s.words : {};
  return { ...s, version: 1, chars, words };
}

/**
 * Korean language mode ADDENDUM: shape guard for ko.json, in the guardSino
 * idiom: the raw record is SPREAD through, never rebuilt, so every schema
 * field survives the one path only the real worker exercises. The three
 * tables are defended individually: a bundle without the file, or with junk
 * in any table, leaves flagged lookups working with that table empty.
 */
export function guardKo(raw) {
  const k = raw !== null && typeof raw === "object" ? raw : {};
  const table = (t) => (t !== null && typeof t === "object" && !Array.isArray(t) ? t : {});
  return { ...k, version: 1, words: table(k.words), natives: table(k.natives), chars: table(k.chars) };
}

const hasOwn = (obj, key) =>
  obj !== null && obj !== undefined &&
  Object.prototype.hasOwnProperty.call(obj, key);

/**
 * Shape guard for decomp.json, in the guardNative spirit: a bundle without the
 * file (or with an older one) must leave lookups working, with the feature
 * simply absent.
 */
export function guardDecomp(raw) {
  const d = raw !== null && typeof raw === "object" ? raw : {};
  const parts = d.parts !== null && typeof d.parts === "object" ? d.parts : {};
  // Phonetic components ADDENDUM: `phon` passes through EXPLICITLY, the
  // guardNative trap again: a guard that rebuilds the record drops the
  // sibling map, and only the real worker path would ever notice.
  const phon = d.phon !== null && typeof d.phon === "object" ? d.phon : {};
  return { v: 1, parts: d.v === 1 ? parts : {}, phon: d.v === 1 ? phon : {} };
}

/**
 * The reading a joined row shows for one hanja.json entry. Some entries carry
 * an empty `eumhun` list and a non-empty `readings` array (或 reads 혹 with no
 * hun recorded); without the fallback those rows would render as a bare gloss.
 * The first eumhun pair still wins whenever there is one.
 */
function joinReading(entry) {
  const pair = (Array.isArray(entry.eumhun) ? entry.eumhun : [])[0];
  if (pair && typeof pair === "object") {
    return {
      hun: typeof pair.hun === "string" ? pair.hun : "",
      eum: typeof pair.eum === "string" ? pair.eum : "",
    };
  }
  const eum = (Array.isArray(entry.readings) ? entry.readings : [])[0];
  return { hun: "", eum: typeof eum === "string" ? eum : "" };
}

/**
 * Decomposition ADDENDUM: turn one emitted row into the response row the
 * renderer draws. Emitted rows are [g], [g,t], [g,null] or [g,null,name];
 * a row is clickable when its length is 1 or slot 2 is a string. The target's
 * eumhun and gloss are joined HERE because the content script has no access to
 * hanja.json, and a target with no entry degrades to an inert row rather than
 * a click that would land nowhere.
 */
function decompRow(row, hanjaTable) {
  if (!Array.isArray(row)) return null;
  const g = typeof row[0] === "string" ? row[0] : "";
  if (!g) return null;
  const clickable = row.length === 1 || typeof row[1] === "string";
  if (!clickable) {
    const out = { g };
    if (typeof row[2] === "string" && row[2] !== "") out.name = row[2];
    return out;
  }
  const t = typeof row[1] === "string" ? row[1] : g;
  const entry = hasOwn(hanjaTable, t) ? hanjaTable[t] : null;
  if (!entry || typeof entry !== "object") return { g };
  const reading = joinReading(entry);
  return {
    g,
    t,
    hun: reading.hun,
    eum: reading.eum,
    gloss: (Array.isArray(entry.glosses) ? entry.glosses : [])[0] ?? "",
  };
}

/** Hang `parts` on every char match the decomposition table knows about. */
export function attachDecomp(result, data) {
  if (!result || result.ok !== true || !Array.isArray(result.matches)) return result;
  const table = data.decomp.parts;
  const phonTable =
    data.decomp.phon !== null && typeof data.decomp.phon === "object"
      ? data.decomp.phon
      : {};
  // hanja.json is {chars, version}; the join reads the chars table, the same
  // reach-through lookup.js does. Passing the whole file would miss every
  // target and silently degrade every part to an inert glyph.
  const charTable = (data.hanja && data.hanja.chars) || {};
  for (const match of result.matches) {
    if (!match || match.kind !== "char") continue;
    const char = typeof match.canonical === "string" ? match.canonical : "";
    if (!char || !hasOwn(table, char)) continue;
    const rows = table[char];
    if (!Array.isArray(rows)) continue;
    const joined = rows.map((row) => decompRow(row, charTable));
    // Phonetic components ADDENDUM: the pin indexes the EMITTED rows, so the
    // flag lands on the mapped array BEFORE the filter (a row dropped ahead
    // of the pin would shift every filtered index). A pinned row that
    // degraded to an inert {g} is never flagged: the UI claims only what
    // resolved to a dictionary entry.
    if (hasOwn(phonTable, char)) {
      const pinned = joined[phonTable[char]];
      if (pinned && typeof pinned.t === "string") pinned.phon = true;
    }
    const parts = joined.filter(Boolean);
    if (parts.length) match.parts = parts;
  }
  return result;
}

/**
 * Sibling Sino readings ADDENDUM: hang the char's sino.json entry on every
 * char match the table knows about, in the attachDecomp pattern. The entry
 * rides WHOLE (both language keys, [reading, eum] pairs untouched) because
 * alignment and display order are baked at build time and the renderer never
 * sorts, so there is nothing to join or reshape here.
 */
export function attachSino(result, sino) {
  if (!result || result.ok !== true || !Array.isArray(result.matches)) return result;
  const table =
    sino !== null && typeof sino === "object" &&
    sino.chars !== null && typeof sino.chars === "object"
      ? sino.chars
      : {};
  // Word-level sibling readings ADDENDUM: word matches get the words
  // table's entry ({ja, jn, zh}) as `sinoWord`, keyed by the canonical
  // spelling, on the same flagged path. A homograph group's matches each
  // carry their own spelling's entry, so a spelling swap swaps the line.
  const words =
    sino !== null && typeof sino === "object" &&
    sino.words !== null && typeof sino.words === "object"
      ? sino.words
      : {};
  for (const match of result.matches) {
    if (!match) continue;
    if (match.kind === "word") {
      const key = typeof match.canonical === "string" ? match.canonical : "";
      if (!key || !hasOwn(words, key)) continue;
      const entry = words[key];
      if (entry && typeof entry === "object") match.sinoWord = entry;
      continue;
    }
    if (match.kind !== "char") continue;
    const char = typeof match.canonical === "string" ? match.canonical : "";
    if (!char || !hasOwn(table, char)) continue;
    const entry = table[char];
    if (!entry || typeof entry !== "object") continue;
    match.sino = entry;
  }
  return result;
}

/**
 * Korean language mode ADDENDUM: the ko.json entry ({d, s, by}) for one key of
 * one table, or null. The entry rides WHOLE, attachSino's rule: the renderer
 * reads `d` and composes the source link from `s`, and nothing here reshapes
 * either.
 */
function koEntry(table, key) {
  if (typeof key !== "string" || key === "" || !hasOwn(table, key)) return null;
  const entry = table[key];
  return entry !== null && typeof entry === "object" ? entry : null;
}

/**
 * Korean language mode ADDENDUM: hang `ko` on every ROW the worker already
 * joined an English gloss for, so the renderer never needs data access.
 * `kind` names the table the rows key into: "word" rows carry a `hanja`
 * spelling (compound, used-in, and component-word rows), "char" rows carry
 * a `char` (reading-list and part-of rows) or, for joined decomposition
 * parts, a target `t`. Rows the table lacks get NO field, not an empty one.
 */
export function attachKoRows(rows, ko, kind) {
  if (!Array.isArray(rows)) return rows;
  const guarded = guardKo(ko);
  const table = kind === "char" ? guarded.chars : guarded.words;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const key = kind === "char"
      ? (typeof row.char === "string" ? row.char : row.t)
      : row.hanja;
    const entry = koEntry(table, key);
    if (entry !== null) row.ko = entry;
  }
  return rows;
}

/**
 * Korean language mode ADDENDUM: hang the ko.json entry on the SAME match
 * objects, in the attachSino idiom. Word matches key into `words` by their
 * canonical spelling, char matches into `chars` by the canonical glyph (the
 * same key a nested component card renders from), reading candidates into
 * `chars`, and native matches into `natives` by nativeKoKeys (a place
 * entry's pos is "name", so "서울|name" is a key like any other). The rows a
 * match carries (inline compounds, component-word parts, joined
 * decomposition parts) go through attachKoRows, so every gloss-bearing row
 * in a response has its Korean sense beside it. Deconjugation ADDENDUM: a
 * match reached through a conjugated form still keys by its lemma ("먹다|verb"
 * for the 먹었어 match), so the lemma's definition rides the form-derived
 * match; the surface has no definition of its own and `form` is left as is.
 * Hybrid parts ADDENDUM (row glosses): a hybrid match's part rows are rows
 * like any other. A hanja part (加工 in 가공되다) keys into `words` by its
 * hanja through attachKoRows; a native part (되다) keys into `natives` by the
 * "hangul|pos" of the entry its glosses came from, the `pos` the lookup put
 * on the row. A part the tables lack stays bare.
 */
export function attachKo(result, ko) {
  if (!result || result.ok !== true) return result;
  const guarded = guardKo(ko);
  for (const match of Array.isArray(result.matches) ? result.matches : []) {
    if (!match || typeof match !== "object") continue;
    if (match.kind === "word") {
      const entry = koEntry(guarded.words, match.canonical);
      if (entry !== null) match.ko = entry;
      attachKoRows(match.parts, guarded, "word");
    } else if (match.kind === "char") {
      const entry = koEntry(guarded.chars, match.canonical);
      if (entry !== null) match.ko = entry;
      // The inline compound rows are hanja.json's OWN row objects, shared by
      // every lookup of the char, so they are copied on attach: the loaded
      // table is never written to, and an unflagged response can never
      // inherit a Korean entry from an earlier flagged one.
      if (Array.isArray(match.compounds)) {
        match.compounds = match.compounds.map((row) => {
          const rowEntry = row && typeof row === "object" ? koEntry(guarded.words, row.hanja) : null;
          return rowEntry !== null ? { ...row, ko: rowEntry } : row;
        });
      }
      attachKoRows(match.parts, guarded, "char");
    } else if (match.kind === "reading") {
      attachKoRows(match.candidates, guarded, "char");
    }
  }
  for (const [match, entry] of nativeKoEntries(result, guarded)) {
    if (entry !== null) match.ko = entry;
    attachKoRows(match.parts, guarded, "word");
    for (const part of Array.isArray(match.parts) ? match.parts : []) {
      if (!part || typeof part !== "object" || part.native !== true) continue;
      if (typeof part.pos !== "string") continue;
      const partEntry = koEntry(guarded.natives, `${part.hangul}|${part.pos}`);
      if (partEntry !== null) part.ko = partEntry;
    }
  }
  return result;
}

/** Every native match of a response with its Korean entry, or null. */
function nativeKoEntries(result, ko) {
  const natives = (Array.isArray(result.nativeMatches) ? result.nativeMatches : []).filter(
    (match) => match && typeof match === "object" && match.kind === "native" &&
      typeof match.word === "string" && typeof match.pos === "string");
  return natives.map((match) => {
    const rows = natives.filter((other) => other.word === match.word);
    const key = nativeKoKeys(match.word, rows)[rows.indexOf(match)];
    return [match, koEntry(ko.natives, key)];
  });
}

/** True for a word or native match, or a saved row of one, without an English definition. */
function lacksEnglish(row) {
  return row !== null && typeof row === "object" && row.kind !== "char" &&
    Array.isArray(row.glosses) && row.glosses.length === 0;
}

/** The response itself and the sub-response of every hybrid part in it. */
function responsesIn(result) {
  const parts = (Array.isArray(result?.nativeMatches) ? result.nativeMatches : [])
    .flatMap((match) => (Array.isArray(match?.parts) ? match.parts : []));
  return [result, ...parts.map((part) => part?.lookup)].filter(Boolean);
}

/** Whether an answer holds a word that only a Korean definition can explain. */
export function wantsKoForWords(result) {
  return responsesIn(result).some((r) =>
    [...(r.matches ?? []), ...(r.nativeMatches ?? [])].some(lacksEnglish));
}

/**
 * Words without English ADDENDUM: the Korean entry for the words of an
 * unflagged response that have no English definition, and for no other.
 */
export function attachKoToWords(result, ko) {
  const guarded = guardKo(ko);
  for (const response of responsesIn(result)) {
    for (const match of response.matches ?? []) {
      if (match?.kind !== "word" || !lacksEnglish(match)) continue;
      const entry = koEntry(guarded.words, match.canonical);
      if (entry !== null) match.ko = entry;
    }
    for (const [match, entry] of nativeKoEntries(response, guarded)) {
      if (entry !== null && lacksEnglish(match)) match.ko = entry;
    }
  }
  return result;
}

/**
 * Recomposition ADDENDUM: the reverse of decomp.json, DERIVED at runtime and
 * stored nowhere. Scan the table once and credit each row's TARGET (the aliased
 * character: an 亻 row credits 人) with the character the row belongs to. Only
 * clickable rows count, since an inert row names no character.
 *
 * Pure in the decomp table alone: no hanja.json, no ranking. Any change to a
 * decomposition changes the lists on the next worker start, and nothing else
 * has to be rebuilt. The eumhun join and the ranking happen per query.
 *
 * @param {Record<string, Array>} decompTable decomp.parts
 * @returns {Record<string, string[]>} target -> containing characters
 */
export function buildFoundInIndex(decompTable) {
  const table = decompTable !== null && typeof decompTable === "object" ? decompTable : {};
  /** @type {Record<string, string[]>} */
  const index = Object.create(null);
  for (const char of Object.keys(table)) {
    const rows = table[char];
    if (!Array.isArray(rows)) continue;
    // Per containing character, so 雙 (隹 twice) appears once in 隹's list.
    const credited = new Set();
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const g = typeof row[0] === "string" ? row[0] : "";
      if (!g) continue;
      const clickable = row.length === 1 || typeof row[1] === "string";
      if (!clickable) continue;
      const target = typeof row[1] === "string" ? row[1] : g;
      // A character is never found in itself.
      if (target === char || credited.has(target)) continue;
      credited.add(target);
      if (index[target] === undefined) index[target] = [];
      index[target].push(char);
    }
  }
  return index;
}

/**
 * Recomposition ADDENDUM: one target's list, joined against hanja.json into the
 * fields the reading-list rows draw, ranked by cwCount descending with ties by
 * codepoint so the order is stable across runs. A containing character with no
 * hanja.json entry is dropped rather than rendered as a row that would navigate
 * nowhere (the emit is restricted to hanja.json characters, so this is a guard,
 * not a case).
 */
export function buildFoundIn(char, index, hanjaData) {
  if (typeof char !== "string" || char === "") return [];
  const charTable = (hanjaData && hanjaData.chars) || {};
  const list = hasOwn(index, char) ? index[char] : null;
  if (!Array.isArray(list)) return [];
  const ranks = new Map();
  const rows = [];
  for (const containing of list) {
    const entry = hasOwn(charTable, containing) ? charTable[containing] : null;
    if (!entry || typeof entry !== "object") continue;
    const reading = joinReading(entry);
    const row = {
      char: containing,
      hun: reading.hun,
      eum: reading.eum,
      gloss: (Array.isArray(entry.glosses) ? entry.glosses : [])[0] ?? "",
    };
    if (isLevel(entry.lvl)) row.lvl = entry.lvl;
    ranks.set(containing, Array.isArray(entry.cw) ? entry.cw.length : 0);
    rows.push(row);
  }
  rows.sort(
    (a, b) =>
      (ranks.get(b.char) || 0) - (ranks.get(a.char) || 0) ||
      a.char.codePointAt(0) - b.char.codePointAt(0)
  );
  return rows;
}

/**
 * Hang `foundInCount` on every char match the index knows about, usedInCount
 * style (omitted when 0). `getIndex` is a thunk so a lookup with no char match
 * never pays for building the index.
 */
export function attachFoundIn(result, getIndex) {
  if (!result || result.ok !== true || !Array.isArray(result.matches)) return result;
  let index = null;
  for (const match of result.matches) {
    if (!match || match.kind !== "char") continue;
    const char = typeof match.canonical === "string" ? match.canonical : "";
    if (!char) continue;
    if (index === null) index = getIndex();
    const list = hasOwn(index, char) ? index[char] : null;
    if (Array.isArray(list) && list.length > 0) match.foundInCount = list.length;
  }
  return result;
}

/**
 * Rule 5: module-level cache. The service worker may be torn down and
 * restarted at any time; the data is simply re-fetched on the next lookup.
 * @type {Promise<{hanja:object, words:object, variants:object}>|null}
 */
let dataPromise = null;

/**
 * Rule 3c: eum -> hanja index, derived from hanja.json at runtime (not a data
 * file). Cached module-level alongside the data and built lazily on the first
 * single-syllable lookup, since most lookups never need it.
 * @type {Record<string, object[]>|null}
 */
let readingIndex = null;

/**
 * Recomposition ADDENDUM: target -> containing characters, derived from
 * decomp.json at runtime (not a data file). Cached and cleared exactly like the
 * reading index, so an updated bundle rebuilds it with no other work.
 * @type {Record<string, string[]>|null}
 */
let foundInIndex = null;

async function fetchJson(path) {
  const url = chrome.runtime.getURL(path);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load ${path} (HTTP ${response.status})`);
  }
  return response.json();
}

/** Lazily load + cache the four data files. Failures clear the cache so a later lookup can retry. */
function getData() {
  if (dataPromise === null) {
    dataPromise = (async () => {
      const [hanja, words, variants, decomp] = await Promise.all([
        fetchJson(DATA_FILES.hanja),
        fetchJson(DATA_FILES.words),
        fetchJson(DATA_FILES.variants),
        // Absent or malformed: guardDecomp yields an empty table and no card
        // shows a Made of row.
        fetchJson(DATA_FILES.decomp).catch(() => null),
      ]);
      return { hanja, words, variants, decomp: guardDecomp(decomp) };
    })();
    dataPromise.catch(() => {
      dataPromise = null;
      readingIndex = null;
      foundInIndex = null;
    });
  }
  return dataPromise;
}

/** The found-in index for the loaded bundle, built on first use. */
function getFoundInIndex(data) {
  if (foundInIndex === null) foundInIndex = buildFoundInIndex(data.decomp.parts);
  return foundInIndex;
}

/**
 * Native words ADDENDUM: native.json's own lazy cache, separate from the main
 * data promise so unflagged traffic never triggers the fetch. A failed fetch
 * clears the cache (a later flagged request retries) and the caller degrades
 * to an empty table for this one.
 * @type {Promise<object>|null}
 */
let nativePromise = null;

function getNative() {
  if (nativePromise === null) {
    nativePromise = fetchJson(NATIVE_DATA_FILE).then(guardNative);
    nativePromise.catch(() => {
      nativePromise = null;
    });
  }
  return nativePromise;
}

/**
 * Sibling Sino readings ADDENDUM: sino.json's own lazy cache, the exact
 * native.json arrangement: only a sino-flagged request triggers the fetch, a
 * failure clears the cache for a later retry, and the caller degrades to an
 * empty table for this one.
 * @type {Promise<object>|null}
 */
let sinoPromise = null;

function getSino() {
  if (sinoPromise === null) {
    sinoPromise = fetchJson(SINO_DATA_FILE).then(guardSino);
    sinoPromise.catch(() => {
      sinoPromise = null;
    });
  }
  return sinoPromise;
}

/**
 * Korean language mode ADDENDUM: ko.json's own lazy cache, the sino.json
 * arrangement: only a ko-flagged request triggers the fetch, a failure
 * clears the cache for a later retry, and the caller degrades to an empty
 * table for this one.
 * @type {Promise<object>|null}
 */
let koPromise = null;
let koWordsPromise = null;

/** The words without English and the people, as one ko table. */
function getKoWords() {
  if (koWordsPromise === null) {
    koWordsPromise = Promise.all([
      fetchJson(KO_WORDS_DATA_FILE).then(guardKo),
      fetchJson(KO_PEOPLE_DATA_FILE).then(guardKo).catch(() => guardKo(null)),
    ]).then(([ko, people]) => {
      Object.assign(ko.words, people.words);
      return ko;
    });
    koWordsPromise.catch(() => {
      koWordsPromise = null;
    });
  }
  return koWordsPromise;
}

function getKo() {
  if (koPromise === null) {
    koPromise = Promise.all([
      fetchJson(KO_DATA_FILE),
      // A missing file costs only its own definitions.
      fetchJson(KO_NATIVES_DATA_FILE).catch(() => null),
      getKoWords().catch(() => guardKo(null)),
    ]).then(([main, natives, added]) => {
      const ko = guardKo(main);
      // The natives file wins when it loaded; otherwise whatever the main
      // file carries stands (an older single-file ko.json still works).
      if (natives !== null) ko.natives = guardKo(natives).natives;
      Object.assign(ko.words, added.words);
      return ko;
    });
    koPromise.catch(() => {
      koPromise = null;
    });
  }
  return koPromise;
}

/** The ko table for a flagged request; a missing or malformed file reads as empty. */
function koForRequest() {
  return getKo().catch(() => guardKo(null));
}

/** The ko table for an answer in English, which needs it for words without English. */
function koForWords() {
  return getKoWords().catch(() => guardKo(null));
}

/**
 * The attach pipeline a lookup response goes through, in one place: decomp
 * and found-in always, sino and ko when the request carried the flag (a
 * null table means unflagged, and the step is skipped rather than run
 * against an empty table, so an unflagged response never gains a field).
 * Hybrid card depth ADDENDUM: the outer response and every hybrid part's
 * sub-response go through this same function, which is what makes a
 * nested 戰爭 card carry exactly what a direct lookup of 戰爭 carries.
 *
 * @param {object} result a lookup() response
 * @param {object} data the loaded bundle (hanja, words, variants, decomp)
 * @param {() => object} getIndex thunk for the found-in index
 * @param {{sino:object|null, ko:object|null}} tables the flagged tables
 */
function attachAll(result, data, getIndex, tables) {
  let joined = attachFoundIn(attachDecomp(result, data), getIndex);
  if (tables.sino !== null) joined = attachSino(joined, tables.sino);
  if (tables.ko !== null) joined = attachKo(joined, tables.ko);
  return joined;
}

/**
 * Hybrid card depth ADDENDUM: the `lookup` a hybrid part carries, minted
 * from an attached sub-response: `{ matches }` for a hanja part, `{
 * nativeMatches }` for a native part, and null when there is nothing to
 * carry (a part the tables lack, or something that is not a response at
 * all). This is the only place the field is made, so a part's `lookup` is
 * never anything but an object holding one non-empty array; the SPEC's
 * guard ("not an object with an array matches or nativeMatches is
 * dropped") is a shape this function cannot produce. Exported for the tests.
 */
export function partLookup(sub) {
  if (!sub || typeof sub !== "object" || sub.ok !== true) return null;
  if (Array.isArray(sub.matches) && sub.matches.length > 0) return { matches: sub.matches };
  if (Array.isArray(sub.nativeMatches) && sub.nativeMatches.length > 0) {
    return { nativeMatches: sub.nativeMatches };
  }
  return null;
}

/**
 * Hybrid card depth ADDENDUM: hang a sub-response on every part of every
 * native match that carries parts, so the renderer can nest the hanja
 * word's full card and the native part's card under the hybrid.
 *
 * A hanja part (戰爭 in 전쟁하다) gets the UNFLAGGED literal lookup of its
 * hanja string, put through `attach` (the same pipeline the outer response
 * went through), so `lookup.matches` holds the word match and the character
 * matches exactly as a direct lookup of 戰爭 would. Unflagged means natives
 * never join, so a sub-lookup never holds a hybrid: depth is bounded by
 * construction. A native part (하다) gets the entries of its hangul shaped
 * as native matches, parts omitted (buildNativeEntryMatches), through the
 * same `attach` for its ko entries. A part the tables lack gets no field.
 *
 * Runs on the flagged path only (handleLookup calls it for a native-flagged
 * request); an unflagged response has no native matches and is untouched.
 * The existing part fields (hanja, hangul, glosses, pos, native) are left
 * exactly as the lookup put them. Exported for the tests, which hand it a
 * bundle and an attach closure of their own.
 *
 * @param {object} result the outer response, already attached
 * @param {object} bundle the lookup bundle (native table included)
 * @param {(sub:object) => object} attach the attach pipeline for a sub-response
 */
export function attachPartLookups(result, bundle, attach) {
  if (!result || result.ok !== true || !Array.isArray(result.nativeMatches)) return result;
  for (const match of result.nativeMatches) {
    if (!match || typeof match !== "object" || !Array.isArray(match.parts)) continue;
    for (const part of match.parts) {
      if (!part || typeof part !== "object") continue;
      const sub = typeof part.hanja === "string"
        ? lookup(part.hanja, bundle, { interpret: false, native: false })
        : { ok: true, nativeMatches: buildNativeEntryMatches(part.hangul, bundle) };
      const shaped = partLookup(attach(sub));
      if (shaped !== null) part.lookup = shaped;
    }
  }
  return result;
}

/**
 * Handle a {type:"lookup", text, interpret, native} message.
 *
 * Romanized search ADDENDUM (input-channel rule): `interpret` is set only by
 * free-typed entry points (the search shell, the omnibox, `?q=` deep links,
 * the pending query). Everything else — every internal navigation — arrives
 * without it and gets a literal lookup.
 *
 * Native words ADDENDUM: `native` is set by the CLIENT when its toggle is on;
 * the worker stays stateless about the toggle. Only a flagged request loads
 * native.json (first one pays the fetch) and only a flagged response can
 * carry `nativeMatches`; unflagged responses are byte-identical to before.
 *
 * Sibling Sino readings ADDENDUM: `sino` is the same client-set flag for the
 * readings toggles (either one on sets it). It has NO lookup semantics (the
 * table is attached onto char matches after the lookup, never consulted
 * during it), so only a flagged request loads sino.json and only a flagged
 * response can carry per-char `sino` entries.
 *
 * Korean language mode ADDENDUM: `ko` is the client-set flag for the
 * language setting (set exactly when it is 한국어). Like `sino` it has no
 * lookup semantics: ko.json is attached after the join, so only a flagged
 * request loads it and only a flagged response carries `ko` entries.
 *
 * Hybrid card depth ADDENDUM: on the native-flagged path, every hybrid
 * part of every native match gains a `lookup` sub-response through the
 * same attach pipeline (attachPartLookups). Unflagged requests never reach
 * it and stay byte-identical.
 * @returns {Promise<{ok:true, matches:object[]}|{ok:false, error:string}>}
 */
export async function handleLookup(text, interpret, native, sino, ko, at, next) {
  try {
    // A cold worker reads its tables side by side: the flagged ones start
    // loading here, with the main four, and are awaited below. A missing or
    // malformed one reads as empty: the lookup still answers, the cards carry
    // no readings line, or fall back to English.
    const flagged = native === true;
    const nativeLoad = flagged ? getNative().catch(() => guardNative(null)) : null;
    const sinoLoad = sino === true ? getSino().catch(() => guardSino(null)) : null;
    const koLoad = ko === true ? koForRequest() : null;
    const data = await getData();
    const bundle = {
      ...data,
      getReadingIndex: () => {
        if (readingIndex === null) readingIndex = buildReadingIndex(data.hanja);
        return readingIndex;
      },
    };
    if (flagged) bundle.native = await nativeLoad;
    const tables = {
      sino: await sinoLoad,
      ko: await koLoad,
      getFoundInIndex: () => getFoundInIndex(data),
    };
    const answer = answerLookup(text, { interpret, native: flagged, at, next }, bundle, tables);
    return ko !== true && wantsKoForWords(answer)
      ? attachKoToWords(answer, await koForWords())
      : answer;
  } catch (err) {
    return { ok: false, error: toErrorMessage(err) };
  }
}

/**
 * The lookup response for one request, from tables already in hand: the
 * lookup itself, then the attach pipeline, then (flagged) the hybrid part
 * sub-lookups. Pure and synchronous. handleLookup calls it after loading the
 * files; the test pages call it with their fixture tables, so they exercise
 * this code rather than a copy of it (test harness ADDENDUM 2026-10-24).
 *
 * @param {string} text
 * @param {{interpret?: boolean, native?: boolean, at?: number, next?: string}} opts
 *        `next` is the word after `text` on the page, which only helps to tell
 *        its readings apart (수도 before 있다); `at`, from
 *        an Alt+click, is the clicked character of a run of hanja; the word
 *        found there is looked up and named in the answer's `word`
 * @param {object} bundle hanja, words, variants, decomp, and native when
 *        flagged, plus an optional getReadingIndex()
 * @param {{sino: object|null, ko: object|null, getFoundInIndex: Function}} tables
 */
export function answerLookup(text, opts, bundle, tables) {
  const flagged = opts.native === true;
  const word = Number.isInteger(opts.at) ? wordAt(text, opts.at, bundle) : null;
  const result = lookup(word ?? text, bundle, {
    interpret: opts.interpret === true,
    native: flagged,
    next: opts.next,
  });
  const attach = (response) => attachAll(response, bundle, tables.getFoundInIndex, tables);
  const joined = attach(result);
  if (word !== null) joined.word = word;
  return flagged ? attachPartLookups(joined, bundle, attach) : joined;
}

/**
 * Handle a {type:"compounds", char} message (cw ADDENDUM): the char's complete
 * compound index joined against words.json, in ranked order.
 *
 * Korean language mode ADDENDUM: the row messages carry the same client-set
 * `ko` flag as lookups, and a flagged response's rows carry their Korean
 * entry beside the English gloss; unflagged responses are unchanged.
 * @returns {Promise<{ok:true, compounds:object[]}|{ok:false, error:string}>}
 */
export async function handleCompounds(char, ko) {
  try {
    const data = await getData();
    const rows = buildFullCompounds(char, data);
    if (ko === true) attachKoRows(rows, await koForRequest(), "word");
    return { ok: true, compounds: rows };
  } catch (err) {
    return { ok: false, error: toErrorMessage(err) };
  }
}

/**
 * Handle a {type:"usedIn", word} message (used-in ADDENDUM): every larger
 * word containing this one, ranked, joined against words.json.
 * @returns {Promise<{ok:true, words:object[]}|{ok:false, error:string}>}
 */
export async function handleUsedIn(word, ko) {
  try {
    const data = await getData();
    const rows = buildUsedIn(word, data);
    if (ko === true) attachKoRows(rows, await koForRequest(), "word");
    return { ok: true, words: rows };
  } catch (err) {
    return { ok: false, error: toErrorMessage(err) };
  }
}

/**
 * Handle a {type:"foundIn", char} message (recomposition ADDENDUM): every
 * character this one is a part of, ranked, joined against hanja.json. The
 * incoming char is NFC-normalized and variant-mapped like any lookup input.
 * @returns {Promise<{ok:true, chars:object[]}|{ok:false, error:string}>}
 */
export async function handleFoundIn(char, ko) {
  try {
    const data = await getData();
    if (typeof char !== "string" || char === "") return { ok: true, chars: [] };
    const variantMap = data.variants?.map ?? {};
    const normalized = char.normalize("NFC");
    const canonical = hasOwn(variantMap, normalized) ? variantMap[normalized] : normalized;
    const rows = buildFoundIn(canonical, getFoundInIndex(data), data.hanja);
    if (ko === true) attachKoRows(rows, await koForRequest(), "char");
    return { ok: true, chars: rows };
  } catch (err) {
    return { ok: false, error: toErrorMessage(err) };
  }
}

/**
 * Wiktionary links ADDENDUM (background-open on every surface): the only URL
 * prefix a content script may ask the worker to open. Anything else is
 * refused — a content script runs in a page the extension does not trust, so
 * "open this url" is never taken at face value.
 */
export const WIKI_URL_PREFIX = "https://en.wiktionary.org/wiki/";

/**
 * Korean language mode ADDENDUM: the second allowed prefix. A word or native
 * card showing a Korean definition links the Urimalsaem sense it came from,
 * composed at render time from the entry's `s` and this fixed pattern, and
 * opens it through the same background-tab path as the Wiktionary link.
 */
export const URIMALSAEM_URL_PREFIX = "https://opendict.korean.go.kr/dictionary/view?sense_no=";

/** True only for a Wiktionary article or an Urimalsaem sense URL. Pure; exported for the tests. */
export function isAllowedTabUrl(url) {
  return typeof url === "string" &&
    (url.startsWith(WIKI_URL_PREFIX) || url.startsWith(URIMALSAEM_URL_PREFIX));
}

/**
 * Handle a {type:"openTab", url} message: open a dictionary page in a
 * BACKGROUND tab (the in-page popup cannot call chrome.tabs itself). Rejects
 * anything that is not a Wiktionary article or an Urimalsaem sense, and any
 * environment without chrome.tabs, with {ok:false}.
 * @returns {Promise<{ok:boolean, error?:string}>}
 */
export async function handleOpenTab(url) {
  if (!isAllowedTabUrl(url)) {
    return { ok: false, error: "refused: not a Wiktionary or Urimalsaem URL" };
  }
  if (typeof chrome === "undefined" || !chrome.tabs || !chrome.tabs.create) {
    return { ok: false, error: "tabs unavailable" };
  }
  try {
    await chrome.tabs.create({ url, active: false });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: toErrorMessage(err) };
  }
}

/**
 * Sidebar ADDENDUM (pending-query handshake): the omnibox sets a query here,
 * then opens the panel; the panel pulls the query once at boot. A pull model,
 * so the panel never has to be listening at the moment the query is set, and
 * no storage permission is needed. Module-level like the data cache: if the
 * worker is torn down between the two halves the query is simply lost, which
 * cannot happen in practice (the panel opens in the same gesture).
 * @type {string|null}
 */
let pendingQuery = null;

/**
 * Native words ADDENDUM: the scope riding with the pending query. "all" when
 * the omnibox flow was native-flagged (the panel must open the query in All
 * words scope whatever scope an open panel is in), null
 * otherwise. Set and cleared strictly alongside pendingQuery. May be a promise
 * of either: a right click has no keystroke before it to read the setting.
 * @type {"all"|null}
 */
let pendingScope = null;

/**
 * Popup menu ADDENDUM: the sidebar view to open instead of a search, or null.
 * Only "settings" is ever asked for.
 * @type {"settings"|null}
 */
let pendingView = null;

/** Store the query (and its scope) the next panel boot should search. Exported for the tests. */
export function setPendingQuery(text, scope) {
  pendingQuery = typeof text === "string" && text !== "" ? text : null;
  pendingScope = pendingQuery !== null ? scope : null;
  pendingView = null;
}

/**
 * Handle a {type:"getPendingQuery"} message: hand over the query the omnibox
 * left behind, and clear it. Read-once, so a later panel open (or a reload of
 * the panel page) does not re-run a stale search. `scope` ("all") rides along
 * only when the native-flagged omnibox set it, so the un-toggled response
 * shape is unchanged.
 * `view` rides along when the popup's menu asked for one.
 * @returns {Promise<{ok:true, query:string|null, scope?:"all", view?:"settings"}>}
 */
export async function handleGetPendingQuery() {
  const query = pendingQuery;
  const pending = pendingScope;
  const view = pendingView;
  pendingView = null;
  pendingQuery = null;
  pendingScope = null;
  const scope = await pending;
  const response = { ok: true, query };
  if (query !== null && scope === "all") response.scope = "all";
  if (view !== null) response.view = view;
  return response;
}

// ---------------------------------------------------------------------------
// Saved words + settings (ADDENDUM): the worker is the single writer.
// ---------------------------------------------------------------------------

/** chrome.storage.local keys. Each record carries its own version; see saved.js. */
const SAVED_KEY = "okpSaved";
const SETTINGS_KEY = "okpSettings";
/** Recent lookups ADDENDUM: the third record, the recent list. */
const RECENT_KEY = "okpRecent";

/**
 * The one answer every saved/settings message gets when there is no
 * chrome.storage: a plain Node import (tests), or a Chrome too old for the
 * permission. Surfaces treat it as "feature absent", never as an error to show.
 */
const STORAGE_UNAVAILABLE = "storage unavailable";

/** The usable storage area, or null. Guarded like every other chrome.* touch. */
function storageArea() {
  if (typeof chrome === "undefined" || !chrome.storage || !chrome.storage.local) {
    return null;
  }
  const area = chrome.storage.local;
  return typeof area.get === "function" && typeof area.set === "function" ? area : null;
}

/**
 * The serialization chain. Every saved/settings handler — reads included —
 * runs as one link, so a read-modify-write can never interleave with another
 * one no matter how many surfaces message the worker at once. A rejected link
 * never breaks the chain: the tail is always a settled, ignored promise.
 * @type {Promise<*>}
 */
let storageChain = Promise.resolve();

function serialize(task) {
  const run = storageChain.then(task, task);
  storageChain = run.then(
    () => {},
    () => {}
  );
  return run;
}

/**
 * Storage guard + serialization + error envelope, shared by the handlers
 * below.
 * @param {(area:object) => Promise<object>} task
 */
async function withStorage(task) {
  const area = storageArea();
  if (area === null) return { ok: false, error: STORAGE_UNAVAILABLE };
  return serialize(async () => {
    try {
      return await task(area);
    } catch (err) {
      return { ok: false, error: toErrorMessage(err) };
    }
  });
}

async function readKey(area, key) {
  const got = await area.get(key);
  return got !== null && typeof got === "object" ? got[key] : undefined;
}

/**
 * Read + normalize the saved state. Storage is only rewritten on a change.
 *
 * Korean language mode ADDENDUM: on first run (no record at all) the default
 * folder is created under the stored language's name (folder.default in the
 * message table; "Saved" in English) and persisted. It is data from then on:
 * a later language change never renames it, and an existing record is never
 * touched.
 */
async function readSaved(area) {
  const raw = await readKey(area, SAVED_KEY);
  if (raw === undefined || raw === null) {
    const settings = await readSettings(area);
    const state = normalizeSavedState({
      folders: [{ id: DEFAULT_FOLDER_ID, name: await defaultFolderName(settings.language) }],
    });
    await writeSaved(area, state);
    return state;
  }
  return normalizeSavedState(raw);
}

/** The default folder's name for a language, "Saved" when the table cannot be read. */
export async function defaultFolderName(language) {
  return messageText(language, "folder_default", DEFAULT_FOLDER_NAME);
}

/**
 * Korean language mode ADDENDUM: the first-run language. Korean when the
 * browser's UI language is `ko` or `ko-*`, else English. Pure; exported for
 * the tests, which hand it stubbed languages.
 */
export function languageForUi(uiLanguage) {
  return typeof uiLanguage === "string" && /^ko(?:[-_]|$)/i.test(uiLanguage) ? "ko" : "en";
}

/** The browser's UI language, guarded: chrome.i18n first, navigator second. */
function uiLanguage() {
  try {
    if (typeof chrome !== "undefined" && chrome.i18n &&
        typeof chrome.i18n.getUILanguage === "function") {
      const lang = chrome.i18n.getUILanguage();
      if (typeof lang === "string" && lang !== "") return lang;
    }
  } catch {
    // Fall through to the navigator.
  }
  try {
    if (typeof navigator !== "undefined" && typeof navigator.language === "string") {
      return navigator.language;
    }
  } catch {
    // No browser at all (Node).
  }
  return "";
}

/**
 * Read + normalize settings, resetting a default folder that no longer exists.
 *
 * Korean language mode ADDENDUM: when NO record exists yet (first run), the
 * record is created here with the language derived from the browser, and
 * persisted, so every surface reads the same answer from then on. A stored
 * record is never re-derived: an old record without the field reads as "en"
 * through normalizeSettings, which is what it showed before.
 */
async function readSettings(area, savedState) {
  const raw = await readKey(area, SETTINGS_KEY);
  if (raw === undefined || raw === null) {
    const settings = normalizeSettings({ language: languageForUi(uiLanguage()) }, savedState);
    await writeSettings(area, settings);
    return settings;
  }
  return normalizeSettings(raw, savedState);
}

function writeSaved(area, state) {
  return area.set({ [SAVED_KEY]: state });
}

function writeSettings(area, settings) {
  return area.set({ [SETTINGS_KEY]: settings });
}

/**
 * Shallow patch merge, one level deep through `anki` so a settings control can
 * send `{anki:{wordFront:"hangul"}}` without resetting its sibling fields.
 * Pure; exported for the test fixture, which answers through it.
 */
export function mergeSettings(settings, patch) {
  const src = patch !== null && typeof patch === "object" ? patch : {};
  const anki = src.anki !== null && typeof src.anki === "object" ? src.anki : {};
  return { ...settings, ...src, anki: { ...settings.anki, ...anki } };
}

/**
 * Export filename, dated by the worker: okpyeon-anki-YYYYMMDD.txt for the Anki
 * file, okpyeon-saved-YYYYMMDD.csv for the spreadsheet,
 * okpyeon-backup-YYYYMMDD.json for a backup. Pure; exported for the test
 * fixture, which passes a fixed date.
 */
export function exportFilename(format, date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  if (format === "backup") return `okpyeon-backup-${stamp}.json`;
  return format === "csv" ? `okpyeon-saved-${stamp}.csv` : `okpyeon-anki-${stamp}.txt`;
}

/**
 * The tables a saved list joins against: the main four, plus native.json when
 * the list holds a native word (native star ADDENDUM).
 */
async function savedJoinData(items) {
  const data = await getData();
  if (!items.some((item) => item.kind === "native")) return data;
  return { ...data, native: await getNative().catch(() => guardNative(null)) };
}

/**
 * Saved items joined against `data`. With `ko` every row carries its Korean
 * entry; without it, only the words that have no English definition do.
 */
async function joinSaved(items, data, ko) {
  if (ko === true) return joinItems(items, { ...data, ko: await koForRequest() });
  const rows = joinItems(items, data);
  if (!rows.some(lacksEnglish)) return rows;
  const korean = joinItems(items, { ...data, ko: await koForWords() });
  return rows.map((row, i) => (lacksEnglish(row) ? korean[i] : row));
}

/**
 * {type:"savedGet"} → the folder list plus every saved item PRE-JOINED against
 * the live data cache (identity-only storage, joined at read time).
 * @returns {Promise<{ok:true, folders:object[], items:object[]}|{ok:false, error:string}>}
 */
export async function handleSavedGet(ko) {
  return withStorage(async (area) => {
    const state = await readSaved(area);
    const data = await savedJoinData(state.items);
    // Korean language mode ADDENDUM: the same client-set flag as lookups.
    // A flagged request's rows carry their Korean entry, so the saved view
    // can show the first sense.
    return { ok: true, folders: state.folders, items: await joinSaved(state.items, data, ko) };
  });
}

/**
 * {type:"savedToggle", kind, key} → save or unsave one identity. The folder
 * list rides along so the save bubble needs no second round-trip.
 * @returns {Promise<{ok:true, saved:boolean, item?:object, folderId?:string, folders:object[]}|{ok:false, error:string}>}
 */
export async function handleSavedToggle(kind, key) {
  return withStorage(async (area) => {
    const state = await readSaved(area);
    const settings = await readSettings(area, state);
    const result = toggleItem(state, kind, key, settings.defaultFolderId, Date.now());
    await writeSaved(area, result.state);
    const response = {
      ok: true,
      saved: result.saved,
      folders: result.state.folders,
    };
    if (result.item) {
      response.item = result.item;
      response.folderId = result.item.folderId;
    }
    return response;
  });
}

/**
 * {type:"savedCheck", keys:[{kind,key}]} → the one batched answer a render pass
 * needs, keyed "c:<key>" / "w:<key>".
 * @returns {Promise<{ok:true, saved:Record<string,boolean>}|{ok:false, error:string}>}
 */
export async function handleSavedCheck(keys) {
  return withStorage(async (area) => {
    const state = await readSaved(area);
    return { ok: true, saved: checkKeys(state, keys) };
  });
}

/**
 * {type:"savedRemove", ids} → drop saved items.
 * @returns {Promise<{ok:true, removed:number}|{ok:false, error:string}>}
 */
export async function handleSavedRemove(ids) {
  return withStorage(async (area) => {
    const { state, removed } = removeItems(await readSaved(area), ids);
    await writeSaved(area, state);
    return { ok: true, removed };
  });
}

/**
 * {type:"savedMove", ids, folderId} → re-home saved items.
 * @returns {Promise<{ok:true, moved:number}|{ok:false, error:string}>}
 */
export async function handleSavedMove(ids, folderId) {
  return withStorage(async (area) => {
    const { state, moved, error } = moveItems(await readSaved(area), ids, folderId);
    if (error !== null) return { ok: false, error };
    await writeSaved(area, state);
    return { ok: true, moved };
  });
}

/** A refused folder name. `max` comes with the one the view has words for. */
export function folderError(error) {
  return error === FOLDER_NAME_LONG ? { ok: false, error, max: FOLDER_NAME_MAX } : { ok: false, error };
}

/**
 * {type:"folderCreate", name} → a new folder.
 * @returns {Promise<{ok:true, folder:object}|{ok:false, error:string}>}
 */
export async function handleFolderCreate(name) {
  return withStorage(async (area) => {
    const { state, folder, error } = createFolder(await readSaved(area), name);
    if (error !== null) return folderError(error);
    await writeSaved(area, state);
    return { ok: true, folder };
  });
}

/**
 * {type:"folderRename", id, name} → rename a folder (f0 included, never to empty).
 * @returns {Promise<{ok:true, folder:object}|{ok:false, error:string}>}
 */
export async function handleFolderRename(id, name) {
  return withStorage(async (area) => {
    const { state, folder, error } = renameFolder(await readSaved(area), id, name);
    if (error !== null) return folderError(error);
    await writeSaved(area, state);
    return { ok: true, folder };
  });
}

/**
 * {type:"folderDelete", id} → delete a folder, moving its items to f0. When the
 * deleted folder was the "save new items to" target, the setting resets to f0
 * in the same serialized link, so no surface can observe a dangling default.
 * @returns {Promise<{ok:true, moved:number, settings:object}|{ok:false, error:string}>}
 */
export async function handleFolderDelete(id) {
  return withStorage(async (area) => {
    const before = await readSaved(area);
    const { state, moved, error } = deleteFolder(before, id);
    if (error !== null) return { ok: false, error };
    await writeSaved(area, state);
    const previous = await readSettings(area, before);
    const settings = normalizeSettings(previous, state);
    if (settings.defaultFolderId !== previous.defaultFolderId) {
      await writeSettings(area, settings);
    }
    return { ok: true, moved, settings };
  });
}

/**
 * Settings v2 migration (Native words on by default ADDENDUM): the record to
 * write in place of a stored one from before v2, or null when none is
 * needed. The page popup reads the stored record itself, not through the
 * worker, and 1.4 wrote nativeWords:false into every record, so without the
 * rewrite native words would stay off in the popup while the sidebar, which
 * asks the worker, showed them on. Pure; exported for the tests.
 */
export function migratedSettings(raw, savedRaw) {
  if (raw === undefined || raw === null || typeof raw !== "object") return null;
  if (raw.v === SETTINGS_VERSION) return null;
  return normalizeSettings(raw, savedRaw === undefined || savedRaw === null ? undefined : savedRaw);
}

/** Rewrites a pre-v2 settings record as v2, once, on install or update. */
function migrateStoredSettings() {
  return withStorage(async (area) => {
    const next = migratedSettings(await readKey(area, SETTINGS_KEY), await readKey(area, SAVED_KEY));
    if (next !== null) await writeSettings(area, next);
    return { ok: true, migrated: next !== null };
  });
}

/**
 * Repaired saved keys ADDENDUM: after an update the tables may spell an entry
 * differently, so the saved list and the recent list are checked against them
 * once. Nothing is written when nothing moved, or when there is no list yet.
 */
export function repairStoredKeys() {
  return withStorage(async (area) => {
    let repaired = 0;
    for (const [key, repair] of [
      [SAVED_KEY, (raw, data) => repairSavedKeys(normalizeSavedState(raw), data)],
      [RECENT_KEY, repairRecentKeys],
    ]) {
      const raw = await readKey(area, key);
      if (raw === undefined || raw === null) continue;
      const { state, changed } = repair(raw, await getData());
      if (changed > 0) await area.set({ [key]: state });
      repaired += changed;
    }
    return { ok: true, repaired };
  });
}

if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    migrateStoredSettings();
    repairStoredKeys();
  });
}

/**
 * {type:"settingsGet"} → the settings record, defaults filled in.
 * @returns {Promise<{ok:true, settings:object}|{ok:false, error:string}>}
 */
export async function handleSettingsGet() {
  return withStorage(async (area) => {
    const state = await readSaved(area);
    return { ok: true, settings: await readSettings(area, state) };
  });
}

/**
 * {type:"settingsSet", patch} → merge, normalize, store, and hand back the
 * result (the settings view renders from the response, never from its guess).
 * @returns {Promise<{ok:true, settings:object}|{ok:false, error:string}>}
 */
export async function handleSettingsSet(patch) {
  return withStorage(async (area) => {
    const state = await readSaved(area);
    const current = await readSettings(area, state);
    const settings = normalizeSettings(mergeSettings(current, patch), state);
    await writeSettings(area, settings);
    // Recent lookups ADDENDUM: turning the list off clears it.
    if (settings.recentLookups === false && current.recentLookups !== false) {
      await area.set({ [RECENT_KEY]: normalizeRecent(null) });
    }
    // Right-click lookup ADDENDUM: the menu item is in the stored language.
    if (settings.language !== current.language) buildMenu();
    return { ok: true, settings };
  });
}

/**
 * Popup off per site ADDENDUM: {type:"siteSet", site, off} → turn the page
 * popup off on a site (add it to offSites) or back on (remove it), read,
 * changed and written inside the storage chain.
 * @returns {Promise<{ok:true, settings:object, site:string}|{ok:false, error:string}>}
 */
export async function handleSiteSet(site, off) {
  return withStorage(async (area) => {
    const state = await readSaved(area);
    const current = await readSettings(area, state);
    const changed = withSite(current, site, off === true);
    if (changed.settings === null) return { ok: false, error: "not a site" };
    const settings = normalizeSettings(changed.settings, state);
    await writeSettings(area, settings);
    return { ok: true, settings, site: changed.site };
  });
}

/** On the sidebar page's address when it opens in a tab for a private lookup. */
const PRIVATE_PAGE = "private=1";

/**
 * Whether a lookup must leave no trace. This is the only place that decides,
 * and handleRecentAdd, the only one that writes a lookup down, does so on a
 * plain `false`. The browser vouches for a tab. The sidebar has none, and its
 * inIncognitoContext is false even in a private window, so its page asks its
 * window and says so in `private`. A page that says nothing counts as private.
 */
export function isPrivateLookup(message, sender) {
  if (message?.private === true) return true;
  if (typeof sender?.url === "string" && sender.url.endsWith(`?${PRIVATE_PAGE}`)) return true;
  if (typeof sender?.tab?.incognito === "boolean") return sender.tab.incognito;
  return message?.private !== false;
}

/**
 * Recent lookups ADDENDUM: {type:"recentAdd", entry} → put one lookup at the
 * top of the recent list. Nothing is written while the setting is off, or
 * unless the lookup is known to come from an ordinary window.
 * @returns {Promise<{ok:true, added:boolean}|{ok:false, error:string}>}
 */
export async function handleRecentAdd(entry, isPrivate) {
  if (isPrivate !== false) return { ok: true, added: false };
  return withStorage(async (area) => {
    const settings = await readSettings(area);
    if (settings.recentLookups === false) return { ok: true, added: false };
    if (normalizeRecentEntry(entry) === null) return { ok: true, added: false };
    const next = addRecent(await readKey(area, RECENT_KEY), entry, Date.now());
    await area.set({ [RECENT_KEY]: next });
    return { ok: true, added: true };
  });
}

/**
 * Recent lookups ADDENDUM: {type:"recentGet"} → the list, newest first. With
 * native words off a native entry has no card to open, so it is left out.
 * `off` tells a list turned off in Settings from one with nothing in it yet.
 * @returns {Promise<{ok:true, items:object[], off?:true}|{ok:false, error:string}>}
 */
export async function handleRecentGet() {
  return withStorage(async (area) => {
    const settings = await readSettings(area);
    if (settings.recentLookups === false) return { ok: true, items: [], off: true };
    const { items } = normalizeRecent(await readKey(area, RECENT_KEY));
    return { ok: true, items: items.filter((item) => item.kind !== "native" || settings.nativeWords) };
  });
}

/**
 * Recent lookups ADDENDUM: {type:"recentClear"} → an empty list.
 * @returns {Promise<{ok:true}|{ok:false, error:string}>}
 */
export async function handleRecentClear() {
  return withStorage(async (area) => {
    await area.set({ [RECENT_KEY]: normalizeRecent(null) });
    return { ok: true };
  });
}

// ---------------------------------------------------------------------------
// Korean language mode ADDENDUM: the message tables.
//
// A content script cannot fetch chrome-extension:// files that are not
// web_accessible_resources, and that list is not widened for this. So the
// worker fetches _locales/<lang>/messages.json once per locale, caches it,
// and serves it to every surface through one message. Unknown languages
// answer with English rather than an error.
// ---------------------------------------------------------------------------

/** The locales a table exists for; anything else is served as "en". */
export const MESSAGE_LANGUAGES = ["en", "ko"];

/** Message-table cache: lang -> Promise<object>. A rejection is not kept. */
const messagesCache = new Map();

function loadMessages(lang) {
  if (!messagesCache.has(lang)) {
    const pending = fetch(chrome.runtime.getURL(`_locales/${lang}/messages.json`))
      .then((res) => {
        if (!res.ok) throw new Error(`messages ${lang}: HTTP ${res.status}`);
        return res.json();
      })
      .then((raw) => {
        if (raw === null || typeof raw !== "object") throw new Error(`messages ${lang}: not an object`);
        return raw;
      });
    messagesCache.set(lang, pending);
    pending.catch(() => messagesCache.delete(lang));
  }
  return messagesCache.get(lang);
}

/**
 * One message from the packaged table, in file-key form, for the worker's
 * own copy (the default folder name, the omnibox rows). The fallback stands
 * in where the table cannot be read: Node, or a broken install.
 */
async function messageText(language, key, fallback) {
  if (typeof chrome === "undefined" || !chrome.runtime ||
      typeof chrome.runtime.getURL !== "function" || typeof fetch !== "function") {
    return fallback;
  }
  try {
    const table = await loadMessages(MESSAGE_LANGUAGES.includes(language) ? language : "en");
    const entry = table[key];
    const text = entry && typeof entry.message === "string" ? entry.message.trim() : "";
    return text !== "" ? text : fallback;
  } catch {
    return fallback;
  }
}

/**
 * {type:"messagesGet", lang} → the raw messages.json table for that locale,
 * in Chrome's own {key: {message, placeholders}} shape.
 * @returns {Promise<{ok:true, lang:string, messages:object}|{ok:false, error:string}>}
 */
export async function handleMessagesGet(lang) {
  const chosen = MESSAGE_LANGUAGES.includes(lang) ? lang : "en";
  if (typeof chrome === "undefined" || !chrome.runtime ||
      typeof chrome.runtime.getURL !== "function" || typeof fetch !== "function") {
    return { ok: false, error: "messages unavailable" };
  }
  try {
    return { ok: true, lang: chosen, messages: await loadMessages(chosen) };
  } catch (err) {
    return { ok: false, error: toErrorMessage(err) };
  }
}

/**
 * Sibling Sino readings ADDENDUM: whether an export needs sino.json at all.
 * True exactly when the charBack checkset carries a reading language; the
 * jaReadings/zhReadings display toggles have no say here. Pure; exported for
 * the tests.
 */
export function exportWantsSino(settings) {
  const back = settings?.anki?.charBack;
  return Array.isArray(back) && (back.includes("ja") || back.includes("zh"));
}

/**
 * Korean language mode ADDENDUM: whether an export needs ko.json at all.
 * True exactly when the language is 한국어 AND a definitions field is in
 * play: every CSV (its definitions column is always written), or an Anki
 * file whose fronts or backs carry `defs`. Anything else, English mode
 * above all, never fetches it. Pure; exported for the tests.
 */
export function exportWantsKo(settings, format) {
  if (!settings || settings.language !== "ko") return false;
  if (format === "csv") return true;
  const anki = settings.anki !== null && typeof settings.anki === "object" ? settings.anki : {};
  const fields = [anki.wordFront, anki.charFront]
    .concat(Array.isArray(anki.wordBack) ? anki.wordBack : [])
    .concat(Array.isArray(anki.charBack) ? anki.charBack : []);
  return fields.includes("defs");
}

/** The words the exports print, in the interface language. */
export async function exportText(language) {
  const text = {};
  for (const key of Object.keys(EXPORT_TEXT)) {
    text[key] = await messageText(language, key, EXPORT_TEXT[key]);
  }
  return text;
}

/**
 * {type:"savedExport", ids? | folderIds? | all?, format} → the export file.
 * `format` is "anki" (default) or "csv"; `tsv` carries the body either way,
 * and the filename extension follows the format. Rows whose dictionary entry
 * is gone are skipped and counted.
 * @returns {Promise<{ok:true, tsv:string, count:number, skipped:number, filename:string}|{ok:false, error:string}>}
 */
export async function handleSavedExport(selection, format) {
  return withStorage(async (area) => {
    const state = await readSaved(area);
    // Both formats read the settings now: the Anki file is shaped by them,
    // and the sino fetch gate below lives in them.
    const settings = await readSettings(area, state);
    const data = await savedJoinData(state.items);
    // Sino fetch gate: sino.json rides into the join only when a charBack
    // field asks for a reading language. An export with neither checked never
    // fetches it, whatever the format; a missing or malformed file degrades
    // to an empty table and empty fields, like the lookup path.
    const csv = format === "csv";
    const joinData = exportWantsSino(settings)
      ? { ...data, sino: await getSino().catch(() => guardSino(null)) }
      : data;
    // Korean fetch gate (Korean language mode ADDENDUM): ko.json rides into
    // the join only under 한국어 with a definitions field in play, so the
    // definition fields emit what the cards show. Rows the table lacks keep
    // their English definitions, like the cards' fallback.
    const rows = await joinSaved(resolveExportSelection(state, selection), joinData,
      exportWantsKo(settings, csv ? "csv" : "anki"));
    const skipped = rows.filter((row) => row.missing === true).length;
    const text = await exportText(settings.language);
    const body = csv
      ? buildCsv(rows, state.folders, text)
      : buildAnkiTsv(rows, settings, state.folders, text);
    return {
      ok: true,
      tsv: body,
      count: rows.length - skipped,
      skipped,
      filename: exportFilename(csv ? "csv" : "anki"),
    };
  });
}

/**
 * {type:"backupGet"} → the saved list as a backup file (Backup of saved words
 * ADDENDUM). Unlike an export it leaves out nothing and joins nothing.
 * @returns {Promise<{ok:true, body:string, count:number, filename:string}|{ok:false, error:string}>}
 */
export async function handleBackupGet() {
  return withStorage(async (area) => {
    const state = await readSaved(area);
    return {
      ok: true,
      body: buildBackup(state, Date.now()),
      count: state.items.length,
      filename: exportFilename("backup"),
    };
  });
}

/**
 * {type:"backupLoad", text} → add a backup file's words to the saved list.
 * An old backup can spell an entry the way older tables did, so it is
 * repaired as a stored list is on an update. The error is "invalid" or
 * "newer" when the file cannot be read as a backup. `unknown` counts what the
 * dictionary does not have, so native.json has to load where it is asked.
 * @returns {Promise<{ok:true, added:number, already:number, unknown:number, shortened:number}|{ok:false, error:string}>}
 */
export async function handleBackupLoad(text) {
  return withStorage(async (area) => {
    const backup = readBackup(text);
    if (backup.error !== null) return { ok: false, error: backup.error };
    const data = { ...(await getData()) };
    if (backup.state.items.some((item) => item.kind === "native")) data.native = await getNative();
    const repaired = repairSavedKeys(backup.state, data);
    const { state, ...counts } = mergeBackup(await readSaved(area), repaired.state, data);
    await writeSaved(area, state);
    return { ok: true, ...counts };
  });
}

/**
 * The message router, as a lookup map. Each entry takes the raw message and
 * returns the handler's promise. Exported so the tests can assert the routed
 * set against the SPEC without a chrome.runtime.
 */
export const MESSAGE_HANDLERS = {
  lookup: (m) =>
    handleLookup(m.text, m.interpret === true, m.native === true, m.sino === true,
      m.ko === true, m.at, m.next),
  compounds: (m) => handleCompounds(m.char, m.ko === true),
  usedIn: (m) => handleUsedIn(m.word, m.ko === true),
  foundIn: (m) => handleFoundIn(m.char, m.ko === true),
  openTab: (m) => handleOpenTab(m.url),
  openSettings: (m, sender) => handleOpenSettings(sender?.tab?.windowId),
  getPendingQuery: () => handleGetPendingQuery(),
  savedGet: (m) => handleSavedGet(m.ko === true),
  savedToggle: (m) => handleSavedToggle(m.kind, m.key),
  savedCheck: (m) => handleSavedCheck(m.keys),
  savedRemove: (m) => handleSavedRemove(m.ids),
  savedMove: (m) => handleSavedMove(m.ids, m.folderId),
  folderCreate: (m) => handleFolderCreate(m.name),
  folderRename: (m) => handleFolderRename(m.id, m.name),
  folderDelete: (m) => handleFolderDelete(m.id),
  settingsGet: () => handleSettingsGet(),
  settingsSet: (m) => handleSettingsSet(m.patch),
  siteSet: (m) => handleSiteSet(m.site, m.off === true),
  recentAdd: (m, sender) => handleRecentAdd(m.entry, isPrivateLookup(m, sender)),
  recentGet: () => handleRecentGet(),
  recentClear: () => handleRecentClear(),
  savedExport: (m) =>
    handleSavedExport({ ids: m.ids, folderIds: m.folderIds, all: m.all }, m.format),
  backupGet: () => handleBackupGet(),
  backupLoad: (m) => handleBackupLoad(m.text),
  messagesGet: (m) => handleMessagesGet(m.lang),
};

/** The routed handler for a message, or null when nothing handles it. */
function routeMessage(message, sender) {
  if (!message || typeof message.type !== "string") return null;
  if (!Object.prototype.hasOwnProperty.call(MESSAGE_HANDLERS, message.type)) return null;
  return MESSAGE_HANDLERS[message.type](message, sender);
}

// Guarded so this module can also be imported by Node (tests) without chrome.
if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const handler = routeMessage(message, sender);
    if (handler === null) return false;
    handler.then(sendResponse, (err) => {
      sendResponse({ ok: false, error: toErrorMessage(err) });
    });
    // Keep the message channel open for the async response.
    return true;
  });
}

// Sidebar ADDENDUM: clicking the toolbar icon toggles the panel. The call is
// idempotent and Chrome persists the setting, so it runs both at top level
// (covers a plain worker restart) and on install/update. Guarded like the
// listener above so this module still imports cleanly in Node.
if (typeof chrome !== "undefined" && chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  const enableActionToggle = () => {
    // A rejection here costs the icon-click toggle, nothing else — the panel
    // is still reachable from Chrome's own side-panel menu.
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  };
  enableActionToggle();
  if (chrome.runtime && chrome.runtime.onInstalled) {
    chrome.runtime.onInstalled.addListener(enableActionToggle);
  }
}

/**
 * Firefox ADDENDUM (2026-10-14): Firefox has no side panel API. Its sidebar is
 * sidebar_action, which the generated Firefox manifest declares in place of
 * side_panel (pipeline/make_firefox.py). Feature checks only, never the user
 * agent: in Chrome chrome.sidePanel exists and `browser` does not, so this is
 * null there and none of the Firefox paths run. Exported for the tests.
 */
export function firefoxSidebar() {
  if (typeof chrome !== "undefined" && chrome.sidePanel) return null;
  const b = typeof globalThis.browser !== "undefined" ? globalThis.browser : null;
  const sidebar = b !== null && typeof b === "object" ? b.sidebarAction : null;
  return sidebar && typeof sidebar.open === "function" ? sidebar : null;
}

// The toolbar button. Chrome with a side panel toggles it and sends no click
// (setPanelBehavior above). Firefox toggles its sidebar here: toggle() is
// called synchronously inside the handler, which Firefox counts as a user
// action. A browser with neither (Chrome before 114) gets the page in a tab.
if (typeof chrome !== "undefined" && chrome.action && chrome.action.onClicked) {
  chrome.action.onClicked.addListener(() => {
    const sidebar = firefoxSidebar();
    if (sidebar === null || typeof sidebar.toggle !== "function") {
      chrome.tabs.create({ url: panelUrl() });
      return;
    }
    try {
      const pending = sidebar.toggle();
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    } catch {
      // Nothing to fall back to: Firefox's own sidebar menu still opens it.
    }
  });
}

// Sidebar ADDENDUM (gesture fix, verified on real Chrome 2026-08-17): the
// omnibox Enter gesture does NOT survive an awaited chrome.windows.getCurrent()
// — sidePanel.open() must be the FIRST async call in the handler or it rejects
// and the tab fallback fires. So the worker tracks the focused window itself:
// seeded here (this module re-evaluates on every worker wake, and omnibox
// keystrokes wake the worker well before Enter lands) and kept fresh by
// onFocusChanged. Guarded like the listeners above for Node importability.
let focusedWindowId = null;
// Whether that window is private, for the omnibox, which names no tab.
// undefined until the browser has said.
let focusedIsPrivate;
if (typeof chrome !== "undefined" && chrome.windows && chrome.windows.getLastFocused) {
  const WINDOW_ID_NONE = chrome.windows.WINDOW_ID_NONE;
  const take = (win) => {
    // Read lastError so Chrome doesn't log an unchecked-error warning.
    if (chrome.runtime && chrome.runtime.lastError) return;
    if (!win || win.id === WINDOW_ID_NONE) return;
    focusedWindowId = win.id;
    focusedIsPrivate = win.incognito;
  };
  chrome.windows.getLastFocused(take);
  if (chrome.windows.onFocusChanged) {
    chrome.windows.onFocusChanged.addListener((windowId) => {
      // WINDOW_ID_NONE means focus left Chrome entirely; keep the last real id.
      if (windowId === WINDOW_ID_NONE) return;
      focusedWindowId = windowId;
      focusedIsPrivate = undefined;
      chrome.windows.getLastFocused(take);
    });
  }
}

/**
 * Sidebar ADDENDUM (repeat omnibox searches): the push half of the handshake.
 * The boot pull only covers a COLD panel — an already-open panel never re-asks,
 * so a second `hj` query would sit unread until the next panel open. After the
 * panel is open, poke every live extension page so an open one pulls again.
 *
 * Everything is swallowed on purpose: a rejection here is the normal cold-open
 * case (no page was listening yet), and that page's boot pull collects the
 * query anyway. Read-once semantics are untouched — only getPendingQuery
 * clears the query, so exactly one panel consumes it.
 */
function pokePanelPages(windowId) {
  if (typeof chrome === "undefined" || !chrome.runtime ||
      typeof chrome.runtime.sendMessage !== "function") {
    return;
  }
  try {
    const sent = chrome.runtime.sendMessage({
      type: "pendingQueryChanged",
      windowId,
    });
    if (sent && typeof sent.catch === "function") sent.catch(() => {});
  } catch {
    // No receiver, or the context went away mid-call. Nothing to do.
  }
}

/** The sidebar page's address, for opening it as a tab. */
function panelUrl(params) {
  const base = chrome.runtime.getURL("sidepanel/sidepanel.html");
  return params ? `${base}?${params}` : base;
}

/**
 * Sidebar ADDENDUM: the panel page as a TAB, deep-linked with the typed query.
 * Native words ADDENDUM: `scope=all` rides on the URL when the omnibox flow
 * was native-flagged. It is the tab path's equivalent of the pending query's scope.
 */
function searchUrl(text, scope) {
  return panelUrl(`q=${encodeURIComponent(text)}${scope === "all" ? "&scope=all" : ""}`);
}

/**
 * Omnibox fallback: open the panel page in a tab, respecting the disposition.
 * Used when the side panel cannot be opened (gesture edge cases, older Chrome).
 */
function openSearchTab(text, disposition, scope) {
  const url = searchUrl(text, scope);
  if (disposition === "currentTab") {
    chrome.tabs.update({ url });
  } else {
    // newForegroundTab (and any unknown disposition) opens focused;
    // newBackgroundTab stays behind. Extension pages need no permission.
    chrome.tabs.create({ url, active: disposition !== "newBackgroundTab" });
  }
}

/**
 * Open the sidebar on a query, or the search tab when the browser will not
 * open it. Called inside a user gesture and awaits nothing before open(): an
 * awaited call costs the gesture (see focusedWindowId). The query is left
 * pending for the sidebar to pull; on the tab path it is dropped again, since
 * the URL carries it and a leftover would re-run this search the next time
 * the sidebar opens. `scope` is "all", null, or a promise of either.
 *
 * `isPrivate` matters to the tab alone, since the sidebar opens in the window
 * asked for. Chrome opens an extension's page only in an ordinary window, also
 * for a private one, and an address goes into the browsing history. So unless
 * the lookup is known not to be private, the query stays pending instead, and
 * the address says no more than that the page is for a private lookup.
 *
 * Firefox ADDENDUM: the same handshake through sidebarAction.open(). Firefox
 * may not count omnibox Enter as a user action; then open() throws or rejects
 * and the tab stands in.
 */
function searchInSidebar(text, scope, windowId, disposition, isPrivate) {
  const inTab = () => {
    if (isPrivate !== false) {
      chrome.tabs.create({ url: panelUrl(PRIVATE_PAGE) });
      return;
    }
    setPendingQuery(null);
    if (scope !== null && typeof scope === "object") {
      scope.then((s) => openSearchTab(text, disposition, s));
    } else {
      openSearchTab(text, disposition, scope);
    }
  };
  setPendingQuery(text, scope);
  openSidebar(windowId, inTab);
}

/**
 * Handle an {type:"openSettings"} message from the popup's menu: the sidebar
 * opens on Settings. Chrome counts the click in the page as this gesture;
 * Firefox does not, and gets the tab.
 */
export async function handleOpenSettings(windowId) {
  setPendingQuery(null);
  pendingView = "settings";
  openSidebar(typeof windowId === "number" ? windowId : focusedWindowId, () => {
    pendingView = null;
    chrome.tabs.create({ url: panelUrl("view=settings") });
  });
  return { ok: true };
}

/**
 * Open the sidebar and tell an open one to pull what is pending, or run
 * `inTab`. Nothing may be awaited before this: the gesture would be lost.
 */
function openSidebar(windowId, inTab) {
  const sidebar = firefoxSidebar();
  const canOpen = sidebar !== null ||
    (chrome.sidePanel && chrome.sidePanel.open && windowId !== null);
  if (!canOpen) {
    inTab();
    return;
  }
  try {
    // Two-argument then(), not .then().catch(), so the fallback stays tied
    // to open() failing.
    (sidebar !== null ? sidebar.open() : chrome.sidePanel.open({ windowId }))
      .then(() => pokePanelPages(windowId), inTab);
  } catch {
    inTab();
  }
}

/**
 * Native words ADDENDUM: the omnibox flow has no client page to carry the
 * toggle, so the worker reads it from chrome.storage itself: the ONE
 * exception to the per-request flag model. The raw stored record is read
 * directly, not through normalizeSettings; absent or malformed means off.
 */
async function readNativeToggle() {
  const area = storageArea();
  if (area === null) return false;
  try {
    const got = await area.get(SETTINGS_KEY);
    const settings = got !== null && typeof got === "object" ? got[SETTINGS_KEY] : undefined;
    return settings !== null && typeof settings === "object" && settings.nativeWords === true;
  } catch {
    return false;
  }
}

/**
 * The toggle as the LAST keystroke read it. onInputEntered cannot await a
 * storage read: sidePanel.open() must be the first async call or the gesture
 * is lost (see focusedWindowId above). So Enter uses the value the
 * onInputChanged handler cached, seeded the same way focusedWindowId is:
 * keystrokes always precede Enter.
 */
let omniboxNative = false;

/**
 * Korean language mode ADDENDUM: the stored language, read raw like the
 * native toggle. Anything but a known language reads as English.
 */
async function readStoredLanguage() {
  const area = storageArea();
  if (area === null) return "en";
  try {
    const got = await area.get(SETTINGS_KEY);
    const settings = got !== null && typeof got === "object" ? got[SETTINGS_KEY] : undefined;
    const language = settings !== null && typeof settings === "object" ? settings.language : "";
    return MESSAGE_LANGUAGES.includes(language) ? language : "en";
  } catch {
    return "en";
  }
}

/**
 * The omnibox's copy, in the stored language: the default suggestion's
 * description (%s and <match> are Chrome's omnibox markup) and the markers
 * the row tails carry (rare, and the three origin classes of the origin
 * markers ADDENDUM). The fallbacks are the English table's own values (a
 * Node test pins them equal), for when the packaged table cannot be read.
 */
export const OMNIBOX_FALLBACK = Object.freeze({
  description: "Search Okpyeon for <match>%s</match>",
  plain: "Search Okpyeon",
  rare: "rare",
  native: "native",
  loan: "loan",
  hybrid: "hybrid",
});

export async function omniboxCopy() {
  const language = await readStoredLanguage();
  return {
    description: await messageText(language, "omnibox_suggestion", OMNIBOX_FALLBACK.description),
    plain: await messageText(language, "omnibox_plain", OMNIBOX_FALLBACK.plain),
    rare: await messageText(language, "marker_rare", OMNIBOX_FALLBACK.rare),
    native: await messageText(language, "marker_native", OMNIBOX_FALLBACK.native),
    loan: await messageText(language, "marker_loan", OMNIBOX_FALLBACK.loan),
    hybrid: await messageText(language, "marker_hybrid", OMNIBOX_FALLBACK.hybrid),
  };
}

/** A suggestion's text without Chrome's markup, for Firefox, which shows it as it is. */
export function plainSuggestion(description) {
  const signs = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return description.replace(/<\/?(?:match|dim)>/g, "")
    .replace(/&(amp|lt|gt|quot|apos);/g, (_, name) => signs[name]);
}

// Firefox reads the first line before it reports the keystroke, so a line
// with the typed text in it would show the one before. It gets one without.
function setFirstSuggestion(copy) {
  chrome.omnibox.setDefaultSuggestion({
    description: firefoxSidebar() === null ? copy.description : copy.plain,
  });
}

// Search popup ADDENDUM (omnibox keyword "hj"). Guarded like the listener
// above so this module still imports cleanly in Node.
if (typeof chrome !== "undefined" && chrome.omnibox && chrome.omnibox.onInputChanged) {
  // English at wiring time, so a suggestion line exists before the first
  // keystroke; each keystroke then re-sets it in the stored language.
  setFirstSuggestion(OMNIBOX_FALLBACK);
  if (firefoxSidebar() !== null) omniboxCopy().then(setFirstSuggestion);

  chrome.omnibox.onInputChanged.addListener((text, show) => {
    const suggest = firefoxSidebar() === null ? show : (rows) => show(
      rows.map((row) => ({ ...row, description: plainSuggestion(row.description) })));
    (async () => {
      try {
        omniboxNative = await readNativeToggle();
        const copy = await omniboxCopy();
        setFirstSuggestion(copy);
        const labels = { rare: copy.rare, native: copy.native, loan: copy.loan, hybrid: copy.hybrid };
        const data = await getData();
        if (!omniboxNative) {
          // The omnibox is a typed channel, so it always interprets. Toggle
          // off: exactly the pre-addendum call, native.json never fetched.
          suggest(buildOmniboxSuggestions(text, data, { interpret: true, labels }));
          return;
        }
        // Toggle on: the omnibox IS the All words search. A missing
        // native.json degrades to an empty table, not to no suggestions.
        const native = await getNative().catch(() => guardNative(null));
        suggest(
          buildOmniboxSuggestions(text, { ...data, native }, {
            interpret: true,
            native: true,
            labels,
          })
        );
      } catch {
        // Data unavailable (offline install, mid-update): no rows, no noise.
        suggest([]);
      }
    })();
  });

  // Sidebar ADDENDUM: Enter on an omnibox row opens the sidebar on the query.
  // Native words ADDENDUM: a native-flagged flow opens it in All words scope,
  // read from the keystroke-cached value, never awaited here.
  chrome.omnibox.onInputEntered.addListener((text, disposition) => {
    searchInSidebar(text, omniboxNative ? "all" : null, focusedWindowId, disposition,
      focusedIsPrivate);
  });
}

/**
 * Right-click lookup ADDENDUM: "Look up … in Okpyeon" in the browser's own
 * menu for selected text. It works where the popup cannot run: Chrome's PDF
 * viewer, and text boxes.
 */
const MENU_ID = "okpyeon-lookup";
/** The longest selection the menu searches for, as in the page popup. */
const MENU_TEXT_MAX = 30;
/** The English title, for when the message table cannot be read. */
export const MENU_FALLBACK = "Look up “%s” in Okpyeon";

/** A selection as one line of search text, cut to MENU_TEXT_MAX characters. */
export function menuQuery(selection) {
  const line = typeof selection === "string" ? selection.replace(/\s+/g, " ").trim() : "";
  return [...line].slice(0, MENU_TEXT_MAX).join("").trim();
}

/** (Re)create the menu item in the stored language. */
async function buildMenu() {
  if (typeof chrome === "undefined" || !chrome.contextMenus) return;
  // Asked for as the settings page asks, so a first run settles its language.
  const answer = await handleSettingsGet();
  const title = await messageText(answer.ok ? answer.settings.language : "en",
    "menu_lookup", MENU_FALLBACK);
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_ID, title, contexts: ["selection"] }, () => {
      // Read so Chrome logs nothing when two builds overlap.
      void chrome.runtime.lastError;
    });
  });
}

if (typeof chrome !== "undefined" && chrome.contextMenus && chrome.contextMenus.onClicked) {
  // The browser keeps the item between worker runs, so it is made on install
  // and update, and again at each start for browsers that forget it.
  chrome.runtime.onInstalled.addListener(buildMenu);
  if (chrome.runtime.onStartup) chrome.runtime.onStartup.addListener(buildMenu);

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId !== MENU_ID) return;
    const text = menuQuery(info.selectionText);
    if (text === "") return;
    // The PDF viewer can report a tab without a window.
    const placed = !!tab && tab.windowId >= 0;
    searchInSidebar(text, readNativeToggle().then((on) => (on ? "all" : null)),
      placed ? tab.windowId : focusedWindowId, "newForegroundTab",
      placed ? tab.incognito : focusedIsPrivate);
  });
}
