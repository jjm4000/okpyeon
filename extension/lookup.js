/**
 * Okpyeon: pure lookup logic.
 *
 * This module deliberately contains NO chrome.* API usage so that it can be
 * imported and unit-tested in plain Node (see test/lookup.test.mjs).
 * All chrome glue lives in background.js.
 *
 * Implements SPEC.md "Service worker behavior" rules 1-4 (including 3b).
 */

import { qwertyToHangul } from "./dubeolsik.js";
import { deromanize } from "./deromanize.js";
import { conjugatedReadings, deconjugate, endingCost, endsAdjectiveOnly, endsVerbOnly, infinitiveLemmas, isContraction } from "./deconjugate.js";
import { LEMMA_WEIGHTS, NAMES, NOUN_WEIGHTS, RUN_LEADS } from "./weights.js";

/** Rule 1: cap the input at 20 relevant (Han + Hangul) characters. */
export const MAX_RELEVANT_CHARS = 20;
/**
 * Rule 3: greedy longest-match over Han runs. FALLBACK ONLY — the real cap is
 * words.json's `maxWordLen` (the longest key actually shipped, currently 11:
 * 後天性免疫缺乏症候群). This 6 is what a bundle without the metadata gets, and
 * what the old hardcoded behavior was.
 */
export const MAX_WORD_LEN = 6;
/** words.json only contains hanja spellings of length >= 2. */
export const MIN_WORD_LEN = 2;
/** Rule 3b: hangul spans shorter than 2 syllables are skipped. */
export const MIN_HANGUL_WORD_LEN = 2;
/**
 * Rule 3b: hangul spans. FALLBACK ONLY, same rule as MAX_WORD_LEN — the real
 * cap is words.json's `maxHangulLen`.
 */
export const MAX_HANGUL_WORD_LEN = 6;

/**
 * Length metadata ADDENDUM: read a segmentation cap off words.json, falling
 * back to the documented constant when the bundle predates the field (old
 * fixtures, placeholder data).
 */
function lenMeta(value, fallback) {
  return Number.isInteger(value) && value >= MIN_WORD_LEN ? value : fallback;
}

/** Rule 3 cap for a given words.json object. */
export function maxWordLenOf(words) {
  return lenMeta(words && words.maxWordLen, MAX_WORD_LEN);
}

/** Rule 3b cap for a given words.json object. */
export function maxHangulLenOf(words) {
  return lenMeta(words && words.maxHangulLen, MAX_HANGUL_WORD_LEN);
}

/**
 * Native words ADDENDUM: fallback for native.json's `maxLen`, same rule as
 * MAX_WORD_LEN: the real cap is whatever the emitted file declares.
 */
export const MAX_NATIVE_WORD_LEN = 5;

/** Native longest-match cap for a given native.json object. */
export function nativeMaxLenOf(native) {
  return lenMeta(native && native.maxLen, MAX_NATIVE_WORD_LEN);
}

/**
 * Origin markers ADDENDUM: the three origin classes a native.json entry may
 * declare. Anything else reads as unknown, and an unknown origin is carried
 * nowhere: no field on the match, no marker on any surface.
 */
export const NATIVE_ORIGINS = Object.freeze(["native", "loan", "hybrid"]);

/** The entry's origin when it is one of the three classes, else null. */
export function nativeOriginOf(entry) {
  const origin = entry && typeof entry === "object" ? entry.origin : undefined;
  return typeof origin === "string" && NATIVE_ORIGINS.includes(origin) ? origin : null;
}
/** Word-parts addendum: sub-word glosses are capped at 2 (first sense). */
export const MAX_PART_GLOSSES = 2;
/**
 * Rule 3: when the selection contains <= 4 *Han* characters, characters that
 * only appeared inside a Han word match still get their own char card.
 * Hangul and other scripts do NOT count toward this threshold, so a selection
 * like 國民이라는 (2 Han + 3 hangul) still yields the 國/民 cards.
 */
export const CHAR_CARD_SELECTION_LIMIT = 4;

/** lvl ADDENDUM: the four character levels, curriculum first, then usage. */
export const LEVELS = ["m", "h", "a", "r"];

/** True for a valid `lvl` value. */
export function isLevel(v) {
  return v === "m" || v === "h" || v === "a" || v === "r";
}

const HAN_CHAR = /\p{Script=Han}/u;
const HANGUL_CHAR = /\p{Script=Hangul}/u;
// Characters a page inserts without showing them: the zero-width space and
// joiners, the soft hyphen, the variation selectors that pick a kanji's
// shape. A selection carries them along.
const INVISIBLE_CHAR = /\p{Default_Ignorable_Code_Point}/u;

const hasOwn = (obj, key) =>
  obj != null && Object.prototype.hasOwnProperty.call(obj, key);

/** True for a single Han code point (string of length 1 or a surrogate pair). */
export function isHan(ch) {
  return typeof ch === "string" && ch.length > 0 && HAN_CHAR.test(ch);
}

/** True for a single Hangul code point (syllable or jamo). */
export function isHangul(ch) {
  return typeof ch === "string" && ch.length > 0 && HANGUL_CHAR.test(ch);
}

// Radicals with code points of their own (⽔ is 水). NFC leaves them alone, and
// a page copied out of a PDF is full of them.
const RADICAL_FORM = /[\u2e80-\u2fdf]/g;

/**
 * Rule 2: NFC normalization, and a radical form becomes the character it
 * stands for. Non-strings normalize to "".
 */
export function normalize(text) {
  if (typeof text !== "string") return "";
  return text.normalize("NFC").replace(RADICAL_FORM, (ch) => ch.normalize("NFKC"));
}

/**
 * Rule 1: NFC-normalize, then split into runs of contiguous same-script
 * characters, preserving order. Anything that is neither Han nor Hangul breaks
 * a run, and a script change also breaks a run, so segmentation never spans a
 * boundary (e.g. "國A民" cannot match the word 國民, and "國민" yields two runs).
 * An invisible character (INVISIBLE_CHAR) is dropped and breaks nothing.
 * The cap applies to the total number of relevant characters across all runs.
 *
 * @returns {Array<{script:"han"|"hangul", chars:string[]}>}
 */
export function extractRuns(text, cap = MAX_RELEVANT_CHARS) {
  const runs = [];
  let current = null;
  let taken = 0;
  for (const ch of normalize(text)) {
    if (taken >= cap) break;
    if (INVISIBLE_CHAR.test(ch)) continue;
    const script = isHan(ch) ? "han" : isHangul(ch) ? "hangul" : null;
    if (script === null) {
      current = null;
      continue;
    }
    if (current === null || current.script !== script) {
      current = { script, chars: [] };
      runs.push(current);
    }
    current.chars.push(ch);
    taken += 1;
  }
  return runs;
}

/**
 * The next word (Everyday words ADDENDUM): for each run of extractRuns the run
 * of hangul after it, where only a space is between, and `after` for the last.
 * "" stands for none.
 */
function wordsAfter(text, after) {
  const shown = [...normalize(text)].filter((ch) => !INVISIBLE_CHAR.test(ch)).join("");
  const runs = [...shown.matchAll(/\p{Script=Han}+|\p{Script=Hangul}+/gu)];
  return runs.map((run, i) => {
    const rest = shown.slice(run.index + run[0].length);
    if (i + 1 === runs.length) return rest.trim() === "" ? (/^\p{Script=Hangul}+/u.exec(normalize(after)) || [""])[0] : "";
    const next = runs[i + 1];
    return isHangul(next[0][0]) && /^\s+$/.test(shown.slice(run.index + run[0].length, next.index)) ? next[0] : "";
  });
}

/** Rule 2: map one character through variants.map to its canonical form. */
export function toCanonical(ch, variantMap) {
  const mapped = hasOwn(variantMap, ch) ? variantMap[ch] : ch;
  return typeof mapped === "string" && mapped.length > 0 ? mapped : ch;
}

/** The characters that `ch` also writes, busiest first: variants.json `also` (复 "復複覆"). */
const alsoOf = (ch, also) => (hasOwn(also, ch) && typeof also[ch] === "string" ? [...also[ch]] : []);

/** The most spellings respell tries for one span: three characters with three targets each. */
export const RESPELL_TRIES = 64;

/**
 * Also ADDENDUM: a simplified or Japanese form that is a character of its own
 * as well (医 the quiver, for 醫) stands in a word for the other one. Asked
 * only when the span is no word as `map` spells it. Returns the items with
 * the canonical characters of the commonest word they can spell, or null.
 *
 * @param {Array<{surface:string, canonical:string}>} items
 * @param {object} wordTable words.json `words` object
 * @param {object} also variants.json `also` object
 */
function respell(items, wordTable, also) {
  const choices = items.map((it) => [it.canonical, ...alsoOf(it.surface, also)]);
  const count = choices.reduce((n, c) => n * c.length, 1);
  let best = null;
  for (let i = 1; i < Math.min(count, RESPELL_TRIES); i += 1) {
    let left = i;
    const spelling = choices.map((c) => {
      const pick = c[left % c.length];
      left = Math.floor(left / c.length);
      return pick;
    });
    const key = spelling.join("");
    if (!hasOwn(wordTable, key)) continue;
    const f = wordFrequency(wordTable[key]);
    if (best === null || f < best.f) best = { f, spelling };
  }
  return best && items.map((it, k) => ({ surface: it.surface, canonical: best.spelling[k] }));
}

/** The best (lowest) frequency bucket among a word's senses; Infinity for none. */
const wordFrequency = (senses) => Math.min(...[].concat(senses).map((sense) => (sense && sense.f) ?? Infinity));

/**
 * Greedy longest-match segmentation, for rule 3 (Han runs). A hangul run is
 * split by splitHangulRun.
 *
 * At each position it tries the longest candidate first and accepts the first
 * one `isWord` approves; a rejected position advances by a single item.
 *
 * @param {Array<{surface:string, canonical:string}>} items
 * @param {(key:string, start:number, len:number) => boolean} isWord
 * @param {number} minLen
 * @param {number} maxLen
 * @param {(slice:Array) => Array|null} [respelled] the slice spelled another
 *        way that is a word, asked at each length after isWord says no
 * @returns {Array<{kind:"word"|"char", start:number, length:number,
 *                  surface:string, canonical:string,
 *                  items:Array<{surface:string, canonical:string}>}>}
 */
function greedySegment(items, isWord, minLen, maxLen, respelled) {
  const segments = [];
  let i = 0;
  while (i < items.length) {
    let matchedLen = 0;
    let slice = items.slice(i, i + 1);
    const limit = Math.min(maxLen, items.length - i);
    for (let len = limit; len >= minLen; len -= 1) {
      const tried = items.slice(i, i + len);
      const key = tried.map((it) => it.canonical).join("");
      const word = isWord(key, i, len) ? tried : respelled ? respelled(tried) : null;
      if (word !== null) {
        matchedLen = len;
        slice = word;
        break;
      }
    }
    const length = matchedLen || 1;
    segments.push({
      kind: matchedLen ? "word" : "char",
      start: i,
      length,
      surface: slice.map((it) => it.surface).join(""),
      canonical: slice.map((it) => it.canonical).join(""),
      items: slice,
    });
    i += length;
  }
  return segments;
}

/**
 * Rule 3: greedy longest-match segmentation of a single Han run.
 *
 * Word keys are looked up in their canonical (variant-mapped) form, while each
 * segment also carries the original surface form for display.
 *
 * @param {string[]} run single Han run (array of code points)
 * @param {object} wordTable words.json `words` object
 * @param {object} variantMap variants.json `map` object
 * @param {number} [maxLen] longest span to try (words.json `maxWordLen`)
 * @param {object} [also] variants.json `also` object
 */
export function segmentRun(run, wordTable, variantMap, maxLen = MAX_WORD_LEN, also = {}) {
  const items = run.map((ch) => ({ surface: ch, canonical: toCanonical(ch, variantMap) }));
  return greedySegment(items, (key) => hasOwn(wordTable, key), MIN_WORD_LEN, maxLen,
    (slice) => respell(slice, wordTable, also));
}

/**
 * Alt+click ADDENDUM: the word at one character of a Han run, as written. The
 * longest dictionary word that covers it, the commonest of those as long (in
 * 大韓民國憲法 憲 is in 憲法, not 國憲), or the character alone.
 *
 * @param {string} run a run of hanja
 * @param {number} at which of its characters was clicked, from 0
 * @param {{words: object, variants: object}} data
 */
export function wordAt(run, at, data) {
  const chars = [...run];
  // Character by character, so that `at` keeps counting the run as written.
  const items = chars.map((ch) => {
    const surface = normalize(ch);
    return { surface, canonical: toCanonical(surface, data.variants.map) };
  });
  const spell = (slice) => slice.map((it) => it.canonical).join("");
  const wordTable = data.words.words;
  const longest = Math.min(maxWordLenOf(data.words), chars.length);
  for (let len = longest; len >= MIN_WORD_LEN; len -= 1) {
    const last = Math.min(at, chars.length - len);
    let best = null;
    for (let from = Math.max(0, at - len + 1); from <= last; from += 1) {
      const slice = items.slice(from, from + len);
      const exact = hasOwn(wordTable, spell(slice));
      const word = exact ? slice : respell(slice, wordTable, data.variants.also || {});
      if (word === null || (best !== null && best.exact && !exact)) continue;
      const f = wordFrequency(wordTable[spell(word)]);
      if (best === null || (exact && !best.exact) || f < best.f) best = { from, f, exact };
    }
    if (best) return chars.slice(best.from, best.from + len).join("");
  }
  return chars[at] ?? run;
}

/**
 * The prices of a split (splitHangulRun). They were fitted on 10,000 compounds
 * of 우리말샘 that words.json does not have, then adjusted by reading what they
 * change in 60,000 runs of the subtitle list. 30,000 more compounds score alike.
 */
const SPLIT = {
  // A word: less for each syllable past the second, more for each bucket of
  // rarity and for a word with no English.
  word: 2, native: 2.5, longer: 0.45, bucket: 0.2, unglossed: 0.5, lessCommon: 0.5, rare: 1,
  // A syllable no word covers: the first of the run, one of DETERMINERS or
  // NOUN_PREFIXES there, one between words, the last, one of NOUN_SUFFIXES.
  first: 4.5, determiner: 3, prefix: 3.5, middle: 3.5, last: 4, suffix: 2.5,
  // What follows the last word (endingOf). likeWord is an ending that is also
  // a hanja word (여자가요 and 歌謠), unlikely one that seldom is an ending
  // (시대 and 時代), short a copula of one syllable (취급자 is no 취급 + 자).
  // cut is for a verb that is the end of a word (주머니). The last three are for
  // an ending after a syllable no word covers: the first of the run, another
  // one, and one that makes a word with the syllable after it (위기 + 에).
  ending: 0.5, short: 1.5, likeWord: 2, unlikely: 4, adjectival: 2.7, verb: 2, cut: 2, afterFirst: 1.5, afterBare: 0.5, rival: 2,
  // A last syllable that makes a word with the one before it (경제성 + 장), and
  // the same where that word is met more than the whole (선거제 + 도).
  torn: 1, tornApart: 3.5,
};

/**
 * The syllables that most often stand before a word of two syllables to make
 * one of three (非現實), and after one (現實性), in words.json. Text writes
 * this, my and one together with a word too (이순간을, 한시간), and the nouns
 * of place and time, the last of NOUN_SUFFIXES (고통속에).
 */
const NOUN_PREFIXES = new Set("비무초재반순탈총준항범신미고역불부과");
const DETERMINERS = new Set("이그저내제한두세네몇");
/** Numbers, and 양 "both", which stand before a word so: 삼형제 is 兄弟, 양어깨 어깨. */
const NUMBERS = new Set("삼사오육칠팔구십양");
const NOUN_SUFFIXES = new Set("적자기성사화제장법인지학가원부관소수증선권대어물력병계식국금점체전차도서실론품범감량비형회시주상문표업염과판율심군구석률분애명중단쪽씨날" +
  "속후때앞뒤밖안위하밤");

/** The splits and the endings already read, per bundle, as readMemos holds the runs. */
const splitMemos = new WeakMap();

function splitMemoOf(bundle) {
  let memo = splitMemos.get(bundle);
  if (memo === undefined) {
    memo = { splits: new Map(), endings: new Map() };
    splitMemos.set(bundle, memo);
  }
  return memo;
}

/** map.get(key), made and kept when it is not there yet. */
function remembered(map, key, make) {
  let value = map.get(key);
  if (value === undefined) {
    value = make();
    if (map.size >= READ_MEMO_CAP) map.clear();
    map.set(key, value);
  }
  return value;
}

/**
 * Rule 3b: the words of a single hangul run, by the split of the whole run
 * that leaves the least unexplained (Split ADDENDUM, 2026-12-31). It used to
 * take the longest word from the left, which broke 경제성장률 into 經濟性 and
 * a rest that is nothing.
 *
 * Every split has a price. A syllable no word covers costs more than a word,
 * most of all the first one, and what can follow a noun costs less than a
 * word: 정기적으로 is 定期 with an ending and not 奇蹟 with a syllable on each
 * side. At equal prices the longer first word stays. A run that is a word is
 * that word.
 *
 * With `native` the native words of the run count as words too. A syllable
 * no word covers produces nothing (there are no hangul "char" cards).
 *
 * @param {string[]} run single Hangul run (array of syllables)
 * @param {object} bundle the data tables
 * @param {boolean} native whether the native table is asked
 * @returns {Array<{start:number, length:number, surface:string, hanja:boolean, verb?:true}>}
 *          the words in order; `hanja` is false for one only the native table
 *          has, and `verb` marks the verb form a run ends in
 */
function splitHangulRun(run, bundle, native) {
  const surface = run.join("");
  return remembered(splitMemoOf(bundle).splits, (native ? "+" : "") + surface, () => {
    const maxLen = Math.max(maxHangulLenOf(bundle.words), native ? nativeMaxLenOf(bundle.native) : 0);
    const { price, hanja } = run.length < MIN_HANGUL_WORD_LEN ? { price: Infinity } : wordPrice(surface, bundle, native);
    if (run.length <= maxLen && price < Infinity) return [{ start: 0, length: run.length, surface, hanja }];
    return cheapestSplit(run, bundle, native, maxLen);
  });
}

function cheapestSplit(run, bundle, native, maxLen) {
  const count = run.length;
  const { endings } = splitMemoOf(bundle);
  const endingAt = (at, after) => {
    const before = run.slice(Math.max(0, at - 2), at).join("");
    const tail = run.slice(at).join("");
    return remembered(endings, `${before.slice(-1)}${before.length}${after}${tail}`,
      () => endingOf(before, tail, bundle, after));
  };
  // best[i] is the cheapest split of what follows syllable i: its first word,
  // if one starts there, and the ending that follows, if the rest is one.
  const best = new Array(count + 1);
  // lead[i] is the same where no word covers what stands before syllable i.
  const lead = new Array(count + 1);
  best[count] = lead[count] = { price: 0, word: null, ending: null };
  const withRest = (at, price, word, ending, table = best) => ending !== null && ending.price < table[at].price
    ? { price: price + ending.price, word, ending }
    : { price: price + table[at].price, word, ending: null };
  for (let i = count - 1; i >= 0; i -= 1) {
    let ending = i === count - 1 ? null : endingAt(i + 1, "syllable");
    // 위 + 기에 is no better than 위기 + 에.
    if (i > 0 && ending !== null) {
      const rival = i + 2 < count && isAttested(run[i] + run[i + 1], bundle, true) && endingAt(i + 2, "hanja") !== null;
      ending = { ...ending, price: ending.price + (rival ? SPLIT.rival : SPLIT.afterBare) };
    }
    const closes = i === count - 1 || (ending !== null && ending.price < best[i + 1].price);
    let bare = SPLIT.middle;
    if (i === 0) {
      // (사장님 is 社長.)
      const number = NUMBERS.has(run[0]) && !(count > 1 && hanjaBucket(run[0] + run[1], bundle) < RARE_BUCKET);
      bare = number || DETERMINERS.has(run[0]) ? SPLIT.determiner : NOUN_PREFIXES.has(run[0]) ? SPLIT.prefix : SPLIT.first;
      // 분하고 is 분하다, whether the dictionary has it or not, and not 分下.
      if (closes && run[1] !== "하") bare += SPLIT.afterFirst;
    }
    else if (closes) bare = NOUN_SUFFIXES.has(run[i]) || isCommonNoun(run[i], bundle) ? SPLIT.suffix : SPLIT.last;
    best[i] = withRest(i + 1, bare, null, ending);
    lead[i] = withRest(i + 1, bare, null, ending, lead);
    for (let length = Math.min(maxLen, count - i); length >= MIN_HANGUL_WORD_LEN; length -= 1) {
      const surface = run.slice(i, i + length).join("");
      const at = i + length;
      // 개의 is 개 with a particle before it is 介意, and more so inside a run.
      if (i > 0 && at === count && surface !== REPORT && RUN_LEADS.has(surface) && RUN_LEADS.get(surface) !== surface) continue;
      const { price, hanja, kind } = wordPrice(surface, bundle, native);
      if (price + Math.min(SPLIT.ending, best[at].price) > Math.max(best[i].price, lead[i].price)) continue;
      const tried = withRest(at, price, { start: i, length, surface, hanja }, at === count ? null : endingAt(at, kind));
      // 경제성 + 장 is no better than 경제 + 성장. (심리학 + 적 is.)
      if (length === 3 && at < count && run[at] !== "적" && tried.ending === null && best[at].word === null &&
        isAttested(surface.slice(0, 2), bundle, true) && isAttested(run[at - 1] + run[at], bundle, true)) tried.price += SPLIT.torn;
      else if (at < count && (at + 1 === count || endingAt(at + 1, "hanja") !== null) &&
        isCutCompound(surface, run[at], bundle)) tried.price += SPLIT.tornApart;
      // 불포화용액 is 不飽和 + 溶液, and not 불 + 飽和溶液.
      if (i === 1 && length > 2 && hasEnglish(run.slice(0, 3).join(""), bundle)) tried.price += SPLIT.torn;
      // 저수용량 is 貯水 + 容量, and not 저 + 受容量. (고함수율 is 高 + 含水率.)
      if (i === 1 && length > 2 && hanja && !hasEnglish(surface, bundle) &&
        (!NOUN_PREFIXES.has(run[0]) || hanjaBucket(run[0] + run[1], bundle) < RARE_BUCKET) &&
        isAttested(run[0] + run[1], bundle, true) && isAttested(surface.slice(1), bundle, true)) tried.price += SPLIT.tornApart;
      const beats = (found) => tried.price < found.price || (found.word === null && tried.price === found.price);
      if (beats(best[i])) best[i] = tried;
      // 류진호 is a name and no 鎭護: a word of two syllables that only a word
      // list has (isListed) needs more than letters before it. A longer one is
      // hardly met by chance (레닌주의자). And 부총재 is 副 + 總裁, where 무용단
      // has 무용 and is no 無 + 溶斷. (저농축: 低.)
      const last = at === count || tried.ending !== null;
      const prefixed = i === 1 && last && (NOUN_PREFIXES.has(run[0]) || run[0] === "저") && !isAttested(run[0] + run[1], bundle, true);
      const stray = i > 0 && length === 2 && hanja && !prefixed && isListed(surface, bundle);
      if (!stray && beats(lead[i])) lead[i] = tried;
    }
  }
  const words = [];
  for (let i = 0; i < count;) {
    const { word, ending } = (words.length === 0 ? lead : best)[i];
    if (word !== null) words.push(word);
    i += word === null ? 1 : word.length;
    if (ending === null) continue;
    if (native && ending.verb !== null) {
      words.push({ start: count - ending.verb.length, length: ending.verb.length, surface: ending.verb, hanja: false, verb: true });
    }
    break;
  }
  return words;
}

/**
 * What `surface` costs as a word of a split, Infinity when it is none,
 * whether hanja spell it, and "native" when the native table has it too (우리
 * is also 牛李).
 */
function wordPrice(surface, bundle, native) {
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const wordTable = (bundle.words && bundle.words.words) || {};
  const nativeWords = (native && bundle.native && bundle.native.words) || {};
  let price = Infinity;
  const hanja = hasOwn(byHangul, surface) && Array.isArray(byHangul[surface]) && byHangul[surface].length > 0;
  if (hanja) {
    const senses = byHangul[surface].flatMap((spelling) => wordTable[spelling] || [])
      .filter((entry) => entry && entry.hangul === surface);
    const common = senses.filter((entry) => entry.rare !== true);
    price = SPLIT.word - SPLIT.longer * (surface.length - MIN_HANGUL_WORD_LEN) + SPLIT.bucket * bestBucket(senses) +
      (hasEnglish(surface, bundle) ? 0 : SPLIT.unglossed) +
      (common.length === 0 ? SPLIT.rare : common.every((entry) => entry.lessCommon === true) ? SPLIT.lessCommon : 0);
  }
  if (surface !== COPULA) {
    // 가공되다 inside a longer run is 加工 and what follows, not one native word.
    const entries = usableNativeEntries(nativeWords, surface).filter((entry) => !(surface.endsWith("다") && entry.parts && entry.parts[0] && [...(entry.parts[0].hanja || "")].length > 1));
    if (entries.length > 0) {
      // A native noun has no bucket, so its weight says how common it is.
      const bucket = Math.min(bestBucket(entries), Math.max(0, (LEMMA_BUCKET_WEIGHTS[0] - nounWeight(surface, bundle)) / 2));
      const named = hanja || entries.some((entry) => !ADVERB_POS.has(entry.pos));
      return { price: Math.min(price, SPLIT.native + SPLIT.bucket * bucket), hanja, kind: named ? "native" : "adverb" };
    }
  }
  return { price, hanja, kind: "hanja" };
}

/** The commonest frequency bucket of some entries, 7 when none has one. */
const bestBucket = (entries) => entries.length === 0 ? 7 : Math.min(...entries.map((entry) => entry.f ?? 7));

/** 報告, which ends compounds (상황보고) and is as often 보다's 보고 (우리보고). */
const REPORT = "보고";

/** 制度, which ends compounds (선거제도) more than 도 comes after 선거제. */
const INSTITUTION = "제도";

/** 가지 "kinds" (여러가지), which on its own is 가다's or 가지다's. */
const KINDS = "가지";

/** No verb form that follows a noun is longer than this. */
const MAX_VERB_TAIL = 7;

/**
 * What `tail` is as the rest of a run after the noun that ends in `word`:
 * particles, 하다 and its like, the copula, -적 with either, or a verb form
 * that text writes without the space (어디가요, 정신차려), which only a word
 * takes and no lone syllable. {price, verb} with the verb form, or null.
 */
function endingOf(word, tail, bundle, after) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const ending = (price, verb = null) => ({ price, verb });
  if (tail[0] === "적" && word.length > 1) {
    return tail === "적" || endsWord("적", tail.slice(1), nativeWords) ? ending(SPLIT.adjectival) : null;
  }
  // 이어를 is no adverb 이어 with a particle, though 아직도 is one.
  if (!(after === "adverb" && /^[이가을를의와과]/.test(tail)) && followsNoun(word, tail, bundle)) {
    // 취급 + 자 (이자) is no better than 취급자, but 진행중인 is no 中人.
    if (tail.length === 1 && !particlesFollow(word, tail) && !(tail === "인" && /[중적]$/.test(word))) return ending(SPLIT.short);
    // (하지 is 하다's far more than 夏至.)
    if (!isAttested(tail, bundle) || isMetAsVerb(tail, verbRunWeight(tail, bundle), bundle)) return ending(SPLIT.ending);
    return ending(isLikelyEnding(word, tail, bundle) ? SPLIT.likeWord : SPLIT.unlikely);
  }
  if (after === "syllable" || tail.length > MAX_VERB_TAIL) return null;
  // The same syllables as a noun: kinds (여러가지), a report (상황보고), and a
  // suffix with its particle (존경심을 is not 심다's).
  if (tail.startsWith(KINDS) && (tail === KINDS || particlesFollow(KINDS, tail.slice(KINDS.length)))) return null;
  if (tail === REPORT && after === "hanja") return null;
  // The likelier of the two, where the first syllable can be a particle:
  // 필요가있다 is 필요가 있다, 어디가세요 is 어디 가세요.
  const whole = verbRunWeight(tail, bundle);
  const rest = "이가은는을를도에".includes(tail[0]) && particlesFollow(word, tail[0]) ? verbRunWeight(tail.slice(1), bundle) : 0;
  for (let length = tail.length; length >= MIN_HANGUL_WORD_LEN; length -= 1) {
    const noun = tail.slice(0, length);
    if (isAttested(noun, bundle, true) && noun !== REPORT && !isMetAsVerb(noun, Math.max(whole, rest), bundle) &&  (length === tail.length || particlesFollow(noun, tail.slice(length)))) return null;
  }
  if (/^[^가하][을를은는도]$/.test(tail) && NOUN_SUFFIXES.has(tail[0])) return null;
  if (Math.max(whole, rest) < MIN_VERB_TAIL_WEIGHT) return null;
  // 머니 is the end of 주머니 before it is 멀다's.
  const cut = [1, 2].some((k) => k <= word.length && wordPrice(word.slice(-k) + tail, bundle, true).price < Infinity);
  return ending(SPLIT.verb + (cut ? SPLIT.cut : 0), rest > whole ? tail.slice(1) : tail);
}

/** What makes a verb or an adjective of a noun, beside LIGHT_VERBS. */
const AFTER_NOUN_VERBS = new Set(["스럽다", "당하다", "해지다"]);

/** The first syllables of these, of LIGHT_VERBS and of the copula, in all their forms. */
const AFTER_NOUN_FIRST = new Set("하한할함합해했되된될됨됩돼됐됬시스당이인일임입였예여");

/** endsWord, and the endings that only a longer run has room for. */
function followsNoun(word, tail, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  // 만하면 is 만하다's, and not 晩夏 with the copula.
  if (word.endsWith("하") && isShortCopula(tail, nativeWords) && !particlesFollow(word, tail)) return isCopula(tail, nativeWords);
  if (endsWord(word, tail, nativeWords) || (!endsInCoda(word) && !/^(게|지[를는도])$/.test(tail) && isCopula("이" + tail, nativeWords))) return true;
  if (tail.endsWith("요") && tail.length > 1 && particlesFollow(word, tail.slice(0, -1))) return true;
  if ((/^이?(긴|기(도|는|까지|만|에|에는))$/.test(tail) && (tail[0] === "이" || !endsInCoda(word))) || /^이래요?$/.test(tail)) return true;
  if (/^하고./.test(tail) && particlesFollow("하고", tail.slice(2))) return true;
  // 에서 without its 에 (여기서도).
  if (/^서./.test(tail) && followsNoun(word, "에" + tail, bundle)) return true;
  if (/^[거것]/.test(tail) && isCopula(tail.slice(1), nativeWords)) return true;
  const any = /^(.+)든지?$/.exec(tail);
  if (any !== null && particlesFollow(word, any[1])) return true;
  if (copulaCost(word, tail, nativeWords) !== null) return true;
  return isOfLightVerb(tail, bundle);
}

/** True for the forms of 하다, 되다 and 시키다 and of the few others typed against a noun: 했던, 해주고, 하기에. */
function isOfLightVerb(tail, bundle) {
  if (!AFTER_NOUN_FIRST.has(tail[0])) return false;
  if (/^[함됨]/.test(tail) && particlesFollow(tail[0], tail.slice(1))) return true;
  const ofLightVerb = (lemma) => {
    if (AFTER_NOUN_VERBS.has(lemma) || LIGHT_VERBS.includes(lemma)) return true;
    const helper = /^(해|돼|되어|시켜)(.+)$/.exec(lemma);
    return helper !== null && HELPER_VERBS.has(helper[2]);
  };
  const one = { minSyllables: 1 };
  if ([one, { ...one, rare: true }].some((opts) => conjugatedReadings(tail, opts).some(({ lemma }) => ofLightVerb(lemma)))) return true;
  // 하기에 and 해서는 as well as 했던 and 해주고.
  const claim = deconjugatedClaim([...tail], bundle);
  const rest = claim === null ? "" : tail.slice(claim.spans || claim.length);
  return claim !== null && (rest === "" || SECOND_PASS_PARTICLES.includes(rest)) && claim.lemmas.some(ofLightVerb);
}

/** 말, 집, 때: log2 of the count, as all weights. */
const COMMON_NOUN_WEIGHT = 12;

/** True for a native noun of one syllable that text may write with the word before it (무슨말인지). */
function isCommonNoun(syllable, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  return nounWeight(syllable, bundle) >= COMMON_NOUN_WEIGHT && entriesWithPos(nativeWords, syllable, SECOND_PASS_SINGLE_POS).length > 0;
}

/**
 * True for a hanja word that the count gives to the verb of the same form (가요,
 * 주세), which weighs `verb`. A nominal stands where a noun does, so 주기 is 週期.
 */
function isMetAsVerb(word, verb, bundle) {
  const weight = nounWeight(word, bundle);
  if (weight >= bucketNounWeight(word, bundle) || RUN_LEADS.get(word) === word) return false;
  return weight < UNKNOWN_NOUN_WEIGHT || (verb - weight > MUCH_HEAVIER && !word.endsWith("기"));
}
const MUCH_HEAVIER = 10;

/**
 * True for a hanja word that is in the tables only because a Korean word list
 * has it: such a row has no `glosses` at all.
 */
function isListed(surface, bundle) {
  const wordTable = (bundle.words && bundle.words.words) || {};
  const nativeWords = (bundle.native && bundle.native.words) || {};
  return usableNativeEntries(nativeWords, surface).length === 0 && bundle.words.byHangul[surface]
    .every((spelling) => [].concat(wordTable[spelling] || []).every((sense) => sense.hangul !== surface || sense.glosses === undefined));
}

/** True where a hanja word read `surface` has a definition in English. */
function hasEnglish(surface, bundle) {
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const wordTable = (bundle.words && bundle.words.words) || {};
  return hasOwn(byHangul, surface) && byHangul[surface].flatMap((spelling) => wordTable[spelling] || [])
    .some((sense) => sense && sense.hangul === surface && sense.glosses && sense.glosses.length > 0);
}

/**
 * True where `tail`, which is a word too, is often met after a noun: 하지 (夏至),
 * 이자 (利子), but not 시대 (時代), which only a rare form of the copula spells.
 */
function isLikelyEnding(word, tail, bundle) {
  if (/^서./.test(tail)) return followsNoun(word, "에" + tail, bundle);
  return particlesFollow(word, tail) || /^이래요?$/.test(tail) ||
    [tail, "이" + tail].flatMap((run) => conjugatedReadings(run))
      .some(({ lemma, ending }) => (lemma === COPULA || LIGHT_VERBS.includes(lemma)) && endingCost(ending, lemma) < 6);
}

/** A verb form lighter than this ends a name sooner than a run: 제시카는 has no 카다. */
const MIN_VERB_TAIL_WEIGHT = 8;

/** The weight of the native verb the run `tail` is a form of on its own, 0 when it is none or a noun leads. */
function verbRunWeight(tail, bundle) {
  if (tail.length < 2) return 0;
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const { blank, form, words } = readRun([...tail], bundle);
  if (blank) return 0;
  if (form === null) {
    return tail.endsWith("다") && words.length === 1 && words[0].word === tail ? lemmaWeight(tail, nativeWords) : 0;
  }
  // 무쌍한 is 無雙 with 하다, a hanja word of the split.
  const ofHanja = (lemma) => LIGHT_VERBS.some((light) => lemma.length > light.length + 1 && lemma.endsWith(light) &&
    isAttested(lemma.slice(0, -light.length), bundle));
  return words.length === 0 && form.surface === tail && !form.lemmas.some(ofHanja) ? lemmaWeight(form.lemmas[0], nativeWords) : 0;
}

/** The first usable sense of a `words` entry (entries are homograph arrays). */
function firstSense(raw) {
  const list = Array.isArray(raw) ? raw : [raw];
  return list.find((e) => e && typeof e === "object") || null;
}

/**
 * Compare two candidate segmentations by the word-parts priority order:
 * (1) most chars covered by gloss-bearing sub-words, (2) most chars covered by
 * any sub-word, (3) fewest segments.
 */
function isBetterSegmentation(a, b) {
  if (a.glossed !== b.glossed) return a.glossed > b.glossed;
  if (a.covered !== b.covered) return a.covered > b.covered;
  return a.segs < b.segs;
}

/**
 * Word-parts tie-break ADDENDUM (2026-10-24, measured): when a word at this
 * position and a bare character here explain the rest equally well (大學生
 * as 大學 + 生 or 大 + 學生), the word wins, so the split is the word plus a
 * suffix: Wiktionary's etymologies give that shape for 119 of the 144 tied
 * three-character words they name (韓國語, 日本人, 月曜日). The exception is a
 * bound prefix, which stands alone in front of a word (不可能, 無關心, 再放送,
 * 一部分). With it the rule matches 128 of 144; the old tie-break, which kept
 * the bare character, matched 25. Three-character words only: inside longer
 * words the old tie-break is the better one (三民 + 主義, 人海 + 戰術), and
 * the measurement covered only three characters.
 */
const BOUND_PREFIXES = new Set(["不", "無", "未", "非", "再", "反", "一"]);

function isTiedSegmentation(a, b) {
  return a.glossed === b.glossed && a.covered === b.covered && a.segs === b.segs;
}

/**
 * Word-parts addendum: re-segment the interior of a word's canonical spelling.
 *
 * NOT greedy longest-match (unlike rules 3/3b). A small dynamic program over
 * the word picks the segmentation maximizing, in priority order: chars covered
 * by gloss-bearing sub-words, then chars covered by any sub-word, then fewest
 * segments. This prefers 資本 + 主義 over the greedy 資本主 + 義, because the
 * stub entry 資本主 carries no glosses and so explains nothing — while still
 * letting a gloss-less sub-word beat no split at all (priority 2).
 *
 * Only words of >= 3 characters get parts. The full span is excluded from the
 * candidate set so a word is never listed as its own part — the exclusion is by
 * span, not by key: for a 3-char word the length-3 candidate at offset 0 IS the
 * word and is rejected, but the same key appearing as a proper sub-span of a
 * longer word remains valid.
 *
 * Cost is O(n * maxLen) with n <= 20, i.e. negligible.
 *
 * @param {string} canonical the word's canonical hanja spelling
 * @param {object} wordTable words.json `words` object
 * @param {number} [maxLen] longest sub-word to try (words.json `maxWordLen`)
 * @returns {Array<object>|null} parts, or null when no multi-char sub-word exists
 */
export function buildWordParts(canonical, wordTable, maxLen = MAX_WORD_LEN) {
  const chars = [...canonical];
  const total = chars.length;
  if (total < 3) return null;

  // dp[i] = best segmentation of the suffix starting at i, plus the first
  // segment of that segmentation so the choice can be reconstructed.
  const dp = new Array(total + 1);
  dp[total] = { glossed: 0, covered: 0, segs: 0, len: 0, isWord: false };

  for (let i = total - 1; i >= 0; i -= 1) {
    let best = null;
    const consider = (len, isWord, glossedChars) => {
      const next = dp[i + len];
      const candidate = {
        glossed: glossedChars + next.glossed,
        covered: (isWord ? len : 0) + next.covered,
        segs: 1 + next.segs,
        len,
        isWord,
      };
      if (best === null || isBetterSegmentation(candidate, best) ||
          (total === 3 && isWord && !best.isWord && best.len === 1 &&
           isTiedSegmentation(candidate, best) && !BOUND_PREFIXES.has(chars[i]))) {
        best = candidate;
      }
    };

    // Leaving the char uncovered is always an option; considered first so that
    // exact ties resolve deterministically toward earlier candidates.
    consider(1, false, 0);

    const limit = Math.min(maxLen, total - i);
    for (let len = MIN_WORD_LEN; len <= limit; len += 1) {
      if (i === 0 && len === total) continue; // never a part of itself
      const key = chars.slice(i, i + len).join("");
      if (!hasOwn(wordTable, key)) continue;
      const sense = firstSense(wordTable[key]);
      // A word only the Korean dictionaries have carries no `glosses`. As a
      // part it would hide what its characters mean (人海 in 人海戰術).
      if (sense === null || !Array.isArray(sense.glosses)) continue;
      const glossBearing = sense.glosses.length > 0;
      consider(len, true, glossBearing ? len : 0);
    }

    dp[i] = best;
  }

  // Reconstruct, and bail out when the winning segmentation is all bare chars.
  const parts = [];
  let sawWord = false;
  for (let i = 0; i < total; ) {
    const step = dp[i];
    const key = chars.slice(i, i + step.len).join("");
    if (step.isWord) {
      sawWord = true;
      const sense = firstSense(wordTable[key]);
      parts.push({
        type: "word",
        hanja: key,
        hangul: typeof sense.hangul === "string" ? sense.hangul : "",
        glosses: Array.isArray(sense.glosses)
          ? sense.glosses.slice(0, MAX_PART_GLOSSES)
          : [],
      });
    } else {
      parts.push({ type: "char", char: key });
    }
    i += step.len;
  }
  return sawWord ? parts : null;
}

function buildWordMatch(
  { surface, canonical, hangul, glosses, rare, lessCommon, hp, name },
  wordTable,
  charTable,
  maxWordLen = MAX_WORD_LEN
) {
  const match = {
    kind: "word",
    surface,
    canonical,
    hangul: typeof hangul === "string" ? hangul : "",
    glosses: Array.isArray(glosses) ? glosses.slice() : [],
    chars: [...canonical],
  };
  // A person (SPEC "Words left out, endings and people").
  if (name) match.name = true;
  // Rare flag addendum: propagated only when true, like `parts`. lessCommon
  // (rare and lessCommon ADDENDUM) rides the same way; a sense-set never
  // carries both.
  if (rare === true) match.rare = true;
  if (lessCommon === true) match.lessCommon = true;
  // Hanja-page flag addendum: the entry lives at the hanja-spelling title, so
  // the UI's Wiktionary link should target <canonical> instead of <hangul>.
  if (hp === true) match.hp = true;
  // Used-in addendum: how many larger words contain this one (self excluded),
  // so the UI can render the "Used in N larger words" disclosure without
  // requesting the list. Omitted when 0.
  const usedIn = usedInSpellings(canonical, charTable ?? {}, wordTable).length;
  if (usedIn > 0) match.usedInCount = usedIn;
  const parts = buildWordParts(canonical, wordTable, maxWordLen);
  if (parts) match.parts = parts;
  return match;
}

function buildCharMatch(item, entry) {
  const match = {
    kind: "char",
    surface: item.surface,
    canonical: item.canonical,
    eumhun: Array.isArray(entry.eumhun) ? entry.eumhun : [],
    readings: Array.isArray(entry.readings) ? entry.readings : [],
    glosses: Array.isArray(entry.glosses) ? entry.glosses : [],
    compounds: Array.isArray(entry.compounds) ? entry.compounds : [],
  };
  // cw ADDENDUM: total size of the full compound index, so the UI can render
  // "Show 5 more (N)" without requesting the list. Omitted when 0.
  if (Array.isArray(entry.cw) && entry.cw.length > 0) {
    match.cwCount = entry.cw.length;
  }
  // lvl ADDENDUM: character level taxonomy (m/h/a/r), one value per char.
  // Always present in real data; guarded so a placeholder bundle stays safe.
  if (isLevel(entry.lvl)) match.lvl = entry.lvl;
  // Also ADDENDUM: the other characters the selected form writes (医: 醫).
  if (item.also) match.also = item.also;
  // Definitions by reading: the gloss a word's row shows for each reading.
  if (entry.by) match.by = entry.by;
  return match;
}

/** Join an ordered list of spellings against words.json into SPEC row shape. */
function joinSpellings(spellings, wordTable) {
  const out = [];
  for (const spelling of spellings) {
    if (typeof spelling !== "string" || !hasOwn(wordTable, spelling)) continue;
    const senses = wordTable[spelling];
    const first = Array.isArray(senses) ? senses[0] : senses;
    if (!first || typeof first !== "object") continue;
    const row = {
      hanja: spelling,
      hangul: typeof first.hangul === "string" ? first.hangul : "",
      gloss:
        Array.isArray(first.glosses) && typeof first.glosses[0] === "string"
          ? first.glosses[0]
          : "",
    };
    // rare propagated only when every sense of the spelling is rare, matching
    // collapseEntries' any-attested-sense-clears-it semantics. lessCommon
    // follows the same every-sense rule on its own flag.
    const all = Array.isArray(senses) ? senses : [senses];
    if (all.length > 0 && all.every((s) => s && s.rare === true)) {
      row.rare = true;
    }
    if (all.length > 0 && all.every((s) => s && s.lessCommon === true)) {
      row.lessCommon = true;
    }
    out.push(row);
  }
  return out;
}

/**
 * ADDENDUM {type:"compounds"}: join a char's complete `cw` index against
 * words.json. Pure; the chrome glue in background.js calls this. The incoming
 * char is NFC-normalized and variant-mapped like any lookup input. Returns
 * the SPEC response array (order = cw order); unknown char or missing index
 * yields [].
 */
export function buildFullCompounds(char, data) {
  if (typeof char !== "string" || char.length === 0) return [];
  const variantMap = data?.variants?.map ?? {};
  const charTable = data?.hanja?.chars ?? {};
  const wordTable = data?.words?.words ?? {};
  const normalized = normalize(char);
  const canonical = hasOwn(variantMap, normalized)
    ? variantMap[normalized]
    : normalized;
  if (!hasOwn(charTable, canonical)) return [];
  const cw = charTable[canonical].cw;
  if (!Array.isArray(cw)) return [];
  return joinSpellings(cw, wordTable);
}

/**
 * The spellings each character occurs in, for the characters without a `cw`
 * list. Read from the whole word list, once: a search in romanization asks for
 * many words of such characters, and a scan for each took half a second.
 */
const unlistedMemos = new WeakMap();
function unlistedWords(charTable, wordTable) {
  let memo = unlistedMemos.get(wordTable);
  if (memo === undefined || memo.charTable !== charTable) {
    memo = { charTable, words: new Map() };
    for (const sp of Object.keys(wordTable)) {
      for (const ch of new Set(sp)) {
        if (hasOwn(charTable, ch) && Array.isArray(charTable[ch].cw)) continue;
        if (memo.words.has(ch)) memo.words.get(ch).push(sp);
        else memo.words.set(ch, [sp]);
      }
    }
    unlistedMemos.set(wordTable, memo);
  }
  return memo.words;
}

/**
 * Used-in ADDENDUM: every words.json spelling that STRICTLY contains `word`
 * (self excluded), in ranked order. Derived from the first char's `cw` index,
 * which is already frequency-sorted; a char without one has its words from
 * unlistedWords (order unranked there — acceptable for the rare case).
 */
function usedInSpellings(word, charTable, wordTable) {
  if (typeof word !== "string" || word.length < 2) return [];
  const first = [...word][0];
  const cw = hasOwn(charTable, first) ? charTable[first].cw : null;
  const pool = Array.isArray(cw) ? cw : unlistedWords(charTable, wordTable).get(first) ?? [];
  return pool.filter(
    (sp) =>
      typeof sp === "string" &&
      sp !== word &&
      sp.includes(word) &&
      hasOwn(wordTable, sp)
  );
}

export function buildUsedIn(word, data) {
  if (typeof word !== "string" || word.length === 0) return [];
  const charTable = data?.hanja?.chars ?? {};
  const wordTable = data?.words?.words ?? {};
  const normalized = normalize(word);
  return joinSpellings(
    usedInSpellings(normalized, charTable, wordTable),
    wordTable
  );
}

/**
 * Collapse the homograph entries of one hanja spelling down to a single sense
 * set for a hangul-sourced match. Entries whose `hangul` matches the selected
 * span win; if none do, all entries are used. Glosses are merged and deduped.
 */
function collapseEntries(entries, hangulSpan) {
  const list = (Array.isArray(entries) ? entries : [entries]).filter(
    (e) => e && typeof e === "object"
  );
  if (list.length === 0) return null;
  const preferred = list.filter((e) => e.hangul === hangulSpan);
  const chosen = preferred.length > 0 ? preferred : list;
  const glosses = [];
  for (const entry of chosen) {
    if (!Array.isArray(entry.glosses)) continue;
    for (const gloss of entry.glosses) {
      if (!glosses.includes(gloss)) glosses.push(gloss);
    }
  }
  return {
    hangul: typeof chosen[0].hangul === "string" ? chosen[0].hangul : hangulSpan,
    glosses,
    // Rare only when every contributing sense-set is flagged rare: a single
    // attested sense is enough to make the spelling a confident match.
    rare: chosen.every((e) => e.rare === true),
    lessCommon: chosen.every((e) => e.lessCommon === true),
    takesDo: chosen.some((e) => e.do === 1),
    // hp when ANY contributing sense came from the hanja-spelling page: the
    // page's existence is what the link cares about, not which sense won.
    hp: chosen.some((e) => e.hp === true),
  };
}

/**
 * Rule 3c: derive the eum -> hanja index from hanja.json at runtime. This is
 * NOT a data file; callers should build it once and cache it (background.js
 * memoizes it module-level alongside the parsed data).
 *
 * Eums come from both `readings` and the `eum` of each `eumhun` entry. Each
 * candidate carries the `hun` of the eumhun entry that produced the eum (""
 * when the eum only appears in `readings`). Candidate lists are ranked by
 * compound count descending — a rough frequency proxy — with ties left in
 * hanja.json key order (Array#sort is stable).
 *
 * @param {object} hanjaData parsed hanja.json
 * @returns {Record<string, Array<{char:string, hun:string, eum:string, gloss:string}>>}
 */
export function buildReadingIndex(hanjaData) {
  const charTable = (hanjaData && hanjaData.chars) || {};
  /** @type {Record<string, Array<object>>} */
  const index = Object.create(null);
  const ranks = new Map();

  for (const char of Object.keys(charTable)) {
    const entry = charTable[char];
    if (!entry || typeof entry !== "object") continue;

    // eum -> hun, preferring the first eumhun entry that supplies a hun.
    const eums = new Map();
    if (Array.isArray(entry.eumhun)) {
      for (const pair of entry.eumhun) {
        if (!pair || typeof pair.eum !== "string" || pair.eum === "") continue;
        const hun = typeof pair.hun === "string" ? pair.hun : "";
        if (!eums.has(pair.eum) || (eums.get(pair.eum) === "" && hun !== "")) {
          eums.set(pair.eum, hun);
        }
      }
    }
    if (Array.isArray(entry.readings)) {
      for (const eum of entry.readings) {
        if (typeof eum !== "string" || eum === "") continue;
        if (!eums.has(eum)) eums.set(eum, "");
      }
    }
    if (eums.size === 0) continue;

    const gloss =
      Array.isArray(entry.glosses) && typeof entry.glosses[0] === "string"
        ? entry.glosses[0]
        : "";
    ranks.set(char, Array.isArray(entry.compounds) ? entry.compounds.length : 0);

    for (const [eum, hun] of eums) {
      if (index[eum] === undefined) index[eum] = [];
      const candidate = { char, hun, eum, gloss };
      // lvl ADDENDUM: the level chip renders on browse rows too.
      if (isLevel(entry.lvl)) candidate.lvl = entry.lvl;
      index[eum].push(candidate);
    }
  }

  for (const eum of Object.keys(index)) {
    index[eum].sort((a, b) => (ranks.get(b.char) || 0) - (ranks.get(a.char) || 0));
  }
  return index;
}

/**
 * Resolve the reading index for a bundle, preferring a caller-supplied cache.
 * Called for a lone syllable (rule 3c) and, flagged, for a one-syllable
 * remainder before a particle; background.js builds it once and keeps it.
 */
function resolveReadingIndex(bundle) {
  if (typeof bundle.getReadingIndex === "function") return bundle.getReadingIndex();
  if (bundle.readingIndex) return bundle.readingIndex;
  return buildReadingIndex(bundle.hanja);
}

/**
 * Build the `matches` array for a selection. Words first, then char cards.
 *
 * @param {string} text raw selected text
 * @param {{hanja?:object, words?:object, variants?:object}} data parsed data files
 * @param {boolean} [native] whole-word precedence ADDENDUM: true on the
 *        flagged path only, where a native headword for an entire hangul run
 *        keeps rule 3b off that run (nativeWholeLength). Absent or false
 *        (every unflagged caller), `data.native` is never read and the
 *        result is byte-identical to before the addendum.
 * @param {string} [after] the word after the text, on the flagged path only
 * @returns {Array<object>} matches (possibly empty)
 */
export function buildMatches(text, data, native, after) {
  const bundle = data || {};
  const charTable = (bundle.hanja && bundle.hanja.chars) || {};
  const wordTable = (bundle.words && bundle.words.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const variantMap = (bundle.variants && bundle.variants.map) || {};
  const also = (bundle.variants && bundle.variants.also) || {};
  // Length metadata ADDENDUM: segmentation reaches as far as the data goes.
  const maxWordLen = maxWordLenOf(bundle.words);
  const maxHangulLen = maxHangulLenOf(bundle.words);

  const runs = extractRuns(text);
  const following = native === true ? wordsAfter(text, after) : [];
  const totalChars = runs.reduce((n, run) => n + run.chars.length, 0);
  if (totalChars === 0) return [];

  // Rule 3c: the entire extracted selection is exactly one hangul syllable →
  // homophone browse. No word or char matches are possible in this case.
  if (totalChars === 1 && runs[0].script === "hangul") {
    const reading = readingMatch(runs[0].chars[0], bundle);
    return reading === null ? [] : [reading];
  }
  // Second-pass resolver: a one-syllable hanja noun before a particle (전에)
  // answers with that syllable's reading list, after the words and chars.
  const readingMatches = [];
  let nativeWord = false;

  // Rule 3: the threshold counts Han characters ONLY — hangul (and anything
  // else) is excluded, so 國民이라는 still shows the 國/民 char cards.
  const hanCharCount = runs.reduce(
    (n, run) => (run.script === "han" ? n + run.chars.length : n),
    0
  );
  const showAllChars = hanCharCount <= CHAR_CARD_SELECTION_LIMIT;

  const wordMatches = [];
  /** @type {Map<string, object>} key -> the emitted match, for rare merging */
  const seenWords = new Map();
  /** @type {Array<{surface:string, canonical:string}>} */
  const charCandidates = [];

  const pushWord = (match) => {
    const key = `${match.canonical}|${match.hangul}|${match.surface}`;
    const existing = seenWords.get(key);
    if (existing !== undefined) {
      // Same headword reached twice (e.g. two Han-sourced homograph senses
      // sharing a hangul reading). Keep one card, but a single non-rare sense
      // clears the flag — matching collapseEntries' semantics on the hangul
      // path, so both paths agree on what "rare" means.
      if (existing.rare === true && match.rare !== true) delete existing.rare;
      if (existing.lessCommon === true && match.lessCommon !== true) delete existing.lessCommon;
      // hp is any-wins on both paths: one sense living at the hanja page is
      // enough to make that page the better link target.
      if (existing.hp !== true && match.hp === true) existing.hp = true;
      return false;
    }
    seenWords.set(key, match);
    wordMatches.push(match);
    return true;
  };

  for (const [i, run] of runs.entries()) {
    if (run.script === "han") {
      for (const segment of segmentRun(run.chars, wordTable, variantMap, maxWordLen, also)) {
        if (segment.kind === "word") {
          const raw = wordTable[segment.canonical];
          const entries = (Array.isArray(raw) ? raw : [raw]).filter(
            (e) => e && typeof e === "object"
          );
          for (const entry of entries) {
            pushWord(
              buildWordMatch(
                {
                  surface: segment.surface,
                  canonical: segment.canonical,
                  hangul: entry.hangul,
                  glosses: entry.glosses,
                  rare: entry.rare,
                  lessCommon: entry.lessCommon,
                  hp: entry.hp,
                  name: entry.name,
                },
                wordTable,
                charTable,
                maxWordLen
              )
            );
          }
          // Rule 3: chars covered only by a word match still get a card when
          // the selection is short (<= 4 Han chars).
          if (showAllChars) charCandidates.push(...segment.items);
        } else {
          // Unmatched char — always a candidate for a char card. No word
          // says which character the form stands for, so the card names them.
          for (const item of segment.items) {
            const others = alsoOf(item.surface, also).filter((ch) => hasOwn(charTable, ch));
            charCandidates.push(others.length > 0 ? { ...item, also: others } : item);
          }
        }
      }
    } else {
      // Flagged only: what the native side claims of the run never reaches
      // rule 3b (readRun, shared with buildNativeMatches so the two agree
      // syllable for syllable). Unflagged, rule 3b sees the whole run and the
      // native table is never read.
      let rest = run.chars;
      let before = 0;
      let longer = "";
      if (native === true) {
        const read = readRun(run.chars, bundle, following[i]);
        rest = read.rest;
        longer = read.longer;
        for (const spelling of read.person === "" ? [] : peopleOf(bundle)[read.person]) {
          const sense = [].concat(wordTable[spelling]).find((s) => s && s.hangul === read.person);
          if (sense === undefined) continue;
          pushWord(buildWordMatch({ ...sense, surface: read.person, canonical: spelling }, wordTable, charTable, maxWordLen));
          for (const ch of spelling) charCandidates.push({ surface: ch, canonical: ch });
        }
        // What is left starts where the claim ends, or is the run's own word.
        if (read.claimed < run.chars.length) before = read.claimed;
        if (read.words.length > 0 || read.form !== null) nativeWord = true;
        const reading = read.reading !== "" ? readingMatch(read.reading, bundle) : null;
        if (reading !== null) readingMatches.push(reading);
      }
      // Rule 3b: hangul reverse lookup.
      for (const span of withLonger(splitHangulRun(rest, bundle, native === true), longer)) {
        if (!span.hanja) continue;
        // Rule 3b: ALL spellings, no cap — the UI renders a selector.
        const tail = run.chars.slice(before + span.start + span.length).join("");
        const ordered = spellingsOf(span.surface, tail, bundle, before + span.start > 1);
        if (ordered.length === 0) continue;

        for (const { surface, spelling, sense } of ordered) {
          pushWord(
            buildWordMatch(
              {
                surface,
                canonical: spelling,
                hangul: sense.hangul,
                glosses: sense.glosses,
                rare: sense.rare,
                lessCommon: sense.lessCommon,
                hp: sense.hp,
              },
              wordTable,
              charTable,
              maxWordLen
            )
          );
        }

        // Component hanja cards are ALWAYS emitted for hangul-sourced matches,
        // regardless of selection length, but only for one spelling.
        for (const ch of ordered[0].spelling) {
          charCandidates.push({ surface: ch, canonical: ch });
        }
      }
    }
  }

  const charMatches = [];
  const seenChars = new Set();
  for (const item of charCandidates) {
    if (seenChars.has(item.canonical)) continue;
    if (!hasOwn(charTable, item.canonical)) continue; // Rule 4: skip unknown chars
    const entry = charTable[item.canonical];
    if (!entry || typeof entry !== "object") continue;
    seenChars.add(item.canonical);
    charMatches.push(buildCharMatch(item, entry));
  }

  // The popup draws a list above every card, which is right beside the words of
  // the same run (집에). In a longer selection the words are the answer, and
  // the list of a lone syllable (벽에 in 사진을 벽에) is left out.
  const answered = runs.length > 1 && (wordMatches.length > 0 || nativeWord);
  return [...wordMatches, ...charMatches, ...(answered ? [] : readingMatches)];
}

/** The words of a split, and after them the longer word of the same run that decideRun shows second. */
const withLonger = (spans, longer) => longer === "" ? spans
  : [...spans, { start: 0, length: longer.length, surface: longer, hanja: true }];

/**
 * The hanja words `surface` spells, best first: [{surface, spelling, sense}].
 * Rare flag addendum: unflagged spellings first, then lessCommon, then rare
 * (rare and lessCommon ADDENDUM), in byHangul order within each group. `tail`
 * is what the run has after them, which tells a word in 的 from a noun.
 * `after` is true for a word that follows another in its run: 주의 is 主義
 * there, and 注意 by itself (`tail` of words.json).
 */
export function spellingsOf(surface, tail, bundle, after = false) {
  const wordTable = (bundle.words && bundle.words.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const resolved = [];
  for (const spelling of hasOwn(byHangul, surface) ? byHangul[surface] : []) {
    if (typeof spelling !== "string" || spelling.length === 0) continue;
    const sense = collapseEntries(wordTable[spelling], surface);
    if (sense !== null) resolved.push({ surface, spelling, sense });
  }
  const byUse = [
    ...resolved.filter((r) => !r.sense.rare && !r.sense.lessCommon),
    ...resolved.filter((r) => r.sense.lessCommon && !r.sense.rare),
    ...resolved.filter((r) => r.sense.rare),
  ];
  // 인상했다 is 引上, for nobody says 印象하다. The tables mark the words with
  // 하다 and 되다 (`do`) where a word of the same hangul has neither.
  const marked = byUse.some((r) => r.sense.takesDo) && isOfLightVerb(tail, bundle);
  const last = after && !marked && bundle.words.tail && hasOwn(bundle.words.tail, surface) ? bundle.words.tail[surface] : "";
  const first = marked ? (r) => r.sense.takesDo : (r) => r.spelling === last;
  const ordered = marked || last !== "" ? [...byUse.filter(first), ...byUse.filter((r) => !first(r))] : byUse;
  return surface.endsWith("적") && ordered.some((r) => r.spelling.endsWith("的")) ? byJeok(ordered, tail, bundle) : ordered;
}

/** What follows a word in 的 and seldom another noun: 지적인, 지적으로, 지적이고. 지적이다 is either. */
const JEOK_TAIL = /^(인|으로[는도만요]?|으론|이(고|며|면서|거나|어서|지[는도만]?))$/;

/**
 * 성적 is 性的 and 成績. A word in 的 is hardly a noun: it stands before 인 and
 * 으로 and the like, and takes no other particle, so the ending says which goes
 * first. Where the counts say the noun has 으로 too (실적으로), RUN_LEADS names
 * the spelling that leads (pipeline/weigh.mjs).
 */
function byJeok(words, tail, bundle) {
  const surface = words[0].surface;
  const lead = leadOf(surface + tail);
  const inJeok = (r) => r.spelling.endsWith("的");
  let first = null;
  if (words.some((r) => r.spelling === lead)) first = (r) => r.spelling === lead;
  else if (JEOK_TAIL.test(tail)) first = inJeok;
  else if (particlesFollow(surface, tail) && !isCopula(tail, (bundle.native && bundle.native.words) || {})) first = (r) => !inJeok(r);
  return first === null ? words : [...words.filter(first), ...words.filter((r) => !first(r))];
}

/**
 * The homophone-browse match for one syllable: every hanja read that way,
 * or null when none is.
 */
function readingMatch(eum, bundle) {
  const candidates = resolveReadingIndex(bundle)[eum];
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  return {
    kind: "reading",
    surface: eum,
    eum,
    candidates: candidates.map((c) => {
      const out = { char: c.char, hun: c.hun, eum: c.eum, gloss: c.gloss };
      if (isLevel(c.lvl)) out.lvl = c.lvl;
      return out;
    }),
  };
}

/**
 * Particles after which a one-syllable remainder is not taken for a hanja
 * noun: 나 and 야 follow verbs and names as often as nouns (아나, 쟤야).
 */
const FALLBACK_SKIPS = new Set(["나", "야"]);

/**
 * The one-syllable bases speech fuses 는 or 를 into, and the word each is:
 * 난 날 넌 널 전 절 걘 얜 쟨, 건 걸 뭔 뭘. 이 and 그 are not among them (인 and
 * 일 are no contractions), nor 내 제 네, which change shape only before 가.
 * 거 and 뭐 stand for 것 and 무엇 without a particle too.
 */
const FUSING_BASES = { 나: "나", 너: "너", 저: "저", 걔: "걔", 얘: "얘", 쟤: "쟤", 거: "것", 뭐: "무엇", 때: "때" };

/** True when some hanja is read as this syllable. */
function hasReading(eum, bundle) {
  const candidates = resolveReadingIndex(bundle)[eum];
  return Array.isArray(candidates) && candidates.length > 0;
}

/**
 * Contracted particles ADDENDUM (2026-11-03): 넌 is 너 plus 는 and 소릴 is
 * 소리 plus 를, the particle fused into the noun as a final ㄴ or ㄹ. The
 * run without that final consonant, or "" when the run ends otherwise.
 */
function withoutFusedParticle(run) {
  const chars = [...run];
  // A last syllable that is itself a whole particle is split as one (차를
  // is 차 + 를, never 차르 + ㄹ).
  if (["는", "은", "을", "를"].includes(chars[chars.length - 1])) return "";
  const cp = chars[chars.length - 1].codePointAt(0) - 0xac00;
  if (cp < 0 || cp >= 11172) return "";
  const coda = cp % 28;
  if (coda !== 4 && coda !== 8) return "";
  return chars.slice(0, -1).join("") + String.fromCodePoint(0xac00 + cp - coda);
}

/**
 * Lone syllables ADDENDUM (2026-11-03): what a selection of one syllable
 * answers with natively. A fused particle's word first (넌 is 너), then the
 * syllable's own headword (좀, 밤; 널 the plank), then its verb forms: all of
 * them when nothing else answers (돼 is 되다), only the commonest verbs'
 * beside a headword or a reading list (해 is the sun, then 하다).
 * @returns {{words: Array<{word:string, pos:Set|null}>, lemmas: string[]}}
 */
function loneSyllableAnswer(syllable, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const words = [];
  // On one syllable a fused particle is one of FUSING_BASES' (넌, 널, 뭘): 될
  // and 큰 are verb forms, not 되 and 크 with a particle.
  const bare = hasOwn(FUSING_BASES, syllable) ? syllable : withoutFusedParticle(syllable);
  // 땔 is 때다's.
  if (bare !== "" && hasOwn(FUSING_BASES, bare) && syllable !== "땔") {
    const full = FUSING_BASES[bare];
    if (full !== syllable && entriesWithPos(nativeWords, full, SECOND_PASS_SINGLE_POS).length > 0) {
      words.push({ word: full, pos: SECOND_PASS_SINGLE_POS });
    }
  }
  if (usableNativeEntries(nativeWords, syllable).length > 0) {
    words.push({ word: syllable, pos: null });
  }
  // An open syllable as a bare stem counts only when it is its own -어 form
  // (가 is 가다's; 하 is never 하다's, which is 해). A closed one stays: an ㄹ
  // stem is its own modifier form (쓸 is 쓸다's).
  const forms = dictionaryLemmas(deconjugate(syllable, { minSyllables: 1 }), nativeWords)
    .filter((lemma) => lemma !== syllable + "다" || endsInCoda(syllable) ||
      infinitiveLemmas(syllable).includes(lemma))
    .sort((a, b) => lemmaWeight(b, nativeWords) - lemmaWeight(a, nativeWords));
  // Verb forms are the whole answer when nothing else answers (돼, 될, 큰),
  // except on a particle selected alone (는 is not 늘다's; a particle that is
  // also a headword, 나 the pronoun, keeps that headword). Beside the
  // syllable's own words or its reading list only the commonest verbs join
  // (해 and 할 are 하다's, 볼 보다's), never 산 as 살다's.
  if (words.length === 0 && !hasReading(syllable, bundle) && !SECOND_PASS_PARTICLES.includes(syllable)) {
    return { words, lemmas: forms, verbFirst: false };
  }
  // 켜 is 켜다's, and only then a layer. (벼 is no 비어, and 엘 the letter.)
  const readings = conjugatedReadings(syllable, { minSyllables: 1 });
  const own = hasReading(syllable, bundle) || usableNativeEntries(nativeWords, syllable).some((e) => e.origin === "loan");
  const heavier = own ? [] : forms.filter((lemma) =>
    hidesVerb(syllable, lemma, readings, bundle) && !(infinitiveLemmas(syllable).includes(lemma) && /ᅧ$/.test(syllable.normalize("NFD")) && lemma !== syllable + "다"));
  // 켜 and 써 are whole words of the verb; 먹 and 풀 are only cut from one.
  if (heavier.length > 0) return { words, lemmas: heavier, verbFirst: infinitiveLemmas(syllable).includes(heavier[0]) };
  return { words, lemmas: forms.filter((lemma) => lemmaFrequency(nativeWords, lemma) <= COMMON_LEMMA_F), verbFirst: false };
}

/**
 * True for a short headword that is a form of a common verb, and far rarer
 * than that: 비게 "pork fat" and 비다, 켜 "layer" and 켜다. A nominal is a
 * noun itself (봄, 보기).
 */
function hidesVerb(headword, lemma, readings, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const reading = readings.find((r) => r.lemma === lemma);
  if (reading === undefined || /^(기|음|ㅁ)$/.test(reading.ending)) return false;
  const bare = lemma === headword + "다" && !endsInCoda(headword) && !infinitiveLemmas(headword).includes(lemma);
  const weight = lemmaWeight(lemma, nativeWords) - endingCost(reading.ending, lemma) - (bare ? BARE_STEM : 0);
  return weight >= COMMON_VERB && weight - nounWeight(headword, bundle) >= FAR_MORE_COMMON;
}
const COMMON_VERB = 9;
const FAR_MORE_COMMON = 4;

/**
 * Lone verb forms ADDENDUM (2026-11-03): the lemma frequency bucket at or
 * under which a verb's one-syllable form joins a syllable that has other
 * answers. Buckets 0 and 1 are fifteen verbs (하다 가다 보다 되다 알다 있다
 * among them), whose forms are the usual reading of 해 할 한 간 갈 본 볼 알.
 */
const COMMON_LEMMA_F = 1;

/* ---------------------------------------------------------------------------
 * Native words ADDENDUM: the second table.
 *
 * native.json is hangul-keyed and NEVER consulted unless the request is
 * flagged: unflagged responses must stay byte-identical to today's, so the
 * native pass is a separate function the flagged path calls alongside
 * buildMatches, not a change to buildMatches itself.
 *
 * Span rules: the Sino resolver is authoritative for the span when it
 * succeeds, and native joins on that resolved hangul: the rule 3b span
 * surface for a hangul-sourced match, the entry's `hangul` reading for a
 * Han-sourced one (that reading is what the hanja-led card's Same sound
 * section lists). Native words also count in the split of a hangul run
 * (splitHangulRun), and one of them answers where the split has it.
 *
 * Deconjugation ADDENDUM (2026-09-05): the documented gap closed. A hangul
 * run no headword claims is offered to the generator (deconjugatedClaim),
 * and a conjugated verb or adjective claims the run for its lemmas the way
 * a headword does: 먹었어 answers with 먹다 carrying `form: "먹었어"`, and
 * 공부했어 with the 공부하다 hybrid, never the 工夫 split. Flagged path only,
 * so the generator never runs for an unflagged response.
 *
 * Whole-word precedence ADDENDUM (2026-09-05): ONE exception to the Sino
 * resolver's authority. Before rule 3b touches a hangul run, the native
 * table is asked for the entire run as a headword (nativeWholeLength). When
 * it holds one, that headword claims the run: the Sino resolver never sees
 * the prefix it would otherwise split off, so 가공되다 answers with the
 * hybrid entry and not with 加工 + 되다. The check is the flagged path's
 * alone (buildMatches takes the flag as its third argument), so unflagged
 * responses stay byte-identical.
 * ------------------------------------------------------------------------- */

/** Usable entries of one native key: objects with a string pos, else []. */
function usableNativeEntries(nativeWords, word) {
  return allNativeEntries(nativeWords, word).filter((e) => e.pos !== NAME_POS);
}

/**
 * Names ADDENDUM (2026-12-29): 크리스마스, 하느님, 노아. A name answers as the
 * whole run or under particles (nameClaim) and nowhere else, or 마가 (Mark)
 * would turn up inside 마가렛.
 */
const NAME_POS = "proper";

function allNativeEntries(nativeWords, word) {
  if (!hasOwn(nativeWords, word)) return [];
  const raw = nativeWords[word];
  return (Array.isArray(raw) ? raw : []).filter(
    (e) => e && typeof e === "object" && typeof e.pos === "string"
  );
}

/** Longest key satisfying `isWord` at the run's first syllable, else 0. */
function anchoredLength(chars, isWord, minLen, maxLen) {
  const limit = Math.min(maxLen, chars.length);
  for (let len = limit; len >= minLen; len -= 1) {
    if (isWord(chars.slice(0, len).join(""))) return len;
  }
  return 0;
}

/**
 * The native whole-string check: how many syllables of a hangul run a native
 * headword claims before the Sino resolver runs, or 0 when none does.
 *
 * The run is "the entire josa-stripped candidate" in the sense every other
 * pass here already uses: greedy longest match leaves a trailing syllable
 * unmatched when nothing spans it, so a headword covering the run except a
 * remainder shorter than MIN_HANGUL_WORD_LEN (the josa of 가공되다가) claims
 * it too. A rule 3b span anchored at the same syllable and reaching as far
 * keeps its authority: at equal length the string is both a hanja word's
 * hangul and a native headword, and the ordinary flow joins the native
 * entry on the Sino span (the identity group the lead rule decides);
 * longer, the hanja word explains more than the native headword does.
 *
 * @param {string[]} chars one hangul run
 * @param {object} bundle parsed data bundle (`native` and `words` consulted)
 * @returns {number} claimed syllable count, 0 for no claim
 */
function nativeWholeLength(chars, bundle) {
  if (chars.length < MIN_HANGUL_WORD_LEN) return 0;
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const isNativeWord = (key) => usableNativeEntries(nativeWords, key).length > 0;
  const claimed = anchoredLength(chars, isNativeWord, MIN_HANGUL_WORD_LEN, nativeMaxLenOf(bundle.native));
  if (claimed === 0 || chars.length - claimed >= MIN_HANGUL_WORD_LEN) return 0;
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const isSinoWord = (key) =>
    hasOwn(byHangul, key) && Array.isArray(byHangul[key]) && byHangul[key].length > 0;
  const sino = anchoredLength(chars, isSinoWord, MIN_HANGUL_WORD_LEN, maxHangulLenOf(bundle.words));
  return claimed > sino ? claimed : 0;
}

/**
 * Deconjugation ADDENDUM: the POS entries a form joins. A lemma's other
 * entries (the noun 사고 beside the verb 사다's forms) never come through a
 * form; only a verb or an adjective conjugates.
 */
const CONJUGATING_POS = Object.freeze(["verb", "adj"]);

/** The verb and adj entries of one native key, else []. */
function conjugatingEntries(nativeWords, lemma) {
  return usableNativeEntries(nativeWords, lemma).filter((e) => CONJUGATING_POS.includes(e.pos));
}

/**
 * How the flagged path reads one hangul run, decided once. buildMatches,
 * buildNativeMatches and coverageOf all act on this answer, so what one
 * takes off the run the others never see.
 *
 * A run can be read as a word with or without particles (nounReading: 세대는
 * is 世代 + 는, 물을 물 + 을, 그건 그것) and as a form of a verb (verbReading:
 * 먹었어 is 먹다, 해주는 하다 + 주다, 안했어 안 + 하다). When only one of the two
 * explains the whole run, that is the answer. When both do, weigh() compares
 * how common they are. Before both comes a name (nameClaim), and after both,
 * for a run neither explains, the words of its split (splitHangulRun). An
 * name of a person with hanja follows (personClaim). An
 * unknown loanword answers nothing (unknownLoanword), nor does a word cut out
 * of the middle of an unknown one (strayWords: 瀉下 in 마사하루).
 *
 * The answer: `words` are native headwords to show ({word, pos}, pos a Set or
 * null for every POS); `person` a name of words.json's `people`, or "";
 * `form` is a conjugated reading ({surface, lemmas,
 * helper}) or null; `wordsFirst` true when both answer and the word leads;
 * `reading` a syllable whose hanja list answers, or ""; `rest` the syllables
 * left to the split; `longer` the run itself where it is a longer hanja word
 * shown after them (地球, then 地球儀); `claimed` how many syllables from the
 * first the claim itself explains; `blank` true when the run answers nothing:
 * a loanword, a foreign name, the copula alone, or stray words.
 *
 * `said` is what the next word of the text says of the run (saidByNext).
 */
export function decideRun(chars, bundle, said = "") {
  const read = {
    words: [], person: "", form: null, wordsFirst: false, reading: "", rest: chars, longer: "", claimed: 0, blank: false,
  };
  const take = (length) => {
    read.claimed = length;
    read.rest = chars.slice(length);
    return read;
  };

  const name = nameClaim(chars, bundle);
  if (name !== "") {
    read.words.push({ word: name, pos: null });
    return take(chars.length);
  }
  const blank = () => {
    read.rest = [];
    read.blank = true;
    return read;
  };
  if (isForeignName(chars, bundle)) return blank();
  const person = personClaim(chars, bundle);
  const meet = () => {
    read.person = person.name;
    return take(person.length);
  };
  if (person !== null && person.leads) return meet();
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const whole = nativeWholeLength(chars, bundle);
  const headword = chars.slice(0, whole).join("");
  // A dictionary form with one syllable after it (하다가) answers so too, but
  // not 기다 in 기다려.
  const form = whole === chars.length || conjugatingEntries(nativeWords, headword).length === 0
    ? null : verbReading(chars, bundle);
  if (whole === chars.length || (conjugatingEntries(nativeWords, headword).length > 0 &&
      (form === null || form.length < chars.length || form.lemmas[0] === headword))) {
    read.words.push({ word: headword, pos: null });
    // 죽지 is "shoulder blade", and nearly always 죽다's: that verb leads.
    // A short one that is far rarer than the verb has the verb under it.
    if (whole === chars.length && (RUN_LEADS.has(headword) || whole <= 2)) {
      const form = verbReading(chars, bundle, said);
      const told = form !== null && (form.lemmas.includes(RUN_LEADS.get(headword)) ||
        (form.said !== "" && form.weight > nounWeight(headword, bundle)));
      const posOf = usableNativeEntries(nativeWords, headword).map((e) => e.pos);
      const hidden = form !== null && !told && posOf.some((pos) => pos === "noun" || pos === "adv" || pos === "pron" || pos === "num") &&
        conjugatingEntries(nativeWords, headword).length === 0 &&
        hidesVerb(headword, form.lemmas[0], conjugatedReadings(headword), bundle);
      if (told || hidden) {
        read.form = { surface: headword, lemmas: leadFirst(form.lemmas, headword), helper: form.helper };
        read.wordsFirst = hidden;
      }
    }
    return take(whole);
  }
  const noun = nounReading(chars, bundle, said);
  const copula = isCopula(chars.join(""), nativeWords);
  const verb = copula || (noun !== null && noun.said) ? null : verbReading(chars, bundle, said);
  let verdict = { noun: true, verb: true, nounFirst: false };
  if (noun !== null && verb !== null) {
    if (verb.said === "") verdict = toldLead(chars.join(""), noun, verb) || weigh(noun, verb);
    else if (!verb.said.endsWith("!")) verdict = weigh(noun, verb);
    else verdict.noun = false;
  }
  if (verb !== null && verdict.verb) {
    read.form = {
      // The popup draws a verb above the word of the same syllables, so 사다
      // under 사기 is the verb of the whole 사기를.
      surface: chars.slice(0, verdict.nounFirst ? chars.length : verb.length).join(""),
      lemmas: leadFirst(verb.lemmas, chars.join("")),
      helper: verb.helper,
    };
    read.wordsFirst = verdict.nounFirst;
    take(verb.spans || verb.length);
    if (noun === null || !verdict.noun) return read;
  }
  if (noun !== null) {
    if (noun.word !== undefined) read.words.push({ word: noun.word, pos: noun.pos });
    read.reading = noun.reading;
    take(chars.length);
    if (noun.keep !== undefined) read.rest = noun.keep;
    if (noun.longer !== undefined) read.longer = noun.longer;
    // A reading list alone is a weak answer: it explains one syllable.
    if (noun.reading !== "" && noun.word === undefined && read.form === null) read.claimed = 0;
    return read;
  }

  if (copula) return blank();
  if (person !== null) return meet();
  if (isUnknownName(chars, bundle)) return blank();
  // 스타크 is a name, and not 스타 "star" with a syllable after it.
  // (아버지셔 ends in the copula, and 여보쇼 in what was 시오.)
  if (whole > 0 && (!isLoanwordSyllable(chars, whole) || /[쇼셔]$/.test(chars[whole]))) {
    read.words.push({ word: headword, pos: null });
    return take(whole);
  }
  if (unknownLoanword(chars, bundle)) return blank();
  return strayWords(chars, bundle) ? blank() : read;
}

/* ---------------------------------------------------------------------------
 * Weighing ADDENDUM (2026-12-31): one place that says which reading of a run
 * is the likelier. A weight is a power of two: how often the word is met, as
 * log2 of its count in the subtitle list. The frequency buckets of both
 * tables are powers of four, so a bucket is two bits.
 *
 * The buckets cannot say everything. A bucket counts a run for every word it
 * could be: 여기다 has all of 여기는, 마다 all of 마세요, and 하시 the honorific
 * 하시는. Native nouns have none. weights.js holds the words for which that
 * matters, with each count shared out among the readings (pipeline/weigh.mjs),
 * and the runs whose own count, or a reader, says other than the weights do.
 * ------------------------------------------------------------------------- */
const LEMMA_BUCKET_WEIGHTS = [17, 15, 13, 11, 9, 4];

/** Nouns with no evidence of their own: in the dictionary, so met sometimes. */
const UNKNOWN_NOUN_WEIGHT = 3;
const RARE_WORD_WEIGHT = 2;

/** The contractions (그건, 뭐야, 제가) stand for a few of the commonest words. */
const CONTRACTION_WEIGHT = 14;

/** Subtitles are speech. A page has more nouns to each verb: about twice. */
const WRITTEN_NOUN = 1;

/** A word met on its own is met without a particle more often than with any one. */
const BARE_WORD = 4;

/** An adjective is met as a modifier (검은, 적은) far more than a verb is. */
const ADJECTIVE_MODIFIER = 3;

/** What a stem without an ending costs. */
const BARE_STEM = 9;

/** What a helper verb or 안 typed against a verb costs: few verbs carry one. */
const HELPER = 9;
const COMMON_HELPERS = { 주다: 6, 달다: 6, 보다: 6, 안: 6, 못: 6 };

/** Within this many bits two readings are both shown, the likelier first. */
const IN_DOUBT = 3;

/** By this many a verb must lead to be drawn above a hanja word that is the whole run. */
const ABOVE_A_WORD = 2;

const nounWeight = (word, bundle) => NOUN_WEIGHTS.get(word) ?? bucketNounWeight(word, bundle);
const lemmaWeight = (lemma, nativeWords) => LEMMA_WEIGHTS.get(lemma) ?? bucketLemmaWeight(lemma, nativeWords);

/** The weight the tables themselves give a noun; pipeline/weigh.mjs corrects it. */
export function bucketNounWeight(word, bundle) {
  const wordTable = (bundle.words && bundle.words.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  let weight = -1;
  for (const spelling of hasOwn(byHangul, word) ? byHangul[word] : []) {
    for (const sense of hasOwn(wordTable, spelling) ? [].concat(wordTable[spelling]) : []) {
      if (!sense || sense.hangul !== word || sense.rare === true) continue;
      const f = Number.isInteger(sense.f) ? sense.f : 9;
      weight = Math.max(weight, UNKNOWN_NOUN_WEIGHT, 18 - 2 * f);
    }
  }
  if (weight >= 0) return weight;
  const nativeWords = (bundle.native && bundle.native.words) || {};
  return usableNativeEntries(nativeWords, word).length > 0 || [...word].length === 1
    ? UNKNOWN_NOUN_WEIGHT : RARE_WORD_WEIGHT;
}

/** The same for a verb or adjective. */
export function bucketLemmaWeight(lemma, nativeWords) {
  const f = lemmaFrequency(nativeWords, lemma);
  return f < LEMMA_BUCKET_WEIGHTS.length ? LEMMA_BUCKET_WEIGHTS[f] : RARE_WORD_WEIGHT;
}

/**
 * Two readings of one run: which to show, and whether the noun leads. A run
 * that is itself a hanja word always shows it, and its verb only when that is
 * clearly likelier, because the popup draws the verb first (보고서 is 報告書
 * alone). A list of hanja (식은: 式, 食, 植) is no word and hides no verb. A
 * verb's nominal hides no word it spells: 주기로 is 주다's, and 週期 too.
 */
function weigh(noun, verb) {
  const lead = noun.weight - verb.weight;
  const doubt = Math.abs(lead) < IN_DOUBT;
  if (noun.whole) return { nounFirst: lead >= 0, noun: true, verb: lead <= -ABOVE_A_WORD };
  return {
    nounFirst: lead >= 0,
    noun: lead >= 0 || doubt || (noun.attested === true && noun.length === verb.length),
    verb: lead < 0 || doubt || (noun.word === undefined && noun.reading !== ""),
  };
}

/**
 * What RUN_LEADS of weights.js says of a run with a noun and a verb in it: the
 * word that leads (우는: 울다). The other is shown after it. A list of hanja
 * can only lead alone, for the popup draws it under every word.
 */
function toldLead(run, noun, verb) {
  const lead = RUN_LEADS.get(run);
  if (lead === undefined) return null;
  const nounFirst = !verb.lemmas.includes(lead);
  return { nounFirst, noun: true, verb: !nounFirst || noun.word !== undefined || noun.reading === "" };
}

/**
 * The word RUN_LEADS names for a form of a verb. "들었*" speaks for every form
 * that starts so: they are 듣다's more than 들다's.
 */
function leadOf(run) {
  let lead = RUN_LEADS.get(run);
  for (let end = run.length; lead === undefined && end >= 2; end -= 1) lead = RUN_LEADS.get(run.slice(0, end) + "*");
  return lead;
}

/** `lemmas` with the one that leads `run` first. */
function leadFirst(lemmas, run) {
  const lead = leadOf(run);
  return lemmas.includes(lead) ? [lead, ...lemmas.filter((lemma) => lemma !== lead)] : lemmas;
}

/* ---------------------------------------------------------------------------
 * The next word (Everyday words ADDENDUM, 2027-01-01). 수도 is 首都 and 수 "way"
 * + 도, and only what follows tells them apart: 수도 있다. These are the cases
 * that grammar leaves in little doubt.
 * ------------------------------------------------------------------------- */

/** What follows, and what leads then: a word of the run, or the run itself. */
const NEXT_NOUNS = [
  // 할 수도 있다, 본 적도 없다, 어쩔 수가 없다.
  [/^[있없]/, { 수도: "수", 수가: "수", 수만: "수", 적도: "적", 차도: "차", 법도: "법", 약도: "약" }],
  // 화가 났다, 화가 많이 났다.
  [/^(났|나(다|고|서|면|는|지|도|요|기|네|니|셨|신|버|$)|난(다|$)|날(까|수|$)|안$|많이|잔뜩|너무|엄청|치밀|풀[리려린릴])/, { 화가: "화" }],
  // 위로 올라가다, 위로 한 걸음, but 위로 한마디.
  [/^(하|한(마디|다)|할|함|합|해|했|받|드리|드려|드립|전하|전해|말)/, { 위로: "위로" }],
  // 반 세기 전에.
  [/^(전|말|초)/, { 세기: "세기", 시기: "시기", 말기: "말기" }],
];

/** What follows, and the ending of the verb before it: 가지 마, 보고 싶다, 자기 전에. */
const NEXT_VERBS = [
  // (그 잡지 못 봤어 is the noun.)
  [/^(않|못[하해했한할함합]|말(고|아|라|자|지|기|았|랬|란|라고|라는)?$|마(요|라|세요|시오|십시오|시고|시라)?$|맙시다$|말아)/, /지[는도를가]?$/, "지!"],
  [/^싶/, /고$/, "고!"],
  [/^(있|계)/, /고$/, "고"],
  [/^(전(에|에는|에도|까지|부터)?$|위해|위한|위하|시작|싫|쉽|쉬운|쉬워|어렵|어려|힘들|힘든)/, /기[는도가]?$/, "기"],
];

/**
 * What the next word says of a run: the noun that leads, the ending a verb
 * has there (with "!" where no noun can stand), or "".
 */
function saidByNext(run, next) {
  if (next === "") return "";
  for (const [after, leads] of NEXT_NOUNS) if (hasOwn(leads, run) && after.test(next)) return leads[run];
  for (const [after, end, ending] of NEXT_VERBS) if (end.test(run) && run.length > 1 && after.test(next)) return ending;
  return "";
}

/** What a verb gains where the next word asks for its ending, in bits. */
const ASKED_FOR = { 지: 12, 고: 6, 기: 12 };

/** words.json's people with hanja: hangul -> spellings. */
const peopleOf = (bundle) => (bundle.words && bundle.words.people) || {};

/**
 * The person a run names, or null: 박정희는 is 朴正熙. A word may follow
 * (이순신장군). `leads` is true for the names that go before another reading
 * of the run: those of three or more syllables (이승만 is not 이승 + 만), but
 * for the ones `peopleOrder` lists (유일한 is "only"), and the ones of two
 * syllables it lists. `length` is how many syllables the name and its
 * particles are.
 */
function personClaim(chars, bundle) {
  const people = peopleOf(bundle);
  const nativeWords = (bundle.native && bundle.native.words) || {};
  for (let length = Math.min(chars.length, LONGEST_NAME); length >= MIN_HANGUL_WORD_LEN; length -= 1) {
    const name = chars.slice(0, length).join("");
    if (!hasOwn(people, name)) continue;
    const rest = chars.slice(length);
    const listed = ((bundle.words && bundle.words.peopleOrder) || []).includes(name);
    const leads = length > MIN_HANGUL_WORD_LEN ? !listed : listed;
    // 조명하고 is said of 照明, and not of 趙明河.
    if (rest.length > 0 && listed && "하한할함해".includes(chars[length - 1])) continue;
    // (이보게 is "look here": 게 follows 내 and 네.)
    if (rest[0] !== "게" && endsWord(name, rest.join(""), nativeWords)) {
      return leads || !isExplained(chars, bundle) ? { name, length: chars.length, leads } : null;
    }
    if (length > MIN_HANGUL_WORD_LEN && rest.length >= MIN_HANGUL_WORD_LEN && nounReading(rest, bundle) !== null &&
        !isExplained(chars, bundle)) return { name, length, leads: false };
  }
  return null;
}

/** True when the words of a run's split leave no syllable over, but for what can follow a noun. */
function isExplained(chars, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  let at = 0;
  let last = "";
  for (const { start, length, surface } of splitHangulRun(chars, bundle, true)) {
    if (start !== at) return false;
    at += length;
    last = surface;
  }
  return last !== "" && endsWord(last, chars.slice(at).join(""), nativeWords);
}
const LONGEST_NAME = 7;

/** The commonest surnames, nine in ten people. */
const SURNAMES = new Set("김이박최정강조윤장임한오서신권황안송류유홍전고문양손배백허남심노하곽성차주우구민진지엄채원천방공현함변염여추도소석선설마길연위표명기반왕");

/** Syllables that end many given names and hardly any other word of three. */
const NAME_ENDS = new Set("훈연윤희숙혁빈엽욱섭");
/** A word of this bucket or above is seldom met. */
const RARE_BUCKET = 7;

/** How often the hanja words read `hangul` are met: a bucket, low for often. */
function hanjaBucket(hangul, bundle) {
  const spellings = hasOwn(bundle.words.byHangul, hangul) ? bundle.words.byHangul[hangul] : [];
  return Math.min(NEVER_MET, ...spellings.flatMap((spelling) => bundle.words.words[spelling] || [])
    .filter((sense) => sense.hangul === hangul).map((sense) => sense.f ?? NEVER_MET));
}
const NEVER_MET = 9;

/**
 * True for three syllables that read like a name nobody listed: a surname and
 * two syllables that are also a word people seldom use (김민수 is not 民需), or
 * a word and the end of a given name (박지훈 is not 薄志).
 */
function isUnknownName(chars, bundle) {
  if (chars.length < 3 || !SURNAMES.has(chars[0])) return false;
  const name = chars.slice(0, 3);
  const rest = chars.slice(3).join("");
  if (rest !== "" && (!particlesFollow(name.join(""), rest) || isExplained(chars, bundle))) return false;
  const found = splitHangulRun(name, bundle, true);
  if (found.length !== 1 || found[0].length !== 2 || !found[0].hanja) return false;
  if (found[0].start === 0) return NAME_ENDS.has(name[2]);
  return hanjaBucket(found[0].surface, bundle) >= RARE_BUCKET && !NOUN_PREFIXES.has(name[0]) && !DETERMINERS.has(name[0]);
}

/**
 * True for a foreign name no table has, alone or with what follows a noun:
 * 마이클, 헤일리는. NAMES of weights.js has those the subtitle list shows to be
 * names by what follows them (pipeline/weigh.mjs).
 */
function isForeignName(chars, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const run = chars.join("");
  for (let length = Math.min(chars.length, LONGEST_NAME); length >= MIN_HANGUL_WORD_LEN; length -= 1) {
    const name = chars.slice(0, length).join("");
    const rest = chars.slice(length).join("");
    if (!NAMES.has(name) || !endsWord(name, rest.replace(/^씨/, ""), nativeWords)) continue;
    // 미치 is a name, and 미치겠네 a verb's form all the same. 비키니 is a word.
    return rest === "" || (!hasOwn(byHangul, run) && usableNativeEntries(nativeWords, run).length === 0 &&
      dictionaryLemmas(conjugatedReadings(run).map((r) => r.lemma), nativeWords).length === 0);
  }
  return false;
}

/** The name a run is, particles aside, or "" (Names ADDENDUM). */
function nameClaim(chars, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  for (let length = chars.length; length >= MIN_HANGUL_WORD_LEN; length -= 1) {
    const head = chars.slice(0, length).join("");
    // A word reaching further, or as far, is the answer.
    if (hasOwn(byHangul, head) || usableNativeEntries(nativeWords, head).length > 0) return "";
    if (allNativeEntries(nativeWords, head).length > 0) {
      const rest = chars.slice(length).join("");
      return rest === "" || particlesFollow(head, rest) ? head : "";
    }
  }
  return "";
}

/**
 * decideRun, remembered per bundle: one lookup asks for the same run two or
 * three times, and a romanized query for up to RESOLVE_CAP candidates. The
 * tables never change under a bundle, so an answer cannot go stale; the memo
 * is cleared when it fills.
 */
const READ_MEMO_CAP = 1024;
const readMemos = new WeakMap();

function readRun(chars, bundle, next = "") {
  let memo = readMemos.get(bundle);
  if (memo === undefined) {
    memo = new Map();
    readMemos.set(bundle, memo);
  }
  const said = saidByNext(chars.join(""), next);
  const key = said === "" ? chars.join("") : `${chars.join("")} ${said}`;
  const known = memo.get(key);
  if (known !== undefined) return known;
  if (memo.size >= READ_MEMO_CAP) memo.clear();
  const read = decideRun(chars, bundle, said);
  memo.set(key, read);
  return read;
}

/** True when `word` is a hanja word's hangul with a spelling that is not rare (nor less common, when `common`). */
export function isAttested(word, bundle, common) {
  const wordTable = (bundle.words && bundle.words.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  return hasOwn(byHangul, word) && Array.isArray(byHangul[word]) && byHangul[word].some((spelling) => {
    const sense = typeof spelling === "string" ? collapseEntries(wordTable[spelling], word) : null;
    return sense !== null && sense.rare !== true && !(common && sense.lessCommon === true);
  });
}

/**
 * The deconjugation gate (SPEC "Deconjugation" addendum), flagged path only.
 * Runs on a hangul run the native whole-word check declined, and answers with
 * how many syllables a conjugated verb or adjective claims plus the lemmas
 * that explain it: 먹었어 is 먹다 (먹 + 었 + 어), 사는 is 살다 (ㄹ-drop) or
 * 사다. The generator proposes, native.json disposes: a candidate survives
 * only as a headword with a verb or adj entry.
 *
 * Tried in turn: the whole run; a nominal with particles (하기로); a modifier
 * form with a bound noun (할거야); a helper split (해주고); and the run minus a
 * one-syllable remainder, the remainder rule nativeWholeLength has. A run
 * that is also a word is still claimed here, and weigh() decides between the
 * two (사고 is 事故 before it is 사다's). Only the last three give way to a
 * word that reaches further into the run than their first part, a native
 * headword or a hanja word with a spelling that is not rare: 선거야 is 選擧 +
 * 야, never 서다's 선 + 거야.
 *
 * @param {string[]} chars one hangul run
 * @param {object} bundle parsed data bundle (`native` and `words` consulted)
 * @returns {{length:number, lemmas:string[], endings?:Map, spans?:number, helper?:string, tail?:string}|null}
 *          the claim, or null when nothing conjugated explains the run;
 *          `endings` has each lemma's ending, `spans` is how far the claim
 *          reaches with the particles after a nominal, `helper` is the helper verb's
 *          lemma on a helper split and `tail` the ending the helper carries
 */
function deconjugatedClaim(chars, bundle) {
  if (chars.length < MIN_HANGUL_WORD_LEN) return null;
  const nativeWords = (bundle.native && bundle.native.words) || {};

  // The longest whole explanation anchored at the first syllable: any native
  // headword, or a hanja spelling with an attested (non-rare) sense.
  const isNativeWord = (key) => usableNativeEntries(nativeWords, key).length > 0;
  const nativeLen = anchoredLength(chars, isNativeWord, MIN_HANGUL_WORD_LEN, nativeMaxLenOf(bundle.native));
  const sinoLen = anchoredLength(chars, (key) => isAttested(key, bundle), MIN_HANGUL_WORD_LEN, maxHangulLenOf(bundle.words));
  const blocked = Math.max(nativeLen, sinoLen);

  // Bound-noun ADDENDUM: a run that is 건 or 걸 plus an ending is 것 (건가요
  // is 것인가요), which nounReading answers; 걸다's 건가요 is far rarer.
  if (isContractedThing(chars) || determinerOf(chars.join(""), nativeWords) !== "") return null;

  // The whole run, then the whole run as a modifier form plus a bound noun
  // (할거야), then the run minus its last syllable.
  const tryForm = (length, known = () => true) => {
    const form = chars.slice(0, length).join("");
    // The one-syllable contractions (있긴, 좋군) and the endings of print only
    // when nothing else fits: 가진 is 가지다's, never 가다 + 지는.
    for (const opts of [{}, { rare: true }]) {
      const readings = conjugatedReadings(form, opts).filter(({ lemma, ending }) => (!opts.rare || known(ending)) &&
        // (계신가요 has the honorific, which asks so of verbs too.)
        !endsAdjectiveOnly(ending) || lemma.endsWith("시다") || entriesWithPos(nativeWords, lemma, ADJ_POS).length > 0);
      const endings = endingsOf(readings);
      const lemmas = dictionaryLemmas(readings.map((r) => r.lemma), nativeWords);
      const fitting = lemmas.filter((lemma) => !endsVerbOnly(endings.get(lemma), lemma) ||
        entriesWithPos(nativeWords, lemma, VERB_POS).length > 0);
      if (lemmas.length > 0) return { length, lemmas: fitting.length > 0 ? fitting : lemmas, endings };
    }
    return null;
  };
  const whole = tryForm(chars.length);
  if (whole !== null) return whole;
  // A verb's nominal takes particles as a noun does: 하기로, 있음에도.
  for (let length = chars.length - 1; length >= MIN_HANGUL_WORD_LEN; length -= 1) {
    if (!particlesFollow(chars.slice(0, length).join(""), chars.slice(length).join(""))) continue;
    const form = tryForm(length);
    if (form === null) continue;
    const lemmas = form.lemmas.filter((lemma) => /(기|음|ㅁ)$/.test(form.endings.get(lemma)));
    if (lemmas.length > 0) return { ...form, lemmas, spans: chars.length };
  }
  // 죽기전에 is 죽기 전에, and has no 機轉 in it.
  const before = /기(?=전(에|에는|에도|엔|까지|부터)?$)/.exec(chars.join(""));
  const doing = before === null || before.index === 0 ? null : tryForm(before.index + 1);
  if (doing !== null && doing.lemmas.some((lemma) => doing.endings.get(lemma) === "기")) return { ...doing, spans: chars.length };
  const bound = boundNounClaim(chars, bundle, blocked);
  if (bound !== null) return bound;
  // Helper verbs ADDENDUM: the run as a main verb's -어 form plus a helper.
  if (chars.length > blocked) {
    const helper = helperClaim(chars, nativeWords, nativeMaxLenOf(bundle.native));
    if (helper !== null) return helper;
  }
  if (chars.length - 1 >= MIN_HANGUL_WORD_LEN && chars.length - 1 > blocked) {
    // (있단걸 is 있단 + 걸, but 조리단계 no 조리단, and 무시되다 no old 무시되 of 물다.)
    const shorter = tryForm(chars.length - 1, (ending) => isContraction(ending) && /^[거건걸게]$/.test(chars[chars.length - 1]));
    if (shorter !== null) return shorter;
  }
  return null;
}

/**
 * Bound-noun ADDENDUM (2026-10-25): 할거야 is 하다 in its modifier form (할)
 * plus the bound noun 거, short for 것, plus the copula 야. Written without
 * the space (할 거야), the run found 去夜 inside 거야. When a run ends in 거 or
 * 것 plus one of these tails, and the part in front closes in ㄴ or ㄹ (the
 * modifier endings: 할, 될, 하는, 같은, 있을) and deconjugates to a lemma,
 * the run claims that lemma, so the card reads "할거야 → form of 하다".
 * A word anchored at the first syllable that reaches the bound noun wins:
 * 선거야 is 選擧 plus 야, never 서다's 선 plus 거야.
 */
const BOUND_NOUN_TAILS = {
  거: ["잖아", "란", "라는", "라며", "라니까", "라면", "래", "래요", "였어", "였다", "라고", "예요", "에요", "지요", "야", "죠", "지", "요", "다", "고", "니", "냐", "든", "",
    "같아", "같아요", "같은데", "같은데요", "같다", "같은", "같네", "같네요"],
  // 겁니다 is 것입니다; 꺼 is how 거 is often typed.
  겁: ["니다", "니까"],
  꺼: ["야", "예요", "에요", "요", "지", "죠", "다", "라고", "잖아", "같아", "같아요", ""],
  것: ["입니다", "이에요", "이라고", "이야", "이다", "이죠", "이지", "이고", "은", "을", "이", "도", "만", ""],
  // 건 is 것은 or 것인 (하는건가요, 할건데), 걸 is 것을 (하는걸), 게 is 것이 (하는게).
  건: ["요", "가요", "데요", "지도", "가", "데", "지", ""],
  걸: ["요", "로", ""],
  게: [""],
};

/**
 * Unspaced bound nouns ADDENDUM (2026-12-29): the other nouns that lean on a
 * modifier form and are often typed against it: 할수 is 할 수, 있을때 있을 때,
 * 좋을텐데 좋을 텐데 (터 + 인데). They are ordinary syllables too, so unlike
 * 거 and 것 they claim nothing when a word already covers the part in front
 * (사실대로 is 事實 + 대로, never 살다's 사실).
 */
const AFTER_NOUNS_TOO = new Set(["만", "만큼", "뿐", "대로", "동안"]);
const LEANING_NOUN_TAILS = {
  수: ["", "가", "는", "도", "밖에", "있어", "있어요", "있는", "있을", "있다", "있고", "있지", "있나", "있습니다",
    "없어", "없어요", "없는", "없다", "없고", "없지", "없습니다"],
  때: ["", "는", "도", "가", "까지", "마다", "부터", "에", "에는", "에도", "엔", "만", "쯤", "의", "처럼", "면"],
  텐: ["데", "데요"],
  테: ["니", "니까", "지만"],
  줄: ["", "은", "도", "로", "을", "만", "이야"],
  만: ["한", "하다", "해", "하지", "하네"],
  만큼: ["", "은", "이나", "도"],
  뿐: ["", "이야", "이에요", "이다", "이지", "이죠", "인데", "입니다", "만"],
  대로: ["", "만"],
  듯: ["", "이", "한", "해", "하다", "한데", "해요"],
  동안: ["", "에", "은", "에도"],
  적: ["", "이", "은", "도"],
  채: ["", "로"],
  리: ["가"],
};

function boundNounClaim(chars, bundle, blocked) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const run = chars.join("");
  for (const [tails, leaning] of [[BOUND_NOUN_TAILS, false], [LEANING_NOUN_TAILS, true]]) {
    for (const noun of Object.keys(tails)) {
      for (const tail of tails[noun]) {
        const end = noun + tail;
        if (!run.endsWith(end) || run.length <= end.length) continue;
        const prefix = run.slice(0, run.length - end.length);
        // 자본거래 is 資本 + 去來, and not what one saw (본 거래).
        const leans = leaning || end === "거래";
        if ((blocked > prefix.length || (leans && blocked === prefix.length)) && !RUN_LEADS.has(run)) continue;
        // 말대로 is the noun 말 + 대로.
        if (AFTER_NOUNS_TOO.has(noun) &&
            entriesWithPos(nativeWords, prefix, SECOND_PASS_SINGLE_POS).length > 0) continue;
        const last = prefix.codePointAt(prefix.length - 1) - 0xac00;
        const coda = last >= 0 && last < 11172 ? last % 28 : -1;
        if (coda !== 8 && (coda !== 4 || noun === "리")) continue;   // ㄹ and ㄴ
        const lemmas = dictionaryLemmas(deconjugate(prefix, { minSyllables: 1 }), nativeWords);
        if (lemmas.length > 0) return { length: chars.length, lemmas };
        // 해줄거야: the part in front has a helper of its own.
        const helped = helperClaim([...prefix], nativeWords, nativeMaxLenOf(bundle.native));
        if (helped !== null) return { ...helped, length: chars.length };
      }
    }
  }
  return null;
}

/**
 * Helper verbs ADDENDUM (2026-11-03): Korean writes a helper verb after the
 * main verb's -어 form, often with no space: 보여주고 is 보이다 + 주다, 해봐
 * is 하다 + 보다, 죽어가는 is 죽다 + 가다. The compounds the dictionary holds
 * (도와주다, 알아보다) are headwords and claim first; this reaches the rest.
 * 지다 and 하다 join too (가까워지고, 싶어하는) and are not named on the card:
 * their glosses do not say what they do as helpers, and the common compounds
 * (만들어지다, 좋아하다) are headwords.
 */
export const HELPER_VERBS = new Set([
  "주다", "드리다", "보다", "가다", "오다", "버리다", "놓다", "두다", "내다", "대다",
  "치우다", "있다", "보이다",
]);

const UNNAMED_HELPERS = new Set(["지다", "하다"]);

/**
 * Helpers after other connectives ADDENDUM (2026-12-29): 하지마 is 하다 +
 * 말다, 보고싶어 보다 + 싶다, 가야해 가다 + 하다. The main part ends in the
 * connective, and each connective takes only these helpers.
 */
export const LINKED_HELPERS = {
  지: new Set(["않다", "말다", "못하다"]),
  고: new Set(["있다", "싶다", "계시다"]),
  야: new Set(["하다", "되다"]),
};

/** The helper's own entries: it joins as the verb it is, 싶다 and 않다 as adjectives too. */
const VERB_POS = new Set(["verb"]);
const ADJ_HELPER_POS = new Set(["verb", "adj"]);
const ADJ_POS = new Set(["adj"]);
const helperPos = (helper) => (helper === "싶다" || helper === "않다" ? ADJ_HELPER_POS : VERB_POS);

/** A main part that is a pronoun is the pronoun (나봐 is 나 + 봐). */
const PRONOUN_POS = new Set(["pron"]);

/**
 * Particles said to a person (나보고, 저보고). Pronouns never start a helper
 * split, so after an -어 form 보고 is the helper (해보고 is 하다 + 보다, 138
 * subtitle tokens against one 애보고).
 */
const PERSON_PARTICLES = new Set(["보고"]);

/** The longest helper form tried, in syllables: 주시겠습니까. */
const HELPER_FORM_MAX = 6;

/**
 * The helper split of a whole run, or null. Split points go from the longest
 * main part down; the main part must be an -어 form of a dictionary verb or
 * adjective and no pronoun, and the rest must deconjugate to a helper. A rest
 * that is a particle where it stands (내가, 차가) is left to the particle
 * split, except 보고 (PERSON_PARTICLES). An -어 form is no longer than its
 * lemma, so the main part is at most `maxMain` syllables (native.json's
 * longest headword), and the helper part at most HELPER_FORM_MAX: the
 * romanized path offers up to RESOLVE_CAP candidates per query, and a long
 * garbage run tries no cut.
 */
function helperClaim(chars, nativeWords, maxMain) {
  const lowest = Math.max(1, chars.length - HELPER_FORM_MAX);
  for (let cut = Math.min(chars.length - 1, maxMain); cut >= lowest; cut -= 1) {
    const main = chars.slice(0, cut).join("");
    const rest = chars.slice(cut).join("");
    if (SECOND_PASS_PARTICLES.includes(rest) && !PERSON_PARTICLES.has(rest) &&
        particleFits(rest, main)) continue;
    if (entriesWithPos(nativeWords, main, PRONOUN_POS).length > 0) continue;
    // The main part: an -어 form, or a form ending in one of the connectives
    // (the bare stem 가지다 is not 가지 + anything).
    const link = main[main.length - 1];
    for (const [helpers, candidates] of [
      [HELPER_VERBS, infinitiveLemmas(main)],
      [LINKED_HELPERS[link], hasOwn(LINKED_HELPERS, link)
        ? deconjugate(main).filter((lemma) => lemma !== main + "다") : []],
    ]) {
      const lemmas = dictionaryLemmas(candidates, nativeWords);
      if (lemmas.length === 0) continue;
      // 지어 in 지어진 is 짓다's before it is 지다's (endingCost).
      const endings = new Map(lemmas.map((lemma) => [lemma, link === "어" ? link : ""]));
      const helper = helperOf(rest, helpers, nativeWords);
      if (helper !== undefined) {
        return { length: chars.length, lemmas, endings, helper: helper.lemma, tail: helper.ending };
      }
      // (돼지다 is the pig.)
      if (helpers !== HELPER_VERBS || link === "돼") continue;
      const unnamed = helperOf(rest, UNNAMED_HELPERS, nativeWords);
      // 하다 follows adjectives only: 부러워하는, and 가하는 is 加하다's.
      const able = unnamed === undefined || unnamed.lemma === "지다" ? lemmas
        : lemmas.filter((lemma) => entriesWithPos(nativeWords, lemma, ADJ_POS).length > 0);
      if (unnamed !== undefined && able.length > 0) {
        return { length: chars.length, lemmas: able, endings, tail: unnamed.ending, unnamed: true };
      }
    }
  }
  return null;
}

/** 해달라고, 도와달래: 달다 asks for what 주다 gives, and has only these forms. */
const ASKING = "달다";

/** The helper of `helpers` that `rest` is a form of, with its ending, or undefined. */
function helperOf(rest, helpers, nativeWords) {
  if (helpers === HELPER_VERBS && /^달[라래]/.test(rest) && conjugatingEntries(nativeWords, ASKING).length > 0 &&
      conjugatedReadings(rest).some(({ lemma }) => lemma === ASKING || lemma === "달래다")) return { lemma: ASKING, ending: "" };
  const proposals = conjugatedReadings(rest, { minSyllables: 1 });
  if (rest.endsWith("다")) proposals.unshift({ lemma: rest, ending: "다" });
  return proposals.find(({ lemma }) => helpers.has(lemma) &&
    entriesWithPos(nativeWords, lemma, helperPos(lemma)).length > 0);
}

/**
 * Negation ADDENDUM (2026-12-29): 안 and 못 typed against their verb. 안했어
 * is 안 + 하다 and 못가요 못 + 가다, where the run found 歌謠. The other
 * one-syllable words that stand before a verb are typed so too: 뭐하는, 왜그래,
 * 잘가요. The word rides as the form's `helper`, and the card names both.
 */
export const BEFORE_VERBS = { 안: "안", 못: "못", 뭐: "무엇", 왜: "왜", 잘: "잘" };
const BEFORE_VERB_POS = new Set(["adv", "pron"]);

function beforeVerbClaim(chars, bundle) {
  if (chars.length < 2 || !hasOwn(BEFORE_VERBS, chars[0])) return null;
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const rest = chars.slice(1).join("");
  // 안전 and 안내 are words, and 안에서 is 안 with a particle. But 安家 is
  // hardly met: 안가 is 안 + 가다.
  if ((hasOwn(byHangul, chars.join("")) && !RUN_LEADS.has(chars.join(""))) || (particlesFollow(chars[0], rest) && !PERSON_PARTICLES.has(rest))) return null;
  const readings = conjugatedReadings(rest, { minSyllables: 1 });
  const lemmas = dictionaryLemmas(readings.map((r) => r.lemma), nativeWords)
    .filter((lemma) => lemma !== rest + "다" || infinitiveLemmas(rest).includes(lemma));
  const helper = BEFORE_VERBS[chars[0]];
  if (lemmas.length > 0) return { length: chars.length, lemmas, endings: endingsOf(readings), helper };
  const bound = boundNounClaim(chars.slice(1), bundle, 0);
  return bound !== null && bound.helper === undefined ? { ...bound, length: chars.length, helper } : null;
}

const endingsOf = (readings) => new Map(readings.map(({ lemma, ending }) => [lemma, ending]));

/**
 * The run as a form of a verb, weighed: the claim, its lemmas with the
 * likeliest first. A lemma counts for less when its ending is a rare one:
 * 마셨다 is 마시다's, and 말다 + 셨다 only by the way.
 */
function verbReading(chars, bundle, said = "") {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  let claim = deconjugatedClaim(chars, bundle) || beforeVerbClaim(chars, bundle);
  if (claim === null) return null;
  // 잘자요 is 잘 + 자다 and no form of 잘다, though it looks like one.
  const lead = leadOf(chars.join(""));
  if (lead !== undefined && !claim.lemmas.includes(lead)) {
    const apart = beforeVerbClaim(chars, bundle);
    if (apart !== null && apart.lemmas.includes(lead)) claim = apart;
  }
  const { endings = new Map(), helper, unnamed, tail = "" } = claim;
  const asked = said !== "" && hasOwn(ASKED_FOR, said[0]) && helper === undefined &&
    claim.lemmas.some((lemma) => (endings.get(lemma) || "").startsWith(said[0])) ? said : "";
  const isAdjective = (lemma) => conjugatingEntries(nativeWords, lemma).some((e) => e.pos === "adj");
  // A stem with no ending is hardly a form (내리 is 내려 in speech). 나가 is its
  // own -어 form, and 만들 its own modifier.
  const surface = chars.slice(0, claim.length).join("");
  const bare = (lemma) => claim.helper === undefined && lemma === surface + "다" &&
    !endsInCoda(surface) && !infinitiveLemmas(surface).includes(lemma);
  const ranked = claim.lemmas
    .map((lemma) => ({
      lemma,
      weight: lemmaWeight(lemma, nativeWords) - endingCost(endings.get(lemma) || "", lemma) -
        (bare(lemma) ? BARE_STEM : 0) +
        (/^[은ㄴ]$/.test(endings.get(lemma)) && isAdjective(lemma) ? ADJECTIVE_MODIFIER : 0),
    }))
    .sort((a, b) => b.weight - a.weight);
  let weight = ranked[0].weight - endingCost(tail);
  // 사기다 is 詐欺 and the copula, where the verb would be said 사는 것이다.
  const after = chars.slice(claim.length).join("");
  if (endings.get(ranked[0].lemma) === "기" && (after === "다" || isShortCopula(after, nativeWords))) weight -= RARE_ENDING;
  // What the form leaves over (하라 + 는, 하기 + 로).
  if (claim.length < chars.length) weight -= UNCOMMON_PARTICLE;
  if (helper !== undefined || unnamed) weight -= hasOwn(COMMON_HELPERS, helper) ? COMMON_HELPERS[helper] : HELPER;
  // 안일한 is 安逸 with 하다 before it is 안 + 일한.
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const noun = chars[0] + ranked[0].lemma.replace(/하다$/, "");
  if (hasOwn(BEFORE_VERBS, chars[0]) && helper === BEFORE_VERBS[chars[0]] && ranked[0].lemma.endsWith("하다") && hasOwn(byHangul, noun)) {
    weight = Math.min(weight, nounWeight(noun, bundle));
  }
  if (asked !== "") weight += ASKED_FOR[asked[0]];
  return { ...claim, lemmas: ranked.map((r) => r.lemma), weight, said: asked };
}

/**
 * Contracted lemma heads (bound-noun ADDENDUM): 얘기해 deconjugates to
 * 얘기하다, which the dictionary holds as 이야기하다.
 */
const LEMMA_CONTRACTIONS = { 얘기: "이야기" };

/**
 * The copula is no headword: the table's 이다 is "to carry on the head", so
 * 이라고 and 신경질적이다 must not open it, nor 일까 and 인가 일다, "to rise".
 * 이다 typed alone still finds it.
 */
const COPULA = "이다";
const COPULA_LOOKALIKES = [COPULA, "일다"];

/**
 * True for a run that is the copula alone (이라고, 입니다, 일까), written apart
 * from its noun. 이었다 alone is 잇다's (말을 이었다), and only what is said and
 * not written, 이었어요 and 이었죠, is the copula.
 */
export function isCopula(run, nativeWords) {
  if (run.startsWith("이었")) return /^이었(어요?|지요?|죠|나요?|네요?|군요?|구나|거든요?|잖.*)$/.test(run);
  // The copula has no 이는: that is 이 "this" + 는.
  if (/^(이요|이?[예에]요|였.*|이군요?|일세)$/.test(run)) return true;
  if (!"이인일입".includes(run[0]) || run === "이는") return false;
  if (run.length > 1 && SECOND_PASS_PARTICLES.includes(run)) return true;
  const lemmas = formsOf(run, nativeWords).map((r) => r.lemma);
  return lemmas.includes(COPULA) && dictionaryLemmas(lemmas, nativeWords).length === 0;
}

/** conjugatedReadings, with the rare endings where the others give no word and no copula (이므로). */
function formsOf(run, nativeWords) {
  const forms = conjugatedReadings(run);
  const lemmas = forms.map((r) => r.lemma);
  if (lemmas.includes(COPULA) || dictionaryLemmas(lemmas, nativeWords).length > 0) return forms;
  // (이단 and 이질 are words, 異端 and 異質, and not 이다는 and 이지를.)
  return conjugatedReadings(run, { rare: true }).filter((r) => !isContraction(r.ending));
}

/**
 * True for the copula without its 이, as an open syllable has it: 뭐냐, 거네.
 * Not the honorific, which is said of a person (거세요 is 걸다's), not 었, which
 * the 이 fuses with (였), and not the rare endings (거대 is 巨大).
 */
function isShortCopula(tail, nativeWords) {
  if (/^[시신실십세셨셔었]/.test(tail)) return false;
  if (isCopula(tail, nativeWords)) return true;
  return isCopula("이" + tail, nativeWords) &&
    formsOf("이" + tail, nativeWords).some((r) => r.lemma === COPULA && endingCost(r.ending) < 6);
}

/** The short forms a noun takes at the end of a sentence (사이죠, 사이라), and those between two (고양이고). */
const SHORT_COPULA_ENDS = /^(죠|지요|네|냐|군|구나|거든|[자라]$)/;
const SHORT_COPULA_LINKS = /^(고요?|며|면서|든지?|지|라니|라며|므로)$/;

/**
 * What a form of the copula that is no entry of the particles counts against
 * the noun `word` (말이구나, 때였죠), or null where `tail` is none.
 */
export function copulaCost(word, tail, nativeWords) {
  const native = usableNativeEntries(nativeWords, word);
  const isNoun = native.length === 0 ||
    native.some((e) => SECOND_PASS_SINGLE_POS.has(e.pos) && ([...word].length > 1 || e.origin !== "loan"));
  // A listed particle that does not fit is no copula either: 나이든 is 나이들다's.
  // And 죽이려 is 죽이다's.
  if (!isNoun || SECOND_PASS_PARTICLES.includes(tail) ||
      conjugatedReadings(tail).some((r) => r.lemma === COPULA && endsVerbOnly(r.ending, COPULA))) return null;
  if (tail.startsWith("이었")) return endsInCoda(word) ? UNCOMMON_PARTICLE : null;
  if (isCopula(tail, nativeWords)) return tail[0] === "였" && endsInCoda(word) ? null : UNCOMMON_PARTICLE;
  // 제안임을, the copula as a noun.
  if ([...word].length < 2) return null;
  if (tail[0] === "임" && particlesFollow("임", tail.slice(1))) return UNCOMMON_PARTICLE;
  if (endsInCoda(word) || !isShortCopula(tail, nativeWords)) return null;
  // 여기고 is 여기다's, 나이든 나이들다's, and 음전하고 음전하다's rather than 陰電荷's.
  if (!SHORT_COPULA_ENDS.test(tail) &&
      (!SHORT_COPULA_LINKS.test(tail) || word.endsWith("하") || conjugatingEntries(nativeWords, word + "다").length > 0 ||
        (tail === "든" && conjugatingEntries(nativeWords, word + "들다").length > 0))) return null;
  // 모자라 is 모자라다's, and 길이라 길 + 이라. 나라고 is 나 + 라고 before 나라 + 고.
  return tail === "라" || AFTER_VOWEL_ONLY.has(word.slice(-1) + tail) ? RARE_ENDING : UNCOMMON_PARTICLE;
}

/** The candidates the dictionary holds as verbs or adjectives, contractions expanded. */
function dictionaryLemmas(candidates, nativeWords) {
  const out = [];
  const copula = candidates.includes(COPULA);
  for (const candidate of candidates) {
    if (copula && COPULA_LOOKALIKES.includes(candidate)) continue;
    let lemma = candidate;
    if (conjugatingEntries(nativeWords, lemma).length === 0) {
      const head = Object.keys(LEMMA_CONTRACTIONS).find((h) => lemma.startsWith(h) && lemma.length > h.length + 1);
      if (head === undefined) continue;
      lemma = LEMMA_CONTRACTIONS[head] + lemma.slice(head.length);
      if (conjugatingEntries(nativeWords, lemma).length === 0) continue;
    }
    if (!out.includes(lemma)) out.push(lemma);
  }
  // Other spellings ADDENDUM: 머물러 is 머무르다's, so its short form 머물다
  // adds nothing beside it.
  return out.filter((lemma) =>
    !conjugatingEntries(nativeWords, lemma).some((e) => out.includes(e.alt)));
}

/* ---------------------------------------------------------------------------
 * Second-pass resolver ADDENDUM (2026-10-24): particles and contractions.
 *
 * For a hangul run that is no native headword, on the flagged path only
 * (nounReading): a trailing particle comes off when what
 * it leaves is a dictionary word (엄마한테 is 엄마, so rule 3b never finds
 * 馬韓 inside it), a one-syllable noun before a particle answers with its
 * native card (집에 is 집; no word of a split has one syllable),
 * and a contraction answers with its full form (그건 is 그것, 니가 is 너).
 * Rendering is unchanged: the card of the word underneath, no note.
 * ------------------------------------------------------------------------- */

/** Particles, longest first (SPEC list). */
export const SECOND_PASS_PARTICLES = [
  "에게서", "한테서", "들에게", "들한테", "에게", "한테", "에서", "까지", "부터",
  "으로", "처럼", "보다", "마다", "밖에", "조차", "마저", "이랑", "이나", "이든",
  "이야", "이에요", "예요", "이죠", "이지", "이고", "이란", "이며", "이면", "께서",
  "에는", "에도", "에만", "들이", "들은", "들을", "들의", "들도", "들과", "들로",
  "들에", "들만", "입니다", "인가", "인데", "이네", "이다",
  // Bound-noun ADDENDUM (2026-10-25): more copula endings (사실이라면, 말인지).
  "인지", "인가요", "인데요", "이라면", "이라고", "이라서", "이라도", "이라는",
  "이니까", "이지만", "이었다", "이었어", "이었고", "이잖아",
  "라면", "라고", "라서", "라도", "라는", "란", "니까", "이라곤", "라곤", "지만", "였다", "였어", "였고", "잖아",
  "보고", "이서",
  // Contracted and stacked particles (나에겐, 아무한테도, 학교에선).
  "에겐", "한텐", "에선", "으론", "에게도", "한테도", "에서도", "까지도", "에게는", "한테는",
  "에서는", "으로는", "으로도", "에다", "에다가",
  "대로", "만큼", "뿐", "엔", "로서", "으로서", "로써", "으로써", "하고", "하고는", "하고도", "야말로", "이야말로",
  "까진", "부턴", "보단",
  // And what the standard dictionary has beside them (우리말샘, 조사).
  "에게로", "한테로", "에게다가", "한테다가", "에게다", "한테다", "로다가", "으로다가", "치고", "치고는",
  "은커녕", "는커녕", "커녕", "라든가", "라든지", "이라든가", "이라든지", "나마", "이나마", "이여", "시여", "이시여",
  "이", "가", "은", "는", "을", "를", "에", "의", "도", "와", "과", "로", "만", "야",
  "랑", "나", "들", "다", "요",
].sort((a, b) => b.length - a.length);

/**
 * What follows a vowel only: 는 and the like, and the copula without its 이
 * (친구라면, never 컵라면; 후보다). What follows a consonant only: 은 and the like.
 */
const AFTER_VOWEL_ONLY = new Set(["는", "가", "를", "와", "랑", "나", "다", "라면", "라고",
  "라서", "라도", "라는", "란", "라곤", "니까", "지만", "였다", "였어", "였고", "잖아", "야말로",
  "는커녕", "라든가", "라든지", "나마", "시여"]);
const AFTER_CODA_ONLY = new Set(["은", "이", "을", "과", "이랑", "이나", "이든", "이야", "이야말로", "으로", "으론",
  "으로는", "으로도", "으로다가", "은커녕", "이라든가", "이라든지", "이나마", "이여", "이시여"]);

/** Particles another one may follow: 만의, 까지도, 에서만. After 는 or 의 none does. */
const OPEN_PARTICLES = new Set([
  "에게서", "한테서", "들에게", "들한테", "에게", "한테", "에서", "까지", "부터", "으로", "로", "처럼",
  "보다", "마다", "조차", "마저", "이랑", "랑", "께서", "대로", "만큼", "뿐", "에", "와", "과", "만", "들",
  "로서", "으로서", "이서", "인지",
]);

/**
 * What may follow the open particles that not every other one follows. A noun
 * can end in the same syllable: 피로를 is 疲勞 + 를, for 로 takes no 를, and
 * 정신과에서 is 精神科, not 精神 + 과.
 */
const AFTER_PARTICLE = new Map([
  ...["과", "와", "랑", "이랑"].map((p) => [p, /^(는|은|도|만|의|요)/]),
  ...["로", "으로"].map((p) => [p, /^(는|은|도|만|의|요|나|라도|부터|까지)/]),
  ...["에", "에서", "에게", "한테", "에게서", "한테서", "께서"].map((p) =>
    [p, /^(는|은|도|만|의|요|나|라도|부터|까지|조차|마저|보다|처럼|밖에|뿐|야)/]),
  ["만", /^(은|도|의|요|을|으로|에$|이$|이라도|이야)/],
  ...["로서", "으로서", "이서"].map((p) => [p, /^(는|도|의|만|요)/]),
  ["인지", /^(는|도|를|가|조차)$/],
]);

/** Particles taken off a one-syllable word only (나보고, 둘이서), never a longer one. */
const AFTER_ONE_SYLLABLE_ONLY = new Set(["보고", "이서", "하고"]);

/** True when the last syllable of `text` closes in a consonant. */
function endsInCoda(text) {
  const cp = text.codePointAt(text.length - 1) - 0xac00;
  return cp >= 0 && cp < 11172 && cp % 28 !== 0;
}

/** True when `particle` may follow `rest`: 는 after a vowel, 보고 after one syllable. */
function particleFits(particle, rest) {
  // 로 follows a vowel or ㄹ (물로), 으로 any other consonant.
  if ((particle === "로" || particle === "로다가") && endsInCoda(rest) && !/ᆯ$/.test(rest.normalize("NFD"))) return false;
  if ((endsInCoda(rest) ? AFTER_VOWEL_ONLY : AFTER_CODA_ONLY).has(particle)) return false;
  if (AFTER_ONE_SYLLABLE_ONLY.has(particle) && [...rest].length !== 1) return false;
  // 내가, 네가 and 제가; 나가 and 너가 are no form of 나 and 너.
  if (particle === "가" && (rest === "나" || rest === "저")) return false;
  // After other syllables it is 하다 as often (일하고, 안하고).
  if (particle === "하고" && !"나너저걔쟤얘".includes(rest)) return false;
  return true;
}

/** The particles most nouns are met with. Any other counts against the noun a little. */
const COMMON_PARTICLES = new Set(["이", "가", "은", "는", "을", "를", "에", "의", "도", "와", "과",
  "로", "으로", "만", "야", "요", "이야", "예요", "이에요", "입니다", "에서", "에게", "한테"]);
const UNCOMMON_PARTICLE = 3;
/** 란 and 라 after a vowel, which end many verbs' forms. */
const RARE_ENDING = 5;

/** What `particles` after `word` count against it as a noun. */
function particleCost(particles, word) {
  // 모자란 and 자란 are verbs, though 나란 and 너란 have the particle.
  if (particles === "란") return RARE_ENDING;
  // 길이에요 is 길 + 이에요 before 길이 + 에요.
  if (particles === "에요" && word.endsWith("이")) return 2 * UNCOMMON_PARTICLE;
  return COMMON_PARTICLES.has(particles) ? 0 : UNCOMMON_PARTICLE;
}

/** True when `text` can stand after `word` as its particles: 는, 만의, 들에게만. */
export function particlesFollow(word, text) {
  return SECOND_PASS_PARTICLES.some((p) => {
    if (!text.startsWith(p) || !particleFits(p, word)) return false;
    const rest = text.slice(p.length);
    if (rest === "") return true;
    return OPEN_PARTICLES.has(p) && !AFTER_ONE_SYLLABLE_ONLY.has(rest) &&
      (!AFTER_PARTICLE.has(p) || AFTER_PARTICLE.get(p).test(rest)) && particlesFollow(p, rest);
  });
}

/**
 * The determiner in front of 것, or "": 모든게 is 모든 + 것이, 이런걸 이런 + 것을.
 * The one-syllable ones are verb forms as often (한거, 온거).
 */
const DETERMINER_POS = new Set(["det"]);

export function determinerOf(run, nativeWords) {
  for (const noun of Object.keys(BOUND_NOUN_TAILS)) {
    const at = run.lastIndexOf(noun);
    if (at < 2 || !BOUND_NOUN_TAILS[noun].includes(run.slice(at + noun.length))) continue;
    const word = run.slice(0, at);
    // 아무것 is a headword of its own.
    if (usableNativeEntries(nativeWords, word + noun).length === 0 &&
        entriesWithPos(nativeWords, word, DETERMINER_POS).length > 0) return word;
  }
  return "";
}

/** Whole-run contractions: the run is the full form plus a fused particle. */
const WHOLE_CONTRACTIONS = { 얘기: "이야기", 뭔가: "무엇" };

/** Contracted remainders before a particle: 거예요 is 것 + 이에요. (왜 is whole, and takes the same: 왜지, 왜요.) */
const BASE_CONTRACTIONS = { 거: "것", 뭐: "무엇", 뭔: "무엇", 뭔가: "무엇", 얘기: "이야기", 제: "저", 내: "나", 네: "너", 니: "너", 왜: "왜" };

/** 건가요, 건데, 걸요, 걸로, 겁니다: 것 with these endings only, so 걸고 stays 걸다's. */
const isContractedThing = (chars) => chars.length > 1 && ["건", "걸", "겁"].includes(chars[0]) &&
  BOUND_NOUN_TAILS[chars[0]].includes(chars.slice(1).join(""));

/** 그것 for 그건, 그걸 and 그걸로, 이것 and 저것 likewise; "" for the rest. */
function thingPointedAt(chars) {
  const thing = chars.slice(1);
  if (!["그", "이", "저"].includes(chars[0])) return "";
  return thing.join("") === "건" || thing.join("") === "걸" || isContractedThing(thing) ? chars[0] + "것" : "";
}

/** 내, 네 and 제 are 나, 너 and 저 before these alone: 내가, 내게. 내는 is 내다's. */
const PRONOUN_CONTRACTIONS = new Set(["내", "네", "제"]);
const AFTER_PRONOUN_CONTRACTION = /^(가|게|게서|게는|게도|게만|겐)요?$/;

/**
 * Endings a contracted base takes besides the particles and the plain copula:
 * 뭔데, 거다, and all that quote (거라던데, 뭐랬어, 거랍니다).
 */
// (거란은 and 거란의 are 契丹, so 란 takes only what follows a quotation.)
const BASE_CONTRACTION_TAIL = /^(가요|데요?|다|래요?|란([다건걸거것말].*)?|[라랄랍랬].*)$/;

/** POS a one-syllable remainder may answer with. */
const SECOND_PASS_SINGLE_POS = new Set(["noun", "pron", "num"]);

/** An adverb takes these particles alone (더는, 또요), and 는 fuses with it too (다신 is 다시는). */
const ADVERB_POS = new Set(["adv"]);
export const ADVERB_PARTICLES = new Set(["는", "은", "도", "만", "요"]);

/** The native entries of `word` with one of the given POS. */
function entriesWithPos(nativeWords, word, posSet) {
  return usableNativeEntries(nativeWords, word).filter((e) => posSet.has(e.pos));
}

/**
 * True when `rest` is a form of 하다, 되다 or 시키다 that makes a verb of the
 * noun `word`, and the dictionary has no such verb (it answers with itself).
 */
const LIGHT_VERBS = ["하다", "되다", "시키다"];

function isLightVerb(word, rest, nativeWords) {
  if (!"하한할함합해했되된될됨됩돼됐시".includes(rest[0])) return false;
  return conjugatedReadings(rest, { minSyllables: 1 }).some(({ lemma }) =>
    LIGHT_VERBS.includes(lemma) && conjugatingEntries(nativeWords, word + lemma).length === 0);
}

/**
 * What each further syllable a noun explains is worth: 후보다 is
 * 후보 + 다, not 후 + 보다, but 양보다 is 양 + 보다 first.
 */
const LONGER_NOUN = 4;

/**
 * True where `word`, which only a word list has, cuts a compound: its last
 * syllable begins a word that `rest` goes on with and that people meet more,
 * and what is before it is a word (선거제 + 도 is 選擧 + 制度).
 */
function isCutCompound(word, rest, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  if (word.length <= MIN_HANGUL_WORD_LEN || rest === "" || hasEnglish(word, bundle) || usableNativeEntries(nativeWords, word).length > 0 ||
      !isAttested(word, bundle) || !isAttested(word.slice(0, -1), bundle, true) ||
      // 다양성과 is no 成果 and 실용화해 no 和解, where 제도 ends many words.
      (particlesFollow(word, rest) && !(word.slice(-1) + rest).startsWith(INSTITUTION)) ||
      isLightVerb(word, rest, nativeWords)) return false;
  const met = hanjaBucket(word, bundle);
  for (let taken = 1; taken <= Math.min(rest.length, 2); taken += 1) {
    const next = word.slice(-1) + rest.slice(0, taken);
    if (isAttested(next, bundle, true) && hanjaBucket(next, bundle) <= met &&
        endsWord(next, rest.slice(taken), nativeWords)) return true;
  }
  return false;
}

/** The numbers that stand before a counter: 한 개, 몇 명, 수백 명. */
const NUMBER = /^(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|스무|몇|[몇수]?[십백천만]+)/;
/**
 * What is counted with them: native words, and hanja (個, 名), which answer with
 * their list, for 개 is a dog in the native table. 줄 and 건 are left out (한줄 is
 * 한 줄 알았다, 한건 한 것은), and so is 대 (한대: 한다고 해).
 */
const NATIVE_COUNTERS = new Set(["가지", "마리", "군데", "그루", "켤레", "마디", "글자", "걸음", "방울", "조각", "사람", "모금",
  "달", "살", "쪽", "곳", "놈", "분", "입", "끼", "해", "발", "팀"]);
const HANJA_COUNTERS = new Set("개명번장잔권병분시주층통년배척편곡점");
/** 백만 and 수천 are words, and only these are counted with them often. */
const AFTER_HUNDREDS = new Set(["개", "명", "번", "년", "마리", "가지"]);
/** Number and counter that are a hanja word too, which people seldom mean: 頭蓋, 旱魃, 閑住. */
const COUNTED_FIRST = new Set(["두개", "한발", "한주", "한해", "한시", "두시", "두주", "두곡", "세시", "세곡", "세편", "열개", "열명", "열시", "열편"]);
const AFTER_COUNTER = /^(씩|째|쯤|정도|이나|나|뿐)/;

/**
 * The counter of a run that is a number and a counter typed together, as
 * nounReading answers ({word, pos, reading}), or null: 한가지는 is 가지, 두명의 명.
 */
function countedIn(chars, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const run = chars.join("");
  const number = NUMBER.exec(run);
  if (number === null || (hasOwn(byHangul, run) && !COUNTED_FIRST.has(run))) return null;
  const rest = run.slice(number[0].length);
  const isHundreds = /[십백천만]$/.test(number[0]);
  for (const counter of [rest.slice(0, 2), rest.slice(0, 1)]) {
    const isHanjaOne = counter.length === 1 && HANJA_COUNTERS.has(counter);
    if ((!isHanjaOne && !NATIVE_COUNTERS.has(counter)) || (isHundreds && !AFTER_HUNDREDS.has(counter))) continue;
    // 두번째 is 번째, a word of its own.
    if (rest !== counter && usableNativeEntries(nativeWords, rest.slice(0, counter.length + 1)).length > 0 &&
        rest[counter.length] === "째") return null;
    const head = number[0] + counter;
    const tail = rest.slice(counter.length).replace(AFTER_COUNTER, "");
    if ((hasOwn(byHangul, head) && !COUNTED_FIRST.has(head)) || usableNativeEntries(nativeWords, head).length > 0) return null;
    if (tail !== "" && !particlesFollow(counter, tail) && !isShortCopula(tail, nativeWords)) continue;
    // 수십개의: 數十 is a word, and says more than 個.
    if (isHundreds && hasOwn(byHangul, number[0])) return { keep: chars.slice(0, number[0].length) };
    const reading = isHanjaOne && hasReading(counter, bundle) ? counter : "";
    const isNative = NATIVE_COUNTERS.has(counter) && entriesWithPos(nativeWords, counter, SECOND_PASS_SINGLE_POS).length > 0;
    if (reading === "" && !isNative) return null;
    return { reading, ...(isNative ? { word: counter, pos: SECOND_PASS_SINGLE_POS } : {}), ...(hasOwn(byHangul, run) ? { keep: chars } : {}) };
  }
  return null;
}

/**
 * The run as a word, alone or with particles, weighed; null when it is none.
 * { keep: [chars] }  resolve the run as these syllables
 * { word, pos }      answer with this native headword's entries (pos: a Set,
 *                    or null for every POS)
 * { reading }        a syllable whose list of hanja answers, alone or beside
 *                    `word`; "" for none
 * `weight` is how common the word is and `whole` says it is the whole run.
 */
function nounReading(chars, bundle, said = "") {
  if (chars.length < 2) return null;
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const run = chars.join("");
  const isNative = (word) => usableNativeEntries(nativeWords, word).length > 0;
  const isHanja = (word) => hasOwn(byHangul, word) && Array.isArray(byHangul[word]) && byHangul[word].length > 0;
  const answers = [];
  const add = (length, weight, answer) => {
    answers.push({ reading: "", ...answer, weight, whole: answer.keep === chars && answer.reading === undefined, length });
  };
  // A contraction explains every syllable, so it ranks as the longest answer.
  const addContraction = (full) => {
    const pos = full === "왜" ? BEFORE_VERB_POS : SECOND_PASS_SINGLE_POS;
    if (isNative(full)) add(chars.length, CONTRACTION_WEIGHT, { word: full, pos, contraction: true });
  };

  const counted = countedIn(chars, bundle);
  // 두개 is 個, with 頭蓋 under its list.
  if (counted !== null && counted.keep === chars) return { weight: CONTRACTION_WEIGHT, length: chars.length, whole: true, ...counted };
  if (counted !== null) add(chars.length, CONTRACTION_WEIGHT, counted);
  if (isHanja(run)) {
    add(chars.length, nounWeight(run, bundle) + (isAttested(run, bundle) ? BARE_WORD + WRITTEN_NOUN : 0), { keep: chars });
  }
  if (hasOwn(WHOLE_CONTRACTIONS, run)) addContraction(WHOLE_CONTRACTIONS[run]);
  if (isContractedThing(chars)) addContraction("것");
  const pointed = thingPointedAt(chars);
  if (pointed !== "") addContraction(pointed);
  for (const base of Object.keys(BASE_CONTRACTIONS)) {
    const tail = run.slice(base.length);
    if (tail !== "" && run.startsWith(base) && (PRONOUN_CONTRACTIONS.has(base)
      ? AFTER_PRONOUN_CONTRACTION.test(tail)
      : BASE_CONTRACTION_TAIL.test(tail) || particlesFollow(base, tail) || isShortCopula(tail, nativeWords))) {
      addContraction(BASE_CONTRACTIONS[base]);
    }
  }
  const determiner = determinerOf(run, nativeWords);
  if (determiner !== "") add(determiner.length, CONTRACTION_WEIGHT, { word: determiner, pos: null });
  // 이라고 is the copula, not the tooth 이 + 라고, and 인가요 not 認可 + 요.
  // What such a run ends in is hardly a particle: 일지도 is no 日誌, 이세요 no 二世.
  const shortest = !isCopula(run, nativeWords) ? 1
    : SECOND_PASS_PARTICLES.includes(run) || /[도다요]$/.test(run) ? chars.length : 2;
  for (let length = chars.length - 1; length >= shortest; length -= 1) {
    const word = chars.slice(0, length).join("");
    const particles = chars.slice(length).join("");
    // 아니라고 is 아니다's: the stem of a verb that is itself no noun.
    if (length > 1 && isNative(word) && conjugatingEntries(nativeWords, word + "다").length > 0 &&
        entriesWithPos(nativeWords, word, SECOND_PASS_SINGLE_POS).length === 0) continue;
    // 물리치고 is 물리치다's, and 여자치고 a woman.
    if (/^치고는?$/.test(particles) && conjugatingEntries(nativeWords, word + "치다").length > 0) continue;
    const listed = length > MIN_HANGUL_WORD_LEN && isHanja(word) && !isNative(word) && !hasEnglish(word, bundle);
    // 선거제도 is 選擧 + 制度, and not 選擧制 + 도. 수송함으로써 is 수송하다's.
    if (listed && (isCutCompound(word, particles, bundle) ||
      (word.endsWith("함") && particles === "으로써" && isHanja(word.slice(0, -1))))) continue;
    const copula = particlesFollow(word, particles) ? 0 : copulaCost(word, particles, nativeWords);
    if (copula === null) {
      // 안정한 is 安定 made a verb with 하다, and seldom 안 + 정한.
      if (length > 1 && isHanja(word) && isLightVerb(word, particles, nativeWords)) {
        add(length, nounWeight(word, bundle), { keep: chars.slice(0, length) });
      }
      // 회의 중인: 중 + the copula before a noun. 시인 and 주인 are words, and 레인 a name.
      if (length !== 1 || particles !== "인" || !(endsInCoda(word) || word === "때") ||
          (isHanja(run) && RUN_LEADS.get(run) !== word)) continue;
    }
    // 신고자 is 申告 + 者, and not only 신다 + 고자.
    const person = particles === "자" && length > 1 && word.endsWith("고") && isAttested(word, bundle);
    const cost = person ? 0 : copula === null ? UNCOMMON_PARTICLE : copula || particleCost(particles, word);
    if (hasOwn(BASE_CONTRACTIONS, word) && !PRONOUN_CONTRACTIONS.has(word)) continue;
    // 말기 alone is 말다's, and yet 말기에 is 末期 as often.
    const known = isAttested(word, bundle) ? UNKNOWN_NOUN_WEIGHT : 0;
    const weight = Math.max(known, nounWeight(word, bundle)) + WRITTEN_NOUN - cost;
    if (length > 1) {
      // 광고지만 is 廣告 + 지만 before 廣告紙 + 만.
      if (isHanja(word)) add(listed ? length - 1 : length, weight, { keep: chars.slice(0, length), attested: isAttested(word, bundle) });
      else if (isNative(word)) add(length, weight, { word, pos: null });
      // 그들이 is 그들 + 이, not 그 + 들이: a native headword has no rival in it,
      // with a particle that is likely.
      if (isNative(word) && cost <= UNCOMMON_PARTICLE) break;
      continue;
    }
    // One syllable: its native noun, with the list of hanja read that way
    // beside it (암이: "female", and 癌 in the list), or the list alone (전에).
    const entries = entriesWithPos(nativeWords, word, SECOND_PASS_SINGLE_POS);
    if (entries.length > 0) {
      const pronoun = entries.some((e) => e.pos === "pron");
      const listed = hasReading(word, bundle) && !pronoun;
      // 보고 is said of a person: 해보고 is 하다 + 보다, not the sun 해.
      const unfit = PERSON_PARTICLES.has(particles) ? UNCOMMON_PARTICLE : 0;
      add(1, weight - (pronoun ? WRITTEN_NOUN : unfit), { word, pos: SECOND_PASS_SINGLE_POS, reading: listed ? word : "" });
    } else if (ADVERB_PARTICLES.has(particles) && !hasReading(word, bundle) &&
        // 써도 is 쓰다's, not 써 "with".
        dictionaryLemmas(infinitiveLemmas(word), nativeWords).length === 0 &&
        entriesWithPos(nativeWords, word, ADVERB_POS).length > 0) {
      add(1, weight, { word, pos: ADVERB_POS });
    } else if (!FALLBACK_SKIPS.has(particles) && hasReading(word, bundle) && !isNative(run) &&
        (!isAttested(run, bundle) || (said || RUN_LEADS.get(run)) === word) &&
        anchoredLength(chars, isNative, MIN_HANGUL_WORD_LEN, nativeMaxLenOf(bundle.native)) === 0) {
      add(1, weight, { reading: word });
    }
  }
  // Contracted particles ADDENDUM (2026-11-03): the run ends in ㄴ or ㄹ that
  // is a fused 는 or 를 on a native noun or pronoun: 자넨 is 자네, 소릴 is
  // 소리, 그땐 is 그때.
  const bare = withoutFusedParticle(run);
  if (hasOwn(BASE_CONTRACTIONS, bare)) addContraction(BASE_CONTRACTIONS[bare]);
  else if (!hasOwn(WHOLE_CONTRACTIONS, run) && pointed === "") {
    // 마이클 (Michael) is no 마이크 + 를.
    // And 골문 is no 골무 + 는: a fused particle is speech, and a rare noun is not
    // said there. (나누긴 is 나누기 + 는, made of a common verb.)
    const isCommon = bare.endsWith("기") || nounWeight(bare, bundle) > UNKNOWN_NOUN_WEIGHT;
    const entries = !isCommon ? [] : entriesWithPos(nativeWords, bare, SECOND_PASS_SINGLE_POS).filter((e) => e.origin !== "loan");
    // Its last syllable is half the particle: 걸음만 is 걸음 + 만 before 걸음마 +
    // 는. A list of hanja is no rival (엄만 is 엄마 + 는).
    const rival = answers.some((answer) => answer.word !== undefined || answer.keep !== undefined);
    const length = [...bare].length - (rival ? 1 : 0);
    if (entries.length > 0) add(length, nounWeight(bare, bundle), { word: bare, pos: SECOND_PASS_SINGLE_POS });
    else if ([...bare].length > 1 && endsInCoda(run) && !isHanja(run) && /ᆫ$/.test(run.normalize("NFD")) &&
        // (이딴 "this sort of" is not 이따, which only points to 이따가.)
        entriesWithPos(nativeWords, bare, ADVERB_POS).some((e) => !e.alt)) {
      add(length, nounWeight(bare, bundle) - 2 * UNCOMMON_PARTICLE, { word: bare, pos: ADVERB_POS });
    }
  }
  if (answers.length === 0) return null;
  const rank = (answer) => answer.weight + (answer.whole ? 0 : LONGER_NOUN * (answer.length - 1));
  answers.sort((a, b) => rank(b) - rank(a));
  const [best, next] = answers;
  // A run that is itself a hanja word answers with it (수요 is 需要, not 수 +
  // 요). Where the word is a rare one, the noun and particle go before it
  // (일이: 일, then 一二), and a contraction stands alone: 거야 is 것.
  const itself = answers.find((answer) => answer.whole);
  if (itself !== undefined) {
    const common = isAttested(run, bundle);
    // 개의 is met as 개 + 의, and as 介意 only in print.
    const named = (lead) => answers.find((answer) => !answer.whole && lead !== undefined &&
      (answer.word || answer.reading || (answer.keep || []).join("")) === lead);
    // 수도 있다 is 수 alone.
    if (said === run) return { ...itself, said: true };
    const bySaid = said === "" ? undefined : named(said);
    if (bySaid !== undefined) return { ...bySaid, said: true };
    const lead = RUN_LEADS.get(run);
    const told = named(lead);
    // 지구의 is 地球 + 의, and then 地球儀.
    if (told !== undefined && told.keep !== undefined) return { ...told, longer: run, whole: true };
    if (told !== undefined) return { ...told, reading: told.word === undefined ? told.reading : "", keep: chars, whole: true };
    if (best === itself || (common && !best.contraction) || lead === run) return itself;
    // The popup draws a list above every word, so it stands in for a noun only.
    const reading = best.word === undefined ? best.reading : "";
    if (common || !best.contraction) return { ...best, reading, keep: chars, whole: true };
  }
  // A list of hanja that leads keeps the longer word under it (양보다: 量, 讓步).
  if (best.reading !== "" && best.word === undefined && next !== undefined && next.keep !== undefined &&
      rank(best) - rank(next) < IN_DOUBT) {
    return { ...best, keep: next.keep };
  }
  return best;
}

/* ---------------------------------------------------------------------------
 * Unknown loanwords ADDENDUM (2026-10-25): names and loanwords the
 * dictionary lacks. 프랭크 (Frank) showed 랭크 (rank), 브라이언 (Brian)
 * 俚言, 엘리자베스 (Elizabeth) 利子: the longest-match passes find a word
 * inside a transliteration. These syllables are no hanja's reading and
 * lean hard to loanwords in native.json (at least 10 loanwords, at least
 * three times as many loanwords as native or hybrid words), so a run
 * holding one is a transliteration unless the words found explain it.
 * ------------------------------------------------------------------------- */
const LOANWORD_SYLLABLES = new Set([..."스트크프카테티플페케브커션클퍼즈블콘링늄폰륨쿠텔츠펜쇼콜슈롤즘웨센램핑랜셔텐벨멘켓킹킬팅딘몬팬턴큐벤릴셀닝딩컨"]);

/**
 * Two native suffixes spell with these syllables: the 스 of -스럽다
 * (사랑스런, 유감스럽게도) and the 컨 of -컨대 (맹세컨대). There the
 * syllable is no loanword's.
 */
function isLoanwordSyllable(chars, i) {
  const c = chars[i];
  if (!LOANWORD_SYLLABLES.has(c)) return false;
  const next = i + 1 < chars.length ? chars[i + 1] : "";
  if (c === "스" && "럽러런레".includes(next) && next !== "") return false;
  if (c === "컨" && "대데".includes(next) && next !== "") return false;
  return true;
}

/**
 * The [start, length, verb] intervals of a hangul run the dictionary covers
 * with no claim, in order. On a flagged request native words count too, and
 * the verb form the run ends in, which `verb` marks.
 */
function runIntervals(chars, bundle, native) {
  return splitHangulRun(chars, bundle, native === true).map(({ start, length, verb }) => [start, length, verb === true]);
}

/**
 * True when a run no claim covers is an unknown loanword: it holds a
 * loanword syllable, and the words found either leave one unexplained
 * (프랭크: 랭크 leaves 프) or miss the run's first syllable (빈센트: 센트
 * leaves 빈). Such a run answers nothing. 버스정류장 (버스 + 停留場) and
 * 드라마같은 (드라마 first) keep their words.
 */
function unknownLoanword(chars, bundle) {
  if (!chars.some((c, i) => isLoanwordSyllable(chars, i))) return false;
  const covered = new Array(chars.length).fill(false);
  for (const [start, length, verb] of runIntervals(chars, bundle, true)) {
    // 케이트는 is a name, though 트는 is a verb form; 부탁드릴게요 is none.
    if (verb && length < 3) continue;
    for (let i = start; i < start + length; i += 1) covered[i] = true;
  }
  if (!covered[0]) return true;
  return chars.some((c, i) => isLoanwordSyllable(chars, i) && !covered[i]);
}

/**
 * True when the words found in a run no claim covers say nothing about it.
 * The run begins with something else and either goes on with something else
 * after them, so that the word was cut out of its middle (瀉下 in the name
 * 마사하루), or holds only rare hanja words (할일이: 一二). One syllable that
 * makes a word of another (비현실적인, 저사람이) is no something else.
 */
function strayWords(chars, bundle) {
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const intervals = runIntervals(chars, bundle, true);
  if (intervals.length === 0 || intervals[0][0] === 0) return false;
  const words = intervals.map(([start, length]) => chars.slice(start, start + length).join(""));
  // 헤일리 is a name: no word and no hanja is read 헤, as 몸 is before 操心. (뭔소리 has a native word in it.)
  const isNative = (word) => usableNativeEntries(nativeWords, word).some((e) => e.origin !== "loan");
  if (intervals[0][0] === 1 && !isSyllableOfWords(chars[0], bundle) && !words.some(isNative)) return true;
  if (intervals[0][0] === 1 && (NOUN_PREFIXES.has(chars[0]) || DETERMINERS.has(chars[0])) && isAttested(words[0], bundle)) return false;
  if (words.every((word) => usableNativeEntries(nativeWords, word).length === 0 && !isAttested(word, bundle, true))) {
    return true;
  }
  const [start, length] = intervals[intervals.length - 1];
  const tail = chars.slice(start + length).join("");
  return tail !== "" && !endsWord(words[words.length - 1], tail, nativeWords);
}

/** True for a syllable that a hanja is read as, that is a word, or that stands before words: 헛 군 뒷. */
const BEFORE_WORDS = new Set("헛군맨뒷윗햇풋짓첫외홀");
const isSyllableOfWords = (syllable, bundle) => BEFORE_WORDS.has(syllable) || hasReading(syllable, bundle) ||
  usableNativeEntries((bundle.native && bundle.native.words) || {}, syllable).length > 0;

/** People, plurals and numbers: 부국장님, 그사람들은, 지금쯤이면. */
const NOUN_SUFFIX = /^[님들쯤씩]/;

/** True when `tail` is what can follow the noun `word`: particles, 하다, the copula, 님 or 들. */
function endsWord(word, tail, nativeWords) {
  if (tail === "" || particlesFollow(word, tail) || isShortCopula(tail, nativeWords)) return true;
  if (NOUN_SUFFIX.test(tail)) return endsWord(tail[0], tail.slice(1), nativeWords);
  return AFTER_NOUN_FIRST.has(tail[0]) && conjugatedReadings(tail, { minSyllables: 1 }).some(({ lemma }) =>
    lemma === COPULA || LIGHT_VERBS.includes(lemma)) || LIGHT_VERBS.includes(tail);
}

/**
 * The best (lowest) lemma frequency bucket among a lemma's conjugating
 * entries; absent compares as worst, the convention every f comparison here
 * follows.
 */
function lemmaFrequency(nativeWords, lemma) {
  let best = Infinity;
  for (const entry of conjugatingEntries(nativeWords, lemma)) {
    if (Number.isInteger(entry.f) && entry.f < best) best = entry.f;
  }
  return best;
}

/** True for a non-empty string of hangul only: what a `form` may carry. */
function isHangulString(text) {
  return typeof text === "string" && text !== "" && [...text].every(isHangul);
}

/**
 * Hybrid parts ADDENDUM (row glosses): the words.json sense set a hanja part
 * shows on its row. The entry whose `hangul` is the part's own (加工 read
 * 가공, not some homograph reading) wins; failing that, the first entry with
 * glosses; a hanja the table lacks, or one with no glossed entry, yields
 * null and the row stays bare.
 */
function hanjaPartGlosses(wordTable, part) {
  if (!hasOwn(wordTable, part.hanja)) return null;
  const raw = wordTable[part.hanja];
  const entries = (Array.isArray(raw) ? raw : [raw]).filter(
    (e) => e && typeof e === "object" && Array.isArray(e.glosses)
  );
  const chosen = entries.find((e) => e.hangul === part.hangul) || entries[0];
  return chosen === undefined ? null : chosen.glosses.slice();
}

/**
 * Hybrid parts ADDENDUM: the entry's `parts`, validated, for the wire. Each
 * part keeps its `hangul` and, for a hanja segment, its `hanja`; a hangul-only
 * part additionally carries `native: true` when the native table holds that
 * hangul as a headword, which is what tells the renderer the part's chip
 * opens a native card rather than sitting inert. Anything malformed means no
 * parts at all: the card degrades to the marker alone.
 *
 * Row glosses (2026-09-05): a part the tables know also carries `glosses`,
 * so its row renders in the component-word idiom (加工 가공 processing; 되다
 * to become). A hanja part's come from words.json (hanjaPartGlosses); a
 * native part's from the first usable native.json entry of its hangul,
 * together with that entry's `pos`, the half of the "hangul|pos" key the
 * worker needs to hang the Korean definition on the row. A part with
 * nothing to say (no words.json entry, no native entry) gets neither field.
 */
function nativePartsOf(entry, nativeWords, wordTable) {
  if (!Array.isArray(entry.parts) || entry.parts.length === 0) return null;
  const parts = [];
  for (const part of entry.parts) {
    if (!part || typeof part !== "object") return null;
    if (typeof part.hangul !== "string" || part.hangul === "") return null;
    const hasHanja = part.hanja !== undefined;
    if (hasHanja && (typeof part.hanja !== "string" || part.hanja === "")) return null;
    const out = hasHanja ? { hanja: part.hanja, hangul: part.hangul } : { hangul: part.hangul };
    if (hasHanja) {
      const glosses = hanjaPartGlosses(wordTable, part);
      if (glosses !== null) out.glosses = glosses;
    } else {
      const [native] = usableNativeEntries(nativeWords, part.hangul);
      if (native !== undefined) {
        out.native = true;
        out.glosses = Array.isArray(native.glosses) ? native.glosses.slice() : [];
        out.pos = native.pos;
      }
    }
    parts.push(out);
  }
  return parts;
}

/**
 * What two native rows share when they are the same row: word, pos and the
 * hanja of a hybrid. 심심하다 is a native adjective and also 甚深하다.
 */
function nativeRowKey(word, row) {
  const parts = Array.isArray(row.parts) ? row.parts : [];
  return `${word}|${row.pos}|${parts.map((part) => part?.hanja ?? "").join("")}`;
}

/**
 * The ko-natives.json key of each of a word's rows, in order: hangul|pos for
 * the first row of a part of speech and hangul|pos|hanja for another word of
 * the same spelling (지원하다|verb is 支援하다, 지원하다|verb|志願 the other).
 */
export function nativeKoKeys(word, rows) {
  const seen = new Set();
  return rows.map((row) => {
    const key = `${word}|${row.pos}`;
    if (seen.has(key)) return nativeRowKey(word, row);
    seen.add(key);
    return key;
  });
}

/**
 * One native.json entry shaped as a native match: kind, word, pos, glosses
 * (a copy), and `origin` when the entry declares one of the three classes.
 * The two fields a match may carry beyond these, `parts` and `form`, are
 * the caller's to add: buildNativeMatches adds both, a hybrid part's
 * sub-response (buildNativeEntryMatches) neither.
 */
function nativeEntryMatch(word, entry) {
  const match = {
    kind: "native",
    word,
    pos: entry.pos,
    glosses: Array.isArray(entry.glosses) ? entry.glosses.slice() : [],
  };
  const origin = nativeOriginOf(entry);
  if (origin !== null) match.origin = origin;
  // Other spellings ADDENDUM: the full word this one stands for (갖다: 가지다).
  if (isHangulString(entry.alt)) match.alt = entry.alt;
  return match;
}

/**
 * Hybrid card depth ADDENDUM: the entries of one native headword shaped as
 * native matches, every POS in table order, for the `lookup.nativeMatches`
 * a hybrid's native part carries (되다 in 가공되다). `parts` is deliberately
 * omitted, so a native part that is itself a hybrid never nests its own
 * parts, and `form` never applies (the part is a headword, not a surface).
 * Empty for a headword the table lacks.
 *
 * @param {string} word the part's hangul
 * @param {{native?:object}} data parsed data bundle
 * @returns {Array<{kind:"native", word:string, pos:string, glosses:string[], origin?:string}>}
 */
export function buildNativeEntryMatches(word, data) {
  if (typeof word !== "string" || word === "") return [];
  const nativeWords = (data && data.native && data.native.words) || {};
  return usableNativeEntries(nativeWords, word).map((entry) => nativeEntryMatch(word, entry));
}

/**
 * Build the `nativeMatches` array for a flagged lookup. One match per
 * (word, pos, hanja), spans in text order, native.json entry order within a
 * word. Empty when the native table has nothing to say.
 *
 * Place names ADDENDUM: pos "name" is a POS like any other here; a place
 * entry matches, dedupes, and orders exactly as a noun does. Origin markers
 * ADDENDUM: `origin` rides on the match only when the entry declares one of
 * the three classes (NATIVE_ORIGINS); an unknown origin adds no field.
 *
 * @param {string} text raw query or selection
 * @param {{native?:object, words?:object, variants?:object}} data parsed data bundle
 * Deconjugation ADDENDUM: a match reached through a conjugated form carries
 * `form`, the claimed surface; a direct match never does.
 *
 * @returns {Array<{kind:"native", word:string, pos:string, glosses:string[], origin?:string, form?:string}>}
 */
export function buildNativeMatches(text, data, after) {
  const bundle = data || {};
  const nativeWords = (bundle.native && bundle.native.words) || {};
  const charTable = (bundle.hanja && bundle.hanja.chars) || {};
  const wordTable = (bundle.words && bundle.words.words) || {};
  const byHangul = (bundle.words && bundle.words.byHangul) || {};
  const variantMap = (bundle.variants && bundle.variants.map) || {};
  const also = (bundle.variants && bundle.variants.also) || {};
  const maxWordLen = maxWordLenOf(bundle.words);

  const out = [];
  /** @type {Map<string, object>} "word|pos" -> the emitted match */
  const seen = new Map();

  // Order of the text ADDENDUM (2026-12-31): a match the text puts ahead of a
  // hanja word names that word's surface in `before`, so its card can go above
  // the word's (서울여행: 서울, then 旅行). `waiting` holds the matches that no
  // hanja word has followed yet; `own` are the native words a hanja word sounds
  // like, which its own card shows. A character outside any word counts too,
  // until a word comes along.
  let waiting = [];
  const met = new Set();
  const meetWord = (surface, own) => {
    if (met.has(surface)) return;
    met.add(surface);
    for (const match of waiting) {
      if (!own.includes(match.word) && match.form !== surface) match.before = surface;
    }
    waiting = [];
  };
  const meetChar = (surface) => {
    for (const match of waiting) {
      if (match.before === undefined) match.before = surface;
    }
  };

  // Only the claim itself names a name (Names ADDENDUM); every other caller
  // tests isWord first, which never sees one.
  const entriesOf = (word) => allNativeEntries(nativeWords, word);

  // Deconjugation ADDENDUM: `form` is the claimed surface a lemma was reached
  // through (먹었어 on the 먹다 match), absent on a direct match. Dedupe by
  // nativeRowKey is unchanged, and a lemma reached directly keeps the direct
  // match without `form` whichever order the two arrive in. Helper verbs
  // ADDENDUM: `helper` is the helper's lemma on every match of a helper
  // split (보여주고 is 보이다 + 주다), and it goes wherever `form` goes.
  const joinEntries = (word, entries, form, helper) => {
    for (const entry of entries) {
      const key = nativeRowKey(word, entry);
      const existing = seen.get(key);
      if (existing !== undefined) {
        if (form === null && existing.form !== undefined) {
          delete existing.form;
          delete existing.helper;
        }
        continue;
      }
      const match = nativeEntryMatch(word, entry);
      // Hybrid parts ADDENDUM: the field rides only when the entry's parts
      // validate; absent parts (or junk) add no field.
      const parts = nativePartsOf(entry, nativeWords, wordTable);
      if (parts !== null) match.parts = parts;
      // The form is minted from the run's own syllables, so the check is
      // the wire rule stated once: a non-empty hangul string, or no field.
      if (form !== null && isHangulString(form)) {
        match.form = form;
        if (typeof helper === "string" && isHangulString(helper)) match.helper = helper;
      }
      seen.set(key, match);
      out.push(match);
      waiting.push(match);
    }
  };

  const joinNative = (word) => joinEntries(word, entriesOf(word), null);

  // The lemmas a conjugated form resolved to, verb and adj entries only, the
  // likeliest first as verbReading ranked them. A helper split's helper
  // follows them, its verb entries only.
  const joinForm = (form, lemmas, helper) => {
    for (const lemma of lemmas) {
      joinEntries(lemma, conjugatingEntries(nativeWords, lemma), form, helper);
    }
    if (typeof helper === "string") {
      const pos = Object.values(BEFORE_VERBS).includes(helper) ? BEFORE_VERB_POS : helperPos(helper);
      joinEntries(helper, entriesWithPos(nativeWords, helper, pos), form, helper);
    }
  };

  // Lone syllables ADDENDUM: a selection of one syllable that no hanja is
  // read as (좀, 밤, 넌, 돼) answers natively. Reading-and-word ADDENDUM: one
  // that is a hanja reading answers with its native words too (말; 난 is
  // 나), beside its reading list, and with a verb form only when the verb is
  // among the commonest (해 and 할 are 하다's; 산 is 山, not 살다's).
  const allRuns = extractRuns(text);
  if (allRuns.length === 1 && allRuns[0].script === "hangul" && allRuns[0].chars.length === 1) {
    const syllable = allRuns[0].chars[0];
    const lone = loneSyllableAnswer(syllable, bundle);
    if (lone.verbFirst) joinForm(syllable, lone.lemmas);
    for (const { word, pos } of lone.words) {
      joinEntries(word, pos === null ? entriesOf(word) : entriesWithPos(nativeWords, word, pos), null);
    }
    if (!lone.verbFirst) joinForm(syllable, lone.lemmas);
    return out;
  }

  const following = wordsAfter(text, after);
  for (const [i, run] of allRuns.entries()) {
    if (run.script === "han") {
      // Han runs: the Sino resolver owns the span; native joins on each
      // matched word's hangul reading(s).
      for (const segment of segmentRun(run.chars, wordTable, variantMap, maxWordLen, also)) {
        if (segment.kind !== "word") {
          for (const item of segment.items) {
            if (hasOwn(charTable, item.canonical)) meetChar(item.surface);
          }
          continue;
        }
        const raw = wordTable[segment.canonical];
        const readings = (Array.isArray(raw) ? raw : [raw])
          .map((entry) => entry && entry.hangul)
          .filter((hangul) => typeof hangul === "string" && hangul !== "");
        readings.forEach(joinNative);
        meetWord(segment.surface, readings);
      }
    } else {
      // The same reading of the run buildMatches acted on.
      const { words, form, wordsFirst, rest, longer } = readRun(run.chars, bundle, following[i]);
      if (form !== null && !wordsFirst) joinForm(form.surface, form.lemmas, form.helper);
      for (const { word, pos } of words) {
        joinEntries(word, pos === null ? entriesOf(word) : entriesWithPos(nativeWords, word, pos), null);
      }
      for (const { surface, hanja, verb } of withLonger(splitHangulRun(rest, bundle, true), longer)) {
        if (verb) {
          const { form: tail } = readRun([...surface], bundle);
          if (tail !== null) joinForm(tail.surface, tail.lemmas, tail.helper);
          else joinNative(surface);
          continue;
        }
        joinNative(surface);
        if (hanja) meetWord(surface, [surface]);
      }
      if (form !== null && wordsFirst) joinForm(form.surface, form.lemmas, form.helper);
    }
  }

  return out;
}

/* ---------------------------------------------------------------------------
 * Romanized search ADDENDUM — the two interpreters.
 *
 * A Latin query has two plausible readings: hangul typed with the
 * keyboard in the wrong mode (`toddlf` → 생일) and romanized Korean
 * (`gukmin` → 국민). Both are tried, both may survive, and the merge orders
 * them by frequency. This supersedes the QWERTY addendum's `converted` field:
 * the response now carries `interpretations`.
 *
 * THE INPUT-CHANNEL RULE: none of this runs unless the caller asks for it.
 * Interpretation belongs to free-typed input (the search shell, the omnibox,
 * `?q=` deep links, the pending query); every internal navigation looks up
 * literally, and a literal lookup of Latin text finds nothing, as it always
 * did. Interpretation must never depend on string shape alone.
 * ------------------------------------------------------------------------- */

/**
 * The interpreted-query gate (REVISED: the original letters-only gate made
 * separator stripping unreachable). After trimming, a query is interpretable
 * when it starts with a Latin letter and holds nothing but letters, hyphens,
 * apostrophes and internal spaces — the punctuation romanizations use to mark
 * syllable boundaries (`guk-min`, `han'gul`, `guk min`). The leading-letter
 * requirement is what keeps a query of separators alone (`- -`) out.
 */
export const INTERPRETABLE_QUERY = /^[A-Za-z][A-Za-z' -]*$/;

/** True when a trimmed query should be handed to the two interpreters. */
export function isInterpretableQuery(text) {
  return typeof text === "string" && INTERPRETABLE_QUERY.test(text);
}

/** Identity of a match for dedupe purposes, per kind. */
function matchKey(match) {
  if (match.kind === "word") return `w|${match.canonical}|${match.hangul}|${match.surface}`;
  if (match.kind === "reading") return `r|${match.eum}`;
  return `c|${match.canonical}`;
}

/**
 * Interpretation 1: the Dubeolsik reading of the typed letters. It receives
 * the RAW text, separators included: they are not Dubeolsik keys, so they
 * simply break composition, and the dictionary filter absorbs the result.
 *
 * Native words ADDENDUM: a flagged call consults both tables, and native hits
 * alone keep the interpretation alive: `haneul` must reach 하늘 even though
 * the Sino tables have nothing there. `nativeMatches` rides on the
 * interpretation only when non-empty, so the unflagged shape is untouched.
 */
function dubeolsikInterpretation(raw, data, native) {
  const to = qwertyToHangul(raw);
  if (to === "" || to === raw) return null;
  const matches = buildMatches(to, data, native);
  const nativeMatches = native ? buildNativeMatches(to, data) : [];
  if (matches.length === 0 && nativeMatches.length === 0) return null;
  const interp = { kind: "dubeolsik", from: raw, to, matches };
  if (nativeMatches.length > 0) interp.nativeMatches = nativeMatches;
  return interp;
}

/**
 * Resolve-side budget (SPEC v2 bounds, follow-up): how many deromanize
 * candidates the interpreter RESOLVES against the dictionary, taken in the
 * generator's own cheapest-first order. The generator's caps bound what a
 * degenerate query can produce (thousands of candidates for 20 vowels);
 * this one bounds what a lookup pays for them. Truncation sheds only the
 * contrived tail: every pinned real-data anchor resolves within the first
 * few dozen candidates.
 */
export const RESOLVE_CAP = 256;

/** Coverage classes for the candidate collapse (SPEC v2 policy). */
const CLASS_WHOLE = 0;    // the whole candidate is one dictionary unit
const CLASS_COVERED = 1;  // covered end to end by word/native entries
const CLASS_PARTIAL = 2;  // dictionary explains only part of the candidate

/**
 * How much of one hangul candidate the dictionary explains, mirroring the
 * lookup itself: what readRun claims, then the words of the split.
 *
 * `covered` is the total explained syllable count. `anchored` is the length
 * of the contiguous explained run from the FIRST syllable: 발견했어 anchors
 * 2 through 발견, while the splinter 밝연해써 anchors 0 because its 연해
 * only starts at syllable two.
 */
function coverageOf(hangul, data, native) {
  const bundle = data || {};
  const chars = [...hangul];
  // Flagged, the claim readRun makes explains the candidate as the lookup
  // answers it: covered and anchored, so 무시했어 measures as 무시하다's whole
  // answer. A loanword that answers nothing covers nothing, and neither does
  // a reading list (전에), so a romanized 한을 never rivals 하늘.
  const read = native ? readRun(chars, bundle) : null;
  if (read !== null && (read.blank || (read.reading !== "" && read.words.length === 0 && read.form === null))) {
    return { covered: 0, anchored: 0 };
  }
  const claimed = read === null ? 0 : read.claimed;

  let covered = claimed;
  let anchored = claimed;
  let contiguous = true;
  for (const [start, length] of runIntervals(chars.slice(claimed), bundle, native)) {
    covered += length;
    if (contiguous && claimed + start === anchored) anchored += length;
    else contiguous = false;
  }
  return { covered, anchored };
}

/**
 * Interpretation 2: the romanization reading (SPEC "Romanized search v2").
 * deromanize() generates ranked hangul candidate strings, tier 0 (the typed
 * form is one of the candidate's own exact romanizations) before tier 1 (the
 * habit-loosened rest), and EVERY candidate runs the NORMAL lookup, exactly
 * as if the user had typed that hangul: a word candidate takes the word path,
 * a single syllable takes the reading path, and the dictionary is the only
 * gate (the parity rule).
 *
 * Surviving candidates collapse under the SPEC v2 coverage policy: each is
 * classed by how much of it the dictionary explains, and ONLY the best class
 * present contributes matches (whole-entry beats fully-covered beats
 * partial). Within the partial class only the candidates with the maximal
 * covered-syllable count merge, so a fragment can never add matches a better
 * candidate lacks (mushihada must not surface 아다 beside 하다). Inside the
 * winning pool, candidates order by tier, then by best frequency among
 * whole-word readings (gungmin leads with 국민, not the rare surface reading
 * 궁민), then word-bearing before native-only, then (partial class only) by
 * anchored coverage and, among equally anchored parses, by the best
 * frequency among what each parse found; the sort is stable, so remaining
 * ties keep deromanize's order (fewest deviations first). `to` is
 * the pool's best candidate, EXCEPT for a partial-class win, where `to` is
 * the typed text itself: srcText derives from `to`, and no single hangul
 * spelling is canonical for a partial parse (the multi-match-root rule
 * generalized), so mushihaesseo roots as typed while class A/B root as the
 * hangul.
 */
function rrInterpretation(raw, data, native) {
  const wordTable = (data && data.words && data.words.words) || {};
  const byHangul = (data && data.words && data.words.byHangul) || {};

  // Pass 1: resolve candidates, in deromanize's cheapest-first order, up to
  // RESOLVE_CAP of them; only survivors matter. The cap bounds RESOLUTION,
  // not generation: degenerate vowel soup generates thousands of candidates,
  // and running the dictionary over all of them is the whole cost of a
  // garbage keystroke. Real queries resolve their words well inside the cap
  // (every pinned anchor sits in the first few dozen candidates), so the cap
  // only ever truncates the contrived tail.
  const candidates = deromanize(raw);
  const limit = Math.min(candidates.length, RESOLVE_CAP);
  const survivors = [];
  for (let i = 0; i < limit; i += 1) {
    const { hangul, tier } = candidates[i];
    const matches = buildMatches(hangul, data, native);
    // Native words ADDENDUM: flagged calls consult the native table for every
    // candidate too, and a native-only candidate still counts as explained.
    const nativeMatches = native ? buildNativeMatches(hangul, data) : [];
    if (matches.length === 0 && nativeMatches.length === 0) continue;
    survivors.push({ hangul, tier, matches, nativeMatches });
  }
  if (survivors.length === 0) return null;

  // Pass 2: classify by coverage. Whole is read off the resolved matches
  // (a word match spanning the entire candidate, a reading list, which only
  // ever fires for a whole single syllable, or a native entry for the whole
  // string, reached directly or as the form the whole string is: 무시했어
  // is whole through 무시하다's `form`); the rest measure their covered
  // syllables.
  for (const s of survivors) {
    const len = [...s.hangul].length;
    const whole =
      // A reading list is whole only for the syllable it browses: the second
      // pass's list for 전에 explains 전, not the candidate (한을 is not 한).
      s.matches.some(
        (m) => (m.kind === "word" || m.kind === "reading") && m.surface === s.hangul
      ) || s.nativeMatches.some((m) => m.word === s.hangul || m.form === s.hangul);
    if (whole) {
      s.cls = CLASS_WHOLE;
      s.covered = len;
      s.anchored = len;
    } else {
      const { covered, anchored } = coverageOf(s.hangul, data, native);
      s.covered = covered;
      s.anchored = anchored;
      s.cls = covered === len ? CLASS_COVERED : CLASS_PARTIAL;
    }
  }
  const bestClass = Math.min(...survivors.map((s) => s.cls));
  let pool = survivors.filter((s) => s.cls === bestClass);
  if (bestClass === CLASS_PARTIAL) {
    const maxCovered = Math.max(...pool.map((s) => s.covered));
    pool = pool.filter((s) => s.covered === maxCovered);
  }

  // Pass 3: rank the pool. The frequency comparison applies between
  // WHOLE-WORD readings of the query only (the v1 index ranked exactly
  // those); a partial candidate's best f describes a fragment, not the
  // query, so it keeps generation order.
  for (const s of pool) {
    s.f = hasOwn(byHangul, s.hangul) ? bestFrequency(s, wordTable) : Infinity;
    // Last tie key: a candidate with word matches outranks one the flagged
    // native pass alone kept alive.
    s.wordless = s.matches.some((m) => m.kind === "word") ? 0 : 1;
    // Partial-pool ordering key: the best f among what the parse actually
    // found, the same comparator the interpretation preference rules use.
    s.cf = bestFrequency(s, wordTable);
  }
  // Two Infinity ranks compare equal (Infinity minus Infinity is NaN, which
  // would poison the comparator). In a partial-class pool, every maximal
  // parse of an ambiguous romanization renders (inclusivity is
  // user-directed: the romanized typist, unlike the hangul typist, chose no
  // segmentation), and a parse is judged before the words it found:
  // ANCHORED coverage orders first, because a parse that cannot explain the
  // query's first syllable is a worse reading of the input (balgyeonhaesseo
  // leads with 발견했어's 發見, anchored 2, and the ㄺ-cluster splinter
  // 밝연해써 trails with its 沿海, anchored 0); among equally anchored
  // parses the common word is the likelier intent, so the best f among what
  // each parse found breaks the tie (gungminieoteo leads with 國民 over the
  // rare 窮民, both anchored 2). Unranked and native-only contributions
  // compare as worst, per the unranked convention; remaining ties keep the
  // deterministic generation order.
  pool.sort(
    (a, b) =>
      (a.tier - b.tier) ||
      (a.f === b.f ? 0 : a.f - b.f) ||
      (a.wordless - b.wordless) ||
      (bestClass === CLASS_PARTIAL ? b.anchored - a.anchored : 0) ||
      (bestClass === CLASS_PARTIAL && a.cf !== b.cf ? a.cf - b.cf : 0)
  );

  // Pass 4: merge the pool, deduped, in rank order.
  const matches = [];
  const nativeMatches = [];
  const seen = new Set();
  const seenNative = new Set();
  for (const survivor of pool) {
    for (const match of survivor.matches) {
      const key = matchKey(match);
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push(match);
    }
    for (const match of survivor.nativeMatches) {
      const key = nativeRowKey(match.word, match);
      if (seenNative.has(key)) continue;
      seenNative.add(key);
      nativeMatches.push(match);
    }
  }
  // `to` names the mapping the UI shows and roots the view: the pool's best
  // candidate, or the typed text itself for a partial-class win.
  const to = bestClass === CLASS_PARTIAL ? raw : pool[0].hangul;
  const interp = { kind: "rr", from: raw, to, matches };
  if (nativeMatches.length > 0) interp.nativeMatches = nativeMatches;
  return interp;
}

/** True when an interpretation found real words (not just a reading list). */
function hasWordMatches(interp) {
  return interp.matches.some((m) => m.kind === "word");
}

/**
 * The best (lowest) frequency bucket among an interpretation's word matches.
 * `f` lives on the words.json entry, not on the match, so it is read back
 * here; unranked entries sort last.
 */
function bestFrequency(interp, wordTable) {
  let best = Infinity;
  for (const match of interp.matches) {
    if (match.kind !== "word" || !hasOwn(wordTable, match.canonical)) continue;
    const entries = wordTable[match.canonical];
    for (const entry of Array.isArray(entries) ? entries : [entries]) {
      if (entry && Number.isInteger(entry.f) && entry.f < best) best = entry.f;
    }
  }
  return best;
}

/**
 * The prominence of a reading-only interpretation: the best compound count
 * among its candidates. Read as the parallel of the `f` rule above — the best
 * value the side has to offer — because the reading list's own order is
 * ranked by a saturating proxy (the truncated `compounds` array) and so says
 * little about which reading a typist meant.
 */
function bestCompoundCount(interp, charTable) {
  let best = -1;
  for (const match of interp.matches) {
    if (match.kind !== "reading" || !Array.isArray(match.candidates)) continue;
    for (const candidate of match.candidates) {
      const entry = hasOwn(charTable, candidate.char) ? charTable[candidate.char] : null;
      const count = entry && Array.isArray(entry.cw) ? entry.cw.length : 0;
      if (count > best) best = count;
    }
  }
  return best;
}

/**
 * Two surviving interpretations, ordered preferred-first. A word
 * interpretation beats a syllable-only one; word vs word compares the best
 * `f`; reading vs reading compares the best compound count; a remaining tie
 * goes to Dubeolsik, which is the older, more deliberate gesture.
 */
function orderPair(dubeolsik, rr, data) {
  const wordTable = (data && data.words && data.words.words) || {};
  const charTable = (data && data.hanja && data.hanja.chars) || {};
  const dw = hasWordMatches(dubeolsik);
  const rw = hasWordMatches(rr);
  if (dw !== rw) return dw ? [dubeolsik, rr] : [rr, dubeolsik];
  if (dw) {
    const df = bestFrequency(dubeolsik, wordTable);
    const rf = bestFrequency(rr, wordTable);
    if (df !== rf) return df < rf ? [dubeolsik, rr] : [rr, dubeolsik];
  } else {
    const dc = bestCompoundCount(dubeolsik, charTable);
    const rc = bestCompoundCount(rr, charTable);
    if (dc !== rc) return dc > rc ? [dubeolsik, rr] : [rr, dubeolsik];
  }
  return [dubeolsik, rr];
}

/**
 * Run both interpreters over a query, dropping the ones that found nothing.
 *
 * @param {string} text raw query (trimming/NFC handled here)
 * @param {object} data parsed data bundle
 * @param {{native?:boolean}} [options] `native: true` (native words ADDENDUM)
 *        makes each interpretation consult the native table too
 * @returns {Array<{kind:string, from:string, to:string, matches:object[]}>}
 *          zero, one or two interpretations, preferred first
 */
export function buildInterpretations(text, data, options) {
  const native =
    options !== null && typeof options === "object" && options.native === true;
  const raw = normalize(text).trim();
  if (!isInterpretableQuery(raw)) return [];
  const dubeolsik = dubeolsikInterpretation(raw, data, native);
  const rr = rrInterpretation(raw, data, native);
  if (dubeolsik === null) return rr === null ? [] : [rr];
  if (rr === null) return [dubeolsik];
  return orderPair(dubeolsik, rr, data);
}

/**
 * Flatten interpretations into the response's `matches` plus the
 * `interpretations` descriptor, where `start` is the index in `matches` at
 * which each group begins.
 */
function flattenInterpretations(interps) {
  const matches = [];
  const descriptors = [];
  for (const interp of interps) {
    descriptors.push({
      kind: interp.kind,
      from: interp.from,
      to: interp.to,
      start: matches.length,
    });
    matches.push(...interp.matches);
  }
  return { matches, interpretations: descriptors };
}

/**
 * Native words ADDENDUM: the response-level `nativeMatches` for an interpreted
 * lookup: the interpretations' native hits in preferred order, deduped by
 * (word, pos, hanja). The per-interpretation grouping is not preserved: the shape is
 * one flat array, parallel to `matches`.
 */
function collectNativeMatches(interps) {
  const out = [];
  const seen = new Set();
  for (const interp of interps) {
    if (!Array.isArray(interp.nativeMatches)) continue;
    for (const match of interp.nativeMatches) {
      const key = nativeRowKey(match.word, match);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(match);
    }
  }
  return out;
}

/**
 * Full lookup, returning the SPEC "Message protocol" response envelope.
 * Never throws.
 *
 * @param {string} text raw query or selection
 * @param {object} data parsed data bundle
 * @param {{interpret?:boolean, native?:boolean}} [options] `interpret: true`
 *        opts the call into the two interpreters above. Absent (every internal
 *        navigation) means a literal lookup, so Latin text matches nothing.
 *        `native: true` (native words ADDENDUM) adds `nativeMatches` to the
 *        response when the native table has hits; an unflagged call never
 *        reads `data.native` and its response shape is byte-identical to
 *        before the addendum.
 */
export function lookup(text, data, options) {
  try {
    const opts = options !== null && typeof options === "object" ? options : {};
    const interpret = opts.interpret === true;
    const native = opts.native === true;
    if (interpret) {
      const interps = buildInterpretations(text, data, { native });
      if (interps.length > 0) {
        const result = { ok: true, ...flattenInterpretations(interps) };
        if (native) {
          const nativeMatches = collectNativeMatches(interps);
          if (nativeMatches.length > 0) result.nativeMatches = markHanjaFirst(text, result.matches, nativeMatches);
        }
        return result;
      }
    }
    const result = { ok: true, matches: buildMatches(text, data, native, opts.next) };
    if (native) {
      const nativeMatches = buildNativeMatches(text, data, opts.next);
      if (nativeMatches.length > 0) result.nativeMatches = markHanjaFirst(text, result.matches, nativeMatches);
    }
    return result;
  } catch (err) {
    return { ok: false, error: toErrorMessage(err) };
  }
}

/**
 * Syllables that a text nearly always means a hanja by, and not the native
 * word: 방에 is 房 and no dragnet. The second ones are "ruler", "yes", "ten" and
 * "one" alone, and a hanja with a particle (예를 들어, 열이 나다).
 */
const HANJA_FIRST = new Set("중방신약간암시성금독조창대");
const HANJA_FIRST_WITH_PARTICLE = new Set("자예열한");

/** Marks the native words that come under the list of hanja, where a lookup gives nothing but lists and them. */
function markHanjaFirst(text, matches, nativeMatches) {
  if (matches.length === 0 || !matches.every((m) => m.kind === "reading")) return nativeMatches;
  const alone = extractRuns(text).every((run) => run.chars.length === 1);
  return nativeMatches.map((entry) => (
    HANJA_FIRST.has(entry.word) || (!alone && HANJA_FIRST_WITH_PARTICLE.has(entry.word)) ? { ...entry, hanjaFirst: true } : entry));
}

/** Normalize any thrown value into a message string. */
export function toErrorMessage(err) {
  if (err && typeof err.message === "string" && err.message) return err.message;
  return String(err);
}

/* ---------------------------------------------------------------------------
 * Search popup ADDENDUM (1.1) — omnibox suggestions.
 *
 * Pure: background.js supplies the parsed data and hands the result straight to
 * chrome.omnibox's suggest(). Nothing here touches chrome.*.
 * ------------------------------------------------------------------------- */

/** Omnibox shows a handful of rows; SPEC caps us at 5. */
export const MAX_OMNIBOX_SUGGESTIONS = 5;

/** Separator between the pieces of a suggestion's dimmed tail. */
const DIM_SEPARATOR = " · ";

const XML_ESCAPES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

/**
 * Escape dynamic text for the omnibox description's XML mini-format. The only
 * unescaped angle brackets in a description are the <match>/<dim> tags this
 * module emits itself; every gloss, hun, eum and spelling goes through here.
 * `content` is NEVER escaped — it round-trips into onInputEntered as typed.
 */
function escapeXml(text) {
  return typeof text === "string" ? text.replace(/[&<>"']/g, (ch) => XML_ESCAPES[ch]) : "";
}

/** ` <dim>a · b</dim>` for the non-empty pieces, or "" when there are none. */
function dimTail(pieces) {
  const kept = pieces.filter((p) => typeof p === "string" && p !== "");
  return kept.length === 0 ? "" : ` <dim>${escapeXml(kept.join(DIM_SEPARATOR))}</dim>`;
}

/** `<match>頭</match> plain <dim>tail</dim>` with everything dynamic escaped. */
function describe(head, plain, dimPieces) {
  const mid = typeof plain === "string" && plain !== "" ? ` ${escapeXml(plain)}` : "";
  return `<match>${escapeXml(head)}</match>${mid}${dimTail(dimPieces)}`;
}

/**
 * lvl ADDENDUM: short school-level labels for the dimmed omnibox tail. Only
 * the curriculum levels say anything useful in one word here; `a` and `r`
 * contribute nothing (the popup's level chip carries the full taxonomy).
 */
const OMNIBOX_LEVEL_LABEL = { m: "중학", h: "고교" };

/** One row for a hanja character (char match or reading-browse candidate). */
function charSuggestion(char, hun, eum, gloss, lvl) {
  const reading = [hun, eum].filter((s) => typeof s === "string" && s !== "").join(" ");
  return {
    content: char,
    description: describe(char, reading, [gloss, OMNIBOX_LEVEL_LABEL[lvl] || ""]),
  };
}

/**
 * Up to 5 omnibox suggestions for a typed query, reusing buildMatches so the
 * omnibox and the popup always agree on what the input means.
 *
 * Order: word matches (unflagged first, then lessCommon, rare last), then the reading-browse
 * candidates of a single hangul syllable, then character matches. Each row's
 * `content` is the candidate's own canonical searchable string — the canonical
 * hanja spelling for a word, the canonical character for a char/reading row —
 * so re-entering it through onInputEntered lands on the same result.
 *
 * Never throws: junk data yields [].
 *
 * @param {string} text raw omnibox input
 * @param {{hanja?:object, words?:object, variants?:object, native?:object}} data parsed data files
 * @param {{interpret?:boolean, native?:boolean, labels?:{rare?:string, native?:string, loan?:string, hybrid?:string}}} [options]
 *        same input-channel rule as lookup(); the omnibox IS a typed channel,
 *        so background.js passes `interpret`. `native: true` (native words
 *        ADDENDUM) draws the rows from the All-scope result set, native
 *        entries included. `labels` (Korean language mode ADDENDUM) are the
 *        markers the dimmed tails carry, in the stored language;
 *        background.js reads them from the message table. Absent, English.
 *        Origin markers ADDENDUM: a native row's tail carries the label of
 *        its `origin` (native, loan, hybrid); a row without an origin
 *        carries no marker.
 * @returns {Array<{content:string, description:string}>}
 */
export function buildOmniboxSuggestions(text, data, options) {
  try {
    // Same generators and ordering as lookup(): `hj toddlf` suggests 생일's
    // entries, `hj gukmin` suggests 국민's. Each row's `content` stays the
    // candidate's canonical searchable string, so the suggestion the user
    // picks re-enters as hanja, not as what they typed.
    const opts = options !== null && typeof options === "object" ? options : {};
    const interpret = opts.interpret === true;
    const native = opts.native === true;
    const given = opts.labels !== null && typeof opts.labels === "object" ? opts.labels : {};
    const labels = {
      rare: typeof given.rare === "string" ? given.rare : "rare",
      native: typeof given.native === "string" ? given.native : "native",
      loan: typeof given.loan === "string" ? given.loan : "loan",
      hybrid: typeof given.hybrid === "string" ? given.hybrid : "hybrid",
    };
    const interps = interpret ? buildInterpretations(text, data, { native }) : [];
    const groups =
      interps.length > 0
        ? interps.map((i) => ({
            matches: i.matches,
            nativeMatches: Array.isArray(i.nativeMatches) ? i.nativeMatches : [],
          }))
        : [
            {
              matches: buildMatches(text, data, native),
              nativeMatches: native ? buildNativeMatches(text, data) : [],
            },
          ];

    // Ordering applies WITHIN a group, so the preferred interpretation's rows
    // stay ahead of the other's.
    const rows = [];
    for (const { matches, nativeMatches } of groups) {
      const words = matches.filter((m) => m.kind === "word");
      rows.push(
        // Flagged spellings rank last across the whole query, not just
        // within one hangul span (buildMatches only orders within a span).
        // Native rows sit after the unflagged hanja, per the lead rule's
        // priority order: unflagged hanja, native, lessCommon hanja, rare
        // hanja.
        ...words.filter((m) => m.rare !== true && m.lessCommon !== true),
        ...nativeMatches,
        ...words.filter((m) => m.lessCommon === true && m.rare !== true),
        ...words.filter((m) => m.rare === true),
        ...matches.filter((m) => m.kind === "reading"),
        ...matches.filter((m) => m.kind === "char")
      );
    }

    const suggestions = [];
    const seen = new Set();
    const push = (suggestion) => {
      if (suggestion === null || seen.has(suggestion.content)) return;
      seen.add(suggestion.content);
      suggestions.push(suggestion);
    };

    for (const match of rows) {
      if (suggestions.length >= MAX_OMNIBOX_SUGGESTIONS) break;
      if (match.kind === "word") {
        const gloss = Array.isArray(match.glosses) ? match.glosses[0] : "";
        push({
          content: match.canonical,
          description: describe(match.canonical, match.hangul, [
            gloss,
            match.rare === true ? labels.rare : "",
          ]),
        });
      } else if (match.kind === "native") {
        // Native words ADDENDUM: the origin marker sits in the dim tail,
        // where hanja rows carry the school level. Content is the hangul
        // word itself, so activating the row deep-links to it literally.
        // Origin markers ADDENDUM: the marker is the match's own origin
        // class; no origin, no marker.
        const gloss = Array.isArray(match.glosses) ? match.glosses[0] : "";
        const origin = nativeOriginOf(match);
        push({
          content: match.word,
          description: describe(match.word, "", [gloss, origin !== null ? labels[origin] : ""]),
        });
      } else if (match.kind === "char") {
        const pair = Array.isArray(match.eumhun) ? match.eumhun[0] : null;
        const gloss = Array.isArray(match.glosses) ? match.glosses[0] : "";
        push(
          charSuggestion(
            match.canonical,
            pair && typeof pair.hun === "string" ? pair.hun : "",
            pair && typeof pair.eum === "string" ? pair.eum : "",
            gloss,
            match.lvl
          )
        );
      } else if (match.kind === "reading" && Array.isArray(match.candidates)) {
        // The syllable itself is already the default suggestion ("search for
        // %s" opens the browse), so the rows here are the individual hanja.
        for (const c of match.candidates) {
          if (suggestions.length >= MAX_OMNIBOX_SUGGESTIONS) break;
          if (!c || typeof c.char !== "string" || c.char === "") continue;
          push(charSuggestion(c.char, c.hun, c.eum, c.gloss, c.lvl));
        }
      }
    }

    return suggestions.slice(0, MAX_OMNIBOX_SUGGESTIONS);
  } catch {
    return [];
  }
}
