#!/usr/bin/env python3
"""Hanja words the English Wiktionary lacks, from 우리말샘 (SPEC "Words only
the Korean dictionaries have").

Wiktionary gives about 27,600 hanja words, and 결재, 위법 and 촉구 are not
among them. 우리말샘 has some 430,000 more, most of them never met. A word
joins when the evidence that people use it passes MIN_SCORE:

  - Korean Wiktionary has an entry that writes the hangul with this hanja;
  - other 우리말샘 headwords contain it (결재: 결재하다, 결재권, 결재란);
  - its hangul occurs in 우리말샘's definitions and in the subtitles. That
    evidence belongs to one word only, so it counts for the likeliest
    spelling, and not at all when the dictionary has that one. The subtitles
    are full of names (조지, 早知) and endings (있구요, 久要), so their count
    can add no more than the other evidence comes to.

Of several spellings of one hangul the likeliest is the one with the most
other evidence, and being a common word in Japanese counts there too: 용건 is
用件, not 勇健. It leads the other new words and follows the ones the
dictionary has. homographs.json has the ones this gets wrong.

The idioms of four characters (溫故知新) are too rare in those places. They
join when Wiktionary's Chinese entries or JMdict call them idioms too.

A word of three or more syllables needs less: a few uses, where a page would
take a part of it for another word (이상형 理想型 as 以上, 부원장 副院長 as 部員).
Nothing else is written so, and without the word the page is wrong. The parts
are read with the other new words in place.

No count says whether a reader means the hanja word or the native or borrowed
word of the same hangul (엄살 a pretence, 掩殺 a surprise attack). Where
우리말샘 has both, the hanja word joins only when homographs.json names it.

These words have no meaning in English: an English reader sees the hanja, the
words inside that have one (手術 "surgery" in 手術室) and what each character
means.
"""
import collections
import functools
import gzip
import json
import math
import re
import unicodedata

import urimalsaem

MIN_SCORE = 3
# Uses of a word below MIN_SCORE that a page would read as another word.
MIN_USES = 3
RE_HANGUL_RUN = re.compile("[가-힣]+")
RE_HANJA_RUN = re.compile("[㐀-鿿豈-﫿\U00020000-\U0003134f]{2,}")


def kowikt_pairs(path, canon):
    """{(spelling, hangul)} every Korean entry of the ko-wiktionary dump
    writes: a run of hanja as long as the headword, anywhere in the entry."""
    pairs = set()
    with gzip.open(path, "rt", encoding="utf-8") as fh:
        for line in fh:
            if '"ko"' not in line:
                continue
            o = json.loads(line)
            word = o.get("word") or ""
            if o.get("lang_code") != "ko" or not RE_HANGUL_RUN.fullmatch(word):
                continue
            for run in RE_HANJA_RUN.findall(line):
                if len(run) == len(word):
                    pairs.add((canon(run), word))
    return pairs


def candidates(inter, canon, words, by_hangul, twins):
    """{(spelling, hangul): rows} for the ordinary 우리말샘 words the
    dictionary lacks. Names of places and people are not words here, and
    another glyph form of a word it has (狀態, 状態) is that word."""
    places = set(inter["rescued"]["words"])
    out = {}
    for key, rows in inter["words"].items():
        spelling = canon(key)
        if key in places or len(spelling) < 2:
            continue
        for row in rows:
            hangul = row[2]
            if (len(hangul) == len(spelling)
                    and not (spelling in words and hangul in by_hangul)
                    and not urimalsaem.RE_SURNAME.search(row[1])
                    and not any(same_word(spelling, sp, twins)
                                for sp in by_hangul.get(hangul, ()))):
                out.setdefault((spelling, hangul), []).append(row)
    return out


def same_word(a, b, twins):
    return len(a) == len(b) and all(
        x == y or y in twins.get(x, ()) for x, y in zip(a, b))


def misread(spelling, hangul, lead, native):
    """True when a page that takes the longest word at each syllable shows
    other hanja than the word has, or a word without hanja. `lead`: hangul ->
    the hanja word that leads it."""
    i = 0
    while i < len(hangul) - 1:
        for end in range(len(hangul) - (i == 0), i + 1, -1):
            part = hangul[i:end]
            if part in lead:
                if lead[part] != spelling[i:end]:
                    return True
                break
            if part in native:
                return True
        else:
            end = i + 1
        i = end
    return False


def inside(inter, spellings, canon):
    """spelling -> how many other headwords contain it, 한자 parts of mixed
    words included (결재하다). A headword does not count where it divides
    inside the spelling and the word itself does not: 狹心症 is 협심-증, and
    says nothing about 心症."""
    heads = {(row[2], canon(key)) for key, rows in inter["words"].items()
             for row in rows}
    for key, found in inter["native_heads"].items():
        for _, segs, _ in found:
            if any(t == "한자" for _, t in segs):
                heads.add((key.rpartition("|")[0], "".join(
                    canon(text) if t == "한자" else " " * len(text)
                    for o, t in segs for text in (urimalsaem.RE_WS.sub("", o),))))
    joints = inter["joints"]

    @functools.cache
    def divides(hangul):
        """Where a headword divides, and where its parts do."""
        cuts = joints.get(hangul, [])
        return {*cuts} | {
            start + cut for start, end in zip([0, *cuts], [*cuts, len(hangul)])
            if cuts for cut in divides(hangul[start:end])}

    lens = sorted({len(sp) for sp in spellings})
    counts = collections.Counter()
    for hangul, whole in heads:
        cuts = divides(hangul) if len(hangul) == len(whole) else ()
        counts.update({whole[i:i + n] for n in lens
                       for i in range(len(whole) - n + 1)
                       if n < len(whole) and whole[i:i + n] in spellings
                       and {cut - i for cut in cuts if i < cut < i + n}
                       <= divides(hangul[i:i + n])})
    return counts


# 우리말샘 headwords that are no word of a sentence by themselves.
NOT_A_WORD = {urimalsaem.NAME_POS, urimalsaem.PLACE_POS, "접사", "어미", "조사"}


def not_hanja(inter):
    """Hangul of the ordinary words 우리말샘 has without any hanja."""
    return {hangul for key, found in inter["native_heads"].items()
            for hangul, _, pos in (key.rpartition("|"),)
            if pos not in NOT_A_WORD
            and any(wtype in ("고유어", "외래어") for wtype, _, _ in found)}


def definition_counts(inter, particles):
    """hangul -> occurrences in the definitions, a closing particle dropped."""
    texts = {row[0]: row[1] for lane in ("words", "natives", "chars")
             for rows in inter[lane].values() for row in rows}
    tokens = collections.Counter()
    for text in texts.values():
        tokens.update(RE_HANGUL_RUN.findall(text))
    counts = collections.Counter()
    for word, n in tokens.items():
        counts[word] += n
        for i in range(2, len(word)):
            if word[i:] in particles:
                counts[word[:i]] += n
    return counts


def in_japanese(rank):
    """0 for a word JMdict lacks, 1 to 3 for one it has, by sino.jmdict_rank."""
    return 0 if rank is None else 1 + max(0, 50 - rank) / 25


def select(inter, canon, words, by_hangul, native, is_form, subtitles,
           particles, twins, wikt, japanese, idioms, beside, read, does):
    """The words to add -> [(spelling, hangul, rows, headwords that contain
    it, whether it is in only because it was read)], likeliest first.
    `words`, `by_hangul`, `native`: the dictionary as it is; `is_form`:
    whether a hangul is also a form of one of its words; `twins`:
    urimalsaem.parse_equivalence; `wikt`: kowikt_pairs; `japanese`: spelling
    -> its sino.jmdict_rank; `idioms`: the four-character idioms of Chinese
    and Japanese; `beside`: hangul of which only the words in `read` go in
    (not_hanja); `read`: words that were read and go in whatever their score;
    `does`: hangul of the hanja words that make a verb."""
    found = candidates(inter, canon, words, by_hangul, twins)
    had = {(sp, hangul) for _, hangul in found for sp in by_hangul.get(hangul, ())}
    counts = inside(inter, {sp for sp, _ in [*found, *had]}, canon)
    texts = definition_counts(inter, particles)
    own = {pair: 2 * (pair in wikt) + math.log1p(counts[pair[0]])
           for pair in [*found, *had]}
    likely = {pair: score + in_japanese(japanese.get(pair[0]))
              for pair, score in own.items()}
    best = {}
    for (_, hangul), score in likely.items():
        best[hangul] = max(best.get(hangul, 0), score)
    ranked, short = [], []
    for spelling, hangul in found:
        score, order = own[spelling, hangul], likely[spelling, hangul]
        uses = 0
        if (order == best[hangul]
                and all(likely[sp, hangul] < order for sp in by_hangul.get(hangul, ()))
                and hangul not in native and not is_form(hangul)):
            uses = subtitles.get(hangul, 0) + texts[hangul]
            score += (min(order, math.log1p(subtitles.get(hangul, 0)))
                      + math.log1p(texts[hangul]))
        earned = spelling in idioms or score >= MIN_SCORE
        if hangul in beside and (spelling, hangul) not in read:
            continue
        # 정의한 is 定義 made a verb, and not 正義漢.
        if (len(hangul) >= 3 and hangul[-1] in "한할해" and hangul[:-1] in does
                and (spelling, hangul) not in read):
            continue
        if earned or (spelling, hangul) in read:
            ranked.append((order, spelling, hangul, not earned))
        elif len(hangul) >= 3 and uses >= MIN_USES:
            short.append((order, spelling, hangul, False))
    lead = {hangul: spelling for _, spelling, hangul, _ in sorted(ranked)}
    lead.update((hangul, sps[0]) for hangul, sps in by_hangul.items())
    ranked += [row for row in short if misread(row[1], row[2], lead, native)]
    out, seen = [], {}
    for _, spelling, hangul, only_read in sorted(
            ranked, key=lambda t: (-t[0], t[1], t[2])):
        same = seen.setdefault(hangul, [])
        if not any(same_word(spelling, sp, twins) for sp in same):
            same.append(spelling)
            out.append((spelling, hangul, found[spelling, hangul],
                        counts[spelling], only_read))
    return out
