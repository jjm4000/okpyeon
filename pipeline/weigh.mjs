// How common each word is, where the frequency buckets of the tables mislead.
//
//   OKPYEON_CACHE=... node pipeline/weigh.mjs          writes extension/weights.js
//   OKPYEON_CACHE=... node pipeline/weigh.mjs --show 매일 기다려
//
// extension/lookup.js weighs the readings of a run against each other (매일 is
// 每日 or a form of 매이다). The tables have a bucket f for that, but a bucket
// counts a run for every word that spells it: 여기다 "to consider" has all of
// 여기는, "here". So this script takes the subtitle list, where every run has
// its count, lists all readings of each run, and shares the count out among
// them by expectation maximization: a reading gets the more of a run, the more
// the word has elsewhere and the commoner its ending or particle is. What each
// word ends up with is its weight, as log2 of the count.
//
// weights.js holds only the words that can be mistaken for another and whose
// weight is far from what the bucket says. Run it again when the word tables
// change (after build.py). weights.js has the hash of the tables it was written
// for (weighed.mjs), and a node test fails when the tables are others.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { conjugatedReadings, endsAdjectiveOnly, endsVerbOnly, infinitiveLemmas } from "../extension/deconjugate.js";
import {
  ADVERB_PARTICLES, BEFORE_VERBS, HELPER_VERBS, LINKED_HELPERS, SECOND_PASS_PARTICLES, bucketLemmaWeight, bucketNounWeight,
  buildReadingIndex, copulaCost, decideRun, determinerOf, isAttested, isCopula, lookup, particlesFollow, spellingsOf,
} from "../extension/lookup.js";
import { LEMMA_WEIGHTS, NAMES, NOUN_WEIGHTS, RUN_LEADS } from "../extension/weights.js";
import { hashOfTables } from "./weighed.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CACHE = process.env.OKPYEON_CACHE || path.join(ROOT, "pipeline", "cache");
const OUT = path.join(ROOT, "extension", "weights.js");
const table = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, "extension", "data", name + ".json"), "utf8"));

/** How many bits from the bucket's weight an entry is worth its place. */
const FAR = 3;
/** The same for a noun that is itself a verb form, and for a verb: 사는 is 살다's or 사다's by one bit. */
const FAR_ALONE = 2;
const FAR_VERB = 1;
const ROUNDS = 60;
/** Longer runs say nothing new about one word. */
const LONGEST_RUN = 9;

// Read by hand, where the count cannot tell. Runs are in run_leads.json.
/** The plural 들 is a particle, and its bucket is right. */
const KEEP_BUCKET = new Set(["들"]);
/** 안해 "wife" is an old spelling, 안 해 is meant; and 써 is a form of 쓰다, not the 써 of 로써. */
const NO_NOUN = new Set(["안해", "써"]);
/** 絶對 and 오래 stand alone, so no particle speaks for them against 절다's 절대 and 오래다. */
const AS_A_NOUN = new Set(["절대", "오래"]);
/** The table's 이다 is "to carry on the head", and nearly every 이다 the copula. */
const COPULA = "이다";

const words = table("words");
const native = table("native").words;
const readingIndex = buildReadingIndex(table("hanja"));
const bundle = { words, native: { words: native }, getReadingIndex: () => readingIndex };

const counts = new Map();
for (const line of fs.readFileSync(path.join(CACHE, "ko_full_opensubtitles.txt"), "utf8").split("\n")) {
  const [run, count] = line.split(" ");
  if (count && /^[가-힣]+$/.test(run)) counts.set(run, (counts.get(run) || 0) + Number(count));
}

const posOf = (word) => (Object.hasOwn(native, word) ? native[word].map((e) => e.pos) : []);
const codaOf = (text) => (text.charCodeAt(text.length - 1) - 0xac00) % 28;
const NOUN_POS = new Set(["noun", "pron", "num", "adv", "name", "proper", "intj", "det"]);
const THING_POS = new Set(["noun", "pron", "num"]);
const isHanja = (word) => word.length > 1 && Object.hasOwn(words.byHangul, word);
const isNoun = (word) => !NO_NOUN.has(word) && (isHanja(word) || posOf(word).some((pos) => NOUN_POS.has(pos)) ||
  (word.length === 1 && (readingIndex[word] || []).length > 0));
const isVerb = (lemma) => posOf(lemma).some((pos) => pos === "verb" || pos === "adj");
/** 그런데, 다시: a word of one kind that takes no ending and hides none. */
const FIXED_POS = new Set(["det", "adv", "conj", "intj", "particle"]);
const isFixed = (word) => posOf(word).some((pos) => FIXED_POS.has(pos)) &&
  !posOf(word).some((pos) => ["noun", "verb", "adj", "pron", "num"].includes(pos));

// ----------------------------------------------------------------- readings
// A reading: { noun, tail } or { verb, tail, helper }. `tail` is the particles
// or the ending, marked with the class of word it follows, for 은 is common
// after a closed syllable and never follows an open one.

const verbForms = new Map();
function formsOf(run, one) {
  const key = run + (one ? "1" : "");
  if (!verbForms.has(key)) {
    const opts = one ? { minSyllables: 1 } : {};
    const known = (o) => conjugatedReadings(run, o).filter((r) => isVerb(r.lemma) && r.lemma !== COPULA &&
      (posOf(r.lemma).includes("verb") || !endsVerbOnly(r.ending, r.lemma)) &&
      (posOf(r.lemma).includes("adj") || r.lemma.endsWith("시다") || !endsAdjectiveOnly(r.ending)));
    const forms = known(opts);
    verbForms.set(key, forms.length > 0 ? forms : known({ ...opts, rare: true }));
  }
  return verbForms.get(key);
}

/** 아니라면 is 아니다's: a stem that is itself no noun. */
const isStem = (word) => word.length > 1 && Object.hasOwn(native, word) && isVerb(word + "다") && !posOf(word).some((pos) => THING_POS.has(pos));

/** A one-syllable adverb takes few particles (더는, but 더가). */
const isAdverb = (word) => word.length === 1 && posOf(word).includes("adv") && !(readingIndex[word] || []).length &&
  !posOf(word).some((pos) => THING_POS.has(pos));

/** What 는 and 를 fuse with, as lookup.js has it: native nouns that are no loanwords, and 는 with adverbs. */
const takesFused = (word, coda) => (Object.hasOwn(native, word) ? native[word] : [])
  .some((e) => (THING_POS.has(e.pos) && e.origin !== "loan") || (e.pos === "adv" && coda === 4 && word.length > 1 && !e.alt));

/** A bare stem is a form only as its own -어 form or, in ㄹ, its own modifier. */
const isForm = (run, lemma) => lemma !== run + "다" || infinitiveLemmas(run).includes(lemma) || codaOf(run) === 8;

function readings(run) {
  if (isFixed(run) || AS_A_NOUN.has(run)) return [nounReading(run, "")];
  // 내가 is 나's, and 건데 것's. The * keeps them apart from 나 and 것 alone.
  if (/^[내네제](가|게|게서|게는|게도|게만|겐)$/.test(run)) return [nounReading({ 내: "나*", 네: "너*", 제: "저*" }[run[0]], "*")];
  if (/^왜(요|지요?|죠|냐)$/.test(run)) return [nounReading("왜", "")];
  const determiner = determinerOf(run, native);
  if (determiner !== "") return [nounReading(determiner, "*")];
  if (/^(걸로|걸요|건(가요|데요|지도|가|데|지))$/.test(run)) return [nounReading("것*", "*")];
  const out = [];
  for (let k = run.length - 1; k >= 1; k -= 1) {
    const word = run.slice(0, k);
    const rest = run.slice(k);
    if (word !== "들" && isNoun(word) && !isStem(word) && (!isAdverb(word) || ADVERB_PARTICLES.has(rest)) &&
        (particlesFollow(word, rest) || copulaCost(word, rest, native) !== null)) out.push(nounReading(word, rest));
  }
  const coda = codaOf(run);
  if (run.length > 1 && (coda === 4 || coda === 8) && !/[는은을를]$/.test(run)) {
    const word = run.slice(0, -1) + String.fromCharCode(run.charCodeAt(run.length - 1) - coda);
    if (takesFused(word, coda)) out.push(nounReading(word, coda === 4 ? "ㄴ" : "ㄹ"));
  }
  if (run.length > 1 && isNoun(run)) out.push(nounReading(run, ""));
  if (isCopula(run, native)) out.push({ verb: COPULA, tail: "c0" });
  if (isVerb(run)) out.push(verbReading(run, "다"));
  for (const { lemma, ending } of formsOf(run)) if (isForm(run, lemma)) out.push(verbReading(lemma, ending));
  // A verb's nominal with particles: 하기로, 있음을.
  for (let k = run.length - 1; k >= 1; k -= 1) {
    const nominal = run.slice(0, k);
    if (!particlesFollow(nominal, run.slice(k))) continue;
    for (const { lemma, ending } of formsOf(nominal, true)) {
      if (/(기|음|ㅁ)$/.test(ending)) out.push(verbReading(lemma, ending + "+" + run.slice(k)));
    }
  }
  for (let k = run.length - 1; k >= Math.max(1, run.length - 6); k -= 1) {
    const [main, rest] = [run.slice(0, k), run.slice(k)];
    const linked = LINKED_HELPERS[main[main.length - 1]];
    addHelped(out, HELPER_VERBS, infinitiveLemmas(main).filter(isVerb), rest);
    if (linked) addHelped(out, linked, formsOf(main, true).map((r) => r.lemma).filter((l) => l !== main + "다"), rest);
  }
  if (run.length > 1 && Object.hasOwn(BEFORE_VERBS, run[0])) {
    for (const { lemma, ending } of formsOf(run.slice(1), true)) {
      if (isForm(run.slice(1), lemma)) out.push({ ...verbReading(lemma, ending), helper: run[0] });
    }
  }
  return out;
}

function nounReading(noun, tail) {
  return { noun, tail: "n" + (codaOf(noun[noun.length - 1] === "*" ? noun[0] : noun) ? 1 : 0) + tail };
}

function verbReading(verb, tail) {
  const kind = posOf(verb).includes("adj") ? "a" : "v";
  return { verb, tail: kind + (codaOf(verb.slice(0, -1)) ? 1 : 0) + tail };
}

function addHelped(out, helpers, mains, rest) {
  if (mains.length === 0) return;
  const forms = (isVerb(rest) ? [{ lemma: rest, ending: "다" }] : [])
    .concat(formsOf(rest, true).filter(({ lemma }) => isForm(rest, lemma)));
  for (const { lemma, ending } of forms) {
    if (helpers.has(lemma)) for (const main of mains) out.push({ ...verbReading(main, ending), helper: lemma });
  }
}

// ----------------------------------------------------------------- sharing out

const keyOf = (r) => (r.noun !== undefined ? "N" + r.noun : "V" + r.verb);
/** A noun with nothing after it is counted apart: how often one stands alone differs from noun to noun. */
const isAlone = (r) => r.noun !== undefined && r.tail.length === 2;
/** But 하지만 stands alone always, and 하지만요 is no form of 하다. */
const bareKey = (r) => (isFixed(r.noun) ? "N" : "B") + r.noun;

function shareOut() {
  let share = null;
  const likelihood = (r) => {
    const uses = (share.get(keyOf(r)) || 0) * (share.get("T" + r.tail) || 0) / (share.get("C" + r.tail.slice(0, 2)) || 1);
    return r.helper === undefined ? uses : uses * (share.get("H" + r.helper) || 0) / share.get("verbs");
  };
  const runs = [];
  for (const [run, count] of counts) {
    if (run.length < 2 || run.length > LONGEST_RUN) continue;
    const list = readings(run);
    if (list.length > 0) runs.push([count, list]);
  }
  for (let round = 0; round < ROUNDS; round += 1) {
    const next = new Map([["verbs", 0]]);
    const add = (key, n) => next.set(key, (next.get(key) || 0) + n);
    for (const [count, list] of runs) {
      let parts = share === null || list.length === 1 ? list.map(() => 1) : list.map(likelihood);
      let total = parts.reduce((a, b) => a + b, 0);
      if (!(total > 0)) { parts = list.map(() => 1); total = list.length; }
      list.forEach((r, i) => {
        const n = count * parts[i] / total;
        add(isAlone(r) ? bareKey(r) : keyOf(r), n);
        add("T" + r.tail, n);
        if (!isAlone(r)) add("C" + r.tail.slice(0, 2), n);
        if (r.verb !== undefined) add("verbs", n);
        if (r.helper !== undefined) add("H" + r.helper, n);
      });
    }
    share = next;
  }
  return { share, likelihood };
}

const { share, likelihood } = shareOut();
const log2 = (n) => Math.log2((n || 0) + 1);

/** The part of a run's count that readings of `kind` have. */
function partOf(run, chosen) {
  let part = 0;
  let total = 0;
  for (const r of readings(run)) {
    const p = likelihood(r);
    total += p;
    if (chosen(r)) part += p;
  }
  return total > 0 ? part / total : 1;
}

// ----------------------------------------------------------------- the weights

/** Runs that are a word and a verb form at once, and every word and verb that can be mistaken for another. */
const both = new Set();
const nouns = new Set();
const lemmas = new Set();
const candidates = new Set([...Object.keys(words.byHangul), ...Object.keys(native), ...Object.keys(readingIndex)]);
for (const word of candidates) {
  if (!isNoun(word)) continue;
  for (const particle of ["", ...SECOND_PASS_PARTICLES]) {
    if (particle === "" ? word.length === 1 : !particlesFollow(word, particle)) continue;
    const verbs = readings(word + particle).filter((r) => r.verb !== undefined);
    if (verbs.length === 0) continue;
    nouns.add(word);
    if (particle === "") both.add(word);
    for (const r of verbs) lemmas.add(r.verb);
  }
}
// A longer noun that a shorter one with particles also spells, and the shorter.
for (const word of Object.keys(words.byHangul)) {
  for (let k = 1; k < word.length; k += 1) {
    const shorter = word.slice(0, k);
    if (isNoun(shorter) && particlesFollow(shorter, word.slice(k))) nouns.add(word).add(shorter);
  }
  // 후보다 is 候補 + 다 or 後 + 보다, and 길이에요 길 + 이에요 or 길이 + 에요.
  if (word.endsWith("보")) nouns.add(word).add(word.slice(0, -1));
}

// A native noun has no bucket at all, and a long run is split by what its words
// weigh (지난이야기 has 이야기 in it, not 難易).
for (const word of Object.keys(native)) if (isNoun(word)) nouns.add(word);

for (const word of Object.keys(native)) {
  if (word.length > 1 && word.endsWith("이") && isNoun(word) && isNoun(word.slice(0, -1))) nouns.add(word).add(word.slice(0, -1));
}

/** A hanja word whose run the counts give to a verb: 접어 is 접다's, not 接語. */
const givenToVerb = (word) => both.has(word) && isHanja(word) && posOf(word).length === 0 && (counts.get(word) || 0) >= 15 &&
  partOf(word, (r) => r.noun === word) < 0.1 && partOf(word, (r) => r.verb !== undefined) > 0.5;

/**
 * A noun weighs what it has with particles, or alone where the other readings
 * of the run cannot account for it: 매일 is met far more often than 매이다 is
 * in any one form.
 */
function weightOf(noun) {
  const withParticles = log2(share.get("N" + noun));
  if (!both.has(noun) && !isFixed(noun)) return Math.max(3, Math.round(withParticles));
  if (givenToVerb(noun)) return Math.max(1, Math.round(withParticles));
  let others = 0;
  let unclear = false;
  for (const r of readings(noun)) {
    if (r.noun === noun) continue;
    if (r.noun !== undefined) unclear = true;
    others += likelihood(r);
  }
  const alone = unclear ? 0 : Math.log2(Math.max(1, (counts.get(noun) || 0) - 2 * others)) - 0.5;
  return Math.max(3, Math.round(Math.max(withParticles, alone)));
}

function corrected(list, weight, bucketWeight, far) {
  const byWeight = {};
  for (const word of [...list].sort()) {
    if (KEEP_BUCKET.has(word) || word === COPULA) continue;
    const [now, bucket] = [weight(word), bucketWeight(word)];
    if (Math.abs(now - bucket) >= (both.has(word) ? Math.min(far, FAR_ALONE) : far)) (byWeight[now] ||= []).push(word);
  }
  return byWeight;
}

// Not the hanja words that are flagged rare: homographs.json has the last word on those.
const nounWeights = corrected([...nouns].filter((noun) => bucketNounWeight(noun, bundle) > 2 || Object.hasOwn(native, noun)),
  weightOf, (noun) => bucketNounWeight(noun, bundle), FAR);
const lemmaWeights = corrected(lemmas, (lemma) => Math.round(log2(share.get("V" + lemma))),
  (lemma) => bucketLemmaWeight(lemma, native), FAR_VERB);

// ------------------------------------------------------------------- the runs
// One weight for each word cannot say everything about one run: 속이고 is six
// times 속이다's and not 속 + 이고. So lookup.js answers every run with these
// weights, and where its answer is clearly not what the run's own count says,
// or what run_leads.json says, the run is written with the word that leads it.

const fill = (map, byWeight) => {
  map.clear();
  for (const [weight, list] of Object.entries(byWeight)) for (const word of list) map.set(word, Number(weight));
};
fill(NOUN_WEIGHTS, nounWeights);
fill(LEMMA_WEIGHTS, lemmaWeights);
RUN_LEADS.clear();
NAMES.clear();

/** What lookup.js makes of a run: the noun, the verb and which of the two the card has first (a list of hanja is under a verb). */
function answerOf(run) {
  const read = decideRun([...run], bundle);
  const verb = read.form === null ? "" : read.form.lemmas[0];
  const kept = read.form === null || read.claimed === run.length ? read.rest.join("") : "";
  const noun = read.blank ? "" : read.words.length > 0 ? read.words[0].word : read.reading || kept;
  return { noun, verb, lead: verb !== "" && (!read.wordsFirst || read.words.length + kept.length === 0) ? verb : noun };
}

/** The part of a run's count that nouns have and that verbs have, with the likeliest of each. */
function sidesOf(run) {
  const sides = { noun: 0, verb: 0 };
  const best = { noun: ["", 0], verb: ["", 0] };
  let total = 0;
  for (const r of readings(run)) {
    const p = likelihood(r);
    total += p;
    if (r.verb === COPULA) continue;
    const side = r.verb === undefined ? "noun" : "verb";
    sides[side] += p;
    if (p > best[side][1]) best[side] = [r[side].replace("*", ""), p];
  }
  return {
    noun: sides.noun / total, verb: sides.verb / total, bestNoun: best.noun[0], bestVerb: best.verb[0], ofBestVerb: best.verb[1] / total,
  };
}

const CLEARLY = 2 / 3;
const CERTAINLY = 0.95;
/** Runs met less often than this change little, and the weights answer them. */
const MET = 5;
const MET_TO_READ = 10;
/** Below this share the counts of a verb in -이다 and a noun with the copula are read too. */
const SPLIT = 0.9;
/** Two verbs of one form are read from this count on. */
const MET_AS_VERBS = 20;
const NAMING_POS = new Set(["noun", "proper", "name", "num"]);

const review = JSON.parse(fs.readFileSync(path.join(ROOT, "pipeline", "run_leads.json"), "utf8"));
const byReader = new Map(review.leads.flatMap((group) => Object.entries(group.runs)));
const agreed = new Map(Object.entries(review.read).flatMap(([lead, runs]) => runs.split(" ").map((run) => [run, lead])));
/** True for a run that an entry with * speaks for: 들었어 under 들었*. */
const byStart = (run) => [...run].some((_, i) => byReader.has(run.slice(0, i + 1) + "*"));
const byCount = new Map();
const unread = [];

// ------------------------------------------------------------------ the names
// A foreign name is in no table, and a word found inside it says nothing of it.
// What follows a run tells a noun: a verb's form has no 를 or 에게 after it. So
// every run that several particles follow, that no table has and that opens a
// card is read, and the names among them open nothing.

const FEW_PARTICLES = [["가", "는", "를"], ["의", "에게", "한테", "와", "랑", "씨", "야", "도"]];
const AFTER_CODA = { 가: "이", 는: "은", 를: "을", 와: "과", 랑: "이랑", 야: "아" };
const MET_AS_A_NOUN = 8;
const isKnown = (run) => isHanja(run) || Object.hasOwn(native, run) || Object.hasOwn(words.people || {}, run);
const opens = (run) => {
  const { matches, nativeMatches = [] } = lookup(run, bundle, { native: true });
  return matches.length + nativeMatches.length > 0;
};
const namesRead = new Set(review.names.split(" "));
const noNames = new Set(review.no_names.split(" "));
const unreadNames = [];
for (const run of counts.keys()) {
  if (run.length < 2 || run.length > 6 || namesRead.has(run) || noNames.has(run) || isKnown(run) || /[들님]$/.test(run)) continue;
  const followed = FEW_PARTICLES.map((group) => group.map((p) => run + (codaOf(run) ? AFTER_CODA[p] || p : p))
    .filter((form) => counts.has(form) && !isKnown(form) && formsOf(form).length === 0));
  if (followed.some((group) => group.length < 2)) continue;
  const forms = followed.flat();
  const met = forms.reduce((sum, form) => sum + counts.get(form), 0);
  if (met >= MET_AS_A_NOUN && [run, ...forms].some((form) => counts.has(form) && opens(form))) unreadNames.push([run, met]);
}
/** A name that would open nothing anyway needs no entry. */
const idleNames = [...namesRead].filter((name) => ![name, ...FEW_PARTICLES.flat().map((p) => name + (codaOf(name) ? AFTER_CODA[p] || p : p))].some(opens));
for (const name of namesRead) NAMES.add(name);
for (const [run, count] of counts) {
  if (count < MET || run.length < 2 || run.length > LONGEST_RUN || isCopula(run, native)) continue;
  if (Object.hasOwn(native, run)) {
    // A headword answers with itself, but a noun met alone and nearly always
    // as a verb's form goes after the verb (죽지).
    if (!isHanja(run) && native[run].every((e) => NAMING_POS.has(e.pos) && e.origin) && count >= 30 &&
        log2(share.get("N" + run)) < 6) {
      const { noun, verb, bestVerb } = sidesOf(run);
      if (noun < 0.15 && verb > CLEARLY) byCount.set(run, bestVerb);
    }
    continue;
  }
  const list = readings(run);
  const verbs = new Set(list.map((r) => r.verb).filter((v) => v !== undefined && v !== COPULA));
  const hasNoun = list.some((r) => r.noun !== undefined);
  const oneSyllable = run.length === 2 && isNoun(run[0]) && particlesFollow(run[0], run[1]);
  if (count >= MET_TO_READ && !byReader.has(run) && !agreed.has(run) && !NAMES.has(run)) {
    // 개의 is 개 + 의 and 介意: every such run of a common hanja word is read.
    if (oneSyllable && isAttested(run, bundle) && verbs.size === 0) {
      const { bestNoun, noun } = sidesOf(run);
      const answer = answerOf(run);
      if (bestNoun !== run && bestNoun !== answer.lead) unread.push([run, count, answer, bestNoun, noun]);
    }
    // 들었어 is a form of 들다 and of 듣다, which share too many to be told by counts.
    if (!hasNoun && verbs.size > 1 && count >= MET_AS_VERBS) {
      const { bestVerb, ofBestVerb } = sidesOf(run);
      const answer = answerOf(run);
      if (ofBestVerb > CLEARLY && bestVerb !== answer.verb && bestVerb !== answer.lead && !byStart(run)) {
        unread.push([run, count, answer, bestVerb, ofBestVerb]);
      }
    }
  }
  if (!hasNoun || verbs.size === 0) continue;
  // 속이지 is 속 with the copula or 속이다's. 속이는 is only the verb's, so the
  // counts tell more here, but not when they are split.
  const withCopula = isNoun(run[0]) && list.some((r) => r.verb === run[0] + "이다");
  const { noun, verb, bestNoun, bestVerb } = sidesOf(run);
  const answer = answerOf(run);
  const [part, lead] = noun > verb ? [noun, bestNoun] : [verb, bestVerb];
  // A list of hanja leads alone, so for one the count must leave no doubt.
  const enough = noun > verb && lead.length === 1 && !posOf(lead).some((pos) => THING_POS.has(pos)) ? CERTAINLY : CLEARLY;
  const wrong = part >= enough && (answer.lead === answer.verb) !== (verb > noun) && answer.lead !== lead;
  // Where a noun of one syllable and a verb share all their forms (담은, 담을)
  // the counts cannot tell them apart, and they do not know how a hanja word is
  // met alone (管轄 is no 관하다). Those are read.
  if (oneSyllable || withCopula || isHanja(run)) {
    const toRead = oneSyllable || wrong || (withCopula && part < SPLIT);
    if (count >= MET_TO_READ && !byReader.has(run) && !agreed.has(run) && !NAMES.has(run) && toRead) unread.push([run, count, answer, lead, part]);
  } else if (wrong) {
    byCount.set(run, lead);
  }
}

for (const [run, lead] of byCount) {
  RUN_LEADS.set(run, lead);
  // The card may not know the reading (와봐 as 오다 + 보다).
  if (answerOf(run).lead !== lead) RUN_LEADS.delete(run);
}

// 성적 is 成績 and 性的, and before 인 and 으로 lookup.js has the word in 的
// first. Of 실적 (實績, 實的) nothing else is met than what any noun has there
// for each 을 and 이, so nothing is left for the word in 的. From one such form
// expected on, a count that is no higher says so.
const metWith = (word, tails) => tails.reduce((sum, tail) => sum + (counts.get(word + tail) || 0), 0);
const OF_JEOK = ["인", "으로", "이고", "이며", "이지"];
const OF_A_NOUN = ["을", "이", "은", "에", "의", "과", "도"];
const plain = Object.keys(words.byHangul).filter((word) => word.length > 1 && codaOf(word) > 0 && codaOf(word) !== 8 &&
  !word.endsWith("적") && !Object.hasOwn(native, word));
const rate = plain.reduce((sum, word) => sum + metWith(word, OF_JEOK), 0) / plain.reduce((sum, word) => sum + metWith(word, OF_A_NOUN), 0);
for (const word of Object.keys(words.byHangul)) {
  if (word.length < 2 || !word.endsWith("적") || !words.byHangul[word].some((spelling) => spelling.endsWith("的"))) continue;
  const noun = spellingsOf(word, "을", bundle)[0].spelling;
  const expected = metWith(word, OF_A_NOUN) * rate;
  if (!noun.endsWith("的") && expected >= 1 && metWith(word, OF_JEOK) <= expected) RUN_LEADS.set(word + "*", noun);
}

// What was read and left as it was stays so when the weights move.
for (const [run, lead] of agreed) {
  RUN_LEADS.delete(run);
  if (answerOf(run).lead !== lead) RUN_LEADS.set(run, lead);
}
// An entry of the reader's that changes nothing, or does not lead, is reported.
const idle = [...agreed].filter(([run, lead]) => answerOf(run).lead !== lead)
  .map(([run, lead]) => `${run} (${lead}): ${answerOf(run).lead}`);
for (const [entry, lead] of byReader) {
  const start = entry.slice(0, -1);
  // 전기적* names the noun that leads, or the spelling.
  if (entry.endsWith("적*")) {
    const first = () => {
      const [word] = spellingsOf(start, "을", bundle);
      return word === undefined ? "" : word.surface === start ? word.spelling : word.surface;
    };
    RUN_LEADS.delete(entry);
    const before = first();
    RUN_LEADS.set(entry, lead);
    if (before === lead || first() !== lead) {
      idle.push(`${entry} (${lead}): ${before} before, ${first()} after`);
      RUN_LEADS.delete(entry);
    }
    continue;
  }
  // An entry with * is tried on the form of the other verb met most.
  const run = !entry.endsWith("*") ? entry : [...counts.keys()].filter((r) => r.startsWith(start) && !byReader.has(r))
    .sort((a, b) => counts.get(b) - counts.get(a)).slice(0, 20)
      .find((r) => answerOf(r).verb !== lead && readings(r).some((reading) => reading.verb === lead)) || start;
  const before = answerOf(run);
  RUN_LEADS.delete(entry);
  const bare = answerOf(run);
  RUN_LEADS.set(entry, lead);
  const after = answerOf(run);
  const same = (other) => other.lead === lead && other.noun === after.noun && other.verb === after.verb;
  if (after.lead !== lead || same(before)) {
    idle.push(`${entry} (${lead}): ${before.lead} before, ${after.lead} after`);
  }
  // Where the reader only sets the count right (그렇진 is no 그렇지), the
  // weights need no telling.
  if (after.lead !== lead || same(bare)) RUN_LEADS.delete(entry);
}

const printRuns = () => {
  const lines = [];
  for (const [run, lead] of [...RUN_LEADS].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const entry = `${run.endsWith("*") ? `"${run}"` : run}: "${lead}",`;
    if (lines.length > 0 && lines[lines.length - 1].length + entry.length < 100) lines[lines.length - 1] += " " + entry;
    else lines.push("  " + entry);
  }
  return lines.join("\n") + "\n";
};

const printNames = () => {
  const lines = [""];
  for (const name of [...NAMES].sort()) {
    if (lines[lines.length - 1].length + name.length > 100) lines.push("");
    lines[lines.length - 1] += (lines[lines.length - 1] === "" ? "" : " ") + name;
  }
  return lines.map((line, i) => `  "${line}${i + 1 < lines.length ? ' " +' : '"'}\n`).join("");
};

const print = (byWeight) => Object.entries(byWeight).filter(([, list]) => list.length > 0)
  .sort(([a], [b]) => b - a).map(([weight, list]) => `  ${weight}: "${list.join(" ")}",\n`).join("");

if (process.argv[2] === "--show") {
  for (const run of process.argv.slice(3)) {
    console.log(run, counts.get(run) || 0, readings(run)
      .map((r) => `${r.noun ?? r.verb}${r.helper ? "+" + r.helper : ""} ${r.tail} ${partOf(run, (o) => o.noun === r.noun && o.verb === r.verb && o.tail === r.tail && o.helper === r.helper).toFixed(3)}`)
      .join(" | "));
  }
} else {
  fs.writeFileSync(OUT, `/**
 * How common a word is, as log2 of its count in the subtitle list, for the
 * words that can be mistaken for another and whose frequency bucket misleads.
 * The list is FrequencyWords by Hermit Dave, from OpenSubtitles 2018, CC BY-SA 4.0
 * (https://github.com/hermitdave/FrequencyWords), and so are these numbers.
 * Written by pipeline/weigh.mjs, which says how; lookup.js weighs with it.
 */

const table = (byWeight) => new Map(
  Object.entries(byWeight).flatMap(([weight, words]) => words.split(" ").map((word) => [word, Number(weight)]))
);

/** Nouns, pronouns and adverbs. */
export const NOUN_WEIGHTS = table({
${print(nounWeights)}});

/** Verbs and adjectives. */
export const LEMMA_WEIGHTS = table({
${print(lemmaWeights)}});

/** Foreign names no table has: they open nothing, and no word is looked for in them. */
export const NAMES = new Set((
${printNames()}).split(" "));

/** The tables these numbers were written for (pipeline/weighed.mjs). */
export const WEIGHED = "${hashOfTables()}";

/** Runs that are a noun with a particle and a verb's form, and the word that leads where the weights say another. */
export const RUN_LEADS = new Map(Object.entries({
${printRuns()}}));
`);
  const size = (byWeight) => Object.values(byWeight).flat().length;
  console.log(`${size(nounWeights)} of ${nouns.size} nouns, ${size(lemmaWeights)} of ${lemmas.size} verbs corrected`);
  const read = [...RUN_LEADS.keys()].filter((run) => byReader.has(run) || agreed.has(run)).length;
  console.log(`${RUN_LEADS.size - read} runs led by their count, ${read} by run_leads.json`);
  if (unread.length > 0) {
    process.exitCode = 1;
    console.log(`${unread.length} runs to read for run_leads.json (what the card leads with, what the count favors):`);
    for (const [run, count, answer, lead, part] of unread.sort((a, b) => b[1] - a[1])) {
      console.log(`  ${run} ${count}: ${answer.lead}${answer.noun && answer.verb ? ", " + (answer.lead === answer.verb ? answer.noun : answer.verb) : ""}; ${lead} ${part.toFixed(2)}`);
    }
  }
  if (unreadNames.length > 0) {
    process.exitCode = 1;
    console.log(`${unreadNames.length} runs to read for names or no_names of run_leads.json:\n  ` +
      unreadNames.sort((a, b) => b[1] - a[1]).map(([run, met]) => `${run} ${met}`).join(", "));
  }
  if (idleNames.length > 0) {
    console.log("names of run_leads.json that open nothing anyway, to be taken out:\n  " + idleNames.join(" "));
    process.exitCode = 1;
  }
  if (idle.length > 0) {
    console.log("entries of run_leads.json that do nothing, to be taken out:\n  " + idle.join("\n  "));
    process.exitCode = 1;
  }
}
