"""Korean definitions for characters, by way of the hun.

우리말샘 has an entry for the Korean word 민 and none for the character 民.
That word is rare or special for most characters: a first-person pronoun of
old petitions for 民, a sewing pattern for 本, a surname for 乃. What a
character means is in its hun, so a character shows the definition of the
word its hun names: 백성 for 民, 가다 for 之 (갈 지).

    dictionary_forms   갈 -> 갈, 가다, 갈다: the words a hun can stand for
    collect            the 우리말샘 senses of all of those (cached)
    Picker.pick        which of them: 배 is a ship for 船, a belly for 腹
    ko_hun_senses.json the ones read and corrected by hand

SPEC "Characters defined by their hun" has the rule and the measurements.
"""

import collections
import concurrent.futures
import gzip
import json
import math
import os
import re
import unicodedata
import xml.etree.ElementTree as ET

import by_reading
import urimalsaem as U

CACHE_FILE = os.path.join(U.CACHE, "huns.json.gz")
CACHE_VERSION = 2
CORRECTIONS_FILE = os.path.join(U.HERE, "ko_hun_senses.json")

NATIVE_POS = {"명사": "noun", "의존 명사": "noun", "동사": "verb",
              "형용사": "adj", "부사": "adv", "관형사": "det",
              "대명사": "pron", "수사": "num", "감탄사": "intj",
              "접사": "suffix"}
# "‘알다’의 사동사.": how the verb is formed, no part of what it means.
RE_FORMATION = re.compile(r"\s*‘[^’]+’의 (?:사동사|피동사)\.$")
# "‘사람’, ‘백성’ 또는 ‘민족’의 뜻을 더하는 접미사.": what the character
# means inside other words.
RE_AFFIX = re.compile(r"(?:의|이라는) 뜻을 (?:더하는 접[두미]사|나타내는 말)")


def _syllable(initial, vowel, final):
    return chr(0xAC00 + initial * 588 + vowel * 28 + final)


def dictionary_forms(hun):
    """[(word, "n" or "v")]: the hun itself, and the verbs whose -(으)ㄹ form
    it can be. Most of these do not exist; the dictionary decides."""
    out = [(hun, "n")]
    if not re.fullmatch("[가-힣]+", hun):
        return out
    cp = ord(hun[-1]) - 0xAC00
    initial, vowel, final = cp // 588, cp % 588 // 28, cp % 28
    if final != 8:                                      # no ㄹ, no verb form
        return out
    out += [(hun[:-1] + _syllable(initial, vowel, 0) + "다", "v"),   # 갈 가다
            (hun + "다", "v")]                                        # 길 길다
    if len(hun) > 1:
        prev = hun[-2]
        prev_final = (ord(prev) - 0xAC00) % 28
        if hun[-1] == "을":
            out.append((hun[:-1] + "다", "v"))                        # 먹을 먹다
            if prev_final == 8:                                       # 들을 듣다
                out.append((hun[:-2] + chr(ord(prev) - 1) + "다", "v"))
            if prev_final == 0:                                       # 지을 짓다
                out.append((hun[:-2] + chr(ord(prev) + 19) + "다", "v"))
        if hun[-1] == "울" and prev_final == 0:                       # 추울 춥다
            out.append((hun[:-2] + chr(ord(prev) + 17) + "다", "v"))
    if hun[-1] == "를":                                               # 푸를 푸르다
        out.append((hun[:-1] + "르다", "v"))
    return list(dict.fromkeys(out))


def huns_of(entry):
    """A character's distinct huns, in the order the card shows them."""
    return list(dict.fromkeys(r["hun"] for r in entry.get("eumhun", ())
                              if r.get("hun")))


def _scan(job):
    """One corpus chunk -> (senses of the hun words, affix senses of the
    one-character words, {code: [word, definition]} for `codes`). Plain
    lists, since they cross processes and go to the cache."""
    path, words, codes = job
    senses, affixes, named = [], [], {}
    with gzip.open(path, "rb") as fh:
        for _, el in ET.iterparse(fh, events=("end",)):
            if el.tag != "item":
                continue
            wi, si = el.find("wordInfo"), el.find("senseInfo")
            word = U.RE_WORD_MARK.sub("", wi.findtext("word") or "") \
                if wi is not None and si is not None else ""
            code = int(el.findtext("target_code") or 0) if word else 0
            if code in codes:
                named[code] = [word, U.clean_definition(
                    si.findtext("definition"))]
            if ((word in words or len(word) == 1)
                    and si.findtext("type") == "일반어"):
                d = U.clean_definition(si.findtext("definition"))
                pos = si.findtext("pos") or ""
                cats = [c.text or "" for c in si.findall("cat_info/cat")]
                pairs = [(o.findtext("original_language") or "",
                          o.findtext("language_type") or "")
                         for o in wi.findall("original_language_info")]
                usable = bool(
                    d and "‘’" not in d and not U.RE_STUB.match(d)
                    and not any(c in U.PROPER_NOUN_CATS for c in cats)
                    and not any(p in d for p in U.WORK_OR_SLANG)
                    and not U.sorts_last(d))
                if usable and word in words:
                    senses.append([word, el.findtext("group_code") or "", pos,
                                   wi.findtext("word_type") or "",
                                   "".join(o for o, _ in pairs), code, d])
                alts = U.split_origins(pairs)
                if (usable and len(word) == 1 and alts
                        and RE_AFFIX.search(d)
                        and all(len(a) == 1 and a[0][1] == "한자"
                                for a in alts)):
                    for a in alts:
                        c = unicodedata.normalize("NFC", a[0][0].strip())
                        affixes.append([c, d])
            el.clear()
    return senses, affixes, named


def collect(chars_out, codes):
    """-> (senses, affixes, {code: (word, definition)}), from the cache while
    the huns and the corrected codes stay the same."""
    words = sorted({w for e in chars_out.values() for h in huns_of(e)
                    for w, _ in dictionary_forms(h)})
    codes = sorted(codes)
    key = {"version": CACHE_VERSION, "words": words, "codes": codes}
    if os.path.exists(CACHE_FILE):
        with gzip.open(CACHE_FILE, "rt", encoding="utf-8") as fh:
            obj = json.load(fh)
        if obj.get("key") == key:
            return (obj["senses"], obj["affixes"],
                    {c: (w, d) for c, w, d in obj["named"]})
    jobs = [(p, frozenset(words), frozenset(codes))
            for p in U.cached_chunks()]
    with concurrent.futures.ProcessPoolExecutor(
            min(6, os.cpu_count() or 1)) as pool:
        parts = list(pool.map(_scan, jobs))
    senses = [r for part in parts for r in part[0]]
    affixes = [r for part in parts for r in part[1]]
    named = {c: tuple(r) for part in parts for c, r in part[2].items()}
    with gzip.open(CACHE_FILE, "wt", encoding="utf-8") as fh:
        json.dump({"key": key, "senses": senses, "affixes": affixes,
                   "named": [[c, *r] for c, r in named.items()]},
                  fh, ensure_ascii=False)
    return senses, affixes, named


# ------------------------------------------------- which word, which sense

ENGLISH_STOP = frozenset(
    "to be a an the of or and in on for with by from as at it its is that this "
    "one who which used esp especially something someone somebody any not very "
    "more".split())


def _english(text):
    text = re.sub(r"\([^)]*\)", " ", text.lower())
    return [re.sub("(ing|ed|es|s)$", "", w) if len(w) > 4 else w
            for w in re.findall("[a-z]+", text) if w not in ENGLISH_STOP]


def _korean(text):
    """The first two syllables of each word: enough to match 열매 and 열매를."""
    return [w[:2] for w in re.findall("[가-힣]{2,}", text)]


class Picker:
    """Chooses among the words a hun can stand for, by three signs: the
    English meanings the character and the word share, the vocabulary of the
    character's own words (船舶, 船長 for 船), and hanja in the word itself."""

    def __init__(self, senses, chars_out, native_words, ko_words):
        self.chars = chars_out
        self.words = collections.OrderedDict()
        for word, group, pos, wtype, origin, code, d in senses:
            entry = self.words.setdefault(word, collections.OrderedDict()) \
                .setdefault((group, pos), {"word": word, "pos": pos,
                                           "native": wtype == "고유어",
                                           "origin": origin, "senses": []})
            entry["senses"].append((code, d))

        self.total = len(ko_words)
        self.seen_in = collections.Counter()
        self.around = collections.defaultdict(collections.Counter)
        for key, row in ko_words.items():
            features = {f for d in row["d"] for f in _korean(d)}
            self.seen_in.update(features)
            for ch in set(key):
                if ch in chars_out:
                    self.around[ch].update(features)

        self.english = {}
        self.english_in = collections.Counter()
        for word, rows in native_words.items():
            for r in rows:
                t = {w for g in r["glosses"] for w in _english(g)}
                self.english.setdefault((word, r["pos"]), set()).update(t)
                self.english_in.update(t)

    def _nearness(self, char, definitions, skip):
        around = self.around[char]
        most = 1 + 0.03 * (sum(around.values()) or 1)
        features = {f for d in definitions for f in _korean(d)} - {skip}
        near = sum(min(1, around[f] / most)
                   * math.log(self.total / (1 + self.seen_in[f]))
                   for f in features if around[f])
        return near / (3 + len(features))

    def _score(self, char, entry, order):
        mine = {w for g in self.chars[char]["glosses"] for w in _english(g)}
        theirs = self.english.get(
            (entry["word"], NATIVE_POS.get(entry["pos"])), set())
        shared = sum(math.log(len(self.english) / (1 + self.english_in[w]))
                     for w in mine & theirs) / (1 + math.sqrt(len(theirs)))
        near = self._nearness(char, [d for _, d in entry["senses"][:4]],
                              entry["word"][:2])
        return (1.2 * shared + 1.5 * near + (4 if char in entry["origin"] else 0)
                + 0.35 * math.log(1 + len(entry["senses"]))
                + (0.3 if entry["native"] else 0) - 0.15 * order)

    def pick(self, char, hun):
        """-> (word, code, definition) or None."""
        best = None
        for order, (word, kind) in enumerate(dictionary_forms(hun)):
            for (_, pos), entry in self.words.get(word, {}).items():
                if (pos in ("동사", "형용사")) if kind == "v" else \
                        (pos not in ("보조 동사", "보조 형용사", "어미", "조사")):
                    s = self._score(char, entry, order)
                    if best is None or s > best[0]:
                        best = (s, entry)
        if best is None:
            return None
        entry = best[1]
        # The first sense, unless a later one is clearly nearer.
        code, d = max(
            ((self._nearness(char, [d], entry["word"][:2])
              + (0.9 if i == 0 else 0) - 0.06 * i, -i, code, d)
             for i, (code, d) in enumerate(entry["senses"][:12])))[2:]
        return entry["word"], code, d


def load_corrections():
    """({(char, hun): code}, {char: code}) from ko_hun_senses.json. The first
    names the sense a hun has on one character, the second the sense of a
    character with no usable hun. None: nothing in the dictionary fits.
    "大 +": None leaves out the affix sense (‘대학교’, an abbreviation), and
    "組 +": code puts another sense in its place (짜다, beside 끈 조)."""
    with open(CORRECTIONS_FILE, encoding="utf-8") as fh:
        table = json.load(fh)
    by_hun = {tuple(k.split(" ", 1)): v for k, v in table.items() if " " in k}
    return by_hun, {k: v for k, v in table.items() if " " not in k}


def _adds(definition, hun, word):
    """True when an affix sense says more than the hun: ‘나라’의 뜻을 더하는
    접미사 repeats 나라 국, and ‘학문’ is news beside 배울 학."""
    stem = word[:-1] if word.endswith("다") and word != hun else word
    return any(not q.startswith((stem, hun))
               for q in re.findall("‘([^’]+)’", definition))


def define(chars_out, native_words, ko_words, canonical, own, wiktionary):
    """-> ({char: {"d", "s"}}, report). In order: the word the hun names,
    Korean Wiktionary's glosses, the character's own entry in 우리말샘.

    `own` is {char: {"d", "s"}} from the one-syllable words; `wiktionary` is
    {char: glosses}. An entry from Wiktionary has no "s".
    """
    by_hun, by_char = load_corrections()
    by_sound = by_reading.table()["ko"]
    codes = {c for t in (by_hun, by_char, *by_sound.values()) for v in t.values()
             for c in (v if isinstance(v, list) else [v]) if c}
    senses, affix_rows, named = collect(chars_out, codes)
    lost = sorted(codes - set(named))
    if lost:
        raise SystemExit("ko_hun_senses: codes not in the corpus: %s"
                         % lost[:10])
    picker = Picker(senses, chars_out, native_words, ko_words)
    affixes = collections.defaultdict(list)
    for c, d in affix_rows:
        affixes[canonical(c)].append(d)

    out, unused = {}, dict.fromkeys(list(by_hun) + list(by_char))
    count = collections.Counter()
    for char, entry in chars_out.items():
        rows, says = [], {}
        for hun in huns_of(entry):
            pick = picker.pick(char, hun)
            if (char, hun) in by_hun:
                code = by_hun[char, hun]
                new = (named[code][0], code, named[code][1]) if code else None
                if new != pick:
                    unused.pop((char, hun))
                    count["corrected"] += 1
                pick = new
            said = pick and RE_FORMATION.sub("", pick[2])
            if pick:
                says[hun] = said
            if pick and said not in [r[3] for r in rows]:
                rows.append((hun, pick[0], pick[1], said))
        rows = rows[:U.CAP]
        if rows:
            defs = [r[3] for r in rows]
            more = [d for d in affixes[char]
                    if all(_adds(d, r[0], r[1]) for r in rows)][:1]
            if len(defs) < U.CAP and (char, "+") in by_hun:
                code = by_hun[char, "+"]
                if more or code:
                    unused.pop((char, "+"))
                more = [named[code][1]] if code else []
            defs = (defs + more)[:U.CAP]
            out[char] = {"d": defs, "s": rows[0][2]}
            count["hun"] += 1
        elif by_char.get(char):
            code = by_char[char]
            pair = code if isinstance(code, list) else [code]
            out[char] = {"d": [named[c][1] for c in pair], "s": pair[0]}
            if out[char] != own.get(char) or char in wiktionary:
                unused.pop(char)
            count["own"] += 1
        elif char in wiktionary:
            out[char] = {"d": wiktionary[char]}
            count["wiktionary"] += 1
        elif char in own:
            if char in by_char:
                unused.pop(char)
                count["own dropped"] += 1
            else:
                out[char] = own[char]
                count["own"] += 1
        if char in out and "by" in entry:
            out[char] = dict(out[char], by=by_reading.korean(entry, says))
    if unused:
        raise SystemExit("ko_hun_senses: entries that change nothing: %s"
                         % ", ".join(k if isinstance(k, str) else " ".join(k)
                                     for k in unused))
    by_reading.corrected("ko", {c: e["by"] for c, e in out.items() if "by" in e},
                         by_sound, lambda code: named[code][1])
    return out, dict(count)
