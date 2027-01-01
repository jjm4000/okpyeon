#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Hanja Hover -- build-time data pipeline (Agent A).

    download-if-missing  ->  stream-parse  ->  emit  ->  verify

Sources
    * kaikki.org postprocessed Korean Wiktionary extract (JSONL, ~190 MB)
    * Unicode Unihan database (Unihan_Variants.txt inside Unihan.zip)
    * BabelStone IDS (character decomposition, ~3.3 MB)
    * Urimalsaem (NIKL open dictionary) via the spellcheck-ko mirror, through
      pipeline/urimalsaem.py's fetch + preprocess (1.73 GiB, once)
    * kaikki.org raw Korean Wiktionary dump (JSONL gz, ~25 MB), the 한자
      section only, for character glosses 우리말샘 lacks

Outputs (UTF-8, no BOM, compact / no indentation)
    extension/data/hanja.json
    extension/data/words.json
    extension/data/variants.json
    extension/data/decomp.json
    extension/data/native.json
    extension/data/sino.json
    extension/data/ko.json
    extension/data/ko-natives.json
    extension/data/ko-words.json
    extension/data/ko-people.json

Usage
    python pipeline/build.py            # download if missing, parse, emit, verify
    python pipeline/build.py --verify   # re-verify existing outputs only
    python pipeline/build.py --force-download

See pipeline/README.md.
"""

from __future__ import annotations

import collections
import gzip
import io
import json
import math
import os
import random
import re
import subprocess
import sys
import time
import unicodedata
import zipfile

# Character decomposition rules (pipeline/decomp.py), phonetic-component
# pins (pipeline/phonetic.py), sibling Sino readings (pipeline/sino.py) and
# Korean definitions (pipeline/urimalsaem.py). Local modules, stdlib only;
# sys.path[0] is this directory whenever build.py runs as a script, which
# is the only supported way to run it. (pipeline/rr.py is no longer
# imported: the romanized-search v2 addendum retired the rr emits, and the
# RR anchors now live in the node suite, which uses rr.py as its reference.)
import by_reading
import corpus_words
import people
import decomp
import phonetic
import sino
import urimalsaem

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
# OKPYEON_CACHE lets a second checkout build from this one's downloads.
CACHE = os.environ.get("OKPYEON_CACHE") or os.path.join(HERE, "cache")
OUT = os.path.join(ROOT, "extension", "data")

KAIKKI_URL = "https://kaikki.org/dictionary/Korean/kaikki.org-dictionary-Korean.jsonl"
# Pinned to a release (2026-10-14): "latest" moved to Unicode 18.0, whose
# Unihan changes decomp.json, sino.json and variants.json. Moving to a new
# Unicode version is a deliberate data change, made here with --force-download.
UNIHAN_URL = "https://www.unicode.org/Public/17.0.0/ucd/Unihan.zip"
# The Korean extract cannot see Wiktionary's Translingual section, which is
# where shinjitai <-> kyujitai links live (気/氣, 戦/戰). Used ONLY to establish
# variant links; everything displayed still comes from the Korean hanja entry.
TRANSLINGUAL_URL = (
    "https://kaikki.org/dictionary/Translingual/"
    "kaikki.org-dictionary-Translingual.jsonl")
# Japanese-language Wiktionary (ja.wiktionary.org) extract. Its 漢字 sections
# state shinjitai origins as prose ("「圖」の略体。"), which is the only place
# 図 -> 圖 is recorded. Variant links only; nothing from it is displayed.
JAPANESE_URL = "https://kaikki.org/dictionary/downloads/ja/ja-extract.jsonl.gz"
# External Korean word-frequency list, used ONLY to decide the `rare` flag.
# hermitdave/FrequencyWords (MIT), counts derived from the OPUS OpenSubtitles
# 2018 corpus. Nothing from it ships in the extension. See README "Provenance".
EXTFREQ_URL = ("https://raw.githubusercontent.com/hermitdave/FrequencyWords/"
               "master/content/2018/ko/ko_full.txt")
# Korean Wikipedia 「대한민국 중고등학교 기초한자 목록」, raw wikitext. The MOE
# 1,800 basic-education hanja split into 중학교용 900 / 고등학교용 900 — the tier
# (eduT) only; membership (edu) stays Unihan-authoritative. CC BY-SA 4.0,
# attributed in extension/data/DATA-LICENSE.md. Title is percent-encoded here
# so no runtime URL building is needed:
# 대한민국_중고등학교_기초한자_목록
EDU_TIER_URL = (
    "https://ko.wikipedia.org/w/index.php?title="
    "%EB%8C%80%ED%95%9C%EB%AF%BC%EA%B5%AD_%EC%A4%91%EA%B3%A0%EB%93%B1%ED%95%99"
    "%EA%B5%90_%EA%B8%B0%EC%B4%88%ED%95%9C%EC%9E%90_%EB%AA%A9%EB%A1%9D"
    "&action=raw")
# BabelStone IDS: one Ideographic Description Sequence per CJK ideograph,
# maintained by Andrew West, who waives copyright in the file's own header.
# Source of decomp.json. See extension/data/DATA-LICENSE.md.
IDS_URL = "https://www.babelstone.co.uk/CJK/IDS.TXT"
# English Wikipedia "List of joyo kanji", raw wikitext: the canonical joyo
# on'yomi set for sino.json tier 1, new AND kyujitai forms. CC BY-SA like
# the MOE tier scrape, attributed in extension/data/DATA-LICENSE.md.
# Percent-encoded title (List_of_jōyō_kanji) so no URL building is needed.
JA_JOYO_URL = ("https://en.wikipedia.org/w/index.php?title="
               "List_of_j%C5%8Dy%C5%8D_kanji&action=raw")
# Japanese word-frequency list, hermitdave/FrequencyWords like the Korean
# one above. Spike-measured WEAK (badly tokenized), so sino.json uses it as
# ordering weight ONLY, never as an attestation gate. Nothing ships from it.
JA_EXTFREQ_URL = ("https://raw.githubusercontent.com/hermitdave/"
                  "FrequencyWords/master/content/2018/ja/ja_full.txt")
# Korean Wiktionary, kaikki's raw wiktextract dump (SPEC "SECOND CHAR
# SOURCE"): the 한자 section's short Korean glosses fill character cards
# that 우리말샘 leaves without a definition. kaikki regenerates the file
# continuously, so its size never matches a cached copy for long; it is
# fetched only when missing (or with --force-download), never size-checked,
# because download()'s resume would splice two different gzip streams.
KOWIKT_URL = "https://kaikki.org/kowiktionary/raw-wiktextract-data.jsonl.gz"

KAIKKI_FILE = os.path.join(CACHE, "kaikki-Korean.jsonl")
UNIHAN_FILE = os.path.join(CACHE, "Unihan.zip")
TRANSLINGUAL_FILE = os.path.join(CACHE, "kaikki-Translingual.jsonl")
JAPANESE_FILE = os.path.join(CACHE, "ja-extract.jsonl.gz")
# SPEC "MANDARIN COMPOUND BRIDGE" (2026-10-24): English Wiktionary's Chinese
# entries, for word-level Mandarin readings (~1.2 GB, pinned like the rest).
KAIKKI_ZH_URL = "https://kaikki.org/dictionary/Chinese/kaikki.org-dictionary-Chinese.jsonl"
KAIKKI_ZH_FILE = os.path.join(CACHE, "kaikki-Chinese.jsonl")
# SPEC "Word-level sibling readings" (2026-10-24): English Wiktionary's
# Japanese entries, for word-level kana in listed order (~390 MB, pinned).
KAIKKI_JA_URL = "https://kaikki.org/dictionary/Japanese/kaikki.org-dictionary-Japanese.jsonl"
KAIKKI_JA_FILE = os.path.join(CACHE, "kaikki-Japanese.jsonl")
# SPEC "EVERYDAY READING FROM JMDICT": JMdict (EDRDG, CC BY-SA 4.0), the
# English-gloss edition, for which reading of a word is common (~10 MB gz).
JMDICT_URL = "http://ftp.edrdg.org/pub/Nihongo/JMdict_e.gz"
JMDICT_FILE = os.path.join(CACHE, "JMdict_e.gz")
EXTFREQ_FILE = os.path.join(CACHE, "ko_full_opensubtitles.txt")
EDU_TIER_FILE = os.path.join(CACHE, "ko-wiki-edu-tier.wikitext")
# SPEC "School characters' eumhun" (2026-10-24): Korean Wiktionary's appendix
# of the same 1,800 characters gives each one's 훈음 ([[互]] <small>([[서로]]
# 호)</small>). English Wiktionary lacks the hun for about 400 of them.
# 부록:한문_교육용_기초_한자_1800
EDU_HUN_URL = (
    "https://ko.wiktionary.org/w/index.php?title="
    "%EB%B6%80%EB%A1%9D:%ED%95%9C%EB%AC%B8_%EA%B5%90%EC%9C%A1%EC%9A%A9_"
    "%EA%B8%B0%EC%B4%88_%ED%95%9C%EC%9E%90_1800&action=raw")
EDU_HUN_FILE = os.path.join(CACHE, "ko-wikt-edu-1800.wikitext")
IDS_FILE = os.path.join(CACHE, "babelstone-ids.txt")
JA_JOYO_FILE = os.path.join(CACHE, "ja-wiki-joyo-kanji.wikitext")
JA_EXTFREQ_FILE = os.path.join(CACHE, "ja_full_opensubtitles.txt")
KOWIKT_FILE = os.path.join(CACHE, "kowiktionary-raw-wiktextract-data.jsonl.gz")

# ---------------------------------------------------------------- script ranges

HAN_RANGES = (
    (0x3400, 0x4DBF),    # ext A
    (0x4E00, 0x9FFF),    # URO
    (0xF900, 0xFAFF),    # compatibility ideographs
    (0x20000, 0x2A6DF),  # ext B
    (0x2A700, 0x2B73F),  # ext C
    (0x2B740, 0x2B81F),  # ext D
    (0x2B820, 0x2CEAF),  # ext E
    (0x2CEB0, 0x2EBEF),  # ext F
    (0x2EBF0, 0x2EE5D),  # ext I
    (0x2F800, 0x2FA1F),  # compatibility supplement
    (0x30000, 0x3134A),  # ext G
    (0x31350, 0x323AF),  # ext H
)


def is_han(ch: str) -> bool:
    o = ord(ch)
    for a, b in HAN_RANGES:
        if a <= o <= b:
            return True
    return False


def all_han(s: str) -> bool:
    return bool(s) and all(is_han(c) for c in s)


def one_han(s: str) -> bool:
    return len(s) == 1 and is_han(s)


def is_hangul(s: str) -> bool:
    return bool(s) and all(0xAC00 <= ord(c) <= 0xD7A3 for c in s)


def mb(n: int) -> str:
    return "%.1f MB" % (n / (1024.0 * 1024.0))


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------- download

def _curl(args):
    return subprocess.run(["curl"] + args, capture_output=True, text=True, errors="replace")


def remote_size(url: str) -> int:
    r = _curl(["-sIL", "--max-time", "60", url])
    if r.returncode != 0:
        return -1
    sizes = re.findall(r"^content-length:\s*(\d+)", r.stdout or "", re.I | re.M)
    return int(sizes[-1]) if sizes else -1


def download(url: str, dest: str, force: bool = False) -> str:
    """Download-if-missing for the large source dumps.

    A cached file is a pinned snapshot: it is used as is, whatever the
    server now holds, and replaced only by --force-download. The old rule
    compared the cached size with the remote one and RESUMED (curl -C -)
    whenever they differed, which is only correct for an interrupted
    download of the same file. When an upstream dump was regenerated
    (kaikki and Unihan publish new ones regularly) it appended the tail of
    the new file onto the old one, and on 2026-10-14 that silently spliced
    three caches. Now an in-flight download lives in <dest>.part, only a
    .part is ever resumed, and the cache file appears by rename once the
    .part reaches the remote size.
    """
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    part = dest + ".part"
    if force:
        for p in (dest, part):
            if os.path.exists(p):
                os.remove(p)
    if os.path.exists(dest):
        log("  cached   %s (%s; refreshed only by --force-download)"
            % (os.path.basename(dest), mb(os.path.getsize(dest))))
        return dest
    want = remote_size(url)
    have = os.path.getsize(part) if os.path.exists(part) else 0
    if have and want > 0 and have > want:
        log("  partial larger than remote; restarting %s" % os.path.basename(dest))
        os.remove(part)
        have = 0
    log("  fetching %s%s" % (
        os.path.basename(dest),
        (" (resuming at %s of %s)" % (mb(have), mb(want))) if have else "",
    ))
    rc = subprocess.run(
        ["curl", "-L", "--fail", "--retry", "3", "--retry-delay", "2",
         "-C", "-", "-o", part, url]
    ).returncode
    now = os.path.getsize(part) if os.path.exists(part) else 0
    if rc != 0 and not (want > 0 and now == want):
        raise SystemExit("download failed (curl exit %s): %s" % (rc, url))
    if want > 0 and now != want:
        raise SystemExit("download incomplete (%s of %s bytes), rerun to resume: %s"
                         % (format(now, ","), format(want, ","), url))
    os.replace(part, dest)
    log("  got      %s (%s)" % (os.path.basename(dest), mb(now)))
    return dest


def download_small(url: str, dest: str, force: bool = False) -> str:
    """Cached fetch for small, editable documents (a wiki page).

    Same download-if-missing contract as download(), but never resumes: a wiki
    page that grew between builds would corrupt a `-C -` resume, and the whole
    file is a few tens of KB anyway. Re-fetched only when the cached size no
    longer matches the remote one (or --force-download).
    """
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    have = os.path.getsize(dest) if os.path.exists(dest) else 0
    want = remote_size(url)
    if have and not force and (want <= 0 or have == want):
        log("  cached   %s (%s bytes)" % (os.path.basename(dest), format(have, ",")))
        return dest
    log("  fetching %s" % os.path.basename(dest))
    rc = subprocess.run(
        ["curl", "-L", "--fail", "--retry", "3", "--retry-delay", "2",
         "-o", dest, url]
    ).returncode
    now = os.path.getsize(dest) if os.path.exists(dest) else 0
    if rc != 0 or not now:
        raise SystemExit("download failed (curl exit %s): %s" % (rc, url))
    log("  got      %s (%s bytes)" % (os.path.basename(dest), format(now, ",")))
    return dest


# ---------------------------------------------------------------- text helpers

RE_WS = re.compile(r"\s+")
RE_HANJA_FORM_OF = re.compile(r"^hanja form of\s+\S+\s*", re.I)
RE_ALT_FORM_OF = re.compile(r"^alternative form of\s+\S+\s*", re.I)
# A leading parenthetical is a register label ("(chiefly South Korea)") ONLY
# when it contains no quotation marks: '(“jade”) See there...' carries the
# actual gloss in the quotes, and eating it leaves the boilerplate behind.
RE_LEAD_LABEL = re.compile(r"^\([^()\"“”]{0,40}\)\s*")
# Wiktionary cross-reference boilerplate that sometimes rides along in the
# form-of "extra" text; it is navigation, not meaning.
RE_XREF_TAIL = re.compile(
    r"\s*\bsee (there|its entry)\b[^.]*(\.|$)", re.I)
RE_SKIP_GLOSS = re.compile(
    r"^(romanization|romanisation|alternative form|alternative spelling|"
    r"synonym|obsolete form|archaic form|misspelling) of\b", re.I)
RE_PARENED = re.compile(r"^([^()]+)\((.+)\)$")
# A Sino-Korean sense filed under a native headword, written as the hanja
# and a colon (난's "亂: revolt", 작's "作: a work by"): the hanja's own card
# holds it (SPEC "A native word above its reading list").
# An honorific or humble form is a word of its own, and a form-of gloss that
# goes on to define it is a definition, not a pointer: 드리다 "humble form of
# 주다 (juda); to offer, to give, to present" (SPEC "Lone verb forms, 보고,
# and 드리다"). The gloss must open with that label: 제게 "dative form of 저
# (jeo); 제 (je) + -게 (-ge)" is an inflected form with its etymology.
HONORIFIC_TAGS = {"honorific", "humble"}
RE_DEFINED_FORM = re.compile(
    r"^(?:honorific|humble) form of \S+(?: \([^)]*\))?; \S", re.I)
RE_SINO_SENSE = re.compile(
    "^[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U0003134f]+\\s*:")


# (“history”) (South Korea), (“theory”) [suffix] (proven hypothesis): the
# gloss with labels after it.
RE_QUOTED_THEN_LABEL = re.compile(
    r'^\([“"]([^“”"]+)[”"]\)\s*(?:\[[^\[\]]*\]\s*)?(?:\([^()]*\))?$')
# A template or link wiktextract could not expand is not a gloss.
RE_RAW_WIKITEXT = re.compile(r"\{\{|\[\[|\|\|")


# "hanja form of 체 (“only used in 일체(一切) (ilche, “all, everything”): whole”)":
# the gloss is what stands in the outer quotes. wiktextract's own cut of it
# (the sense's "extra") stops or starts at an inner quote.
RE_HANJA_FORM_TEXT = re.compile(
    r"^hanja form of [가-힣/, ]+(\(“.+”\))\.?$", re.I | re.S)
# "그늘: shade", "허물 과; an error", "토끼 (tokki) rabbit": the Korean word or
# name in front of the English one, which the card shows elsewhere.
RE_KOREAN_LABEL = re.compile(
    r"^[가-힣](?:[^A-Za-z:;]*[:;]|[가-힣 ]*\([a-z][a-z' ,]*\))\s+(?=[A-Za-z])")
# "동아줄 (dong'ajul, “rope”)".
RE_KOREAN_WORD = re.compile(r"^[가-힣 ]+\([a-z][a-z' -]*, “(.+)”\)$")
# "to build, construct (얽다)", "washing away your sin, 속죄하다".
RE_KOREAN_TAIL = re.compile(r"\s*(?:\([가-힣][가-힣, ]*\)|,\s*[가-힣]+)$")


def strip_outer(text, left, right):
    """`text` without a pair that closes around the whole of it."""
    if len(text) < 2 or text[0] != left or text[-1] != right:
        return text
    depth = 0
    for i, ch in enumerate(text):
        depth += (ch == left) - (ch == right)
        if depth == 0:
            return text[1:-1].strip() if i == len(text) - 1 else text
    return text[1:-1].strip()       # one inside was never closed


def clean_char_gloss(text) -> str:
    """Unwrap wiktextract 'hanja form of X ("gloss")' into just the gloss."""
    s = RE_WS.sub(" ", str(text or "")).strip().rstrip(".")
    if RE_RAW_WIKITEXT.search(s):
        return ""
    s = RE_XREF_TAIL.sub("", s).strip()
    for _ in range(6):
        t = s
        t = RE_HANJA_FORM_OF.sub("", t)
        t = RE_ALT_FORM_OF.sub("", t)
        t = t.strip().rstrip(".")
        m = RE_QUOTED_THEN_LABEL.match(t)
        if m:
            t = m.group(1).strip()
        # Only a pair that closes around the whole string comes off.
        t = strip_outer(strip_outer(t, "(", ")"), "“", "”")
        if t[:1] == t[-1:] == '"' and '"' not in t[1:-1]:
            t = t[1:-1].strip()
        t = t.replace('", "', ", ")     # “east", "eastward", "orient”
        if t == s:
            break
        s = t
    m = RE_KOREAN_WORD.match(s)
    s = m.group(1) if m else RE_KOREAN_LABEL.sub("", s)
    if not RE_HAN_RUN.search(s):
        s = RE_KOREAN_TAIL.sub("", s)
    s = s.strip(" ,;:")
    if s.count("(") == s.count(")") + 1:        # cut off, or never closed
        s = s[1:] if s[0] == "(" else s + ")"
    if s[:1] == "“" and "”" not in s:
        s = s[1:]
    return s


# What Wiktionary and Unihan file as a sense and is a note on the character:
# where the reading is recorded (丹 opened with "Historical readings"), its
# number as a radical, a hexagram's sign, a pointer to another form.
RE_CHAR_JUNK = re.compile(
    r"^(?:Historical readings\b|\*|Used in compounds$|kwukyel$|"
    r"[\"“]Goguryeo[\"”] language)")
RE_CHAR_NOTE = re.compile(
    r"^(?:(?:KangXi|Kang[xz]i) radical #?\d+\b.*|radical number \d+|rad\. \d+|"
    r"(?:the \d+\w+ )?(?:hexagram|trigram) [\u4dc0-\u4dff\u2630-\u2637].*|"
    r"(?:[a-z]+ )?(?:form|variant) of \S+(?: \([^()]*\))?(?: <.*)?)$", re.I)


# 聀 is the "Yakja form of 職" and nothing else: a variant, like the pages
# tagged so. ("Original form of 現" is one sense of 見, "Orthodox form of 艶"
# the form Korea writes.)
RE_VARIANT_TEXT = re.compile(r"^(?:yakja|variant) form of (\S)\.?$", re.I)


def push_char_gloss(e, text, sounds=()):
    """A cleaned gloss onto a character: a note is kept apart, for a character
    nothing else says anything about (丆 is only ever a kwukyel sign).
    `sounds` are the readings the source gives the meaning to."""
    g = clean_gloss(text).lstrip(" ,;:")
    if g[:1] == g[-1:] == "'":
        g = g[1:-1]
    if not RE_CHAR_JUNK.match(g):
        note = RE_CHAR_NOTE.match(g)
        push_gloss(e["notes" if note else "glosses"], g, 6)
        if g and not note:
            e["sounds_of"].setdefault(g, set()).update(sounds)


# Glosses are emitted in full (SPEC "No truncation" addendum). Visual
# compactness is the UI's job. The cap is a safety valve against a runaway
# sense and DROPS the whole gloss - it never emits a cut string.
#
# 4,819 "senses" are really wiktextract dumping a reading table into the gloss
# ("More information(eumhun reading: 하나 일 (hana il)) (MC reading: …"); they run
# 728+ chars and are matched by shape, not length. With those gone the longest
# genuine definition is 547 chars (-더-, the retrospective suffix), so the cap
# sits at 600: 400 would have silently dropped real definitions for 世襲巫,
# 降神巫 and -더-, which is the loss this addendum exists to prevent.
GLOSS_MAX_CHARS = 600
RE_GLOSS_ARTIFACT = re.compile(r"^More information\b")

# Regional-variant tags arrive mangled: 'stock^(US)/share<sup>UK</sup> price'
# survives as 'stock^(US)/shareᵁᴷ price'. Only superscript LETTERS are markup;
# superscript digits carry meaning in the numeral glosses (億 '10⁸', 町 'm²',
# 二酸化炭素 'CO₂') and must survive untouched.
SUP_LETTERS = str.maketrans(
    "ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻᴬᴮᴰᴱᴳᴴᴵᴶᴷᴸᴹᴺᴼᴾᴿᵀᵁⱽᵂ",
    "abcdefghijklmnopRstuvwxyzABDEGHIJKLMNOPRTUVW",
)
RE_SUP_RUN = re.compile(r"(?<=[A-Za-z])([ᵃ-ᶻᴬ-ᵂⱽ]{2,})")
RE_CARET_TAG = re.compile(r"\^(?=\()")


def clean_gloss(text) -> str:
    s = RE_WS.sub(" ", str(text or "")).strip()
    s = RE_XREF_TAIL.sub("", s).strip()
    s = RE_LEAD_LABEL.sub("", s)           # drop "(chiefly South Korea)" etc.
    s = RE_CARET_TAG.sub(" ", s)           # 'stock^(US)' -> 'stock (US)'
    s = RE_SUP_RUN.sub(lambda m: " (" + m.group(1).translate(SUP_LETTERS) + ")", s)
    s = RE_WS.sub(" ", s).strip()
    if RE_GLOSS_ARTIFACT.match(s) or len(s) > GLOSS_MAX_CHARS:
        return ""
    return s


# Card readings (SPEC "Readings follow the card", 2026-10-24). Wiktionary's
# pronunciation block and form-of senses also carry spellings of a reading
# that merge vowels the standard keeps apart (大 데 for 대, 色 섹 for 색, 冊 첵
# for 책, 塊 궤 for 괴, 戲 히 for 희). Those fed browse-by-sound, so selecting
# 데 listed 大 待 臺 袋. A character whose card shows eumhun keeps only those
# readings and their word-initial forms (두음법칙: 령 is 영 at the start of a
# word, 락 is 낙, 년 is 연), which browse-by-sound must keep: 영장 is 令狀.
_L_N, _L_R, _L_O = 2, 5, 11                      # ㄴ ㄹ ㅇ initial indices
_IY = {2, 3, 6, 7, 12, 17, 20}                  # ㅑ ㅒ ㅕ ㅖ ㅛ ㅠ ㅣ


def initial_sound_forms(eum):
    """The forms a reading takes at the start of a word: ㄹ becomes ㅇ before
    ㅣ and the y-vowels (력 역, 류 유) and ㄴ elsewhere (락 낙, 로 노); ㄴ becomes
    ㅇ before ㅣ and the y-vowels (녀 여, 년 연)."""
    if len(eum) != 1 or not ("가" <= eum <= "힣"):
        return set()
    o = ord(eum) - 0xAC00
    lead, vowel, tail = o // 588, (o % 588) // 28, o % 28
    comp = lambda l: chr(0xAC00 + l * 588 + vowel * 28 + tail)
    if lead == _L_R:
        return {comp(_L_O if vowel in _IY else _L_N)}
    if lead == _L_N and vowel in _IY:
        return {comp(_L_O)}
    return set()


# Vowel pairs Korean speech merges, so dictionaries and Wiktionary sometimes
# spell a reading both ways (책 / 첵, 괴 / 궤, 희 / 히, 계 / 게).
_MERGED_VOWELS = [{1, 5}, {7, 5}, {11, 10, 15}, {19, 20}]   # ㅐㅔ ㅖㅔ ㅚㅙㅞ ㅢㅣ


def _merger_variant(a, b):
    """True when two syllables differ only by a merged vowel pair."""
    if len(a) != 1 or len(b) != 1 or a == b or not ("가" <= a <= "힣" and "가" <= b <= "힣"):
        return False
    oa, ob = ord(a) - 0xAC00, ord(b) - 0xAC00
    if oa // 588 != ob // 588 or oa % 28 != ob % 28:
        return False
    va, vb = (oa % 588) // 28, (ob % 588) // 28
    return any(va in g and vb in g for g in _MERGED_VOWELS)


def card_readings(readings, eumhun):
    """readings, filtered to what the card shows. With eumhun: the eumhun
    readings and their word-initial forms. Without (the card then shows the
    list itself): the list, minus a merged-vowel spelling of an earlier
    reading (策 책 첵 keeps 책)."""
    eums = [x["eum"] for x in eumhun if x.get("eum")]
    if not eums:
        out = []
        for r in readings:
            if not any(_merger_variant(r, k) for k in out):
                out.append(r)
        return out
    keep = set(eums)
    for e in eums:
        keep |= initial_sound_forms(e)
    return [r for r in readings if r in keep]


def lead_with(glosses, gloss, what):
    """Move `gloss` to the front of the list. A correction that no longer
    applies stops the build, like every other hand-made list."""
    if gloss not in glosses or glosses[0] == gloss:
        raise SystemExit("dead sense_order.json entry: %s, %s" % (what, gloss))
    glosses.remove(gloss)
    glosses.insert(0, gloss)


def push_unique(lst, v, maxlen):
    if v and len(lst) < maxlen and v not in lst:
        lst.append(v)


RE_GLOSS_NOISE = re.compile(r"[^0-9a-z가-힣]+")


def push_gloss(lst, v, maxlen):
    """Like push_unique but ignores punctuation/case when comparing, so
    'salon, hall (in a traditional Korean house)' does not sit next to
    'salon, hall in a traditional Korean house' after two entries merge."""
    if not v or len(lst) >= maxlen:
        return
    key = RE_GLOSS_NOISE.sub("", v.lower())
    if not key:
        return
    for existing in lst:
        if RE_GLOSS_NOISE.sub("", existing.lower()) == key:
            return
    lst.append(v)


# Repeated meanings ADDENDUM. A word's lines are collected well past the three
# a card shows, so that a repeat never takes the place of another meaning.
WORD_GLOSSES = 3
WORD_GLOSSES_READ = 12
RE_ARTICLE = re.compile(r"^(?:an?|the)\s+", re.I)


def meaning_parts(gloss):
    """The separate meanings a line lists, in order: "trip, journey; tour" has
    three.
    A stretch between semicolons that holds a bracket stays whole, because the
    bracket may speak for all of it: "charm, grace (of women)" is one part.
    Capitals count: the Holy Land is not any holy land."""
    groups, depth = [""], 0
    for ch in gloss:
        depth += (ch in "([") - (ch in ")]")
        if ch == ";" and depth <= 0:
            groups.append("")
        else:
            groups[-1] += ch
    parts = []
    for group in groups:
        for part in [group] if re.search(r"[(\[]", group) else group.split(","):
            part = " ".join(part.split()).rstrip(".")
            part = RE_ARTICLE.sub("", part)
            if part:
                parts.append(part)
    return parts


def drop_repeats(glosses):
    """`glosses` without the lines that say only what other lines say. No
    meaning is lost: every part of a dropped line is in a kept one.

    First a line that sums up two or more others ("cuckoo, azalea" beside
    "cuckoo" and "azalea"): the separate senses are the clearer half. Then a
    line another one contains. The one that has it takes the earlier place, so
    what came first still does."""
    lists = [meaning_parts(g) for g in glosses]
    parts = [set(p) for p in lists]
    for i, first in enumerate(p[0] if p else "" for p in lists):
        # The capital a line starts with counts only if another line has it.
        others = set().union(*parts[:i], *parts[i + 1:])
        small = first[:1].lower() + first[1:]
        if first not in others and small in others:
            parts[i] = parts[i] - {first} | {small}
    sums = [p and p == set().union(*(q for q in parts if q < p)) for p in parts]
    glosses = [g for g, s in zip(glosses, sums) if not s]
    parts = [p for p, s in zip(parts, sums) if not s]

    def covers(j, i):
        return i != j and parts[i] <= parts[j] and (parts[i] != parts[j] or j < i)

    n = range(len(glosses))
    place = {j: j for j in n if not any(covers(k, j) for k in n)}
    for i in n:
        if i not in place:
            j = next(j for j in place if covers(j, i))
            place[j] = min(place[j], i)
    return [glosses[j] for j in sorted(place, key=lambda j: (place[j], j))]


def word_glosses(glosses):
    """The lines a word card shows. The first three stand as they are unless
    they repeat each other; a place that frees up goes to the next line."""
    shown = drop_repeats(glosses[:WORD_GLOSSES])
    for gloss in glosses[WORD_GLOSSES:]:
        if len(shown) == WORD_GLOSSES:
            break
        shown = drop_repeats(shown + [gloss])
    return shown


# ---------------------------------------------------------------- parse state

chars = {}      # char -> dict(eumhun={key:{hun,eum}}, readings=[], glosses=[], derived=[])
wiki_alt = {}   # variant char -> (target, prio)
words = {}      # hanja spelling -> {hangul: {"glosses": [...], "score": float}}

# --- frequency signals harvested from the whole corpus ----------------------
# ngram_freq: how often a hangul 2..4-gram occurs in Wiktionary example
#   sentences. This is the closest thing to a real corpus frequency count that
#   is available offline, and it is what drives compound ranking.
# inbound: how many entries point at a hangul word through
#   derived / synonyms / related / antonyms / hypernyms / hyponyms.
ngram_freq = collections.Counter()
inbound = collections.Counter()
# alt_inbound is keyed by *hanja spelling*, so unlike the hangul-keyed signals
# above it can tell homographs apart (e.g. 國家 vs 國歌, both 국가).
alt_inbound = collections.Counter()
# (hanja spelling, hangul) -> english gloss (may be "") for words that only
# ever appear inside another entry's derived/related list
rel_pairs = {}
# Hangul headwords that also exist as a Korean entry with NO hanja spelling,
# i.e. a native (or otherwise non-sino) word: 사랑 "love", 우리 "we". For these
# the hangul-keyed frequency signals belong to the native word and must not be
# credited to a sino-Korean homograph like 舍廊 / 牛李.
native_hangul = set()

# native.json candidates (SPEC "Native Korean words" addendum): hangul
# headword -> {pos: [[glosses], ...]}, one gloss list per Wiktionary entry,
# which is one etymology (눈 the eye, 눈 snow). One row per (headword, POS)
# is emitted; merge_etymologies decides what it shows. Proper nouns (`name`) are outside the
# whitelist by design.
native_entries = {}
NATIVE_POS = {"noun", "verb", "adj", "adv", "intj", "det", "pron", "num",
              "classifier"}
# Senses below the quality bar. alt-of/form-of are soft redirects, not
# definitions. obsolete/archaic/dated matters for correctness, not just
# quality: 서울 has a dated common-noun sense ("capital; large city"), and
# without this skip the proper-noun exclusion would not keep 서울 out.
NATIVE_SKIP_SENSE = {"alt-of", "form-of", "no-gloss",
                     "obsolete", "archaic", "dated"}
# Inflected stubs (SPEC "INFLECTED STUBS LEAVE native.json"): Wiktionary
# carries some conjugated and josa-marked forms as their own entries,
# untagged, whose only gloss points at the lemma: 있어 "해체 present
# tense form of 있다", 사는 "topic-marked form of 사". As headwords they
# block deconjugation (사는 never reaches 살다) and render a stub instead
# of the lemma's card. A sense is a stub when its gloss says "form of"
# (or "forms of") together with a grammatical term, both matched as
# whole words. Wiktionary also words the same stubs without "form":
# "realis adnominal of 빨갛다", "formal indicative assertive of 감사하다",
# "hortative of 팔다", so the phrase is any of those grammatical nouns
# followed by "of" and a hangul lemma. Regional forms ("Pyongan form of
# 좋다") name no term and stay; so do "contraction of", "short for" and
# "alternative form of"; 까짓 "a determiner adding a meaning of pettiness"
# has no hangul after its "of".
RE_STUB_FORM_OF = re.compile(
    r"\b(?:forms?|assertive|adnominal|determinative|indicative|interrogative|"
    r"hortative|imperative|exclamatory|declarative|non-past|past|infinitive|"
    r"conjunctive|cause/reason|suspective|modifier|sequential|connective|"
    r"topic-marked)\s+of\s+[\uac00-\ud7a3]", re.I)
RE_STUB_TERM = re.compile(
    r"\b(?:topic-marked|nominative|possessed|infinitive|conjunctive|"
    r"conjugated|present|non-past|past|imperative|hortative|determiner|"
    r"determinative|declarative|exclamatory|sequential|retrospective|"
    r"assertive|adnominal|realis|irrealis|indicative|interrogative|plain|"
    r"suspective|modifier|connective|"
    r"polite|non-polite|informal|formal|cause/reason|adverbial)\b", re.I)
# A verb or adjective headword ends in 다. The few that do not and are words
# in their own right; every other one is a conjugated form (하지만, 가).
NATIVE_ODD_VERBS = {"별로", "드림", "롱", "졸귀", "까비"}
# hangul -> {pos: [stub glosses dropped]}, so the emit step can count the
# rows and headwords the rule removed outright.
stub_senses = {}
stub_sense_count = 0


def is_inflected_stub(gloss) -> bool:
    """True for "informal polite present exclamatory form of 하다" and
    "topic-marked form of 나"; False for "Pyongan form of 좋다", "contraction
    of 그러하나" and "alternative form of 국민"."""
    g = str(gloss or "")
    return bool(RE_STUB_FORM_OF.search(g) and RE_STUB_TERM.search(g))
# Lemma frequency for deconjugation (SPEC "Lemma frequency (build)"): a
# verb or adjective lemma is as common as the sum of its conjugation
# forms in the subtitle list, since the dictionary form itself is rare in
# speech (먹다 barely appears; 먹어, 먹었어, 먹는 do). During the kaikki
# stream, lemma -> the hangul-only forms of its verb and adj entries
# that the subtitle list counts at all, so the set stays small (the
# extract carries about 89 forms per lemma, most of them formal endings
# no subtitle ever uses). Right after the stream, sum_lemma_forms()
# turns it into lemma -> summed count and drops the forms.
lemma_forms = {}
lemma_form_counts = {}
# The forms alone: a hanja word spelled like one is met as the verb (하고, 何故).
verb_forms = set()
# The subtitle counts the stream filters against: main() parses them
# before the stream and points this at the result.
subtitle_counts = {}

# Place-name lane (SPEC "Place names and origin markers"): hangul-only
# `name` entries whose categories place them. A category counts when the
# head of its name (before " in " / " of ") carries one of these words:
# "Cities in England", "Countries in Asia", "States of the United
# States", "Prefecture-level cities", "National capitals". Surnames,
# given names, dynasties and works never carry one.
PLACE_CAT_WORDS = {
    "countries", "cities", "towns", "villages", "capitals", "provinces",
    "states", "regions", "districts", "counties", "municipalities",
    "prefectures", "subdivisions", "rivers", "mountains", "islands",
    "seas", "lakes", "oceans", "deserts", "continents", "planets"}
PLACE_MIN_LEN, PLACE_MAX_LEN = 2, 8
PLACE_MIN_SUBS = 20        # subtitle count that attests a place on its own
PLACE_MAX_SUBS = 1000      # above this the hangul is a common word (가자)
# hangul -> [glosses] of place entries; only entries with a place category
# contribute, so 수 the Sui dynasty adds nothing to 수 the river if any.
place_entries = {}
# hangul headwords that are a Wiktionary inflected form of a non-name
# (지난 of 지나다, 기니 of 길다): never a place.
inflected_hangul = set()
# (hangul, POS) -> origin read off the extract's etymology templates, the
# source behind 우리말샘's word_type. None when the templates say nothing.
etym_origins = {}
ETYM_LOAN = {"bor", "bor+", "lbor", "lbor+", "slbor", "slbor+", "ubor",
             "ubor+", "borrowed", "transliteration"}
ETYM_INHERIT = {"inh", "inh+", "der", "der+", "inherited", "derived"}
ETYM_OLD_KOREAN = {"okm", "oko"}
ETYM_COMPOUND = {"com", "com+", "compound", "af", "affix", "suf", "suffix",
                 "pre", "prefix"}
# Places excluded by review, in the discipline of homographs.json: every hangul here
# must be a place the rules would otherwise admit, or the build aborts.
NOT_PLACE_OVERRIDES = {
    # User-reviewed 2026-09-05 from the two-syllable admit list: a nonstandard
    # spelling of Paris, and three names every reader will misread (mirror,
    # a girl's name, an apartment brand).
    "빠리", "미러", "순이", "자이",
}

# Names that are neither places nor people's given names (SPEC "Other
# spellings, short forms and names"): 크리스마스, 하느님, 셰익스피어.
NAME_POS = "proper"
NAME_MIN_LEN, NAME_MAX_LEN = 2, 10
RE_PERSON_NAME = re.compile(r"\b(?:given name|surname|family name|male name)", re.I)
# hangul -> [glosses], in extract order.
name_entries = {}
# Reviewed out, in the discipline of homographs.json: every hangul here must be a name
# the rules would otherwise admit.
NOT_NAME_OVERRIDES = {
    # A particle, a first name and an English word first; Wiktionary has Esau,
    # medieval Rus and a university abbreviation.
    "에서", "루시", "스카이",
    # A volleyball toss before it is a payment app.
    "토스",
    # First names Wiktionary does not label as such.
    "브라이언", "신시아", "시드",
}
# Names neither 우리말샘 nor the subtitle list has, and every reader does.
NAME_ALWAYS = {
    "카카오톡", "카톡", "닌텐도", "나무위키", "마인크래프트", "토트넘",
}

# Other spellings and short forms (same SPEC section): Wiktionary's "alt-of"
# senses, hangul -> [(pos, the full word, the meaning it names)], for the
# hangul with no entry of their own. Regional, North Korean and old forms are
# left out: a reader who selects 베리 means the berry, not Hamgyong's star.
alternatives = {}
ALT_SKIP_TAGS = {
    "Gyeongsang", "Jeolla", "Gangwon", "Yukjin", "Hamgyong", "Yanbian",
    "Chungcheong", "Jeju", "Pyongan", "Gyeonggi", "North-Korea", "Russia",
    "China", "US", "Canada", "Australia", "Northern", "North", "Southern",
    "Southwestern", "Northwestern", "Western", "Southeastern", "dialectal",
    "obsolete", "archaic", "dated", "historical", "literary", "poetic",
    "Leet", "romanization", "letter", "symbol", "morpheme", "hanja",
    "form-of", "misconstruction"}
NOT_ALTERNATIVES = {
    # The nominal form of 아니다 far more often than a short 아니면.
    "아님",
    # The runtime reads these as 이야기 and 이야기하다 already.
    "얘기", "얘기하다",
    # Rare variants whose forms are an everyday verb's: 싶어 is 싶다's, 그랬어
    # 그렇다's, 그는 the pronoun, 모는 몰다's.
    "싶으다", "그래다", "글다", "모다",
    # A bra inside 브라이언 and 브라운; 헤더 is a header, not 헤딩; 젓갈 is
    # salted seafood before it is a short 젓가락.
    "브라", "헤더", "젓갈",
}

RE_HANGUL_ANY = re.compile(r"[가-힣]")

# Hybrid parts (SPEC "Whole-word native precedence and hybrid parts"): the
# 우리말샘 origin segments of a 혼종어 headword, walked against the headword.
# A 한자 segment consumes one syllable per character; a 고유어 or 외래어
# segment must match the headword literally at that position. Parts are
# emitted only when the walk consumes the headword exactly. Any other
# language_type yields none: a loan segment carries the source spelling
# ("guard" typed 영어), never hangul, so a loan-bearing hybrid has no parts.
PART_HANGUL_TYPES = frozenset({"고유어", "외래어"})
# Band for the verify check; measured 2026-09-05.
PARTS_LOW = 1000


def hybrid_parts(hangul, segments):
    """-> (parts, None), or (None, reason) when the walk fails."""
    parts = []
    pos = 0
    for orig, ltype in segments:
        seg = RE_WS.sub("", unicodedata.normalize("NFC", orig or ""))
        if not seg:
            return None, "empty segment"
        if ltype == "한자":
            if not all_han(seg):
                return None, "non-hanja text in a 한자 segment"
            syl = hangul[pos:pos + len(seg)]
            if len(syl) < len(seg):
                return None, "hanja segment overruns the headword"
            parts.append({"hanja": seg, "hangul": syl})
        elif ltype in PART_HANGUL_TYPES:
            if not hangul.startswith(seg, pos):
                return None, "%s segment does not match the headword" % ltype
            parts.append({"hangul": seg})
        else:
            return None, "language_type " + (ltype or "(none)")
        pos += len(seg)
    if pos != len(hangul):
        return None, "segments end before the headword does"
    return parts, None


# Mixed forms (SPEC "MIXED-FORM ADMISSION"): (hangul, POS) -> the hanja-
# tagged forms of a Wiktionary lemma that mix han characters and hangul
# (工夫하다, 全혀, 先生님), in extract order. Such a lemma is a hybrid; a
# form that is all han means Sino-Korean and keeps the lemma out.
mixed_forms = {}
# (hangul, POS) -> for each gloss list of native_entries, in the same order,
# (the mixed forms of its entry, its origin). An entry without a tagged form
# mostly has one in its etymology (지원(支援) + -하다).
entry_forms = {}
# What was read by hand (SPEC "A row for each word").
with open(os.path.join(HERE, "native_rows.json"), encoding="utf-8") as _fh:
    NATIVE_ROWS = json.load(_fh)
RE_HAN_RUN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff"
                        r"\U00020000-\U0003134f]+|[가-힣]+")


def mixed_form_segments(form):
    """A mixed form as hybrid_parts segments: han runs typed 한자, hangul
    runs typed 고유어. Affix hyphens and spaces are dropped; any other
    character (a digit, a Latin letter) yields None."""
    form = re.sub(r"[-\s]", "", form)
    segs = []
    pos = 0
    for m in RE_HAN_RUN.finditer(form):
        if m.start() != pos:
            return None
        run = m.group()
        segs.append((run, "한자" if all_han(run) else "고유어"))
        pos = m.end()
    if pos != len(form) or not segs:
        return None
    return segs


def mixed_form_parts(hangul, forms, words_out):
    """Parts from the first mixed form that walks, taking the forms in
    words.json frequency order of their hanja stem (SPEC "DOMINANT
    HOMOGRAPH", applied to a lemma with several forms: 始作하다 before
    詩作하다), else extract order. -> (parts, None) or (None, reason)."""
    def rank(item):
        i, form = item
        segs = mixed_form_segments(form) or ()
        stem = urimalsaem.hanja_stem(segs)
        f = [x["f"] for x in words_out.get(stem, ()) if "f" in x]
        return (min(f) if f else urimalsaem.FREQ_UNRANKED, i)

    why = "no mixed form"
    for _, form in sorted(enumerate(forms), key=rank):
        segs = mixed_form_segments(form)
        if segs is None:
            why = "mixed form has other characters"
            continue
        parts, why = hybrid_parts(hangul, segs)
        if parts:
            return parts, None
    return None, why


def stem_of(form):
    """The hanja of a mixed form: 支援 of 支援하다."""
    return "".join(c for c in form if is_han(c))


def etym_forms(o, hangul):
    """The mixed forms an entry's etymology states: 지원(支援) + -하다 gives
    支援하다. Only a compound that spells the whole headword counts."""
    for t in o.get("etymology_templates") or []:
        if (t.get("name") or "") not in ETYM_COMPOUND:
            continue
        args = t.get("args") or {}
        form = ""
        for i in range(2, 10):
            part = str(args.get("alt%d" % (i - 1)) or args.get(str(i)) or "")
            part = re.sub(r"<[^>]*>|#.*$|^\^", "", part)
            inside = re.search(r"[(（]([^()（）]+)[)）]", part)
            form += inside.group(1) if inside and is_han(inside.group(1)[0]) else part
        form = re.sub(r"[-\sㅅ]", "", form)       # the ㅅ between two nouns
        if stem_of(form) and hybrid_parts(hangul, mixed_form_segments(form) or ())[0]:
            return [form]
    return []


def add_read_words():
    """Put the words native_rows.json gives in full among Wiktionary's, and
    stop at an entry of `words` or `first` that changes nothing."""
    idle = []
    for hangul, rows in NATIVE_ROWS["words"].items():
        if hangul in native_entries:
            idle.append("words " + hangul)
        for pos, (form, glosses) in rows.items():
            native_entries.setdefault(hangul, {})[pos] = [glosses]
            entry_forms[hangul, pos] = [([form] if form else [], None)]
            if form:
                mixed_forms[hangul, pos] = [form]
    for hangul, first in NATIVE_ROWS["first"].items():
        have = [pos for pos, lists in native_entries.get(hangul, {}).items() if any(lists)]
        if first not in have or first == min(have):
            idle.append("first " + hangul)
    if idle:
        raise SystemExit("native_rows.json: nothing to do for " + ", ".join(idle))


def split_entries(hangul, pos, lists, canonical):
    """The words behind one headword and part of speech -> [(forms, gloss
    lists)]. 지원하다 is 支援 and 志願: entries with different hanja are
    different words, and so is an entry without hanja beside one with it."""
    key = "%s|%s" % (hangul, pos)
    by_stem = {}
    for glosses, (forms, _) in zip(lists, entry_forms[hangul, pos]):
        if glosses:
            stem = canonical(stem_of(forms[0])) if forms else ""
            by_stem.setdefault(stem, (forms, []))[1].append(glosses)
    read = NATIVE_ROWS["senses"].get(key)
    if read:
        have = [g for _, own in by_stem.values() for lst in own for g in lst]
        if sorted(have) != sorted(g for own in read.values() for g in own):
            raise SystemExit("native_rows.json, senses %s: the meanings are %s"
                             % (key, have))
        if {s: [g for lst in own for g in lst] for s, (_, own) in by_stem.items()} == {
                "" if s == hangul else s: own for s, own in read.items()}:
            raise SystemExit("native_rows.json, senses %s: as Wiktionary has it" % key)
        by_stem = {("" if s == hangul else s): (
            [hangul if s == hangul else s + hangul[len(s):]], [own])
            for s, own in read.items()}
    if len(by_stem) < 2 or not any(by_stem):
        return [(None, lists)]
    return list(by_stem.values())


def row_hanja(row):
    """The hanja a native.json row shows: 支援, or "" for a native word."""
    return "".join(p.get("hanja", "") for p in row.get("parts", ()))


def ko_keys(hangul, pos):
    """The 우리말샘 keys a native.json row reads, in POS_MAP's order."""
    keys = ["%s|%s" % (hangul, u) for u, n in urimalsaem.POS_MAP.items() if n == pos]
    if pos == NAME_POS and hangul not in urimalsaem.NAME_OTHER_WORD:
        keys.append(hangul + "|명사")
    return keys


def split_rows(native_words, ko_inter, words_out, canonical, own_shapes):
    """Give the rows split_entries made their origin, hanja and Korean
    definition, and put the everyday word first: a word 우리말샘 has, in the
    order homographs.json gives the hanja, then the headword pick_dominant
    chose, then Wiktionary's order. -> {(hangul, pos)}, {definition key:
    (hanja, [(우리말샘 key, rows)])}. The first row's key is 지원하다|verb, a
    later one's has its hanja (지원하다|verb|志願), or nothing after the last
    bar for a native word."""
    done, defs = set(), {}
    idle = set(NATIVE_ROWS["order"])
    for hangul, rows in native_words.items():
        for pos in sorted({r["pos"] for r in rows if "forms" in r}):
            key = "%s|%s" % (hangul, pos)
            heads = [(canonical(urimalsaem.hanja_stem(segs)), k, i, wtype, segs)
                     for k in ko_keys(hangul, pos)
                     for i in ko_inter["native_ranks"].get(k, ())
                     for wtype, segs, _ in (ko_inter["native_heads"][k][i],)]
            chosen = next((canonical(urimalsaem.hanja_stem(
                ko_inter["native_segments"].get(k, ()))) for k in ko_keys(hangul, pos)
                if k in ko_inter["native_types"]), None)
            words = []
            for i, r in enumerate(r for r in rows if r["pos"] == pos):
                forms = r.pop("forms")
                stems = [canonical(stem_of(f)) for f in forms] or [""]
                found = [h for h in heads if h[0] in stems]
                if stems[0]:
                    r["origin"] = "hybrid"
                    parts = next(filter(None, (hybrid_parts(hangul, h[4])[0]
                                               for h in found)), None) or \
                        mixed_form_parts(hangul, forms, words_out)[0]
                    if not parts:
                        raise SystemExit("%s: no parts from %s" % (key, forms))
                    r["parts"] = own_shapes(parts)
                    sound = next(p["hangul"] for p in parts if "hanja" in p)
                    lead = LEADS.get(sound, ())
                else:
                    origin = "native" if forms else next(
                        (urimalsaem.WORD_TYPE_ORIGIN.get(h[3]) for h in found),
                        None) or next((o for f, o in entry_forms[hangul, pos]
                                       if not f and o in ("native", "loan")), None)
                    if origin:
                        r["origin"] = origin
                    lead = ()
                stem = next((h[0] for h in found), stems[0])
                words.append((not found, lead.index(stem) if stem in lead else 99,
                              stem != chosen, i, stem, r, found))
            words.sort(key=lambda w: w[:4])
            read = NATIVE_ROWS["order"].get(key, "").split()
            if read:
                have = [w[4] or hangul for w in words]
                if sorted(have) != sorted(read):
                    raise SystemExit("native_rows.json, order %s: the words are %s"
                                     % (key, have))
                if have != read:
                    idle.discard(key)
                words.sort(key=lambda w: read.index(w[4] or hangul))
            at = next(i for i, r in enumerate(rows) if r["pos"] == pos)
            rows[at:at + len(words)] = [w[5] for w in words]
            for n, (_, _, _, _, stem, r, found) in enumerate(words):
                own = {}
                for _, k, i, _, _ in found:
                    own.setdefault(k, []).extend(
                        d[:2] for d in ko_inter["native_all"][k] if d[2] == i)
                defs[key + "|" + row_hanja(r) if n else key] = (stem, list(own.items()))
            done.add((hangul, pos))
    if idle:
        raise SystemExit("native_rows.json, order: nothing to do for "
                         + " ".join(sorted(idle)))
    return done, defs


def etym_origin_of(o):
    """Origin of an entry from its etymology templates, else None. A
    borrowing template wins over an inheritance from Middle or Old Korean,
    which wins over a compound of a hanja part and a hangul-only part
    (가공(加工) + -되다). ko-etym-native is Wiktionary's own native-word
    box (a Middle Korean attestation), counted as native."""
    seen_native = seen_hybrid = False
    for t in o.get("etymology_templates") or []:
        name = t.get("name") or ""
        args = t.get("args") or {}
        if name in ETYM_LOAN:
            return "loan"
        if name == "ko-etym-native" or (
                name in ETYM_INHERIT
                and str(args.get("2") or "") in ETYM_OLD_KOREAN):
            seen_native = True
        elif name in ETYM_COMPOUND:
            parts = [re.sub(r"<[^>]*>|#.*$", "", str(args.get(str(i)) or ""))
                     for i in range(2, 8)]
            han = any(any(is_han(c) for c in x) for x in parts)
            hangul = any(RE_HANGUL_ANY.search(x)
                         and not any(is_han(c) for c in x) for x in parts)
            if han and hangul:
                seen_hybrid = True
    if seen_native:
        return "native"
    if seen_hybrid:
        return "hybrid"
    return None


def note_etym_origin(o, hangul, pos):
    if etym_origins.get((hangul, pos)) is None:
        etym_origins[(hangul, pos)] = etym_origin_of(o)


def is_place_entry(o):
    cats = list(o.get("categories") or [])
    for s in o.get("senses") or []:
        cats.extend(s.get("categories") or [])
    for c in cats:
        name = c.get("name") if isinstance(c, dict) else c
        head = re.split(r" in | of ", str(name or ""), 1)[0]
        words = set(re.split(r"[\s-]+", head.lower()))
        if words & PLACE_CAT_WORDS:
            return True
    return False


def collect_place(o, hangul):
    """Place candidates from `name` entries (no hanja form, see
    handle_word_entry). Filtering against words.json, native.json, the
    inflected forms and the subtitle counts happens in main once those
    exist; here only the entry's own shape is judged."""
    if not (PLACE_MIN_LEN <= len(hangul) <= PLACE_MAX_LEN):
        return
    if not is_place_entry(o):
        return
    glosses = place_entries.setdefault(hangul, [])
    for s in o.get("senses") or []:
        tags = set(s.get("tags") or [])
        if tags & NATIVE_SKIP_SENSE or s.get("alt_of") or s.get("form_of"):
            continue
        gl = s.get("glosses") or []
        if not gl or RE_SKIP_GLOSS.match(gl[-1] or ""):
            continue
        push_gloss(glosses, clean_gloss(gl[-1]), 2)
    note_etym_origin(o, hangul, "name")



def collect_name(o, hangul):
    """The other `name` entries: holidays, gods, books, companies, historical
    people. Place entries have their own lane; a given name or a surname
    (헨리) says nothing the reader did not know."""
    if not (NAME_MIN_LEN <= len(hangul) <= NAME_MAX_LEN) or is_place_entry(o):
        return
    cats = list(o.get("categories") or [])
    for s in o.get("senses") or []:
        cats.extend(s.get("categories") or [])
    labels = [str((c.get("name") if isinstance(c, dict) else c) or "") for c in cats]
    if any(RE_PERSON_NAME.search(x) for x in labels):
        return
    glosses = []
    for s in o.get("senses") or []:
        tags = set(s.get("tags") or [])
        gl = s.get("glosses") or []
        if (not gl or RE_PERSON_NAME.search(gl[-1] or "")
                or tags & (NATIVE_SKIP_SENSE | {"derogatory", "offensive", "Leet"})
                or s.get("alt_of") or s.get("form_of")
                or RE_SKIP_GLOSS.match(gl[-1] or "")
                or not re.search("[A-Za-z]", gl[-1] or "")):
            continue
        push_gloss(glosses, clean_gloss(gl[-1]), 2)
    if glosses:
        known = name_entries.setdefault(hangul, [])
        for g in glosses:
            push_gloss(known, g, 2)
        note_etym_origin(o, hangul, NAME_POS)


def collect_alternative(o, hangul):
    """Another spelling or a short form of a word: 갖다 of 가지다, 케익 of
    케이크. One syllable is left to the runtime's own contractions."""
    pos = o.get("pos") or ""
    if len(hangul) < 2 or not (pos in NATIVE_POS or pos == "name"):
        return
    if pos in ("verb", "adj") and not hangul.endswith("다"):
        return
    for s in o.get("senses") or []:
        tags = set(s.get("tags") or [])
        if "alt-of" not in tags or tags & ALT_SKIP_TAGS:
            continue
        targets = s.get("alt_of") or []
        extra = str(targets[0].get("extra") or "") if len(targets) == 1 else "+"
        # Short for several words (담주, 다음 + 주): no one word says it.
        if "+" in extra:
            continue
        full = str(targets[0].get("word") or "").strip()
        known = alternatives.setdefault(hangul, [])
        if is_hangul(full) and full != hangul and full not in [k[1] for k in known if k[0] == pos]:
            known.append((pos, full, " ".join(re.findall("“([^”]*)”", extra))))


def add_names(native_words, by_hangul, ko_keys, freq):
    """Admit name_entries into native_words -> sorted admitted hangul."""
    admitted = []
    for hangul in sorted(name_entries):
        if hangul in by_hangul or hangul in native_words or hangul in inflected_hangul:
            continue
        if not (hangul + "|명사" in ko_keys
                or hangul + "|" + urimalsaem.NAME_POS in ko_keys
                or hangul + "|" + urimalsaem.PLACE_POS in ko_keys
                or freq.get(hangul) or hangul in NAME_ALWAYS):
            continue
        admitted.append(hangul)
    dead = NOT_NAME_OVERRIDES - set(admitted)
    if dead:
        raise SystemExit("dead not-name override(s): " + " ".join(sorted(dead)))
    admitted = [h for h in admitted if h not in NOT_NAME_OVERRIDES]
    for hangul in admitted:
        native_words[hangul] = [{"pos": NAME_POS, "glosses": name_entries[hangul]}]
    return admitted


def add_alternatives(native_words, by_hangul, words_out):
    """Give each alternative a row of its own, with the full word's meanings
    and `alt` naming it -> sorted admitted hangul."""
    full_words = dict(native_words)
    admitted = []
    for hangul in sorted(alternatives):
        if hangul in full_words or hangul in by_hangul or hangul in NOT_ALTERNATIVES:
            continue
        rows = []
        for pos, full, meant in alternatives[hangul]:
            own = full_words.get(full, ())
            src = [r for r in own if r["pos"] == pos] or list(own[:1])
            if src:
                pos = src[0]["pos"]
                glosses = [g for r in src for g in r["glosses"]]
            else:
                # A hanja word: 챙피 is 창피, 猖披.
                glosses = next((s["glosses"] for sp in by_hangul.get(full, ())
                                for s in words_out[sp]
                                if s["hangul"] == full and s["glosses"]), ())
            # The sense Wiktionary names first: 바램 is 바람 the hope, not the wind.
            meant = set(re.findall("[a-z]{4,}", meant.lower()))
            glosses = sorted(glosses, key=lambda g: not meant & set(
                re.findall("[a-z]{4,}", g.lower())))
            if glosses and not any(r["pos"] == pos for r in rows):
                rows.append({"pos": pos, "glosses": list(glosses), "alt": full})
        if rows:
            native_words[hangul] = rows
            admitted.append(hangul)
    return admitted


stats = {"lines": 0, "parsed": 0, "char_senses": 0, "alt_senses": 0,
         "examples": 0, "hanja_headwords": 0}

HANGUL_RUN = re.compile(r"[가-힣]+")
REL_KEYS = ("derived", "synonyms", "related", "antonyms",
            "hypernyms", "hyponyms", "coordinate_terms")


def collect_signals(o):
    """Corpus-frequency and inbound-link counts, gathered over every ko entry."""
    for s in o.get("senses") or []:
        for ex in s.get("examples") or []:
            t = ex.get("text")
            if not t:
                continue
            stats["examples"] += 1
            for run in HANGUL_RUN.findall(t):
                n = len(run)
                for size in (2, 3, 4):
                    for i in range(0, n - size + 1):
                        ngram_freq[run[i:i + size]] += 1
        for key in REL_KEYS:
            for d in s.get(key) or []:
                _note_ref(d)
    for key in REL_KEYS:
        for d in o.get(key) or []:
            _note_ref(d)


def _note_ref(d):
    raw = (d.get("word") or "").strip()
    w = raw.split("(")[0].strip()
    if is_hangul(w) and len(w) >= 2:
        inbound[w] += 1
    alt = (d.get("alt") or "").strip()
    if not (len(alt) >= 2 and all_han(alt)) and "(" in raw:
        m = RE_PARENED.match(raw)                             # "견공(犬公)"
        if m and len(m.group(2)) >= 2 and all_han(m.group(2)):
            alt, w = m.group(2), m.group(1).strip()
    if len(alt) >= 2 and all_han(alt):
        alt_inbound[alt] += 1
        # a (hangul, hanja) pair asserted anywhere in Wiktionary is a real
        # sino-Korean word even when it has no page of its own
        if is_hangul(w):
            gloss = clean_gloss(d.get("english") or d.get("translation") or "")
            prev = rel_pairs.get((alt, w))
            if prev is None or (gloss and not prev):
                rel_pairs[(alt, w)] = gloss


# Wiktionary writes some words with another word's hanja (무채색 with 有彩色,
# 국화 with 蘭草). pipeline/pairs.json says what each should be, or that an odd
# sound is right (SPEC "Words whose hanja is another word's").
with open(os.path.join(HERE, "pairs.json"), encoding="utf-8") as _fh:
    PAIRS = json.load(_fh)
PAIRS_DROP = {p for pairs in PAIRS["drop"].values() for p in pairs}
PAIRS_KEEP = {p for pairs in PAIRS["keep"].values() for p in pairs}
pairs_used = set()


def settle_pair(form, hangul):
    """(form, hangul) as pairs.json corrects it, or None to drop it. A
    corrected form may hold hangul (椰子나무), or be hangul alone (대충)."""
    pair = "%s %s" % (form, hangul)
    if pair in PAIRS_DROP:
        pairs_used.add(pair)
        return None
    if pair in PAIRS["correct"]:
        pairs_used.add(pair)
        return tuple(PAIRS["correct"][pair].split(" "))
    return form, hangul


def moved_words(words_out, native_words):
    """Old key -> where a word pairs.json corrected is now, for the words
    saved under the old one: a key of words.json, or n: and a native word."""
    moved, lost = {}, []
    for pair, now in PAIRS["correct"].items():
        old = pair.split(" ")[0]
        if old in words_out:
            continue
        form, hangul = now.split(" ")
        if form in words_out:
            moved[old] = form
        elif hangul in native_words:
            moved[old] = "n:" + hangul
        else:
            lost.append(now)
    log("  words filed under another key than before: %d%s"
        % (len(moved), "; in no table any more: " + ", ".join(lost) if lost else ""))
    return moved


def get_char(c):
    e = chars.get(c)
    if e is None:
        e = {"eumhun": {}, "readings": [], "glosses": [], "notes": [],
             "sounds_of": {}, "derived": []}
        chars[c] = e
    return e


def note_alt(variant: str, target: str, prio: int):
    if not one_han(variant) or not one_han(target) or variant == target:
        return
    cur = wiki_alt.get(variant)
    if cur is None or prio < cur[1]:
        wiki_alt[variant] = (target, prio)


def add_reading(e, eum):
    """A hanja reading is exactly one hangul syllable."""
    eum = strip_markers(eum)
    if len(eum) == 1 and is_hangul(eum):
        push_unique(e["readings"], eum, 8)


# wiktextract passes template markers through verbatim. '^' is a capitalization
# flag, not content: 韓 arrives as both '한국(韓國) 한' and '^한국(韓國) 한', which
# must normalize to one pair. '-' marks a morpheme boundary ('사람-의 성(姓)').
RE_WIKT_MARKER = re.compile(r"^[\^\-\*]+")


def strip_markers(s):
    return RE_WIKT_MARKER.sub("", str(s or "")).strip()


def clean_hun(hun):
    """'^한국(韓國)' -> '한국';  '사람-의 성(姓)' -> '사람의 성'."""
    h = strip_markers(hun).replace("-", "").strip()
    h = re.sub(r"\s*\([^)]*\)", "", h)
    return RE_WS.sub(" ", h).strip()


# A hangeul/eumhun template arg can pack several values:
#   '설, 세, 열'      three readings
#   '륜>윤'           initial-sound alternation - BOTH are valid readings
#   '벼슬 위; 다리미 울'  two full hun+eum pairs
RE_READING_SEP = re.compile(r"[,、;>/]")


def split_readings(value):
    return [p.strip() for p in RE_READING_SEP.split(str(value or "")) if p.strip()]


def add_eumhun_or_reading(e, chunk):
    """'나라 국' -> hun+eum pair;  '국' -> bare reading."""
    toks = chunk.split()
    if len(toks) >= 2:
        add_eumhun(e, " ".join(toks[:-1]), toks[-1])
    elif toks:
        add_reading(e, toks[0])


def add_eumhun(e, hun, eum):
    hun = clean_hun(hun)
    eum = strip_markers(eum)
    if len(eum) != 1 or not is_hangul(eum):
        return
    # "메/뫼 산", "멀, 에돌 우": two names written as one.
    for hun in re.split(r"\s*[/,]\s*", hun):
        if not RE_HANGUL_ANY.search(hun):
            continue
        key = hun + " " + eum
        if key not in e["eumhun"]:
            e["eumhun"][key] = {"hun": hun, "eum": eum}
    add_reading(e, eum)


def read_names(e, o):
    """The names and readings one Wiktionary entry states."""
    # eumhun from forms tagged "eumhun" ("나라 국")
    for f in o.get("forms") or []:
        tags = f.get("tags") or []
        form = str(f.get("form") or "").strip()
        if "eumhun" in tags and form:
            parts = form.split()
            if len(parts) >= 2:
                add_eumhun(e, " ".join(parts[:-1]), parts[-1])
            elif parts:
                add_reading(e, parts[0])
        elif "hangeul" in tags and form:
            # eum-only hanja pages (ko-hanja|복 / ko-hanja/old) expand the
            # reading into forms tagged "hangeul" instead of "eumhun".
            for part in split_readings(form):
                add_eumhun_or_reading(e, part)

    # head templates: ko-hanja|hun|eum, ko-hanja|eum, ko-hanja/old|hangeul=...
    for h in o.get("head_templates") or []:
        if not str(h.get("name") or "").startswith("ko-hanja"):
            continue
        args = h.get("args") or {}
        a1, a2, a3 = args.get("1"), args.get("2"), args.get("3")
        if a1 and a2 and a3:
            add_eumhun(e, a2, a3)          # {dict form, hun, eum} e.g. 小
        elif a1 and a2:
            add_eumhun(e, a1, a2)          # hun + eum
        elif a1:
            add_reading(e, str(a1).strip())  # eum only
        for part in split_readings(args.get("hangeul")):
            add_eumhun_or_reading(e, part)
        for chunk in split_readings(args.get("eumhun")):
            add_eumhun_or_reading(e, chunk)


def handle_character_entry(o):
    c = o.get("word") or ""
    if not one_han(c):
        return
    senses = o.get("senses") or []

    # wiktextract renders "hanja form of <reading>" two different ways:
    #   tags ["form-of","hanja"] + form_of[{word: "국"}]      (國)
    #   tags ["alt-of","hanja"]  + alt_of [{word: "문"}]      (文, 金, 小, 中, 時)
    # Only a pointer whose target is itself a *Han character* is a real
    # variant link ("alternative form of 國"); a hangul target is the
    # character's Korean reading, i.e. a genuine definition sense.
    real = []
    for s in senses:
        tags = s.get("tags") or []
        han_targets = [(a.get("word") or "").strip()
                       for a in (s.get("alt_of") or [])]
        han_targets = [t for t in han_targets if one_han(t)]
        said = RE_VARIANT_TEXT.match((s.get("glosses") or [""])[-1])
        if said and one_han(said.group(1)):
            tags, han_targets = ["alt-of"], [said.group(1)]
        if han_targets and ("alt-of" in tags or "alternative" in tags):
            for t in han_targets:
                note_alt(c, t, PRIO_KO_ALT)
                stats["alt_senses"] += 1
        else:
            real.append(s)

    # canonical pages list their variants under forms tagged "alternative": invert
    for f in o.get("forms") or []:
        tags = f.get("tags") or []
        form = (f.get("form") or "").strip()
        if ("alternative" in tags or "alt-of" in tags) and one_han(form):
            note_alt(form, c, PRIO_KO_FORMS)

    if not real:
        return  # pure alt-form page

    stats["char_senses"] += len(real)
    e = get_char(c)

    read_names(e, o)
    # The sound this entry is about: 귀 for the first of 龜's three.
    own = {"eumhun": {}, "readings": []}
    read_names(own, o)
    own = {x["eum"] for x in own["eumhun"].values()} or set(own["readings"])

    # readings from the pronunciation block
    for s in o.get("sounds") or []:
        add_reading(e, s.get("hangeul") or "")

    for s in real:
        # "hanja form of 균 (“crack”)" names the sound itself. An entry with two
        # sounds and no such word does not say which one a meaning goes with.
        sounds = {fo.get("word") for fo in (s.get("form_of") or []) + (s.get("alt_of") or [])
                  if len(fo.get("word") or "") == 1 and is_hangul(fo["word"])}
        sounds = sounds or (own if by_reading.one_sound(own) else set())
        texts = s.get("glosses") or []
        form = RE_HANJA_FORM_TEXT.match(RE_WS.sub(" ", texts[-1])) if texts else None
        got = False
        # both spellings of the same idea: form_of and (hangul-target) alt_of
        for fo in (s.get("form_of") or []) + (s.get("alt_of") or []):
            w = fo.get("word") or ""
            if len(w) == 1 and is_hangul(w):
                push_unique(e["readings"], w, 8)
            g = clean_char_gloss(form.group(1) if form else fo.get("extra"))
            if g and re.search(r"[A-Za-z]", g):
                push_char_gloss(e, g, sounds)
                got = True
        if not got:
            for g in texts:
                cg = clean_char_gloss(g)
                if cg and re.search(r"[A-Za-z]", cg):
                    push_char_gloss(e, cg, sounds)

        # curated compound list straight off the Wiktionary hanja page
        for d in s.get("derived") or []:
            hangul = (d.get("word") or "").strip()
            hanja = (d.get("alt") or "").strip()
            gloss = clean_gloss(d.get("english") or d.get("translation") or "")
            m = RE_PARENED.match(hangul)              # e.g. "견공(犬公)"
            if not hanja and m:
                hangul, hanja = m.groups()
            hanja, hangul = settle_pair(hanja, hangul) or ("", "")
            if len(hanja) >= 2 and all_han(hanja) and c in hanja:
                e["derived"].append({
                    "hangul": hangul if is_hangul(hangul) else "",
                    "hanja": hanja,
                    "gloss": gloss,
                })


def word_score(o) -> float:
    """Richness proxy for 'how common / well attested is this word'."""
    s = 0.0
    senses = o.get("senses") or []
    s += min(len(senses), 6) * 1.0
    for sn in senses:
        s += min(len(sn.get("examples") or []), 4) * 0.5
        s += min(len(sn.get("synonyms") or []), 6) * 0.25
        s += min(len(sn.get("antonyms") or []), 6) * 0.25
        s += min(len(sn.get("related") or []), 8) * 0.15
        s += min(len(sn.get("derived") or []), 12) * 0.3
        s += min(len(sn.get("hypernyms") or []), 6) * 0.2
    s += min(len(o.get("translations") or []), 20) * 0.5
    s += min(len(o.get("derived") or []), 12) * 0.3
    s += min(len(o.get("related") or []), 8) * 0.15
    if o.get("etymology_text"):
        s += 1.0
    if o.get("sounds"):
        s += 0.5
    if o.get("descendants"):
        s += 0.5
    return s


def handle_word_entry(o):
    if o.get("pos") in ("character", "romanization"):
        return
    # A term of several words is kept without its spaces when it is all hanja
    # (국제 통화 기금, 國際通貨基金): that is how a page may write it, and with
    # the spaces the reader is looking at three words.
    word = o.get("word") or ""
    hangul = word.replace(" ", "")
    if not is_hangul(hangul):
        return
    if o.get("pos") != "name" and hangul == word:
        for s in o.get("senses") or []:
            if "form-of" in (s.get("tags") or []) or s.get("form_of"):
                inflected_hangul.add(hangul)
                break

    spellings = set()
    for f in o.get("forms") or []:
        if "hanja" not in (f.get("tags") or []):
            continue
        # a single form may carry several spellings: "美國/米國"
        for part in re.split(r"[,/]", str(f.get("form") or "")):
            form = part.replace(" ", "")
            if len(form) >= 2 and all_han(form):
                spellings.add(form)
    if not spellings:
        # fall back to the head template arg (ko-noun|hanja=...)
        for h in o.get("head_templates") or []:
            v = (h.get("args") or {}).get("hanja")
            if v:
                for part in re.split(r"[,/]", str(v)):
                    form = part.replace(" ", "")
                    if len(form) >= 2 and all_han(form):
                        spellings.add(form)
    if hangul != word:
        spellings = {form for form in spellings if len(form) == len(hangul)}
        if not spellings:
            return
    settled = [settle_pair(form, hangul) for form in sorted(spellings)]
    pairs = [p for p in settled if p and all_han(p[0])]
    mixed = [p[0] for p in settled if p and not all_han(p[0])]
    if spellings and not pairs and not mixed:
        return
    if not pairs:
        # no hanja at all: a native word competing for this hangul reading
        if any(s.get("glosses") for s in (o.get("senses") or [])):
            native_hangul.add(hangul)
        collect_alternative(o, hangul)
        if o.get("pos") == "name":
            collect_place(o, hangul)
            collect_name(o, hangul)
        else:
            collect_native(o, hangul, mixed)
        return

    glosses = []
    fallback = []
    for s in o.get("senses") or []:
        if "no-gloss" in (s.get("tags") or []):
            continue
        gl = s.get("glosses") or []
        if not gl:
            continue
        g = gl[-1]
        if RE_SKIP_GLOSS.match(g or ""):
            push_gloss(fallback, clean_gloss(g), 3)
            continue
        push_gloss(glosses, clean_gloss(g), WORD_GLOSSES_READ)
    if not glosses:
        glosses = fallback          # better a "form of" pointer than nothing
    # Entries with no usable gloss are still worth keeping: the popup can show
    # the hangul reading and the per-character breakdown.

    score = word_score(o)
    for sp, sound in pairs:
        add_word(sp, sound, glosses, score)


def collect_native(o, hangul, corrected=()):
    """native.json candidates, gathered on the same kaikki stream. The bar
    is quality, NOT frequency (SPEC: a cutoff was measured and rejected).
    An all-han hanja spelling means sino-Korean, words.json territory;
    the test is the "hanja" form tag, not the presence of han characters,
    because a native word may carry a rare untagged transcription (사랑's
    思郞, tagged "sometimes") that must not disqualify it. A hanja tag
    whose form mixes han and hangul (工夫하다) marks a hybrid instead
    (SPEC "MIXED-FORM ADMISSION"): the lemma is admitted and the form
    kept for its parts. `corrected` forms (pairs.json) replace the
    entry's own."""
    pos = o.get("pos") or ""
    if pos not in NATIVE_POS:
        return
    if (pos in ("verb", "adj") and not hangul.endswith("다")
            and hangul not in NATIVE_ODD_VERBS):
        return
    tagged = [str(f.get("form") or "") for f in o.get("forms") or []
              if "hanja" in (f.get("tags") or [])]
    for h in o.get("head_templates") or []:
        v = (h.get("args") or {}).get("hanja")
        if v:
            tagged.append(str(v))
    mixed = []
    for raw in corrected or tagged:
        for part in re.split(r"[,/]", raw):
            form = part.strip()
            has_han = any(is_han(c) for c in form)
            if (has_han and pos in ("verb", "adj") and all_han(form)
                    and len(form) < len(hangul)):
                form += hangul[len(form):]      # 체하다, given as 滯
            if has_han and not RE_HANGUL_ANY.search(form):
                return
            if has_han and form not in mixed:
                mixed.append(form)
    if mixed:
        known = mixed_forms.setdefault((hangul, pos), [])
        known.extend(f for f in mixed if f not in known)
    note_etym_origin(o, hangul, pos)
    # Entries whose senses all fail the bar leave an empty gloss list here;
    # the emit step drops those rather than shipping glossless rows.
    glosses = []
    native_entries.setdefault(hangul, {}).setdefault(pos, []).append(glosses)
    entry_forms.setdefault((hangul, pos), []).append(
        (mixed or etym_forms(o, hangul), etym_origin_of(o)))
    # The inflected-stub rule runs before the other sense filters, so the
    # stub counts logged at emit time are not muddied by senses the
    # quality bar would have skipped anyway.
    global stub_sense_count
    survivors = 0
    for s in o.get("senses") or []:
        gl = s.get("glosses") or []
        tags = set(s.get("tags") or [])
        # gl[-1] is the most specific level of a nested gloss, as in
        # handle_word_entry above.
        below_bar = (not gl or tags & NATIVE_SKIP_SENSE or s.get("alt_of")
                     or s.get("form_of") or RE_SKIP_GLOSS.match(gl[-1] or "")
                     or RE_SINO_SENSE.match(gl[-1] or ""))
        # A defined honorific or humble form is neither a pointer nor a stub
        # (드리다's "to present" is not the tense).
        defined_form = bool(gl and tags & HONORIFIC_TAGS
                            and RE_DEFINED_FORM.match(gl[-1] or "")
                            and not s.get("alt_of"))
        if defined_form:
            below_bar = False
        if gl and is_inflected_stub(gl[-1]) and not defined_form:
            stub_sense_count += 1
            # Only a sense the quality bar would have admitted is the
            # rule's own removal; one tagged form-of was never emitted.
            if not below_bar:
                push_gloss(stub_senses.setdefault(hangul, {})
                           .setdefault(pos, []), clean_gloss(gl[-1]), 3)
            continue
        survivors += 1
        # A usage example wiktextract nested as a gloss repeats its parent
        # over several lines (바지: "pants, trousers\n바지를 입다\n…").
        if (below_bar or (len(gl) > 1 and "\n" in (gl[0] or ""))
                or not re.search("[A-Za-z]", gl[-1] or "")):
            continue
        # The general sense, then the specific one under it: 쓰다 is "to use
        # (in general)" before it is "to spend".
        if len(gl) > 1:
            push_gloss(glosses, clean_gloss(gl[0]), 3)
        push_gloss(glosses, clean_gloss(gl[-1]), 3)
    # A stub entry is not a lemma: its forms (있어's own conjugations) must
    # not feed the lemma frequency, so the pass is reached only when at
    # least one sense got past the stub rule.
    if pos in ("verb", "adj") and survivors:
        collect_lemma_forms(o, hangul)


# Words a gloss is built with rather than from.
GLOSS_STOPWORDS = {
    "something", "someone", "somebody", "used", "make", "made", "with",
    "from", "into", "that", "this", "have", "having", "being", "especially",
    "usually", "synonym", "form", "such", "which", "when", "over", "more",
    "take", "give", "oneself", "one's", "etc", "state", "become", "without",
}

# The senses a native row shows: three, or four when four etymologies share
# the spelling (눈: eye, snow, graduation, bud).
RE_MINOR_SENSE = re.compile(
    r"name of the (?:Latin|Hangul)|\bdialect\b|^form of\b", re.I)
NATIVE_SENSES = 3
NATIVE_SENSES_MAX = 4


def merge_etymologies(lists):
    """One gloss list for a (headword, POS) out of its etymologies': the first
    sense of each, then the rest in order. Pooled in order alone, three
    senses of the eye left no room for snow."""
    # A letter's name, a dialect word and a bare cross-reference fill what
    # room the etymologies that define the headword leave.
    lists = [lst for lst in lists if lst]
    minor = [lst for lst in lists if RE_MINOR_SENSE.search(lst[0])]
    lists = [lst for lst in lists if lst not in minor]
    cap = min(max(NATIVE_SENSES, len(lists)), NATIVE_SENSES_MAX)
    out = []
    for lst in lists:
        push_gloss(out, lst[0], cap)
    for lst in lists:
        for g in lst[1:]:
            push_gloss(out, g, max(NATIVE_SENSES, len(out)))
    for lst in minor:
        for g in lst:
            push_gloss(out, g, max(NATIVE_SENSES, len(out)))
    return out


def collect_lemma_forms(o, hangul):
    """Keep the counted hangul-only conjugation forms of a verb or adj
    entry for the lemma frequency (SPEC "Lemma frequency (build)"). The
    lemma counts as one of its own forms. Forms are pooled per lemma
    across its entries, so 묻다 (ask, ㄷ-irregular: 물어) and 묻다 (bury,
    regular: 묻어) contribute the union of both tables once each."""
    seen = lemma_forms.setdefault(hangul, set())
    if subtitle_counts.get(hangul):
        seen.add(hangul)
    for f in o.get("forms") or []:
        form = str(f.get("form") or "")
        if is_hangul(form) and subtitle_counts.get(form):
            seen.add(form)


def sum_lemma_forms():
    """lemma_forms -> lemma_form_counts (lemma -> summed subtitle count of
    its distinct counted forms), then the forms are dropped. A lemma whose
    forms are all uncounted gets no entry, so it will carry no `f`."""
    n_forms = 0
    for lemma, forms in lemma_forms.items():
        total = sum(subtitle_counts[f] for f in forms)
        n_forms += len(forms)
        verb_forms.update(forms)
        if total:
            lemma_form_counts[lemma] = total
    lemma_forms.clear()
    return n_forms


def add_word(sp, hangul, glosses, score, hanja_page=False):
    """hanja_page marks a ROBUST entry living at the hanja-spelling title
    (大韓民國), as opposed to the usual hangul title (국민) or a mere
    'hanja form of X' soft-redirect stub. The UI uses it to point the word
    card's Wiktionary link at whichever page carries the real entry."""
    bucket = words.setdefault(sp, {})
    cur = bucket.get(hangul)
    if cur is None:
        bucket[hangul] = {"glosses": list(glosses), "score": score,
                          "hp": bool(hanja_page)}
    else:
        for g in glosses:
            push_gloss(cur["glosses"], g, WORD_GLOSSES_READ)
        cur["score"] = max(cur["score"], score)
        cur["hp"] = cur.get("hp", False) or bool(hanja_page)


def handle_hanja_headword_entry(o):
    """Entries whose *headword* is the hanja spelling (安全, 明日, 大韓民國).

    These are ordinary sino-Korean words written the other way round: the
    hangul reading sits in a form tagged "hangeul" and the sense reads
    'hanja form of 안전 (“safety”)'. They are a large slice of the dictionary
    and are missed entirely if you only look at hangul-headword entries.
    """
    sp = (o.get("word") or "").strip()
    if len(sp) < 2 or not all_han(sp):
        return

    hangul = ""
    for f in o.get("forms") or []:
        if "hangeul" in (f.get("tags") or []):
            cand = str(f.get("form") or "").replace(" ", "")
            if is_hangul(cand):
                hangul = cand
                break
    if not hangul:
        for h in o.get("head_templates") or []:
            cand = str((h.get("args") or {}).get("hangeul") or "").replace(" ", "")
            if is_hangul(cand):
                hangul = cand
                break
    if not hangul:
        return

    glosses = []
    for s in o.get("senses") or []:
        if "no-gloss" in (s.get("tags") or []):
            continue
        hit = False
        for fo in (s.get("form_of") or []) + (s.get("alt_of") or []):
            g = clean_char_gloss(fo.get("extra"))
            if g and re.search(r"[A-Za-z]", g):
                push_gloss(glosses, clean_gloss(g), WORD_GLOSSES_READ)
                hit = True
        if not hit:
            for g in s.get("glosses") or []:
                cg = clean_char_gloss(g)
                if cg and re.search(r"[A-Za-z]", cg):
                    push_gloss(glosses, clean_gloss(cg), WORD_GLOSSES_READ)

    stats["hanja_headwords"] += 1
    # hanja_page unconditionally: even when the Korean section is only a
    # "hanja form of X" stub, the hanja-titled page carries the Chinese and
    # Japanese entries for the same spelling — the cross-language content is
    # the point of linking there (user decision, 2026-08-16). Words only ever
    # seen via hangul headwords keep hangul links: their hanja page may not
    # exist at all.
    pair = settle_pair(sp, hangul)
    if pair and all_han(pair[0]):
        add_word(*pair, glosses, word_score(o), hanja_page=True)


def parse_kaikki(path):
    """Stream the JSONL line by line; the file is never loaded whole.

    Characters filed as words ADDENDUM (2026-11-03): a single-character
    entry filed under another part of speech but carrying an eumhun form
    (腦 is a noun, "hanja form of 뇌", eumhun 머릿골 뇌) is held back, and
    goes to the character handler once the dump is read, when no entry
    filed as a character exists for it."""
    held = []
    filed_as_character = set()
    with open(path, "rb", buffering=1 << 20) as fh:
        for line in fh:
            stats["lines"] += 1
            if stats["lines"] % 20000 == 0:
                log("  ... %s lines" % format(stats["lines"], ","))
            if not line.startswith(b"{"):
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            if o.get("lang_code") != "ko":
                continue
            stats["parsed"] += 1
            collect_signals(o)
            pos = o.get("pos")
            if pos == "character":
                filed_as_character.add((o.get("word") or "").strip())
                handle_character_entry(o)
            elif pos != "romanization":
                word = (o.get("word") or "").strip()
                if len(word) >= 2 and all_han(word):
                    handle_hanja_headword_entry(o)
                else:
                    if one_han(word) and any(
                            "eumhun" in (f.get("tags") or [])
                            for f in o.get("forms") or []):
                        held.append(o)
                    handle_word_entry(o)
    filed = []
    for o in held:
        word = (o.get("word") or "").strip()
        if word not in filed_as_character:
            handle_character_entry(o)
            filed.append(word)
    stats["chars_filed_as_words"] = sorted(set(filed))


# ---------------------------------------------------------------- Unihan

# Variant-source priorities: lower wins when several sources disagree.
#
# Ordering was tuned against the 12 cases where Translingual and Unihan both
# name a canonical that exists in hanja.json. Translingual's explicit "Han simp"
# etymology is right every time (歴→歷, 関→關, where Unihan's kSemanticVariant
# says 曆/闗), so it outranks Unihan. Its looser related[] links lose more often
# than they win (卫→衞 vs 衛, 发→髮 vs 發, 团→糰 vs 團, 宽→寛 vs 寬, 须→鬚 vs 須),
# so kTraditionalVariant outranks those. Shinjitai coverage is unaffected either
# way: Unihan has no opinion at all on 気/実/楽/戦/続.
PRIO_ALIAS = -1          # glyph alias (SPEC "Glyph aliases"): B folded into A
PRIO_KO_ALT = 0          # Korean Wiktionary "alternative form of"
PRIO_KO_FORMS = 1        # Korean Wiktionary forms tagged "alternative", inverted
PRIO_MUL_SIMP = 2        # Translingual "Han simp" etymology template
PRIO_UNI_TRAD = 3        # Unihan kTraditionalVariant
PRIO_JA_SIMP = 4         # ja.wiktionary "「X」の略体/略字/新字体/俗字/変形"
PRIO_MUL_REL_TAG = 5     # Translingual related[], tagged shinjitai/Simplified
PRIO_MUL_REL_LABEL = 6   # Translingual related[], labelled orthodox/kyujitai
PRIO_JA_VAR = 7          # ja.wiktionary "「X」の異体字" (direction less certain)
# Jōyō and kyūjitai ADDENDUM (2026-11-03): the official jōyō table's old
# forms outrank Unihan's weak links (壱 is 壹, not 一; 叙 is 敍, not 敘), and
# English Wiktionary's Japanese kyūjitai forms only fill gaps (开 stays 開).
PRIO_JOYO = 8            # jōyō table: new form -> its kyūjitai
PRIO_UNI_SIMP = 9        # Unihan kSimplifiedVariant, inverted
PRIO_UNI_Z = 10          # Unihan kZVariant
PRIO_UNI_SEM = 11        # Unihan kSemanticVariant
PRIO_JA_KYU = 12         # English Wiktionary Japanese entry, forms tagged kyūjitai
PRIO_HAND = 13           # HAND_LINKS
# Forms no source links to the character they write: Unihan's school list
# prints 衰 as U+2E569, 舗 is the jōyō form of 鋪 (店舗 is 店鋪), and Japan
# made 働 for the 動 of 勞動.
HAND_LINKS = {"\U0002e569": "衰", "舗": "鋪", "働": "動"}

PRIO_NAMES = {
    PRIO_ALIAS: "glyph alias",
    PRIO_KO_ALT: "wiktionary-ko alt-of",
    PRIO_KO_FORMS: "wiktionary-ko forms",
    PRIO_MUL_SIMP: "translingual Han-simp",
    PRIO_UNI_TRAD: "kTraditionalVariant",
    PRIO_JA_SIMP: "ja-wiktionary ryakutai",
    PRIO_MUL_REL_TAG: "translingual related(tag)",
    PRIO_MUL_REL_LABEL: "translingual related(label)",
    PRIO_JA_VAR: "ja-wiktionary itaiji",
    PRIO_JOYO: "joyo table kyujitai",
    PRIO_UNI_SIMP: "kSimplifiedVariant(inv)",
    PRIO_UNI_Z: "kZVariant",
    PRIO_UNI_SEM: "kSemanticVariant",
    PRIO_JA_KYU: "wiktionary-ja kyujitai form",
    PRIO_HAND: "by hand",
}


# The sources of variants.json's "also": the simplified and Japanese forms and
# the ones labelled as another form, not the looser variants.
ALSO_SOURCES = (PRIO_MUL_SIMP, PRIO_UNI_TRAD, PRIO_MUL_REL_TAG,
                PRIO_MUL_REL_LABEL, PRIO_JOYO, PRIO_UNI_SIMP, PRIO_JA_KYU)


def joyo_candidates(joyo_old2new):
    """Jōyō ADDENDUM: the table's pairs as (new, old, PRIO_JOYO) variant
    candidates. A new form with two or more old forms is skipped: the table
    cannot say which one a selection means."""
    olds = collections.defaultdict(list)
    for old, new in joyo_old2new.items():
        olds[new].append(old)
    return [(new, found[0], PRIO_JOYO) for new, found in sorted(olds.items())
            if len(found) == 1 and new != found[0]]


def parse_japanese_kyujitai(path):
    """Kyūjitai ADDENDUM: English Wiktionary's Japanese character entries
    list the old form under forms, tagged kyūjitai (払: 拂). One candidate
    (new, old, PRIO_JA_KYU) per entry with exactly one such form."""
    found = collections.defaultdict(set)
    with io.open(path, encoding="utf-8") as fh:
        for line in fh:
            if "ky\u016bjitai" not in line and "kyūjitai" not in line:
                continue
            if '"character"' not in line:
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            word = o.get("word") or ""
            if o.get("pos") != "character" or not one_han(word):
                continue
            for f in o.get("forms") or []:
                form = f.get("form") or ""
                if "kyūjitai" in (f.get("tags") or []) and one_han(form) and form != word:
                    found[word].add(form)
    return [(new, next(iter(olds)), PRIO_JA_KYU)
            for new, olds in sorted(found.items()) if len(olds) == 1]

# related[] tag vocabulary. "the linked character is the SIMPLER one" vs
# "the linked character is the ORTHODOX one".
TAGS_LINKED_IS_VARIANT = {"shinjitai", "Simplified", "simplified"}
TAGS_LINKED_IS_CANONICAL = {"Traditional", "traditional", "kyūjitai", "kyujitai"}
RE_LABEL_LINKED_IS_CANONICAL = re.compile(
    r"orthodox|traditional form|ky[uū]jitai", re.I)
RE_LABEL_LINKED_IS_VARIANT = re.compile(r"^simplified form|shinjitai", re.I)


def parse_translingual(path):
    """Harvest variant -> canonical links from the Translingual extract.

    Two shapes carry the information:
      1. etymology_templates {"name": "Han simp", "args": {"1": "戰"}} on the
         simplified/shinjitai page  ->  (戦, 戰)
      2. related[] entries, either tagged (實 -> {tags:[Japanese,shinjitai],
         word:実}  =>  実 is the variant) or labelled (気 -> {alt:"Kyūjitai
         form of 気", word:氣}  =>  氣 is the canonical).
    Direction is resolved per shape; ambiguous labels ("Variant form") are
    skipped rather than guessed.
    """
    out = []
    lines = 0
    with open(path, "rb", buffering=1 << 20) as fh:
        for line in fh:
            lines += 1
            if not line.startswith(b"{"):
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            if o.get("pos") != "character":
                continue
            w = (o.get("word") or "").strip()
            if not one_han(w):
                continue

            # 1. "Han simp": this page IS the simplified form of args["1"]
            for t in o.get("etymology_templates") or []:
                if (t.get("name") or "") != "Han simp":
                    continue
                src = str((t.get("args") or {}).get("1") or "").strip()
                if one_han(src):
                    out.append((w, src, PRIO_MUL_SIMP))

            # 2. related[] links, top level and per sense
            rels = list(o.get("related") or [])
            for s in o.get("senses") or []:
                rels.extend(s.get("related") or [])
            for r in rels:
                v = (r.get("word") or "").strip()
                if not one_han(v):
                    continue
                tags = set(r.get("tags") or [])
                if tags & TAGS_LINKED_IS_VARIANT:
                    out.append((v, w, PRIO_MUL_REL_TAG))
                elif tags & TAGS_LINKED_IS_CANONICAL:
                    out.append((w, v, PRIO_MUL_REL_TAG))
                elif not tags:
                    label = " ".join(str(r.get(k) or "") for k in
                                     ("alt", "english", "translation", "roman"))
                    if RE_LABEL_LINKED_IS_VARIANT.search(label):
                        out.append((v, w, PRIO_MUL_REL_LABEL))
                    elif RE_LABEL_LINKED_IS_CANONICAL.search(label):
                        out.append((w, v, PRIO_MUL_REL_LABEL))
    log("  translingual: %s lines, %s candidate variant links"
        % (format(lines, ","), format(len(out), ",")))
    return out


# ja.wiktionary states shinjitai origins as prose in etymology_texts:
#   図 -> "「圖」の略体。"          (abbreviated form of 圖)
#   楽 -> "「樂」の行書体に由来する略体。"
#   礼 -> "形声。…。「禮」の音符を入れ替えた略体。"
# The match is anchored to the start of a sentence and may not step over any
# other bracketed character, because relation phrases also occur mid-sentence
# about *other* characters -- 親's etymology contains "（「新」の略字）", which
# an unanchored regex would happily turn into 親 -> 新.
RE_JA_SIMP = re.compile(
    r"^[「『](.)[」』]の[^。「」『』]{0,16}?(?:略体|略字|新字体|俗字|変形)")
RE_JA_VAR = re.compile(
    r"^[「『](.)[」』]の[^。「」『』]{0,16}?異体字")


# Korean is agglutinative, so a noun rarely appears bare in running text:
# 의중 has 0 occurrences as a token but 의중을 / 의중에 / 의중대로 do occur.
# Counts are folded back onto the stem when the tail is a known particle or
# light suffix. The tail list is deliberately closed - prefix matching would
# credit 인도 for every occurrence of 인도네시아.
KO_PARTICLES = frozenset("""
은 는 이 가 을 를 에 의 도 로 으로 와 과 만 부터 까지 에서 에게 께 한테
라 이라 라고 이라고 나 이나 든 이든 야 이야 여 이여 들 들이 들을 들은 들과
적 적인 적으로 성 화 한 할 하는 하다 해 했다 하고 하며 하지 하나
이다 입니다 이었다 였다 인 인데 이지 지 요 죠 이죠 대로 처럼 보다 마다
조차 밖에 뿐 째 씩 이나마 라도 이라도 에는 에도 에서는 으로는 로는 께서
""".split())


def parse_ext_freq(path):
    """hangul stem -> external corpus frequency (0 when unattested)."""
    freq = collections.Counter()
    tokens = 0
    with open(path, "r", encoding="utf-8", errors="replace") as fh:
        for line in fh:
            parts = line.split()
            if len(parts) != 2:
                continue
            word, count = parts[0], parts[1]
            if not is_hangul(word) or len(word) < 2:
                continue
            try:
                n = int(count)
            except ValueError:
                continue
            tokens += 1
            freq[word] += n
            for k in range(2, len(word)):
                if word[k:] in KO_PARTICLES:
                    freq[word[:k]] += n
    log("  external frequency: %s tokens -> %s stems (OpenSubtitles 2018)"
        % (format(tokens, ","), format(len(freq), ",")))
    return freq


# ---------------------------------------------------------------- freq bucket
#
# `f` on a words.json sense-set: an integer 0-9, 0 = most frequent, absent when
# the hangul has no rank at all. The romanized-search merge rule compares these
# to decide which interpretation of an ambiguous latin query goes first, so it
# only has to be monotone and stable, not precise.
#
# Definition, fixed here so the buckets never drift:
#   rank  = 1-based position of the hangul stem in the hermitdave stem list
#           sorted by count descending, ties broken by the stem itself (so the
#           rank is a pure function of the cached file, not of dict order).
#   f     = min(9, floor(log4(rank))) — bucket boundaries are powers of four:
#           0: ranks 1-3        3: 64-255        6: 4,096-16,383
#           1: 4-15             4: 256-1,023     7: 16,384-65,535
#           2: 16-63            5: 1,024-4,095   8: 65,536-262,143
#                                                9: 262,144 and up
# Computed with bit_length, not math.log, so it is exact integer arithmetic
# with no float rounding at a boundary.

FREQ_BUCKETS = 10


def freq_ranks(ext_freq):
    """hangul stem -> 1-based frequency rank (deterministic ordering)."""
    ordered = sorted(ext_freq.items(), key=lambda kv: (-kv[1], kv[0]))
    return {w: i + 1 for i, (w, _) in enumerate(ordered)}


def freq_bucket(rank):
    """floor(log4(rank)), clamped to 0-9."""
    return min(FREQ_BUCKETS - 1, (rank.bit_length() - 1) // 2)


def attach_lemma_freq(native_words):
    """Set `f` on the verb and adj rows of native.json (SPEC "Lemma
    frequency (build)"): the bucket above of the lemma's rank among the
    emitted verb/adj lemmas by lemma_form_counts, ties broken by the lemma
    string, so 하다 (rank 1) gets 0 and a lemma at rank 300 gets 4. Rows of
    any other POS and lemmas without a count are left alone. Returns
    (lemmas ranked, rows given `f`)."""
    verbs = [h for h, rows in native_words.items()
             if h in lemma_form_counts
             and any(r["pos"] in ("verb", "adj") for r in rows)]
    lemmas = sorted((h for h in verbs if "alt" not in native_words[h][0]),
                    key=lambda h: (-lemma_form_counts[h], h))
    n_rows = 0
    # Another spelling (갖다) takes the bucket its count would land in and
    # moves no other lemma.
    for h in verbs:
        if "alt" in native_words[h][0]:
            above = sum(lemma_form_counts[x] > lemma_form_counts[h] for x in lemmas)
            for r in native_words[h]:
                if r["pos"] in ("verb", "adj"):
                    r["f"] = freq_bucket(above + 1)
                    n_rows += 1
    for i, h in enumerate(lemmas):
        for r in native_words[h]:
            if r["pos"] in ("verb", "adj"):
                r["f"] = freq_bucket(i + 1)
                n_rows += 1
    return len(lemmas), n_rows


def parse_japanese(path):
    """Harvest variant -> canonical links from the ja.wiktionary extract.

    The same pass also collects kanji-word kana readings for sino.json
    (sino.collect_ja_word), so the 61 MB gz is only decompressed once.
    Returns (variant candidates, ja word harvest).
    """
    out = []
    ja_words = {}
    lines = 0
    with gzip.open(path, "rb") as fh:
        for line in fh:
            lines += 1
            if not line.startswith(b"{"):
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            sino.collect_ja_word(o, ja_words)
            w = (o.get("word") or "").strip()
            if not one_han(w):
                continue
            ety = o.get("etymology_texts") or o.get("etymology_text") or []
            if isinstance(ety, str):
                ety = [ety]
            for text in ety:
                for sentence in str(text).split("。"):
                    s = sentence.strip()
                    if not s:
                        continue
                    m = RE_JA_SIMP.match(s)
                    if m and one_han(m.group(1)):
                        out.append((w, m.group(1), PRIO_JA_SIMP))
                        continue
                    m = RE_JA_VAR.match(s)
                    if m and one_han(m.group(1)):
                        out.append((w, m.group(1), PRIO_JA_VAR))
    log("  japanese: %s lines, %s candidate variant links, %s kanji words "
        "with kana" % (format(lines, ","), format(len(out), ","),
                       format(sum(1 for d in ja_words.values() if d["kana"]),
                              ",")))
    return out, ja_words


def unihan_glosses(e, definition):
    """The first three meanings of a kDefinition, onto a character without
    any. A semicolon inside brackets divides nothing."""
    for piece in re.split(r"\s*;\s*(?![^()]*\))", definition or "")[:3]:
        push_char_gloss(e, piece.lstrip(" ,;:"))


def parse_unihan_readings(text):
    """char -> (kDefinition, [kHangul readings]) for gap-filling."""
    defs, hangul = {}, {}
    for raw in text.split("\n"):
        if not raw or raw[0] == "#":
            continue
        parts = raw.rstrip("\r").split("\t")
        if len(parts) < 3:
            continue
        src_u, field, value = parts[0], parts[1], parts[2]
        if field not in ("kDefinition", "kHangul"):
            continue
        if not re.match(r"^U\+[0-9A-F]+$", src_u):
            continue
        try:
            ch = chr(int(src_u[2:], 16))
        except ValueError:
            continue
        if field == "kDefinition":
            defs[ch] = value
        else:
            # "일:0E" / "일:0E 항:0N" -> readings before the colon
            rs = []
            for tok in value.split():
                r = tok.split(":")[0]
                if len(r) == 1 and is_hangul(r):
                    rs.append(r)
            if rs:
                hangul[ch] = rs
    return defs, hangul


# The wikitable prints four characters in their PRE-2007 glyph forms; Unihan
# (and therefore hanja.json) uses the forms fixed by 교육인적자원부 고시
# 제2007-79호, which corrected 자형 only and changed no membership. Validated by
# the level-source research report, which diffed the two full sets: wiki-only
# {戱 晩 玆 產} vs Unihan-only {戲 晚 茲 産}, four pairs and nothing else, with
# both sets at 900/900. Mapping is wiki form -> Unihan/2007 form.
EDU_GLYPH_FIX = {"戱": "戲", "晩": "晚", "玆": "茲", "產": "産"}

RE_WIKI_TAG = re.compile(r"<[^>]*>")
RE_EDU_TIER_ROW = re.compile(r"^\|\s*([가-힣]+)\s*\|\|(.*)$")


RE_EDU_HUN_ITEM = re.compile(r"\[\[([^\]|])\s*\]\]\s*<small>\((.*?)\)</small>")
# "[[덜다]]덜 손": the link to the verb and then its form, where the other
# items put the form inside the link ([[덜다|덜]] 손).
RE_VERB_LINK = re.compile(r"\[\[[^\]|]+다\]\](?=[가-힣])")
RE_WIKILINK = re.compile(r"\[\[([^\]|]*)\|?([^\]]*)\]\]")


def parse_edu_hun(path):
    """char -> [(hun, eum), ...] from the Korean Wiktionary 1,800-character
    appendix. Links render as their display text ([[우러르다|우러를]] is
    우러를). Two huns can share one sound, written "지날, 글 경": a bare hun
    takes the sound of the next complete pair, so 經 is 지날 경 and 글 경."""
    with io.open(path, encoding="utf-8") as fh:
        text = fh.read()
    out = {}
    for m in RE_EDU_HUN_ITEM.finditer(text):
        c = m.group(1)
        inner = RE_VERB_LINK.sub("", m.group(2))
        inner = RE_WIKILINK.sub(lambda x: x.group(2) or x.group(1), inner).strip()
        pairs, pending = [], []
        for part in re.split(r"\s*[,/·]\s*", inner):
            bits = part.split()
            if len(bits) >= 2 and len(bits[-1]) == 1 and is_hangul(bits[-1]):
                eum = bits[-1]
                for h in pending:
                    pairs.append((h, eum))
                pending = []
                pairs.append((" ".join(bits[:-1]), eum))
            elif bits:
                pending.append(" ".join(bits))
        if pairs and c not in out:
            out[c] = pairs
    return out


def parse_edu_tiers(path):
    """Korean Wikipedia 기초한자 목록 wikitable -> {char: "m" | "h"}.

    One row per 음 with exactly two data columns (중학교용 || 고등학교용); the
    characters inside are separated by the {{·}} template, so any Han codepoint
    in a column is a list member. Pre-2007 glyphs are folded to the Unihan
    forms. Tier only — membership is decided by kKoreanEducationHanja.
    """
    tiers = {}
    rows = 0
    with io.open(path, encoding="utf-8") as f:
        for raw in f:
            m = RE_EDU_TIER_ROW.match(RE_WIKI_TAG.sub("", raw).rstrip())
            if not m:
                continue
            rows += 1
            cols = m.group(2).split("||")
            for i, col in enumerate(cols[:2]):
                for ch in col:
                    if is_han(ch):
                        tiers[EDU_GLYPH_FIX.get(ch, ch)] = "m" if i == 0 else "h"
    log("  MOE tier table: %s 음 rows, %s middle, %s high" % (
        format(rows, ","),
        format(sum(1 for v in tiers.values() if v == "m"), ","),
        format(sum(1 for v in tiers.values() if v == "h"), ",")))
    return tiers


# Glyph aliases (SPEC "Glyph aliases" addendum). B leaves hanja.json and
# variants.json maps B -> A when all four rules hold. Rule 4 protects
# financial numerals and curriculum characters (lvl m or h).
GLYPH_ALIAS_NUMERALS = set("壹貳參肆伍陸柒捌玖拾弍叁")
GLYPH_ALIAS_MIN_A = 5     # A appears in at least this many words keys
GLYPH_ALIAS_MAX_B = 2     # B appears in at most this many words keys
# The measured set, a verify anchor: the build's data-driven result must
# equal it (pairs are "B A").
GLYPH_ALIASES_EXPECTED = {tuple(p) for p in (
    "対對 説說 黄黃 変變 状狀 処處 労勞 当當 歩步 称稱 圏圈 総總 乗乘 装裝 "
    "衞衛 鉱鑛 聴聽 効效 宝寶 郷鄕 横橫 増增 鎮鎭 継繼 禅禪 弥彌 潜潛 偽僞 "
    "瓶甁 徴徵 寝寢 蛍螢 胆膽 触觸 蛮蠻 庁廳 值値 随隨 陥陷 惨慘 敕勅 砕碎 "
    "尽盡 囲圍 巻卷 翻飜 概槪 誉譽 並竝 鋭銳 県縣 稲稻 渉涉 奨奬 "
    # nothing but a sound
    "亀龜 仮假 倶俱 倹儉 决決 凛凜 励勵 勲勳 吴吳 呐吶 唖啞 喻喩 嘨嘯 嘱囑 嚢囊 填塡 "
    "娯娛 嬢孃 宫宮 寛寬 尚尙 彚彙 径徑 恆恒 恋戀 悦悅 戻戾 掲揭 掻搔 插揷 浜濱 渇渴 "
    "炉爐 瑶瑤 痩瘦 瞩矚 税稅 穏穩 箪簞 簘簫 繊纖 繍繡 莱萊 薫薰 藴蘊 蚕蠶 迩邇 遅遲 "
    "酦醱 錬鍊 頚頸 麹麴").split()}
# The sources that say B is only a way to write A.
GLYPH_FORM_SOURCES = (PRIO_MUL_SIMP, PRIO_UNI_TRAD, PRIO_JOYO, PRIO_UNI_Z,
                      PRIO_JA_KYU)


def glyph_aliases(chars, char_keys, char_word_count, old2new, zvar, edu_tier,
                  forms, ids):
    """-> ({B: A}, report). Rule 1 sources: the joyo table's old/new pair
    and Unihan kZVariant (sino.parse_zvariants: the first target, the
    same link the sino bridge follows). Semantic variants are not a
    source. A pair is tried in both directions and rule 3 fixes which
    form is A: usually the joyo old form, but 勅 and 衛 are the Korean
    standard beside their old forms 敕 and 衞. Both characters must have
    a hanja.json entry, else the ordinary variant machinery already
    handles the pair.

    A second group needs less: B has no name and is in no Korean word, so its
    card holds nothing but a sound (税, 恋, 决). Such a B folds into A when one
    of GLYPH_FORM_SOURCES in `forms` says it is a form of A and the two share
    a sound. Kept apart: a B that Unihan also lists as a traditional character
    (范 is a surname beside 範), and a B that is a part of A (离 in 離)."""
    pairs = set()
    for links in (old2new.items(), zvar.items()):
        for x, y in links:
            if x in char_keys and y in char_keys and x != y:
                pairs.add((x, y))
                pairs.add((y, x))
    n_cand = len({frozenset(p) for p in pairs})
    passed, excluded, alias = [], [], {}
    for b, a in sorted(pairs):
        if set(chars[a]["readings"]) != set(chars[b]["readings"]):
            continue
        if char_word_count[a] < GLYPH_ALIAS_MIN_A \
                or char_word_count[b] > GLYPH_ALIAS_MAX_B:
            continue
        passed.append((b, a))
        if b in GLYPH_ALIAS_NUMERALS or edu_tier.get(b) in ("m", "h"):
            excluded.append(b)
            continue
        if b in alias and char_word_count[a] <= char_word_count[alias[b]]:
            continue              # two sources, two A: the busier A wins
        alias[b] = a

    def sounds(c):
        return {f for r in chars[c]["readings"]
                for f in {r} | initial_sound_forms(r)}

    own_right = {b for b, a, prio in forms if a == b and prio == PRIO_UNI_TRAD}
    empty = {}
    for b, a, prio in forms:
        if (prio not in GLYPH_FORM_SOURCES or b == a or b in alias
                or a not in char_keys or b not in char_keys
                or a in alias or not char_word_count[a]
                or char_word_count[b] or chars[b]["eumhun"]
                or prio == PRIO_UNI_TRAD and b in own_right
                or b in GLYPH_ALIAS_NUMERALS or b in edu_tier
                or not sounds(a) & sounds(b)
                or any(b in body for body, _ in ids.get(a, ()))):
            continue
        if b not in empty or char_word_count[a] > char_word_count[empty[b]]:
            empty[b] = a
    alias.update((b, a) for b, a in empty.items() if a not in empty)
    return alias, {"candidates": n_cand, "rules123": len(passed),
                   "excluded": excluded, "empty": len(empty)}


def parse_unihan_variants(text):
    """Yield (variant, canonical, priority); lower priority number wins."""
    out = []
    for raw in text.split("\n"):
        if not raw or raw[0] == "#":
            continue
        parts = raw.rstrip("\r").split("\t")
        if len(parts) < 3:
            continue
        src_u, field, values = parts[0], parts[1], parts[2]
        if not re.match(r"^U\+[0-9A-F]+$", src_u):
            continue
        try:
            src = chr(int(src_u[2:], 16))
        except ValueError:
            continue
        for tok in values.split():
            m = re.match(r"^U\+([0-9A-F]+)", tok)
            if not m:
                continue
            val = chr(int(m.group(1), 16))
            if field == "kTraditionalVariant":
                # source (simplified / shinjitai) -> its traditional form
                out.append((src, val, PRIO_UNI_TRAD))
            elif field == "kSimplifiedVariant":
                # source is traditional, value is the simplified form: invert
                out.append((val, src, PRIO_UNI_SIMP))
            elif field == "kZVariant":
                out.append((src, val, PRIO_UNI_Z))
            elif field == "kSemanticVariant":
                out.append((src, val, PRIO_UNI_SEM))
    return out


# ---------------------------------------------------------------- emit

# "Gyeongsang form of 과자", "obsolete spelling of 감기": the sound is meant.
RE_OTHER_FORM = re.compile(r"\b(?:form|spelling) of\b")


def check_pairs(canon_words, uni_hangul, corpus_sounds):
    """Every word's hangul must be a reading of its hanja, syllable by
    syllable, or stand beside that hanja in 우리말샘, or be a dialect form that
    says so, or be in pairs.json. A pair that is none of these stops the
    build, and so does an entry of the list that nothing needs."""
    def reads(ch):
        e = chars.get(ch, {"readings": (), "eumhun": {}})
        sounds = {*e["readings"], *uni_hangul.get(ch, ()),
                  *(x["eum"] for x in e["eumhun"].values())}
        return sounds.union(*map(initial_sound_forms, sounds))

    unlisted = []
    for sp, bucket in canon_words.items():
        for hangul, v in bucket.items():
            # A character no source gives a sound for cannot disagree.
            if (len(sp) == len(hangul) and all(
                    syl in sounds or not sounds
                    for syl, sounds in zip(hangul, map(reads, sp)))):
                continue
            if (hangul in corpus_sounds.get(sp, ())
                    or any(RE_OTHER_FORM.search(g) for g in v["glosses"])):
                continue
            pair = "%s %s" % (sp, hangul)
            if pair in PAIRS_KEEP:
                pairs_used.add(pair)
            else:
                unlisted.append(pair)
    unused = ({*PAIRS["correct"]} | PAIRS_DROP | PAIRS_KEEP) - pairs_used
    if unlisted or unused:
        raise SystemExit("pairs.json: not a reading of the hanja, not listed: %s"
                         "; listed for nothing: %s"
                         % (", ".join(sorted(unlisted)) or "none",
                            ", ".join(sorted(unused)) or "none"))
    log("  hangul against hanja: %s corrected, %s dropped, %s odd sounds kept"
        % (len(PAIRS["correct"]), len(PAIRS_DROP), len(PAIRS_KEEP)))


# Which word comes first for a hangul several words share, read by hand
# (pipeline/homographs.json, SPEC "Which word leads for a hangul").
with open(os.path.join(HERE, "homographs.json"), encoding="utf-8") as _fh:
    HOMOGRAPHS = json.load(_fh)
LEADS = {h: row.split() for h, row in HOMOGRAPHS["leads"].items()}
LAST = {h: row.split() for h, row in HOMOGRAPHS["last"].items()}
# The same reading for the words of corpus_words.py: hangul -> spellings.
ADDED = {part: {h: row.split() for h, row in HOMOGRAPHS["added"][part].items()}
         for part in ("lead", "after")}
ADDED_OUT = HOMOGRAPHS["added"]["out"].split()
# The word a hangul is after another word of the same run: 주의 is 主義 there.
TAIL = HOMOGRAPHS["tail"]


def native_leads(hangul, native_words):
    """True when the everyday word of a hangul is not a hanja word."""
    return (not all_han(LEADS[hangul][0]) if hangul in LEADS
            else hangul in native_words)


def order_homographs(ranked, native_words, count):
    """The hanja words of each hangul in the order they were read into, the
    rest by richness of entry. `ranked`: hangul -> [(spelling, score)].
    Stops at a hangul people meet that nobody has read, and at an entry the
    data has moved away from. -> {hangul: [spelling]}"""
    by_hangul = {
        hangul: list(dict.fromkeys(sp for sp, _ in sorted(
            lst, key=lambda t: (-t[1], len(t[0]), t[0]))))
        for hangul, lst in ranked.items()}
    shared = {h for h, sps in by_hangul.items()
              if len(sps) > 1 or h in native_words}
    unread = [h for h in shared if h not in LEADS and count.get(h, 0)]
    idle = ["%s %s" % (h, sp) for h, row in LEADS.items()
            for sp in row if all_han(sp) and sp not in by_hangul.get(h, ())]
    idle += [h for h, row in LEADS.items() if h not in shared and all_han(row[0])]
    idle += ["last: " + h for h, row in LAST.items()
             if LEADS.get(h, [])[-len(row):] != row]
    if unread or idle:
        raise SystemExit(
            "homographs.json: several words and no entry: %s; entries for "
            "nothing: %s" % (", ".join(sorted(unread)) or "none",
                             ", ".join(sorted(idle)) or "none"))
    for hangul, row in LEADS.items():
        sps = by_hangul[hangul]
        read = [sp for sp in row if all_han(sp)]
        end = LAST.get(hangul, [])
        by_hangul[hangul] = ([sp for sp in read if sp not in end]
                             + [sp for sp in sps if sp not in read] + end)
    log("  homographs: %s hangul with several words, %s read, %s of them led "
        "by a word that is not hanja"
        % (format(len(shared), ","), format(len(LEADS), ","),
           format(sum(not all_han(row[0]) for row in LEADS.values()), ",")))
    return by_hangul


# Every verb and adjective of 우리말샘, filled by main().
ko_verbs = set()

# Particles by the end of the word they follow.
PARTICLES_ANY = "의 에 도 만 요 부터 까지 에서 에게 께 한테 들 보다 처럼 마다".split()
PARTICLES_VOWEL = "는 가 를 로 와 나 야 라".split()
PARTICLES_CONSONANT = "은 이 을 과 으로 이나 이야 이요 이라".split()


def is_other_form(hangul, by_hangul, native_words):
    """True when a page that has this hangul may mean a verb form (하고, or
    대조하 of 대조하다) or a shorter word with its particle (말+은) or with 이다
    (일부+인). One syllable is always a word before a particle, and never
    before 인, which ends many words (시인)."""
    if (hangul in verb_forms or hangul in inflected_hangul
            or hangul + "다" in native_words or hangul + "다" in ko_verbs):
        return True
    for i in range(1, len(hangul)):
        stem, tail = hangul[:i], hangul[i:]
        open_end = (ord(stem[-1]) - 0xAC00) % 28 in ((0, 8) if tail == "로" else (0,))
        if (tail in PARTICLES_ANY or tail == "인" and i > 1
                or tail in (PARTICLES_VOWEL if open_end else PARTICLES_CONSONANT)):
            if i == 1 or stem in by_hangul or any(
                    row["pos"] in ("noun", "pron", "num", "name", "proper")
                    for row in native_words.get(stem, ())):
                return True
    return False


def one_word(a, b):
    """True when two readings of a spelling differ only where South and North
    write ㄴ, ㄹ or no consonant in front (노고 and 로고, 율법 and 률법)."""
    return len(a) == len(b) and all(
        x == y or (ord(x) - ord(y)) % 588 == 0
        and {(ord(c) - 0xAC00) // 588 for c in (x, y)} <= {2, 5, 11}
        for x, y in zip(a, b))


# What makes a verb of a hanja word.
DO_ENDINGS = ("하다", "되다", "시키다")


def hanja_verbs(ko_inter, canonical):
    """{(spelling, hangul)} of the hanja words 우리말샘 makes a verb of."""
    return {(canonical(segs[0][0]), key.partition("|")[0][:len(segs[0][0])])
            for key, found in ko_inter["native_heads"].items()
            for _, segs, _ in found
            if len(segs) == 2 and segs[0][1] == "한자" and segs[1][0] in DO_ENDINGS}


def mark_verbs(words_out, by_hangul, ko_inter, canonical):
    """Put `do` on the words 우리말샘 makes a verb of, where they share the
    hangul with one it does not: 인상하다 is 引上, and 印象 leads 인상.
    -> [(spelling, hangul)]"""
    verbs = hanja_verbs(ko_inter, canonical)
    marked = []
    for hangul, spellings in by_hangul.items():
        have = [sp for sp in spellings if (sp, hangul) in verbs]
        if len(have) < len(spellings):
            for sp in have:
                next(s for s in words_out[sp] if s["hangul"] == hangul)["do"] = 1
                marked.append((sp, hangul))
    return marked


def add_corpus_words(chosen, words_out, by_hangul, native_words, ranks, beside):
    """Put words of corpus_words.select into words.json's tables, after the
    words that are there -> the ones that are in.

    Where the hangul is also a form of another word, a word is in only if
    homographs.json has it: `lead` comes first, `after` comes after the form.
    `out` names hangul that is a form this function does not know (이건). A
    word is flagged where a word that is not hanja leads its hangul."""
    def flag_of(sp, hangul):
        s = next(s for s in words_out[sp] if s["hangul"] == hangul)
        return "rare" if s.get("rare") else "lessCommon" if s.get("lessCommon") else ""

    dictionary = set(by_hangul)
    unused = {(h, sp) for part in ADDED.values() for h, row in part.items() for sp in row}
    unused |= {(h, "") for h in ADDED_OUT}
    # a list may name a word the dictionary has, to give the order
    unused -= {(h, sp) for h in dictionary for sp in by_hangul[h]}
    ranked = {}
    for sp, hangul, _, _, only_read in chosen:
        ranked.setdefault(hangul, []).append((sp, only_read))
    added = []
    for sp, hangul, rows, inside, _ in chosen:
        leads = ADDED["lead"].get(hangul, [])
        lead = sp in leads
        after = sp in ADDED["after"].get(hangul, ())
        if hangul in ADDED_OUT:
            unused.discard((hangul, ""))
            continue
        if (not lead and not after and hangul not in dictionary
                and is_other_form(hangul, dictionary, native_words)):
            continue
        if not (lead and ranked[hangul][:len(leads)] == [(s, False) for s in leads]
                and hangul not in dictionary and hangul not in beside
                and not is_other_form(hangul, dictionary, native_words)):
            unused.discard((hangul, sp))
        added.append((sp, hangul, rows))
        # No `glosses` key: the page then does not show the word as a part of
        # a longer one.
        sense = {"hangul": hangul}
        same = next((s for s in words_out.get(sp, ()) if "glosses" in s
                     and one_word(hangul, s["hangul"])), None)
        if same:
            sense["glosses"] = same["glosses"]
        if hangul in ranks:
            sense["f"] = freq_bucket(ranks[hangul])
        words_out.setdefault(sp, []).append(sense)
        others = by_hangul.setdefault(hangul, [])
        flags = [flag_of(o, hangul) for o in others]
        if lead:
            others[:] = ([s for s in leads if s in (sp, *others)]
                         + [o for o in others if o not in leads])
            continue
        if after or (flags[0] if flags else hangul in native_words):
            # Only `rare` lets the runtime look for a verb form, so a word
            # beside a rare one is rare too.
            common = (inside >= RARE_INBOUND_K and hangul in native_words
                      and "rare" not in flags)
            sense["lessCommon" if common else "rare"] = True
        elif "lessCommon" in [flag_of(o, hangul) for o in LEADS.get(hangul, ())
                              if o in others and o not in LAST.get(hangul, ())]:
            # It follows the words that were read (유리 is 有利 before 有理),
            # but not those that nothing vouches for.
            sense["lessCommon"] = True
        others.append(sp)
        others.sort(key=lambda o: ("", "lessCommon", "rare").index(flag_of(o, hangul)))
    if unused:
        raise SystemExit("homographs.json, added: entries for nothing: %s"
                         % ", ".join("%s %s" % u for u in sorted(unused)))
    return added


def write_json(name, obj):
    path = os.path.join(OUT, name)
    # sort_keys makes the build byte-deterministic: every object here is a
    # lookup table whose key order is meaningless, while all ORDER-BEARING
    # data (byHangul rankings, cw, compounds) lives in arrays, which
    # sort_keys never touches. Without it, set-iteration order (randomized
    # per run) leaks into dict insertion order and rebuilds produce noisy
    # git diffs of reordered-but-identical data.
    data = json.dumps(obj, ensure_ascii=False, separators=(",", ":"),
                      sort_keys=True)
    with open(path, "w", encoding="utf-8", newline="") as fh:   # utf-8, no BOM
        fh.write(data)
    return os.path.getsize(path)


# Rare/lessCommon ADDENDUM (2026-09-01): a sense-set the old predicate flags
# is `rare` when its spelling is used inside fewer than this many OTHER
# Urimalsaem headwords' hanja origins, else `lessCommon`. Two independent
# words must vouch (K=1 measured 1,953 lessCommon, K=2 1,420, K=3 1,144).
RARE_INBOUND_K = 2


def flag_rank(senses):
    """Ordering group of a spelling under the every-sense rule: 0 unflagged,
    1 lessCommon, 2 rare. Shared by byHangul and verify()."""
    if senses and all(s.get("rare") for s in senses):
        return 2
    if senses and all(s.get("lessCommon") for s in senses):
        return 1
    return 0


def flag_row(row, senses):
    """The flag flag_rank gives a word, on its row in a character's list."""
    for i, name in enumerate(("lessCommon", "rare"), 1):
        row.pop(name, None)
        if flag_rank(senses) == i:
            row[name] = True


def verify(hanja_obj, words_obj, variants_obj, decomp_obj=None,
           native_obj=None, sino_obj=None, sino_report=None,
           ko_obj=None, ko_report=None):
    chars_out = hanja_obj["chars"]
    words_out = words_obj["words"]
    by_hangul = words_obj["byHangul"]
    vmap = variants_obj["map"]

    guk = chars_out.get("國")  # 國
    checks = []

    def add(name, ok, detail):
        checks.append((name, bool(ok), detail))

    # Firefox ADDENDUM: Mozilla's linter rejects any text file over 5 MB, so
    # every emitted data file must stay under it (ko.json was split for it).
    sizes = {n: os.path.getsize(os.path.join(OUT, n))
             for n in sorted(os.listdir(OUT)) if n.endswith(".json")}
    big = {n: b for n, b in sizes.items() if b >= 5 * 1000 * 1000}
    add("data files: every JSON file under 5 MB (Firefox store linter)",
        not big, " ".join("%s=%.2fMB" % (n, b / 1e6) for n, b in sizes.items()))

    # The English interface reads ko-words.json and ko-people.json, and no
    # other Korean table.
    with open(os.path.join(OUT, "ko.json"), "r", encoding="utf-8") as fh:
        elsewhere = json.load(fh)["words"]
    unread = [sp for sp, lst in words_out.items()
              if sp in elsewhere and any(not s.get("glosses") for s in lst)]
    unread += [w for w, lst in (native_obj or {"words": {}})["words"].items()
               if any(not s.get("glosses") for s in lst)]
    add("ko-words.json has every definition the English interface shows",
        not unread, str(unread[:10]))

    # Repeated meanings ADDENDUM.
    repeats = [sp for sp, lst in words_out.items() for s in lst
               if "glosses" in s and drop_repeats(s["glosses"]) != s["glosses"]]
    add("words: no word lists a meaning twice", not repeats, str(repeats[:10]))
    for given, want in (
            (["trip, tour", "tour", "voyage"], ["trip, tour", "voyage"]),
            (["cuckoo, azalea", "cuckoo", "azalea"], ["cuckoo", "azalea"]),
            (["result", "as a result of", "result; outcome"],
             ["result; outcome", "as a result of"]),
            (["holy land", "holy place; the Holy Land"],) * 2,
            (["charms", "winsomeness, charms (of women)"],) * 2,
            (["to drop", "drop"],) * 2,
            (["A company", "company"], ["A company"]),
            (["Chinese food", "lunch", "lunch, Chinese food"],
             ["Chinese food", "lunch"])):
        add("repeats: %s" % " / ".join(given), drop_repeats(given) == want,
            " / ".join(drop_repeats(given)))

    add("國 present in hanja.json", guk is not None,
        json.dumps(guk, ensure_ascii=False) if guk else "MISSING")
    add("國 eumhun 나라/국",
        guk and any(x["hun"] == "나라" and x["eum"] == "국" for x in guk["eumhun"]),
        json.dumps(guk["eumhun"], ensure_ascii=False) if guk else "MISSING")
    add("國 glosses mention 'country'",
        guk and any(re.search("country", g, re.I) for g in guk["glosses"]),
        json.dumps(guk["glosses"], ensure_ascii=False) if guk else "MISSING")
    add("國 compounds include 국민/國民",
        guk and any(x["hanja"] == "國民" and x["hangul"] == "국민"
                    for x in guk["compounds"]),
        json.dumps(guk["compounds"], ensure_ascii=False) if guk else "MISSING")
    # common characters that a naive "alt-of means variant" filter drops
    common = ["文", "金", "小", "中", "時", "字", "人", "水", "民", "學",
              "日", "山", "大", "母", "食", "心", "生", "年", "手", "天"]
    missing = [c for c in common if c not in chars_out]
    add("20 very common hanja all present", not missing,
        "missing: %s" % (" ".join(missing) if missing else "(none)"))
    for c in ("文", "金", "小", "中", "時"):
        v = chars_out.get(c)
        add("  %s entry" % c, v is not None,
            (", ".join("%s %s" % (x["hun"], x["eum"]) for x in v["eumhun"])
             + " | readings " + ",".join(v["readings"])
             + " | " + "; ".join(v["glosses"][:2])
             + " | compounds " + ", ".join("%s(%s)" % (x["hangul"], x["hanja"])
                                           for x in v["compounds"][:4]))
            if v else "MISSING")

    # SPEC "No truncation": nothing anywhere may be a cut string. The build
    # emits no truncation marker at all now (overlong senses are dropped
    # whole), so the signature to look for is a TRAILING ellipsis. A few
    # glosses legitimately contain '…' mid-string - Wiktionary's '[…]' elision
    # and 點點點, which literally means "ellipsis" - so those are counted and
    # reported rather than failed.
    def all_glosses():
        for c, e in chars_out.items():
            for g in e["glosses"]:
                yield "hanja[%s]" % c, g
            for x in e["compounds"]:
                yield "hanja[%s].compound[%s]" % (c, x["hanja"]), x["gloss"]
        for sp, lst in words_out.items():
            for s in lst:
                for g in s.get("glosses", ()):
                    yield "words[%s]" % sp, g

    # The marker this build ever emitted was U+2026 '…'. A trailing '...' is
    # source text (一色 "all, totally, nothing but..."), so it is counted, not
    # failed - the build never produced three dots.
    cut, inline, dots = [], 0, 0
    for where, g in all_glosses():
        if g.rstrip().endswith("…"):
            cut.append("%s %r" % (where, g))
        else:
            if "…" in g:
                inline += 1
            if g.rstrip().endswith("..."):
                dots += 1
    add("no truncated gloss anywhere (none ends with U+2026 '…')", not cut,
        ("%d offenders, e.g. %s" % (len(cut), cut[:3])) if cut else
        "checked every char/compound/word gloss; 0 cut. %d contain a source "
        "ellipsis mid-string (e.g. 點點點 'dot dot dot'), %d end in a source "
        "'...' (e.g. 一色)" % (inline, dots))

    # SPEC eumhun normalization addendum
    han_eumhun = [(x["hun"], x["eum"]) for x in (chars_out.get("韓") or {}).get("eumhun", [])]
    # lvl ADDENDUM: the character level taxonomy. Exactly one value per char.
    zones = collections.Counter()
    missing_lvl = []
    bad_lvl = []
    for c, e in chars_out.items():
        v = e.get("lvl")
        if v is None:
            missing_lvl.append(c)
        elif v not in ("m", "h", "a", "r"):
            bad_lvl.append(c)
        else:
            zones[v] += 1
    legacy = [c for c, e in chars_out.items() if "edu" in e or "eduT" in e]
    add("lvl: every char carries exactly one of m/h/a/r (and no legacy field)",
        not missing_lvl and not bad_lvl and not legacy
        and sum(zones.values()) == len(chars_out),
        "%d chars: m=%d h=%d a=%d r=%d%s%s%s" % (
            len(chars_out), zones["m"], zones["h"], zones["a"], zones["r"],
            "" if not missing_lvl else "; MISSING %s" % missing_lvl[:5],
            "" if not bad_lvl else "; BAD %s" % bad_lvl[:5],
            "" if not legacy else "; LEGACY edu/eduT on %s" % legacy[:5]))
    # The school zones come straight from the MOE sources: their size is fixed
    # by the 900/900 table intersected with the corpus, not by calibration.
    # 900 and 900, and one more for each glyph of the ministry's table that has
    # a card beside the character Unihan lists (晩 beside 晚, 玆 beside 茲).
    twins = [c for c in EDU_GLYPH_FIX if c in chars_out]
    lvl = lambda c: (chars_out.get(c) or {}).get("lvl")
    add("lvl: every one of the 900 + 900 school characters has its level",
        all(zones[z] == 900 + sum(lvl(c) == z for c in twins) for z in "mh")
        and all(lvl(c) == lvl(EDU_GLYPH_FIX[c]) for c in twins),
        "m=%d h=%d, second glyphs %s" % (zones["m"], zones["h"], " ".join(twins)))
    add("lvl a/r calibration: `a` is a low-thousands zone, `r` the remainder",
        1000 <= zones["a"] <= 3500 and zones["r"] > zones["a"],
        "a=%d, r=%d" % (zones["a"], zones["r"]))
    # Boundary anchors, per SPEC. Attested-but-uncurricular characters must be
    # `a`; the dictionary tail (Ext-A reading-only, kDefinition-only) must be
    # `r`. 雰 lives in 분위기, 祠 in 사당, 娑 in 娑婆.
    want_a = ("雰", "祠", "娑", "膵", "腺", "癌", "鰐", "醬")
    want_r = ("㔏", "朞", "柶", "刋", "俴")
    got_a = {c: (chars_out.get(c) or {}).get("lvl") for c in want_a}
    got_r = {c: (chars_out.get(c) or {}).get("lvl") for c in want_r}
    add("lvl anchors: attested non-curricular chars are `a`",
        all(v in ("a", "m", "h") for v in got_a.values() if v is not None),
        json.dumps(got_a, ensure_ascii=False))
    add("lvl anchors: the dictionary tail is `r`",
        all(v == "r" for v in got_r.values() if v is not None),
        json.dumps(got_r, ensure_ascii=False))
    spot = {c: (chars_out.get(c) or {}).get("lvl") for c in ("學", "國", "民")}
    add("lvl spot-check 學/國/民 = middle school",
        all(v == "m" for v in spot.values()),
        json.dumps(spot, ensure_ascii=False))
    ok_glosses = (chars_out.get("玉") or {}).get("glosses", [])
    xref = [g for e in chars_out.values() for g in e["glosses"]
            if "see there for further compounds" in g.lower()]
    add("玉 gloss recovered; no cross-ref boilerplate anywhere",
        any("jade" in g.lower() for g in ok_glosses) and not xref,
        "玉=%s | %d boilerplate glosses" % (
            json.dumps(ok_glosses, ensure_ascii=False), len(xref)))
    add("韓 eumhun normalized + deduped",
        han_eumhun == [("한국", "한"), ("나라 이름", "한")],
        json.dumps(han_eumhun, ensure_ascii=False))
    bracketed = [c for c, e in chars_out.items() for x in e["eumhun"]
                 if re.search(r"[()\u3400-\u9fff]", x["hun"])]
    add("a hun is hangul alone, with no hanja in brackets", not bracketed,
        " ".join(bracketed[:20]))
    # The names of the school characters are checked one by one in main();
    # these are the shapes a name was once shipped in (損 덜다덜 손).
    odd_hun = [c + x["hun"] for c, e in chars_out.items() for x in e["eumhun"]
               if re.search(r"[/,]|(.)다 ?\1", x["hun"])
               or x["hun"].endswith("다") and x["hun"][-2:] not in ("바다", "다")]
    add("a hun is one name, in the form that stands before the sound",
        not odd_hun, " ".join(odd_hun[:20]))
    for c, name in (("損", "덜 손"), ("諾", "허락할 낙"), ("三", "석 삼"),
                    ("苦", "쓸 고"), ("幾", "몇 기"), ("累", "여러 루"),
                    ("和", "화할 화"), ("羅", "벌일 라"), ("哉", "어조사 재"),
                    ("組", "짤 조"), ("申", "거듭 신"), ("敦", "도타울 돈")):
        got = ["%s %s" % (x["hun"], x["eum"])
               for x in (chars_out.get(c) or {}).get("eumhun", [])]
        add("  %s leads with %s" % (c, name), got[:1] == [name], ", ".join(got))

    # A meaning is a meaning: no note on the reading, the radical, the hexagram
    # or another form, and no bracket cut off.
    noted = [c + " " + g for c, e in chars_out.items() for g in e["glosses"]
             if RE_CHAR_JUNK.match(g) or RE_CHAR_NOTE.match(g) and len(e["glosses"]) > 1
             and not all(map(RE_CHAR_NOTE.match, e["glosses"]))
             or any(g.count(a) != g.count(b) for a, b in ("()", "[]", "“”"))
             or re.match(r"[,;:.] ?[a-z]", g)]
    add("no character meaning is a note or broken text", not noted, " | ".join(noted[:8]))
    bare = [c for c, e in chars_out.items() if e["lvl"] in "mh"
            and (not e["glosses"] or any(map(RE_CHAR_NOTE.match, e["glosses"])))]
    add("every school character has an English meaning", not bare, " ".join(bare[:20]))
    for c, says in (("丹", "red"), ("片", "piece"), ("評", "evaluate"), ("吐", "vomit"),
                    ("豐", "abundant"), ("還", "return"), ("革", "reform"),
                    ("部", "part"), ("裁", "judge"), ("紹", "introduce"),
                    ("宙", "universe"), ("越", "to cross"), ("過", "to pass"),
                    ("穫", "to harvest"), ("臺", "platform"), ("辱", "disgrace")):
        first = " | ".join((chars_out.get(c) or {}).get("glosses", [])[:2])
        add("  %s means %s" % (c, says), says in first, first)

    marked = [(c, x) for c, e in chars_out.items() for x in e["eumhun"]
              if x["hun"].startswith(("^", "-", "*")) or x["eum"].startswith(("^", "-", "*"))]
    add("no wiktextract markers left in eumhun", not marked,
        "%d offenders, e.g. %s" % (len(marked), marked[:3]) if marked
        else "no leading ^ / - / * in any hun or eum")

    add("variants 国 -> 國", vmap.get("国") == "國", repr(vmap.get("国")))
    # Jōyō and kyūjitai ADDENDUM (2026-11-03).
    for var, canon in (("払", "拂"), ("仏", "佛"), ("駅", "驛"), ("脳", "腦"), ("脑", "腦")):
        add("variants %s -> %s" % (var, canon), vmap.get(var) == canon, repr(vmap.get(var)))
    # Characters filed as words ADDENDUM: 腦 is a character of its own again.
    brain = chars_out.get("腦") or {}
    add("腦 has its own entry, eumhun 머릿골 뇌",
        any(e.get("hun") == "머릿골" and e.get("eum") == "뇌" for e in brain.get("eumhun", [])),
        repr(brain.get("eumhun")))
    add("謂 has its own entry, eumhun 이를 위",
        any(e.get("eum") == "위" for e in (chars_out.get("謂") or {}).get("eumhun", [])),
        repr((chars_out.get("謂") or {}).get("eumhun")))
    # Unihan-only characters and school list glyphs ADDENDUM (2026-11-03).
    for c, eum, gloss in (("垣", "원", "low wall"), ("羔", "고", "lamb")):
        got = chars_out.get(c) or {}
        add("%s built from Unihan: reading %s, gloss %s" % (c, eum, gloss),
            eum in got.get("readings", []) and any(gloss in g for g in got.get("glosses", [])),
            repr({k: got.get(k) for k in ("readings", "glosses")}))
    add("a character the school list prints in another glyph has its level",
        all(lvl(c) == want for c, want in (("衰", "h"), ("絶", "m"), ("毀", "h"), ("隸", "h"))),
        " ".join("%s=%s" % (c, lvl(c)) for c in "衰絶毀隸"))
    add("words keyed 腦卒中, not 匘卒中",
        "腦卒中" in words_out and "匘卒中" not in words_out,
        "腦卒中 %s, 匘卒中 %s" % ("腦卒中" in words_out, "匘卒中" in words_out))
    add("variants 学 -> 學", vmap.get("学") == "學", repr(vmap.get("学")))

    # Japanese shinjitai, only linked in Wiktionary's Translingual section
    shinjitai = {"気": "氣", "実": "實", "戦": "戰", "続": "續",
                 "楽": "樂", "広": "廣", "図": "圖", "県": "縣"}
    mapped, unmapped = [], []
    for var, canon in sorted(shinjitai.items()):
        if vmap.get(var) == canon:
            mapped.append("%s->%s" % (var, canon))
        else:
            why = ("has its own Korean hanja entry (readings %s) - not shadowed"
                   % ",".join(chars_out[var]["readings"])) if var in chars_out \
                  else ("no link in any source; got %r" % vmap.get(var))
            unmapped.append("%s: %s" % (var, why))
    add("shinjitai 気/実/図/戦/続/楽/広 mapped",
        all(vmap.get(v) == c for v, c in
            [("気", "氣"), ("実", "實"), ("図", "圖"), ("戦", "戰"),
             ("続", "續"), ("楽", "樂"), ("広", "廣")]),
        "mapped: " + ", ".join(mapped)
        + ("\n        unmapped: " + " | ".join(unmapped) if unmapped else ""))

    # Every form reaches a card, in as many steps as its sources need: 饮 is
    # the simplified form of 飲, which is a form of 飮.
    dead_end = [f + "->" + a for f, a in vmap.items() if a not in chars_out]
    add("every variant opens a card", not dead_end, " ".join(dead_end[:20]))
    for var, canon in (("饮", "飮"), ("乡", "鄕"), ("饼", "餠"), ("岗", "岡"),
                       ("鉴", "鑑"), ("颠", "顚"), ("韧", "靭"), ("舗", "鋪"), ("働", "動")):
        add("variants %s -> %s" % (var, canon), vmap.get(var) == canon, repr(vmap.get(var)))

    # "also": the other characters a form writes.
    also = variants_obj["also"]
    bad_also = [f + ">" + others for f, others in also.items()
                if f not in chars_out and f not in vmap or f in others
                or len(set(others)) != len(others)
                or any(a not in chars_out or a == vmap.get(f) for a in others)]
    add("also: %d forms, each beside a card, naming other cards" % len(also),
        120 <= len(also) <= 260 and not bad_also, " ".join(bad_also[:10]))
    for form, a in (("医", "醫"), ("机", "機"), ("种", "種"), ("园", "園"),
                    ("术", "術"), ("坏", "壞"), ("担", "擔"), ("芸", "藝"),
                    ("予", "豫"), ("証", "證"), ("获", "穫"), ("发", "髮")):
        add("  %s also writes %s" % (form, a), a in also.get(form, ""), repr(also.get(form)))

    # Regression: a variant that has its own Korean entry must never be
    # remapped, or the popup would show the wrong character's data.
    # 県 is no longer an example here: it is a glyph alias of 縣 (below).
    for var, gloss in (("医", "동개 예"), ("缶", "부")):
        add("  %s keeps its own entry, stays unmapped (%s)" % (var, gloss),
            var in chars_out and var not in vmap,
            "in hanja.json=%s, variants[%s]=%r"
            % (var in chars_out, var, vmap.get(var)))

    # Glyph aliases (SPEC addendum): the measured list, B -> A in variants
    # and B gone from hanja.json; the balanced twins and 余 keep their cards.
    built = {(b, a) for b, a in vmap.items()
             if a in chars_out and (b, a) in GLYPH_ALIASES_EXPECTED}
    ga_bad = sorted(b for b, a in GLYPH_ALIASES_EXPECTED
                    if vmap.get(b) != a or b in chars_out)
    add("glyph aliases: %d pairs match the SPEC list, none in hanja.json"
        % len(GLYPH_ALIASES_EXPECTED),
        len(built) == len(GLYPH_ALIASES_EXPECTED) and not ga_bad,
        "%d built; wrong: %s" % (len(built), " ".join(ga_bad) or "-"))
    for var, canon in (("黄", "黃"), ("説", "說"), ("県", "縣")):
        add("  %s -> %s in variants, %s absent from hanja.json"
            % (var, canon, var),
            vmap.get(var) == canon and var not in chars_out,
            "variants[%s]=%r, in hanja.json=%s"
            % (var, vmap.get(var), var in chars_out))
    for var, why in (("余", "curriculum char beside 餘"),
                     ("晩", "balanced twin of 晚"),
                     ("秘", "balanced twin of 祕")):
        add("  %s keeps its own entry (%s)" % (var, why),
            var in chars_out and var not in vmap,
            "in hanja.json=%s, variants[%s]=%r"
            % (var in chars_out, var, vmap.get(var)))
    # rare flag (SPEC addendum)
    def sense_of(sp, hangul):
        for s in words_out.get(sp, []):
            if s["hangul"] == hangul:
                return s
        return None

    # 士氣/史記/監査/修道 are common *secondary* homographs: an earlier draft of
    # the predicate flagged them because alt_inbound is sparse. Guarded here.
    not_rare = [("國民", "국민"), ("學校", "학교"),
                ("資本主義", "자본주의"), ("感謝", "감사"),
                ("士氣", "사기"), ("史記", "사기"),
                ("監査", "감사"), ("修道", "수도"),
                # real words with no Wiktionary attestation, rescued by the
                # external corpus
                ("意中", "의중"), ("正史", "정사"), ("療養院", "요양원")]
    # Words whose hangul usually means something else are lessCommon (舍廊 and
    # 假裝 moved here from the rare list), and 理想 is no less common for its
    # northern reading 리상.
    not_rare += [("理想", "이상"), ("理想", "리상"), ("故事成語", "고사성어"),
                 ("改訂版", "개정판"), ("成功的", "성공적"), ("微笑", "미소")]
    rare_anchors = [("牛李", "우리"), ("丁抹", "정말"), ("生覺", "생각")]
    less_anchors = [("舍廊", "사랑"), ("肝臟", "간장"), ("假裝", "가장")]
    bad = []
    for sp, hg in not_rare:
        s = sense_of(sp, hg)
        if s is None or s.get("rare") or s.get("lessCommon"):
            bad.append("%s(%s) should carry NEITHER flag" % (sp, hg))
    for sp, hg in rare_anchors:
        s = sense_of(sp, hg)
        if s is None or not s.get("rare"):
            bad.append("%s(%s) SHOULD be rare" % (sp, hg))
    for sp, hg in less_anchors:
        s = sense_of(sp, hg)
        if s is None or not s.get("lessCommon"):
            bad.append("%s(%s) SHOULD be lessCommon" % (sp, hg))
    add("rare-flag anchors", not bad,
        "; ".join(bad) if bad else
        "neither: %s | rare: 牛李 丁抹 生覺 | lessCommon: 舍廊 肝臟 假裝"
        % " ".join(sp for sp, _ in not_rare))
    both = [(sp, s["hangul"]) for sp, lst in words_out.items() for s in lst
            if s.get("rare") and s.get("lessCommon")]
    n_rare = sum(1 for lst in words_out.values() for s in lst if s.get("rare"))
    n_less = sum(1 for lst in words_out.values() for s in lst
                 if s.get("lessCommon"))
    add("no sense-set carries both rare and lessCommon",
        not both and n_rare > 0 and n_less > 0,
        ("%d offenders, e.g. %s" % (len(both), both[:3])) if both else
        "%s rare, %s lessCommon" % (format(n_rare, ","), format(n_less, ",")))
    # Curated compounds carry rare and lessCommon under the runtime join's
    # rule (every sense of the spelling flagged the same way): emitted and
    # joined surfaces must be incapable of disagreeing, and a row never
    # carries both. 丁抹 sits in 丁's inline list rare; 舍廊 in 舍's list
    # lessCommon; 無理 sits in 無's inline list unflagged.
    def inline_cpd(char, sp):
        e = chars_out.get(char)
        for x in (e["compounds"] if e else []):
            if x["hanja"] == sp:
                return x
        return None

    def row_rank(x):
        return 2 if x.get("rare") else 1 if x.get("lessCommon") else 0
    jeongmal = inline_cpd("丁", "丁抹")
    sarang = inline_cpd("舍", "舍廊")
    muri = inline_cpd("無", "無理")
    add("inline compound rare/lessCommon matches the join rule",
        jeongmal is not None and jeongmal.get("rare") is True
        and "lessCommon" not in jeongmal
        and sarang is not None and sarang.get("lessCommon") is True
        and "rare" not in sarang
        and muri is not None and "rare" not in muri
        and "lessCommon" not in muri
        and all(not (x.get("rare") and x.get("lessCommon"))
                and row_rank(x) == flag_rank(words_out.get(x["hanja"]))
                for e in chars_out.values() for x in e["compounds"]
                if x.get("hanja")),
        "丁抹=%s 舍廊=%s 無理=%s" % (json.dumps(jeongmal, ensure_ascii=False),
                                   json.dumps(sarang, ensure_ascii=False),
                                   json.dumps(muri, ensure_ascii=False)))
    # Which word leads for a hangul (pipeline/homographs.json).
    def flag_of(sp, hangul):
        s = sense_of(sp, hangul)
        return 2 if s.get("rare") else 1 if s.get("lessCommon") else 0

    add("byHangul order: unflagged, then lessCommon, then rare",
        all(flag_of(a, h) <= flag_of(b, h)
            for h, l in by_hangul.items() for a, b in zip(l, l[1:])),
        "e.g. 사랑 -> %s, 우리 -> %s, 간장 -> %s"
        % tuple(json.dumps(by_hangul.get(h), ensure_ascii=False)
                for h in ("사랑", "우리", "간장")))
    native_out = native_obj["words"] if native_obj else {}
    bad = ["%s %s" % (h, row[0]) for h, row in LEADS.items()
           if (not all(flag_of(sp, h) for sp in by_hangul.get(h, ["?"]))
               if not all_han(row[0]) else
               by_hangul.get(h, [""])[0] != ADDED["lead"].get(h, row)[0]
               or flag_of(row[0], h))]
    add("the word that was read as the everyday one leads its hangul",
        not bad, ", ".join(bad[:10]) or "%s hangul; 사고 %s, 인력 %s, 시위 %s"
        % (format(len(LEADS), ","), *(by_hangul[h][0] for h in ("사고", "인력", "시위"))))
    bad = ["%s %s" % (sp, h) for h, l in by_hangul.items() for sp in l
           if flag_of(sp, h) and len(l) == 1 and h not in native_out
           and not native_leads(h, native_out) and h not in ADDED["after"]]
    add("a flag only where another word has the same hangul", not bad,
        ", ".join(bad[:10]) or "고사성어, 경험치 and all other words without a "
        "homonym carry none")
    # Words only the Korean dictionaries have (corpus_words.py).
    want = [("요기", "療飢"), ("대열", "隊列"), ("소극적", "消極的"), ("무운", "武運"),
            ("결재", "決裁"), ("위법", "違法"), ("촉구", "促求"), ("당분간", "當分間"),
            ("온고지신", "溫故知新"), ("심심", "甚深"), ("차기", "次期"),
            ("수술실", "手術室"), ("소상공인", "小商工人"), ("이상형", "理想型")]
    bad = ["%s %s" % (h, sp) for h, sp in want if sp not in by_hangul.get(h, ())]
    bad += ["%s %s" % (h, sp) for h, row in ADDED["lead"].items()
            for sp in row[:1] if by_hangul.get(h, [""])[0] != sp or flag_of(sp, h)]
    bad += ["%s %s" % (h, sp) for h, row in ADDED["after"].items()
            for sp in row if not flag_of(sp, h)]
    bad += [h for h in ("하고", "말은", "이건", "중시하", "수반하", "발하")
            if h in by_hangul]
    bad += ["%s with an English field" % h for h, sp in want
            if "glosses" in (sense_of(sp, h) or {})]
    if sense_of("勞苦", "노고").get("glosses") != sense_of("勞苦", "로고")["glosses"]:
        bad.append("노고 勞苦 without the meaning 로고 has")
    add("added words: everyday ones are in, and none hides a verb form", not bad,
        ", ".join(bad[:10]) or "in: %s; out: 하고 말은 이건"
        % " ".join(h for h, _ in want))
    want = [("심증", "心證"), ("온기", "溫氣"), ("감사", "感謝"), ("각급", "各級"),
            ("견지", "見地"), ("용건", "用件")]
    bad = ["%s %s" % (h, sp) for h, sp in want if by_hangul.get(h, [""])[0] != sp
           or flag_of(sp, h)]
    bad += ["%s %s before %s" % (h, late, sp)
            for h, sp, late in (("유리", "有利", "有理"), ("고대", "苦待", "高大"))
            if late not in by_hangul[h]
            or by_hangul[h].index(sp) > by_hangul[h].index(late)]
    if not flag_of("立案", "입안") or not native_leads("입안", native_out):
        bad.append("입안 立案 before the inside of the mouth")
    add("added words: none stands before the word a reader means", not bad,
        ", ".join(bad) or " ".join("%s %s" % w for w in want))
    want = [("인상", "引上", "印象"), ("시사", "示唆", "時事"), ("조장", "助長", "組長"),
            ("사모", "思慕", "師母")]
    bad = ["%s %s" % (h, sp) for h, sp, other in want
           if not sense_of(sp, h).get("do") or sense_of(other, h).get("do")]
    add("a word that makes a verb with 하다 is marked beside one that does not",
        not bad, ", ".join(bad) or " ".join("%s하다 %s" % w[:2] for w in want))
    bad = [h for h, row in LAST.items() if by_hangul.get(h, [])[-len(row):] != row
           or not all(flag_of(sp, h) for sp in row)]
    add("words with a sexual or violent meaning come last", not bad,
        ", ".join(bad) or "%d hangul, e.g. 시간 -> %s"
        % (len(LAST), " ".join(by_hangul["시간"])))

    add("words.json 國民 -> 국민",
        any(x["hangul"] == "국민" for x in words_out.get("國民", [])),
        json.dumps(words_out.get("國民"), ensure_ascii=False))
    joined = [("國際通貨基金", "국제통화기금"), ("視覺障礙人", "시각장애인")]
    add("a term of several words opens when written together",
        all(by_hangul.get(h) == [sp] and sense_of(sp, h)["glosses"] for sp, h in joined)
        and not any(" " in h for h in by_hangul),
        ", ".join("%s %s" % p for p in joined))
    hp_count = sum(1 for lst in words_out.values()
                   for x in lst if x.get("hp"))
    add("hp flag: 大韓民國 marked, and flag is neither empty nor universal",
        any(x.get("hp") for x in words_out.get("大韓民國", []))
        and 0 < hp_count < sum(len(l) for l in words_out.values()),
        "大韓民國=%s | %s hp senses total" % (
            json.dumps(words_out.get("大韓民國"), ensure_ascii=False),
            format(hp_count, ",")))
    add("byHangul[국민] includes 國民",
        "國民" in (by_hangul.get("국민") or []),
        json.dumps(by_hangul.get("국민"), ensure_ascii=False))

    # Canonical keys ADDENDUM: the runtime NFC-normalizes and variant-maps a
    # selection before it ever touches `words`, so any key that is not already
    # canonical is either unreachable or a silent redirect to another record.
    def canon(sp):
        return "".join(vmap.get(ch, ch)
                       for ch in unicodedata.normalize("NFC", sp))

    non_canon = [sp for sp in words_out if canon(sp) != sp]
    add("every words key is variant-canonical (lookup can reach it)",
        not non_canon,
        "%d of %d keys would re-map%s" % (
            len(non_canon), len(words_out),
            "" if not non_canon else ", e.g. " + ", ".join(
                "%s->%s" % (sp, canon(sp)) for sp in non_canon[:5])))
    bad_ref = sorted({sp for lst in by_hangul.values() for sp in lst
                      if sp not in words_out})
    add("byHangul points only at existing words keys", not bad_ref,
        "%d dangling%s" % (len(bad_ref),
                           "" if not bad_ref else ": " + " ".join(bad_ref[:5])))
    bad_cw = sorted({sp for e in chars_out.values()
                     for sp in (e.get("cw") or [])
                     if canon(sp) != sp}
                    | {x["hanja"] for e in chars_out.values()
                       for x in e["compounds"] if canon(x["hanja"]) != x["hanja"]})
    add("cw / compounds spellings are canonical too", not bad_cw,
        "%d non-canonical%s" % (len(bad_cw),
                                "" if not bad_cw else ": " + " ".join(bad_cw[:5])))
    # 中腦 was unreachable (中 + 腦->匘) and 一舉兩得 redirected into 一擧兩得.
    noe = words_out.get(canon("中腦"))
    jugeo = words_out.get(canon("一舉兩得"))
    add("re-keyed records survive the merge (中腦 -> %s, 一舉兩得 -> %s)"
        % (canon("中腦"), canon("一舉兩得")),
        bool(noe) and any(x["hangul"] == "중뇌" for x in noe)
        and bool(jugeo) and "一舉兩得" not in words_out
        and any(x["hangul"] == "일거양득" for x in jugeo),
        "%s=%s | %s=%s" % (
            canon("中腦"), json.dumps(noe, ensure_ascii=False),
            canon("一舉兩得"), json.dumps(jugeo, ensure_ascii=False)))

    # Length metadata ADDENDUM: lookup.js segments up to these lengths.
    real_w = max((len(sp) for sp in words_out), default=0)
    real_h = max((len(h) for h in by_hangul), default=0)
    add("maxWordLen / maxHangulLen match the shipped keys",
        words_obj.get("maxWordLen") == real_w
        and words_obj.get("maxHangulLen") == real_h
        and real_w >= 6,
        "declared %s/%s, actual %d/%d (longest: %s, %s)" % (
            words_obj.get("maxWordLen"), words_obj.get("maxHangulLen"),
            real_w, real_h,
            max((sp for sp in words_out), key=len, default=""),
            max((h for h in by_hangul), key=len, default="")))

    # Romanized search v2 (SPEC ADDENDUM 2026-08-31): the RR anchors moved to
    # the node suite (test/lookup.test.mjs), which sweeps extension/rr.js
    # against pipeline/rr.py directly. Nothing romanization-shaped ships from
    # the build any more, so nothing is verified here.

    # --- decomp.json (SPEC character-decomposition addendum) -----------
    if decomp_obj is not None:
        dp = decomp_obj["parts"]
        add("decomp.json schema", decomp_obj.get("v") == 1
            and isinstance(dp, dict)
            and all(isinstance(k, str) and len(k) == 1 for k in list(dp)[:2000]),
            "v=%s, %s entries" % (decomp_obj.get("v"), format(len(dp), ",")))
        # Each anchor pins one rule: the plain split, the K-form pick, the
        # radical alias, the skip-through of an above-BMP part, and the
        # reading-less shape row.
        d_anchors = [
            ("依", [["亻", "人"], ["衣"]]),
            ("國", [["囗"], ["或"]]),
            ("明", [["日"], ["月"]]),
            ("或", [["戈"], ["口"], ["一"]]),
            ("克", [["十"], ["兄"]]),
            ("誨", [["訁", "言"], ["每"]]),
            ("乾", [["十"], ["早"], ["乞"]]),
            ("疑", [["匕"], ["矢"], ["龴", None], ["疋"]]),
            # above-BMP radical forms: the alias supplies the display glyph
            # the skip-through rule would otherwise have no way to produce.
            ("飮", [["食"], ["欠"]]),
            ("學", [["臼"], ["爻"], ["冖"], ["子"]]),
            # dead-end rule: 雔 has no card and splits cleanly into two 隹,
            # so 雙 shows 隹 + 隹 + 又 instead of an inert 雔 row.
            ("雙", [["隹"], ["隹"], ["又"]]),
            # supplement alias + substantiality together: ⺊ aliases to 卜
            # (2 strokes), which is what keeps 上 emitted at all.
            ("上", [["⺊", "卜"], ["一"]]),
            ("玉", [["王"], ["丶"]]),
            # glyph-alias parts: the IDS writes the folded twin, the row
            # opens the Korean-standard card (SPEC "Glyph aliases").
            ("普", [["並", "竝"], ["日"]]),
            ("讏", [["衞", "衛"], ["言"]]),
        ]
        bad = ["%s -> %s (want %s)" % (c, json.dumps(dp.get(c), ensure_ascii=False),
                                       json.dumps(want, ensure_ascii=False))
               for c, want in d_anchors if dp.get(c) != want]
        add("decomp anchors (pick, alias, skip-through, shape row)", not bad,
            "%d/%d pass%s" % (len(d_anchors) - len(bad), len(d_anchors),
                              "" if not bad else "; FAILED " + "; ".join(bad)))
        # 無 is ⿱{56}灬 and {56} substitutes to ？; 乙 and 一 are their own
        # IDS, so they have one part and fail the visibility rule; 心, 戈
        # and 竹 split into single strokes only, which the substantiality
        # rule suppresses.
        absent = [c for c in ("無", "乙", "一", "心", "戈", "竹") if c in dp]
        add("decomp absences (placeholder, atomic, strokes-only)", not absent,
            "present but should not be: %s" % (absent or "(none)"))
        # Negative invariants over the whole emit.
        bad_char, short, blind = [], [], []
        for c, rows in dp.items():
            if len(rows) < 2:
                short.append(c)
            targets = [r[1] if len(r) > 1 and r[1] else r[0] for r in rows]
            if not any(t in chars_out for t in targets):
                blind.append(c)
            for r in rows:
                g = r[0]
                o = ord(g)
                if (len(g) != 1 or o > 0xFFFF or 0x2FF0 <= o <= 0x2FFF
                        or g in "{}？" or g == "㇯" or g == "〾"):
                    bad_char.append("%s:%s" % (c, g))
        add("decomp invariants: BMP parts only, no IDC/operator/placeholder/？",
            not bad_char, "%s rows checked; %d offenders%s"
            % (format(sum(len(v) for v in dp.values()), ","), len(bad_char),
               "" if not bad_char else " e.g. " + ", ".join(bad_char[:5])))
        add("decomp visibility rule holds (>= 2 parts, >= 1 in dictionary)",
            not short and not blind,
            "%d entries with < 2 parts, %d with no dictionary part%s"
            % (len(short), len(blind),
               "" if not (short or blind) else " e.g. " + "".join((short + blind)[:5])))
        # Every stated target must be openable, or a part row would navigate
        # to a card that does not exist.
        dead = [(c, r[1]) for c, rows in dp.items() for r in rows
                if len(r) > 1 and r[1] and r[1] not in chars_out]
        add("decomp targets all resolve to a hanja.json entry", not dead,
            "%d dead targets%s" % (len(dead),
                                   "" if not dead else " e.g. %s" % dead[:5]))

        # --- phonetic pins (SPEC phonetic-components addendum) ---------
        ph = decomp_obj.get("phon") or {}

        def pin_target(c):
            i = ph.get(c)
            if not isinstance(i, int) or c not in dp or not 0 <= i < len(dp[c]):
                return None
            r = dp[c][i]
            return r[1] if len(r) > 1 and isinstance(r[1], str) else r[0]

        add("phon anchor: 請 pins 靑 (exact tier, 청)",
            pin_target("請") == "靑", "pins %r" % pin_target("請"))
        add("phon anchor: 江 pins 工 (series tier despite 강/공)",
            pin_target("江") == "工", "pins %r" % pin_target("江"))
        # The sound in the shape it takes on top of another part, or in a
        # form that has no card.
        for part, users in (("尙", "常堂當賞掌裳嘗黨"), ("熒", "榮營螢"),
                            ("弟", "第"), ("正", "定"), ("茲", "慈磁滋"),
                            ("曺", "遭槽漕"), ("川", "巡")):
            off = [c for c in users if pin_target(c) != part]
            add("phon anchor: %s is the sound of %s" % (part, users), not off,
                " ".join("%s pins %r" % (c, pin_target(c)) for c in off))
        absent_pin = [c for c in ("主", "州", "樂", "受", "采", "是") if c in ph]
        add("phon absences: 主/州 (stroke rule), 樂 受 采 是 (override)", not absent_pin,
            "pinned but should not be: %s" % (absent_pin or "(none)"))
        # A pin pointing at a missing, out-of-range or inert row would ship
        # a marker the UI cannot place (the rare-flag drift lesson).
        bad_pin = []
        for c, i in ph.items():
            rows = dp.get(c)
            ok = (rows is not None and isinstance(i, int)
                  and 0 <= i < len(rows))
            if ok:
                r = rows[i]
                t = r[1] if len(r) > 1 else r[0]
                ok = ((len(r) == 1 or isinstance(r[1], str))
                      and t in chars_out)
            if not ok:
                bad_pin.append(c)
        add("phon invariants: map non-empty, every index in range and its "
            "row clickable", ph and not bad_pin,
            "%s pins; %d offenders%s" % (format(len(ph), ","), len(bad_pin),
                                         "" if not bad_pin
                                         else " e.g. %s" % bad_pin[:5]))

    # --- frequency bucket (SPEC addendum) ------------------------------
    f_vals = [s.get("f") for lst in words_out.values() for s in lst]
    bad_f = [v for v in f_vals if v is not None and (not isinstance(v, int)
                                                     or v < 0 or v > 9)]
    ranked = [v for v in f_vals if v is not None]
    add("words.json `f` bucket: integer 0-9 or absent",
        not bad_f and ranked,
        "%s of %s sense-sets ranked; distribution %s"
        % (format(len(ranked), ","), format(len(f_vals), ","),
           " ".join("f%d=%d" % (b, ranked.count(b)) for b in range(10))))
    def fof(sp):
        lst = words_out.get(sp) or [{}]
        return lst[0].get("f")

    # Anchors: the bucket must be present for attested words, absent for a word
    # the corpus cannot see at all, and monotone in real frequency. Exact
    # values are corpus-dependent, so the check is ordering, not magnitude.
    f_guk, f_sigan, f_hakgyo, f_igwol = (fof("國民"), fof("時間"),
                                         fof("學校"), fof("翌月"))
    add("`f` anchors: ranked where attested, absent where not, monotone",
        f_guk is not None and f_sigan is not None and f_hakgyo is not None
        and f_igwol is None and f_sigan < f_guk and f_sigan <= 3,
        "時間=%s 學校=%s 國民=%s 翌月=%s (unranked)"
        % (f_sigan, f_hakgyo, f_guk, f_igwol))

    # Which hanja word leads (SPEC "Which hanja word leads").
    leads = {h: (by_hangul.get(h) or [None])[0] for h in (
        "결정", "보고", "취소", "소식", "중심", "지지", "대신", "미국", "적군")}
    add("byHangul: the commonest hanja word leads",
        leads == {"결정": "決定", "보고": "報告", "취소": "取消", "소식": "消息",
                  "중심": "中心", "지지": "支持", "대신": "代身", "미국": "美國",
                  "적군": "敵軍"}, json.dumps(leads, ensure_ascii=False))

    # --- native.json (SPEC "Native Korean words" addendum) -------------
    if native_obj is not None:
        nw = native_obj["words"]

        def ngloss(h):
            return [g for e in nw.get(h) or [] for g in e["glosses"]]

        add("native: 하늘 present with a sky gloss",
            any(re.search(r"\bsky\b", g, re.I) for g in ngloss("하늘")),
            json.dumps(nw.get("하늘"), ensure_ascii=False))
        add("native: 사랑 present with a love gloss",
            any(re.search(r"\blove\b", g, re.I) for g in ngloss("사랑")),
            json.dumps(nw.get("사랑"), ensure_ascii=False))
        add("native: 먹다 present as a verb",
            any(e["pos"] == "verb" for e in nw.get("먹다") or []),
            json.dumps(nw.get("먹다"), ensure_ascii=False))
        add("native: 국민 absent (sino)", "국민" not in nw,
            json.dumps(nw.get("국민"), ensure_ascii=False))
        # SPEC "A native word above its reading list": a sense written as a
        # hanja and a colon is Sino-Korean and leaves the table, and an entry
        # with nothing else goes with it.
        sino_senses = [h for h, rows in nw.items() for e in rows
                       for g in e["glosses"] if RE_SINO_SENSE.match(g)]
        add("native: no sense written as a hanja and a colon (full scan)",
            not sino_senses, " ".join(sino_senses[:5]))
        add("native: 난 absent (its senses were 亂 欄 難)", "난" not in nw,
            json.dumps(nw.get("난"), ensure_ascii=False))
        add("native: 드리다 present as a verb (a humble form that defines itself)",
            any(e["pos"] == "verb" for e in nw.get("드리다") or []),
            json.dumps(nw.get("드리다"), ensure_ascii=False))
        add("native: 드리다 keeps its giving sense",
            any(re.search(r"\bto offer\b", g) for g in ngloss("드리다")),
            json.dumps(nw.get("드리다"), ensure_ascii=False))
        for h in ("내게", "제게"):
            add("native: %s absent (a dative form, not a word)" % h,
                h not in nw, json.dumps(nw.get(h), ensure_ascii=False))
        # One sense per etymology before second senses, and none of the
        # conjugated forms or usage examples the review found.
        for h, want in (("눈", "snow"), ("눈", "eye"), ("배", "ship"),
                        ("배", "pear"), ("쓰다", "write"), ("쓰다", "use")):
            add("native: %s says %s" % (h, want),
                any(re.search(r"\b%s\b" % want, g) for g in ngloss(h)),
                json.dumps(nw.get(h), ensure_ascii=False))
        odd = [h for h, rows in nw.items() for e in rows
               if e["pos"] in ("verb", "adj") and not h.endswith("다")
               and h not in NATIVE_ODD_VERBS]
        add("native: every verb and adjective headword ends in 다", not odd,
            " ".join(odd[:8]))
        no_latin = [h for h, rows in nw.items() for e in rows
                    for g in e["glosses"] if not re.search("[A-Za-z]", g)]
        add("native: no gloss is a Korean usage example", not no_latin,
            " ".join(no_latin[:8]))
        hybrids = {h: next((p["hanja"] for e in nw.get(h) or []
                            if e["pos"] == ("adj" if h == "강하다" else "verb")
                            for p in e.get("parts") or [] if "hanja" in p), None)
                   for h in ("원하다", "계속하다", "전화하다", "식사하다",
                             "포기하다", "조사하다", "정하다", "강하다",
                             "발전하다", "고문하다", "복사하다")}
        add("native: everyday hybrids carry their own hanja",
            hybrids == {"원하다": "願", "계속하다": "繼續", "전화하다": "電話",
                        "식사하다": "食事", "포기하다": "拋棄", "조사하다": "調査",
                        "정하다": "定", "강하다": "強", "발전하다": "發展",
                        "고문하다": "拷問", "복사하다": "複寫"},
            json.dumps(hybrids, ensure_ascii=False))
        add("native: 척 keeps its pretense sense",
            any(re.search(r"\bpretense\b", g) for g in ngloss("척")),
            json.dumps(nw.get("척"), ensure_ascii=False))
        # Inflected stubs (SPEC "INFLECTED STUBS LEAVE native.json"): the
        # SPEC's anchors, 어떻게 keeping its senses beyond the dropped
        # "adverbial form of 어떻다", and a scan of every emitted gloss
        # against the rule itself.
        for h in ("있어", "해요", "사는", "나는", "저는", "우린", "빨간", "강한"):
            add("native stubs: %s absent (inflected form)" % h,
                h not in nw, json.dumps(nw.get(h), ensure_ascii=False))
        for h in ("돟다", "어떻게", "그러나", "감사합니다"):
            add("native stubs: %s present" % h,
                h in nw, json.dumps(nw.get(h), ensure_ascii=False))
        add("native stubs: 어떻게 keeps more than one gloss",
            len(ngloss("어떻게")) > 1,
            json.dumps(nw.get("어떻게"), ensure_ascii=False))
        # A defined honorific or humble form is exempt (드리다 "humble form of
        # 주다 (juda); to offer, to give, to present").
        stubs = [h for h, rows in nw.items() for e in rows
                 for g in e["glosses"]
                 if is_inflected_stub(g) and not RE_DEFINED_FORM.match(g)]
        add("native stubs: no emitted gloss matches the rule (full scan)",
            not stubs, "%d e.g. %s" % (len(stubs), " ".join(stubs[:5])))
        # Place lane (SPEC "Place names and origin markers"): 서울 has a
        # dated common-noun sense that the skip list keeps out, so its
        # only row is the place.
        add("native: 서울 has only a place row (dated noun sense skipped)",
            [e["pos"] for e in nw.get("서울") or []] == ["name"],
            json.dumps(nw.get("서울"), ensure_ascii=False))

        def place(h):
            return next((e for e in nw.get(h) or [] if e["pos"] == "name"),
                        None)

        def origin(h, pos):
            e = next((e for e in nw.get(h) or [] if e["pos"] == pos), None)
            return e.get("origin") if e else None

        for h, want in (("서울", "native"), ("런던", "loan"),
                        ("몽골", "loan"), ("부탄", "loan")):
            add("native place: %s present, origin %s" % (h, want),
                place(h) is not None and place(h).get("origin") == want,
                json.dumps(place(h), ensure_ascii=False))
        for h in ("미국", "나라", "지난", "가자"):
            add("native place: %s absent from the lane" % h,
                place(h) is None,
                json.dumps(nw.get(h), ensure_ascii=False))
        for h, pos, want in (("가드", "noun", "loan"),
                             ("하늘", "noun", "native"),
                             ("가공되다", "verb", "hybrid")):
            add("native origin: %s %s" % (h, want),
                origin(h, pos) == want,
                json.dumps(nw.get(h), ensure_ascii=False))
        # Names and other spellings (SPEC "Other spellings, short forms and
        # names"): the everyday ones are in, first names and names that are
        # other words first are out, and every short form names an entry.
        def lead(h):
            e = (nw.get(h) or [{}])[0]
            return e.get("pos"), e.get("alt")

        for h, want in (("크리스마스", ("proper", None)), ("하느님", ("proper", None)),
                        ("하나님", ("proper", None)), ("갖다", ("verb", "가지다")),
                        ("재밌다", ("adj", "재미있다")), ("아뇨", ("intj", "아니요")),
                        ("이따", ("adv", "이따가")), ("헨리", (None, None)),
                        ("에서", (None, None)), ("토스", (None, None))):
            add("names and short forms: %s is %s" % (h, want), lead(h) == want,
                json.dumps(nw.get(h), ensure_ascii=False))
        astray = [h for h, es in nw.items() for e in es
                  if "alt" in e and e["alt"] not in nw
                  and e["alt"] not in words_obj["byHangul"]]
        add("short forms: the full word has an entry of its own", not astray,
            " ".join(astray[:20]))
        # Hybrid parts (SPEC "Whole-word native precedence and hybrid
        # parts"): the SPEC's anchors, never on a non-hybrid, and every
        # parts list reassembles its headword (hanja parts one syllable
        # per character). 공부하다, 전혀 and 선생님 enter through the
        # mixed-form rule (Wiktionary's only hanja tag on them is a mixed
        # form); 연습하다 and 상하다 pin the dominant homograph.
        def parts_of(h, pos):
            e = next((e for e in nw.get(h) or [] if e["pos"] == pos), None)
            return e.get("parts") if e else None

        for h, pos, want in (
                ("가공되다", "verb",
                 [{"hanja": "加工", "hangul": "가공"}, {"hangul": "되다"}]),
                ("이해하다", "verb",
                 [{"hanja": "理解", "hangul": "이해"}, {"hangul": "하다"}]),
                ("공부하다", "verb",
                 [{"hanja": "工夫", "hangul": "공부"}, {"hangul": "하다"}]),
                ("전혀", "adv",
                 [{"hanja": "全", "hangul": "전"}, {"hangul": "혀"}]),
                ("선생님", "noun",
                 [{"hanja": "先生", "hangul": "선생"}, {"hangul": "님"}]),
                ("연습하다", "verb",
                 [{"hanja": "練習", "hangul": "연습"}, {"hangul": "하다"}]),
                ("상하다", "verb",
                 [{"hanja": "傷", "hangul": "상"}, {"hangul": "하다"}])):
            add("native parts: %s == %s" % (h, " + ".join(
                    p.get("hanja", p["hangul"]) for p in want)),
                parts_of(h, pos) == want,
                json.dumps(nw.get(h), ensure_ascii=False))
        for h, pos in (("공부하다", "verb"), ("전혀", "adv"),
                       ("선생님", "noun")):
            add("native origin: %s hybrid (mixed-form admission)" % h,
                origin(h, pos) == "hybrid", "origin %s" % origin(h, pos))
        stray = [h for h, rows in nw.items() for e in rows
                 if "parts" in e and e.get("origin") != "hybrid"]
        add("native parts: never on a non-hybrid", not stray,
            " ".join(stray[:5]))

        def well_formed(h, ps):
            return (bool(ps)
                    and "".join(p["hangul"] for p in ps) == h
                    and all(p["hangul"]
                            and set(p) in ({"hangul"}, {"hanja", "hangul"})
                            and ("hanja" not in p
                                 or (all_han(p["hanja"])
                                     and len(p["hanja"]) == len(p["hangul"])))
                            for p in ps))

        # A row is one word: 지원하다 is 支援, to support, and 志願, to apply.
        for h, pos, want in (
                ("지원하다", "verb", {"支援": "to support, to aid",
                                  "志願": "to apply"}),
                ("체하다", "verb", {"": "to pretend",
                                 "滯": "to have an upset stomach"}),
                ("구하다", "verb", {"求": "to look for, to seek",
                                 "救": "to save, to rescue"}),
                ("임하다", "verb", {"臨": "to come, to arrive",
                                 "任": "to undertake, to assume, to take "
                                      "responsibility"})):
            got = [(row_hanja(e), e["glosses"][0]) for e in nw.get(h, ())
                   if e["pos"] == pos]
            add("native: %s has a row for each word, the everyday one first" % h,
                got == list(want.items()), str(got))
        twice = [h for h, rows in nw.items()
                 if len({(e["pos"], row_hanja(e)) for e in rows}) < len(rows)]
        add("native: two rows of one part of speech differ in their hanja",
            not twice, " ".join(twice[:5]))
        broken = [h for h, rows in nw.items() for e in rows
                  if "parts" in e and not well_formed(h, e["parts"])]
        add("native parts: every parts list reassembles its headword",
            not broken, " ".join(broken[:5]))
        n_hybrid = sum(1 for rows in nw.values() for e in rows
                       if e.get("origin") == "hybrid")
        n_parts = sum(1 for rows in nw.values() for e in rows
                      if "parts" in e)
        add("native parts: hybrids with parts (at least %d, measured "
            "2026-09-05)" % PARTS_LOW,
            PARTS_LOW <= n_parts <= n_hybrid,
            "%s of %s hybrids carry parts, %s without"
            % (format(n_parts, ","), format(n_hybrid, ","),
               format(n_hybrid - n_parts, ",")))
        add("native: every NOT_PLACE_OVERRIDES entry is out of the lane "
            "(%d listed)" % len(NOT_PLACE_OVERRIDES),
            all(place(h) is None for h in NOT_PLACE_OVERRIDES),
            " ".join(sorted(h for h in NOT_PLACE_OVERRIDES if place(h))))
        places = [h for h, rows in nw.items()
                  if any(e["pos"] == "name" for e in rows)]
        add("native: place lane count sane (about 630 expected)",
            450 <= len(places) <= 900,
            "%s place rows" % format(len(places), ","))
        bad_origin = [h for h, rows in nw.items() for e in rows
                      if "origin" in e
                      and e["origin"] not in ("native", "loan", "hybrid")]
        add("native: origin values in {native, loan, hybrid}",
            not bad_origin, " ".join(bad_origin[:5]))
        n_rows = sum(len(rows) for rows in nw.values())
        n_marked = sum(1 for rows in nw.values() for e in rows
                       if "origin" in e)
        add("native: most rows carry an origin (measured 2026-09-05)",
            n_marked >= 0.6 * n_rows,
            "%s of %s rows marked" % (format(n_marked, ","),
                                      format(n_rows, ",")))
        add("native: count sane (16,331 measured 2026-08-31)",
            12000 <= len(nw) <= 22000,
            "%s headwords" % format(len(nw), ","))
        add("native: maxLen matches the longest key",
            native_obj["maxLen"] == max((len(h) for h in nw), default=0),
            "maxLen %s, longest key %s syllables"
            % (native_obj["maxLen"],
               max((len(h) for h in nw), default=0)))
        # Romanized search v2: the `rr` block is retired; runtime rr.js
        # computes forms on demand, so native.json must not carry one.
        add("native: no `rr` block (romanized search v2)",
            "rr" not in native_obj,
            "keys: %s" % sorted(native_obj.keys()))
        # Lemma frequency (SPEC "Lemma frequency (build)"): `f` on verb
        # and adj rows only, the SPEC's anchors, and the bucket range.
        def lemma_f(h):
            vals = [e["f"] for e in nw.get(h) or []
                    if e["pos"] in ("verb", "adj") and "f" in e]
            return min(vals) if vals else None

        for h in ("하다", "살다"):
            add("native lemma freq: %s carries `f`" % h,
                lemma_f(h) is not None, "f %s" % lemma_f(h))
        add("native lemma freq: 하늘 (noun) carries no `f`",
            not any("f" in e for e in nw.get("하늘") or []),
            json.dumps(nw.get("하늘"), ensure_ascii=False))
        add("native lemma freq: 하다 in bucket 0 or 1",
            lemma_f("하다") in (0, 1), "f %s" % lemma_f("하다"))
        add("native lemma freq: 살다 no higher than 사다",
            lemma_f("살다") is not None and lemma_f("사다") is not None
            and lemma_f("살다") <= lemma_f("사다"),
            "살다 f %s, 사다 f %s" % (lemma_f("살다"), lemma_f("사다")))
        stray_f = [h for h, rows in nw.items() for e in rows
                   if "f" in e and e["pos"] not in ("verb", "adj")]
        add("native lemma freq: `f` never on a non-verb/adj row",
            not stray_f, " ".join(stray_f[:5]))
        all_f = [e["f"] for rows in nw.values() for e in rows if "f" in e]
        bad_f = [v for v in all_f
                 if not isinstance(v, int) or isinstance(v, bool)
                 or v < 0 or v > 9]
        add("native lemma freq: every `f` is an integer 0-9",
            all_f and not bad_f,
            "%s rows with `f`; distribution %s"
            % (format(len(all_f), ","),
               " ".join("f%d=%d" % (b, all_f.count(b)) for b in range(10))))

    # --- sino.json (SPEC "Sibling Sino readings" addendum) -------------
    if sino_obj is not None:
        sc = sino_obj["chars"]
        # Schema: per char, per language, 1-2 [reading, eum] pairs in
        # display order; unaligned readings (eum "") trail aligned ones;
        # empty languages and empty chars are omitted, never emitted.
        bad_schema = []
        for c, e in sc.items():
            if not e or set(e) - {"ja", "zh"}:
                bad_schema.append(c)
                continue
            for lang, rows in e.items():
                if (not rows or len(rows) > 2
                        or any(not (isinstance(r, list) and len(r) == 2
                                    and r[0] and isinstance(r[0], str)
                                    and isinstance(r[1], str))
                               for r in rows)):
                    bad_schema.append("%s.%s" % (c, lang))
                    continue
                tags = [bool(r[1]) for r in rows]
                if tags != sorted(tags, reverse=True):
                    bad_schema.append("%s.%s aligned-after-unaligned"
                                      % (c, lang))
        add("sino: schema (1-2 [reading, eum] pairs, aligned first)",
            sino_obj.get("version") == 1 and not bad_schema,
            "%s chars; %d offenders%s" % (
                format(len(sc), ","), len(bad_schema),
                "" if not bad_schema else " e.g. " + " ".join(
                    str(x) for x in bad_schema[:5])))

        # Anchors (SPEC, spike-verified pairings).
        def s_get(c, lang):
            return (sc.get(c) or {}).get(lang)

        s_anchors = [
            ("學", "ja", [["ガク", "학"]]),
            ("學", "zh", [["xué", "학"]]),
            ("樂", "ja", [["ガク", "악"], ["ラク", "락"]]),
            ("樂", "zh", [["yuè", "악"], ["lè", "락"]]),
            ("惡", "ja", [["アク", "악"], ["オ", "오"]]),
            ("惡", "zh", [["è", "악"], ["wù", "오"]]),
            ("讀", "ja", [["ドク", "독"], ["トウ", "두"]]),
            ("讀", "zh", [["dú", "독"], ["dòu", "두"]]),
            ("說", "ja", [["セツ", "설"], ["ゼイ", "세"]]),
            ("說", "zh", [["shuō", "설"]]),
            ("車", "ja", [["シャ", "차"]]),   # ja follows the data
            ("車", "zh", [["chē", "차"], ["jū", "거"]]),
            # 行: scorer-resolved since 2026-10-24 (its curated override
            # retired when 헹 left the readings); the pairing is unchanged
            ("行", "zh", [["xíng", "행"], ["háng", "항"]]),
            # The joyo table's order, its restricted readings last.
            ("納", "ja", [["ノウ", "납"], ["ナッ", "납"]]),
            ("女", "ja", [["ジョ", "녀"], ["ニョ", "녀"]]),
            ("塞", "zh", [["sài", "새"], ["sè", "색"]]),   # curated override
            ("罷", "zh", [["bà", "파"], ["pí", ""]]),      # curated override
        ]
        bad = ["%s.%s = %s (want %s)"
               % (c, lang, json.dumps(s_get(c, lang), ensure_ascii=False),
                  json.dumps(want, ensure_ascii=False))
               for c, lang, want in s_anchors if s_get(c, lang) != want]
        add("sino anchors (學 樂 惡 讀 說 車 行 納 女)", not bad,
            "%d/%d pass%s" % (len(s_anchors) - len(bad), len(s_anchors),
                              "" if not bad else "; FAILED "
                              + "; ".join(bad)))
        # Kun-only joyo chars have no Sino sound to show.
        add("sino: 串 has no ja entry (kun-only joyo char)",
            "ja" not in (sc.get("串") or {}),
            json.dumps(sc.get("串"), ensure_ascii=False))
        # Mandarin compound bridge (SPEC 2026-10-24): attested words decide
        # which reading a single-eum polyphone shows first.
        for c, want in (("大", ["dà", "대"]), ("和", ["hé", "화"]),
                        ("傳", ["chuán", "전"]), ("色", ["sè", "색"])):
            got = ((sc.get(c) or {}).get("zh") or [None])[0]
            add("sino zh bridge: %s shows %s first" % (c, want[0]), got == want,
                json.dumps((sc.get(c) or {}).get("zh"), ensure_ascii=False))
        hz = chars_out
        off_card = []
        for c, e in sc.items():
            rs = set(hz.get(c, {}).get("readings") or [])
            shown = {sino.norm_eum(x.get("eum") or "", rs)
                     for x in hz.get(c, {}).get("eumhun") or [] if x.get("eum")}
            if not shown:
                continue
            off_card += ["%s:%s" % (c, p[1]) for p in e.get("zh") or []
                         if p[1] and p[1] not in shown]
        add("sino zh bridge: no Mandarin pair names an eum the card does not show",
            not off_card, " ".join(off_card[:10]))
        # Readings follow the card, school eumhun (SPEC 2026-10-24).
        for c, want in (("互", ("서로", "호")), ("仰", ("우러를", "앙")),
                        ("策", ("꾀", "책")), ("侵", ("침노할", "침"))):
            got = [(x["hun"], x["eum"]) for x in chars_out.get(c, {}).get("eumhun") or []]
            add("school eumhun: %s is %s %s" % (c, want[0], want[1]), want in got,
                json.dumps(got, ensure_ascii=False))
        bare = [c for c, e in chars_out.items()
                if e.get("lvl") in ("m", "h") and not e.get("eumhun")]
        add("school eumhun: every school-level char has eumhun", not bare,
            " ".join(bare[:10]))
        # Names and the everyday meaning first (SPEC 2026-12-31).
        for c, want in (("酸", "실 산"), ("冒", "무릅쓸 모"), ("主", "주인 주"),
                        ("單", "홑 단"), ("踏", "밟을 답"), ("幺", "작을 요")):
            got = ["%s %s" % (x["hun"], x["eum"])
                   for x in chars_out.get(c, {}).get("eumhun") or []]
            add("names: %s is first %s" % (c, want), got[:1] == [want],
                " / ".join(got))
        got = (chars_out.get("生", {}).get("glosses") or [""])[0]
        add("meaning order: 生 starts with birth", "born" in got, got)
        for c, gone in (("大", "데"), ("色", "섹"), ("冊", "첵"), ("策", "첵"), ("塊", "궤")):
            add("readings follow the card: %s does not list %s" % (c, gone),
                gone not in (chars_out.get(c, {}).get("readings") or []),
                json.dumps(chars_out.get(c, {}).get("readings"), ensure_ascii=False))
        for c, kept in (("令", "영"), ("六", "육"), ("樂", "낙"), ("年", "연")):
            add("readings follow the card: %s keeps its word-initial %s" % (c, kept),
                kept in (chars_out.get(c, {}).get("readings") or []),
                json.dumps(chars_out.get(c, {}).get("readings"), ensure_ascii=False))
        # Word-level readings (SPEC "Word-level sibling readings").
        sw = sino_obj.get("words") or {}
        for k, want in (("學校", {"ja": "がっこう"}), ("明日", {"ja": "みょうにち", "jn": "あした"}),
                        ("今日", {"ja": "こんにち", "jn": "きょう"}), ("日本", {"jn": "にほん"}),
                        ("相對", {"ja": "そうたい"}), ("反應", {"jn": "はんのう"}),
                        ("終日", {"ja": "しゅうじつ"}), ("國民", {"ja": "こくみん"}),
                        ("音樂", {"ja": "おんがく"})):
            got = {x: v for x, v in (sw.get(k) or {}).items() if x in ("ja", "jn")}
            add("sino words: %s Japanese %s" % (k, json.dumps(want, ensure_ascii=False)),
                got == want, json.dumps(sw.get(k), ensure_ascii=False))
        for k, want in (("學校", {"ja": "がっこう", "zh": "xuéxiào"}),
                        ("明日", {"ja": "みょうにち", "jn": "あした", "zh": "míngrì"}),
                        ("國民", {"ja": "こくみん", "zh": "guómín"}),
                        ("音樂", {"ja": "おんがく", "zh": "yīnyuè"})):
            add("sino words: %s reads %s" % (k, json.dumps(want, ensure_ascii=False)),
                sw.get(k) == want, json.dumps(sw.get(k), ensure_ascii=False))
        add("sino words: 大學 zh dàxué", (sw.get("大學") or {}).get("zh") == "dàxué",
            json.dumps(sw.get("大學"), ensure_ascii=False))
        add("sino words: 代身 (Korean-only) has no entry", "代身" not in sw,
            json.dumps(sw.get("代身"), ensure_ascii=False))
        stray = [k for k in sw if k not in words_out]
        add("sino words: every key is a words.json key", not stray,
            " ".join(stray[:10]))
        bad_shape = [k for k, e in sw.items()
                     if not e or set(e) - {"ja", "jn", "zh"}
                     or not all(isinstance(v, str) and v for v in e.values())]
        add("sino words: entries are non-empty {ja, jn, zh} strings", not bad_shape,
            " ".join(bad_shape[:10]))

    if sino_report is not None:
        # The two property tests and the tier-2 sanity band run on build
        # data that the emitted files cannot reproduce, so --verify skips
        # them (like the override did-it-fire half of the rare flag).
        p1 = sino_report["p1"]
        add("sino property: corpus top reading is a joyo reading >= 95%",
            p1["pct"] >= 95.0,
            "%d/%d (%.1f%%; spike 99.2%%); exceptions: %s"
            % (p1["ok"], p1["seen"], p1["pct"],
               " | ".join(p1["exceptions"]) or "(none)"))
        p2 = sino_report["p2"]
        add("sino property: bridge and scorer agree through shared eums",
            p2["both"] > 0 and not p2["disagreements"],
            "%d/%d agree (spike 5/5): %s%s"
            % (p2["agree"], p2["both"], " | ".join(p2["agreements"]),
               ("; DISAGREE " + " | ".join(p2["disagreements"]))
               if p2["disagreements"] else ""))
        add("sino: tier-2 count sane (spike measured 1,409)",
            1200 <= sino_report["tier2"] <= 1600,
            "%s chars gained a tier-2 reading (%s)"
            % (format(sino_report["tier2"], ","),
               " ".join("%s=%d" % (k, v) for k, v in
                        sorted(sino_report["tier2_lvl"].items()))))

    # --- ko.json (SPEC "Korean language mode" addendum) ----------------
    if ko_obj is not None:
        kw, kn, kc = ko_obj["words"], ko_obj["natives"], ko_obj["chars"]
        for k, start in (("크리스마스|proper", "예수가 태어난 날"),
                         ("다윈|proper", "찰스"), ("사자자리|proper", "큰곰자리와"),
                         ("갖다|verb", "손이나 몸"), ("요크셔|proper", None),
                         ("구글|proper", None)):
            d = (kn.get(k) or {"d": [""]})["d"][0]
            add("ko name or short form: %s" % k,
                d.startswith(start) if start else k not in kn, d)

        def kd(tbl, k):
            e = tbl.get(k)
            return e["d"] if e else None

        def ks(tbl, k):
            e = tbl.get(k)
            return e.get("s") if e else None

        # Schema: {version, words, natives, chars}; every entry is {d, s}
        # with 1-2 non-empty definitions and a positive integer sense code.
        # A chars entry from ko-wiktionary (SPEC "SECOND CHAR SOURCE") has
        # no sense code and so no "s"; words and natives always carry one.
        bad_schema = []
        n_wikt_chars = 0
        own_people = {sp for h in people.BY_HAND["own"]
                      for sp in words_obj["people"].get(h, ())}
        for lane, tbl in (("words", kw), ("natives", kn), ("chars", kc)):
            for k, e in tbl.items():
                d, s = e.get("d"), e.get("s")
                keys = set(e) - ({"by"} if lane == "chars" else set())
                shapes = (({"d", "s"}, {"d"}) if lane == "chars" or k in own_people
                          else ({"d", "s"},))
                if (keys not in shapes or not isinstance(d, list)
                        or not 1 <= len(d) <= 2
                        or any(not (isinstance(x, str) and x.strip())
                               for x in d)
                        or ("s" in keys
                            and (not isinstance(s, int) or isinstance(s, bool)
                                 or s <= 0))):
                    bad_schema.append("%s:%s" % (lane, k))
                elif "s" not in keys:
                    n_wikt_chars += 1
        add("ko: schema (version 1; d = 1-2 definitions; s = positive int, "
            "absent only on ko-wiktionary chars and people.json)",
            ko_obj.get("version") == 1
            and set(ko_obj) == {"version", "words", "natives", "chars"}
            and not bad_schema,
            "words %s, natives %s, chars %s (%s without s); %d offenders%s" % (
                format(len(kw), ","), format(len(kn), ","),
                format(len(kc), ","), format(n_wikt_chars, ","),
                len(bad_schema),
                "" if not bad_schema else " e.g. " + " ".join(bad_schema[:5])))

        # Key agreement: every key exists in the file it decorates, with
        # the native key as hangul|pos against native.json's own rows, and
        # hangul|pos|hanja for a row after the first of one hangul|pos.
        native_rows = set()
        if native_obj is not None:
            for hangul, rows in native_obj["words"].items():
                for r in rows:
                    key = hangul + "|" + r["pos"]
                    native_rows.add(key if key not in native_rows
                                    else key + "|" + row_hanja(r))
        foreign = ([k for k in kw if k not in words_out]
                   + [k for k in kn if native_obj is not None
                      and k not in native_rows]
                   + [k for k in kc if k not in chars_out])
        add("ko: key agreement (words / natives / chars keys all exist)",
            not foreign,
            "%d foreign%s" % (len(foreign), "" if not foreign else
                              " e.g. " + " ".join(foreign[:5])))

        seoul = kn.get("서울|name") or {}
        add("ko anchor: 서울|name carries a sense code and a 수도 definition",
            "s" in seoul and any("수도" in d for d in seoul.get("d") or []),
            json.dumps(seoul, ensure_ascii=False)[:160])
        # Dominant homograph (SPEC): the definition follows the same
        # headword as the parts, 練習하다 (practice), not 沿襲하다.
        yeonseup = kn.get("연습하다|verb") or {}
        add("ko anchor: 연습하다|verb defines practice (되풀이하여 익히다)",
            any("익히" in d for d in yeonseup.get("d") or []),
            json.dumps(yeonseup, ensure_ascii=False)[:160])

        want = ["학교에 다니면서 공부하는 사람.", "학예를 배우는 사람."]
        add("ko anchor: 學生 = 학교에 다니면서 공부하는 사람 / 학예를 배우는 사람",
            kd(kw, "學生") == want,
            json.dumps(kw.get("學生"), ensure_ascii=False))
        add("ko anchor: 學生's s opens sense 58071",
            ks(kw, "學生") == 58071, "s = %s" % ks(kw, "學生"))
        add("ko anchor: 學校 has exactly one definition (은어, 鶴橋/學橋 gone)",
            kd(kw, "學校") is not None and len(kd(kw, "學校")) == 1
            and "교도소" not in kd(kw, "學校")[0],
            json.dumps(kw.get("學校"), ensure_ascii=False))
        jajok = kd(kw, "家族")
        add("ko anchor: 家族 keeps its first sense only; 假足 on its own key",
            jajok is not None and len(jajok) == 1
            and jajok[0].startswith("주로 부부를 중심으로")
            and ("假足" not in words_out
                 or (kd(kw, "假足") or [""])[0].startswith("세포 표면")),
            "家族 %s | 假足 %s%s" % (
                json.dumps(jajok, ensure_ascii=False),
                json.dumps(kd(kw, "假足"), ensure_ascii=False),
                "" if "假足" in words_out else " (not a words.json key)"))
        add("ko anchor: 生日 = 세상에 태어난 날 alone (village, pop song gone)",
            kd(kw, "生日") == ["세상에 태어난 날. 또는 태어난 날을 기념하는 "
                              "해마다의 그날."],
            json.dumps(kw.get("生日"), ensure_ascii=False))
        # SPEC "Characters defined by their hun": the word the hun names, not
        # the one-syllable word (the pronoun 민, the sewing pattern 본).
        add("ko anchor: 學 = 배우다's definition, then ‘학문’의 뜻을 더하는 "
            "접미사",
            kd(kc, "學") == ["새로운 지식이나 교양을 얻다.",
                            "‘학문’의 뜻을 더하는 접미사."]
            and isinstance(ks(kc, "學"), int),
            json.dumps(kc.get("學"), ensure_ascii=False))
        # The hun of each names several things in Korean: 배 ship, belly or
        # pear; 말 horse or speech; 길 road or long; 눈 eye or snow.
        for c, says in (("民", "국민을 예스럽게"), ("本", "본질이나 본바탕"),
                        ("船", "물 위로 떠다니도록"), ("舟", "물 위로 떠다니도록"),
                        ("腹", "위장, 창자"), ("馬", "말과의 포유류"),
                        ("言", "사람의 생각이나 느낌"), ("路", "지나갈 수 있"),
                        ("長", "두 끝이 서로 멀다"), ("目", "감각 기관"),
                        ("雪", "얼어서 땅 위로"), ("去", "장소를 이동하다"),
                        ("約", "다른 사람과 앞으로의 일"), ("熊", "곰과의 동물"),
                        ("龍", "상상의 동물"), ("大", "보통 정도를 넘다")):
            d = (kd(kc, c) or [""])[0]
            add("ko anchor: %s says %s" % (c, says), says in d, d[:80])
        for w, says in (("經濟", "생산·분배·소비"), ("同生", "손아랫사람"),
                        ("深刻", "깊고 중대")):
            d = (kd(kw, w) or [""])[0]
            add("meaning order: %s says %s" % (w, says), says in d, d[:80])

        # Definitions by reading: a character with two names and two sounds
        # says for each sound what it means there, or says nothing.
        def heard(c, sound):
            return [x for x in chars_out[c]["eumhun"]
                    if by_reading.same(x["eum"], sound)]

        rows = {(c, sound) for sp, senses in words_out.items() for s in senses
                if len(sp) == len(s["hangul"])
                for c, sound in zip(sp, s["hangul"]) if c in chars_out}
        for lang, tbl, most in (("en", chars_out, 3), ("ko", kc, 30)):
            odd = [c for c in {c for c, _ in rows} & set(tbl)
                   if ("by" in tbl[c]) != by_reading.apart(chars_out[c]["eumhun"])
                   or any(not heard(c, r) or not t.strip()
                          for r, t in tbl[c].get("by", {}).items())]
            add("%s by reading: on every character with two sounds and two names, "
                "for readings it has" % lang, not odd, " ".join(odd[:20]))
            bare = sorted(
                c + s for c, s in rows if heard(c, s)
                and heard(c, s)[0]["hun"] != chars_out[c]["eumhun"][0]["hun"]
                and not any(x["eum"] in (tbl.get(c) or {}).get("by", {}) for x in heard(c, s)))
            add("%s by reading: at most %d readings that words use have no "
                "definition" % (lang, most), len(bare) <= most,
                "%d: %s" % (len(bare), " ".join(bare)))
        for c, sound, en, kor in (
                ("龜", "균", "crack", "갈라지다"), ("龜", "귀", "tortoise", "거북목"),
                ("樂", "락", "to enjoy", "즐겁게"), ("樂", "악", "music", "악기"),
                ("更", "경", "to change", "바꾸다"), ("更", "갱", "again", "되풀이"),
                ("降", "항", "surrender", "굴복"), ("降", "강", "come down", "낮은 곳"),
                ("惡", "오", "to hate", "밉게"), ("便", "변", "feces", "똥"),
                ("狀", "장", "document", "글이나"), ("率", "솔", "to lead", "이끌다"),
                ("塞", "색", "block", "통하지 못하게"), ("復", "부", "again", "되풀이"),
                ("參", "삼", "ginseng", None), ("金", "김", "surname", None)):
            got = (chars_out[c]["by"].get(sound), kc[c]["by"].get(sound))
            add("by reading: %s %s" % (c, sound),
                en in (got[0] or "") and (kor in (got[1] or "") if kor else got[1] is None),
                " | ".join(str(x)[:60] for x in got))

        # ko-wiktionary glosses fill chars without a hun the dictionary
        # knows, with no sense code; a char whose only gloss is a pointer
        # (証 = "證의 약자.") stays out.
        gong = kc.get("汞") or {}
        add("ko anchor: 汞 glossed 수은 from ko-wiktionary, no s",
            any("수은" in d for d in gong.get("d", [])) and "s" not in gong,
            json.dumps(gong, ensure_ascii=False))
        bare = [c for c, e in chars_out.items()
                if e.get("lvl") in ("m", "h") and c not in kc]
        add("ko: every school character has a Korean definition", not bare,
            "%d without%s" % (len(bare), " " + " ".join(bare[:10])))
        add("ko anchor: 証 absent from chars (its only gloss is a pointer)",
            "証" in chars_out and "証" not in kc,
            "証 %s%s" % (json.dumps(kc.get("証"), ensure_ascii=False),
                        "" if "証" in chars_out else " (not a hanja.json char)"))
        add("ko: chars count reported; every entry 1-2 strings",
            len(kc) > 0 and all(1 <= len(e["d"]) <= 2 for e in kc.values()),
            "chars %s" % format(len(kc), ","))
        add("ko anchor: 江 char first def 넓고 길게 흐르는 큰 물줄기.",
            (kd(kc, "江") or [""])[0] == "넓고 길게 흐르는 큰 물줄기.",
            json.dumps(kc.get("江"), ensure_ascii=False))
        uri = kd(kn, "우리|pron")
        add("ko anchor: 우리|pron is the pronoun; 牛李 keeps its own",
            uri is not None
            and ("말하는 이" in uri[0] or "대명사" in uri[0])
            and ("牛李" not in kw or kd(kw, "牛李") != uri),
            "우리|pron %s | 우리|noun %s | 牛李 %s" % (
                json.dumps(kn.get("우리|pron"), ensure_ascii=False),
                json.dumps(kd(kn, "우리|noun"), ensure_ascii=False),
                json.dumps(kw.get("牛李"), ensure_ascii=False)
                if "牛李" in words_out else "(not a words.json key)"))
        # The SPEC expected 契丹 to be a corpus miss (the spike saw 거란
        # carrying no origin). The full corpus also has the headword 계단,
        # the regular Sino reading of 契丹, with the origin and the Khitan
        # definition, so under the hanja-string rule the key IS decorated.
        add("ko anchor: 契丹 decorated through 계단 (spike miss was partial)",
            "契丹" in words_out and "契丹" in kw
            and "유목 민족" in kd(kw, "契丹")[0],
            json.dumps(kw.get("契丹"), ensure_ascii=False)[:120])
        # Fallback anchor (integrator rule): a common key with NO corpus
        # sense of any type, not merely a filtered one. 生覺 (생각, f2) is
        # a folk hanja spelling that Wiktionary records; Urimalsaem lists
        # 생각 as 고유어 with no origin, so 生覺 never appears as an
        # origin. (The only other f<=3 key without any corpus sense is
        # 對韓, a gloss-less entry.)
        add("ko anchor: 生覺 (생각) absent from words (no corpus sense at all)",
            "生覺" in words_out and "生覺" not in kw,
            json.dumps(kw.get("生覺"), ensure_ascii=False))
        # Place-name survival (integrator rule): a key whose only senses
        # are 지명 keeps them, so country and place names are defined.
        jungguk = kd(kw, "中國") or [""]
        places = [k for k in ("中國", "美國", "大韓民國", "京畿", "公州",
                              "日本", "亞洲") if k in words_out]
        add("ko anchor: 中國 美國 大韓民國 京畿 公州 日本 亞洲 keep 지명 senses",
            "中國" in kw and ("나라" in jungguk[0] or "아시아" in jungguk[0])
            and all(k in kw for k in places),
            "中國 %s | 美國 %s | missing: %s | 서울|noun %s" % (
                json.dumps(jungguk, ensure_ascii=False)[:80],
                json.dumps(kd(kw, "美國"), ensure_ascii=False)[:80],
                " ".join(k for k in places if k not in kw) or "(none)",
                json.dumps(kd(kn, "서울|noun"), ensure_ascii=False)[:80]))
        # Survival never applies to other proper-noun classes, to work or
        # slang senses, or to the chars lane (麥 the novella, 히어로 the
        # pop song).
        maek = kd(kc, "麥")
        add("ko anchor: 麥 char carries no held work sense; 히어로|noun absent",
            (maek is None or not any(("소설" in d or "지은" in d)
                                     for d in maek))
            and "히어로|noun" not in kn,
            "麥 %s | 히어로|noun %s" % (
                json.dumps(maek, ensure_ascii=False),
                json.dumps(kn.get("히어로|noun"), ensure_ascii=False)))
        # Glyph-form fan-out: words.json holds both spellings as keys, the
        # corpus writes only one; the twin takes the direct key's entry.
        twins = [("映畵", "映畫"), ("状態", "狀態"), ("秘密", "祕密")]
        bad_twins = [t for t, src in twins
                     if t in words_out and src in words_out
                     and (kd(kw, t) or [None])[0] != (kd(kw, src) or [""])[0]]
        add("ko anchor: 映畵 状態 秘密 share their twins' first definition",
            not bad_twins,
            " | ".join("%s %s" % (t, json.dumps((kd(kw, t) or ["-"])[0],
                                                 ensure_ascii=False)[:40])
                       for t, _ in twins))
        # Exclusions: no numeral (陸/六) or simplification (穀/谷) merges.
        yukdo, gokseong = kd(kw, "陸道"), kd(kw, "穀城")
        add("ko anchor: 陸道 and 穀城 not merged through 六道 / 谷城",
            not (yukdo and "삼악도" in yukdo[0])
            and not (gokseong and "곡성군" in gokseong[0]),
            "陸道 %s | 穀城 %s" % (json.dumps(yukdo, ensure_ascii=False),
                                 json.dumps(gokseong, ensure_ascii=False)))
        # Surname senses sort last (integrator rule): 玉 leads with the
        # jewel, 金 with the metal, 姜 keeps its surname sense.
        ok_d = kd(kc, "玉") or [""]
        gim_d = kd(kc, "金") or [""]
        gang_d = kd(kc, "姜") or []
        sur = urimalsaem.RE_SURNAME.search
        add("ko anchor: 玉 jewel first (surname second at most); 金 not "
            "surname first; 姜 keeps its surname",
            "경옥" in ok_d[0]
            and not sur(ok_d[0])
            and not sur(gim_d[0])
            and ("姜" not in chars_out or any(sur(d) for d in gang_d)),
            "玉 %s | 金 %s | 姜 %s" % (
                json.dumps(ok_d, ensure_ascii=False)[:90],
                json.dumps(gim_d, ensure_ascii=False)[:60],
                json.dumps(gang_d, ensure_ascii=False)[:60]))
        # Abbreviation senses sort last (integrator rule): 金 leads with
        # the metal, not ‘금요일’을 줄여 이르는 말; 金曜日 itself unaffected.
        gim0 = (kd(kc, "金") or [""])[0]
        geum = kd(kw, "金曜日") or [""]
        add("ko anchor: 金 char first sense is the metal; 金曜日 unaffected",
            any(x in gim0 for x in ("금속", "원소", "쇠"))
            and not urimalsaem.sorts_last(gim0)
            and ("金曜日" not in words_out
                 or ("金曜日" in kw and not urimalsaem.abbrev_form(geum[0]))),
            "金 %s | 金曜日 %s" % (json.dumps(kd(kc, "金"), ensure_ascii=False)[:90],
                                  json.dumps(geum, ensure_ascii=False)[:60]))
        # Root stubs resolve onto the -하다 headword (integrator rule):
        # 緊密 carries 긴밀하다's sense and code, 緊 carries 긴하다's,
        # 緊張 is untouched.
        gin = kw.get("緊密") or {}
        gin_c = kd(kc, "緊") or []
        add("ko anchor: 緊密 = 긴밀하다's sense and code; 緊 no stub; "
            "緊張 unchanged",
            (gin.get("d") or [""])[0] == "서로의 관계가 매우 가까워 빈틈이 없다."
            and gin.get("s") == 109333
            and not any("의 어근" in d for d in gin_c)
            and (kd(kw, "緊張") or [""])[0] == "마음을 조이고 정신을 바짝 차림.",
            "緊密 %s | 緊 %s | 緊張 %s" % (
                json.dumps(gin, ensure_ascii=False),
                json.dumps(gin_c, ensure_ascii=False),
                json.dumps(kd(kw, "緊張"), ensure_ascii=False)[:60]))
        # No ‘X’의 어근 stub survives in any lane.
        leftover = [k for tbl in (kw, kn, kc) for k, e in tbl.items()
                    if any("의 어근" in d for d in e["d"])]
        add("ko: no root stub left in any lane", not leftover,
            "%d leftover%s" % (len(leftover), "" if not leftover else
                                " e.g. " + " ".join(leftover[:5])))
        # Curated override (KO_OVERRIDES): the republic sense leads.
        hanguk = kd(kw, "韓國") or [""]
        add("ko anchor: 韓國 first definition is the 대한민국 sense (override)",
            "공화국" in hanguk[0] or "한반도" in hanguk[0],
            json.dumps(kw.get("韓國"), ensure_ascii=False)[:160])
        # The everyday meaning first (sense_order.json), and the homonym the
        # English meaning is about, whose hanja the card shows.
        for tbl, key, want in (
                (kw, "觀光", "풍경"), (kw, "總理", "대통령"), (kw, "彈劾", "대통령"),
                (kn, "날씨|noun", "기온"), (kn, "손등|noun", "손의 바깥쪽"),
                (kn, "배터리|noun", "전기"), (kn, "바이트|noun", "이진")):
            got = (kd(tbl, key) or [""])[0]
            add("ko meaning order: %s starts with %s" % (key, want), want in got, got)
        for word, hanja in (("손등", None), ("수집하다", "蒐集"), ("무모하다", "無謀")):
            got = [p.get("hanja") for r in (native_obj or {}).get("words", {}).get(word, ())
                   for p in r.get("parts", ()) if p.get("hanja")]
            add("hybrid parts: %s is %s" % (word, hanja or "not hanja"),
                got == ([hanja] if hanja else []), " ".join(got))

    if ko_report is not None:
        # Coverage bands, derived from the first full build under the
        # survival rule and the widened natives lane: words 25,568 of
        # 27,627, natives 12,278 of 15,797 rows; and for characters from the
        # first build that defined them by their hun. Build data only, so
        # --verify skips them.
        src = ko_report["char_sources"]
        add("ko: coverage sane (words >= 25,000; natives >= 11,500; chars by "
            "their hun >= 2,800, from ko-wiktionary >= 1,400)",
            ko_report["words"] >= 25000
            and ko_report["natives"] >= 11500
            and src["hun"] >= 2800 and src["wiktionary"] >= 1400,
            "words %s of %s, natives %s rows, chars %s: %s" % (
                format(ko_report["words"], ","),
                format(ko_report["words_total"], ","),
                format(ko_report["natives"], ","),
                format(ko_report["chars"], ","),
                ", ".join("%s %s" % kv for kv in src.items())))

    failed = 0
    log("=============== SPOT CHECKS ================")
    for name, ok, detail in checks:
        if not ok:
            failed += 1
        log("%s  %s\n        %s" % ("PASS" if ok else "FAIL", name, detail))
    return failed


def verify_only():
    def rd(n):
        with open(os.path.join(OUT, n), "r", encoding="utf-8") as fh:
            return json.load(fh)
    # All ten files ship, so a missing or unreadable one is a failure, not
    # a set of checks to skip.
    try:
        h, w, v = rd("hanja.json"), rd("words.json"), rd("variants.json")
        d, n, s, k = (rd("decomp.json"), rd("native.json"), rd("sino.json"),
                      rd("ko.json"))
        k["natives"] = rd("ko-natives.json")["natives"]
        k["words"].update(rd("ko-words.json")["words"])
        k["words"].update(rd("ko-people.json")["words"])
    except (OSError, ValueError, KeyError) as err:
        raise SystemExit("verify: a data file is missing or unreadable: %s" % err)
    log("chars %s | words %s | byHangul %s | variants %s | decomp %s | "
        "native %s | sino %s | ko %s" % (
            format(len(h["chars"]), ","), format(len(w["words"]), ","),
            format(len(w["byHangul"]), ","), format(len(v["map"]), ","),
            format(len(d["parts"]), ",") if d else "-",
            format(len(n["words"]), ",") if n else "-",
            format(len(s["chars"]), ",") if s else "-",
            format(len(k["words"]), ",") if k else "-"))
    return verify(h, w, v, d, n, s, None, k)


# ---------------------------------------------------------------- main

def main(argv):
    if "--verify" in argv:
        raise SystemExit(1 if verify_only() else 0)
    force = "--force-download" in argv
    t0 = time.time()
    os.makedirs(CACHE, exist_ok=True)
    os.makedirs(OUT, exist_ok=True)

    log("[1/5] downloading sources into pipeline/cache")
    download(UNIHAN_URL, UNIHAN_FILE, force)
    download(KAIKKI_URL, KAIKKI_FILE, force)
    download(TRANSLINGUAL_URL, TRANSLINGUAL_FILE, force)
    download(JAPANESE_URL, JAPANESE_FILE, force)
    download(KAIKKI_ZH_URL, KAIKKI_ZH_FILE, force)
    download(KAIKKI_JA_URL, KAIKKI_JA_FILE, force)
    download(JMDICT_URL, JMDICT_FILE, force)
    download(EXTFREQ_URL, EXTFREQ_FILE, force)
    download_small(EDU_TIER_URL, EDU_TIER_FILE, force)
    download_small(EDU_HUN_URL, EDU_HUN_FILE, force)
    download(IDS_URL, IDS_FILE, force)
    download_small(JA_JOYO_URL, JA_JOYO_FILE, force)
    download(JA_EXTFREQ_URL, JA_EXTFREQ_FILE, force)
    if force or not os.path.exists(KOWIKT_FILE):
        download(KOWIKT_URL, KOWIKT_FILE, force)
    else:
        log("  cached   %s (%s; refreshed only by --force-download)"
            % (os.path.basename(KOWIKT_FILE), mb(os.path.getsize(KOWIKT_FILE))))
    # Urimalsaem: the build reads only the preprocessed intermediate; on a
    # cold cache the module fetches the 1.73 GiB corpus and preprocesses
    # it here. --force-download does not re-fetch it (run
    # `python pipeline/urimalsaem.py fetch --force` when the mirror moves).
    ko_inter = urimalsaem.ensure_intermediate()
    ko_verbs.update(key.partition("|")[0] for key in ko_inter["native_heads"]
                    if key.endswith(("동사", "형용사")))

    # The subtitle counts are parsed before the stream so that the lemma
    # frequency pass (collect_lemma_forms) can keep only counted forms.
    global subtitle_counts
    ext_freq = parse_ext_freq(EXTFREQ_FILE)
    subtitle_counts = ext_freq

    log("[2/5] streaming kaikki Korean JSONL (line by line)")
    parse_kaikki(KAIKKI_FILE)
    log("  %s lines read, %s Korean entries parsed" % (
        format(stats["lines"], ","), format(stats["parsed"], ",")))
    n_lemmas = len(lemma_forms)
    n_forms = sum_lemma_forms()
    log("  lemma forms: %s counted conjugation forms kept for %s verb/adj "
        "lemmas, %s lemmas with a nonzero sum" % (
            format(n_forms, ","), format(n_lemmas, ","),
            format(len(lemma_form_counts), ",")))
    log("  %s hanja chars (%s senses), %s alt-form senses" % (
        format(len(chars), ","), format(stats["char_senses"], ","),
        format(stats["alt_senses"], ",")))
    log("  %s hanja spellings (%s from hanja-headword entries)" % (
        format(len(words), ","), format(stats["hanja_headwords"], ",")))

    # Sino-Korean compounds that only exist inside a hanja page's "derived"
    # list (no standalone Wiktionary entry) still carry hangul + an English
    # translation, so they are worth keeping as low-ranked word entries.
    harvested = 0
    for pair, gloss in rel_pairs.items():
        sp, hangul = settle_pair(*pair) or ("", "")
        if not all_han(sp) or sp in words:
            continue
        words[sp] = {hangul: {"glosses": [gloss] if gloss else [], "score": 0.4}}
        harvested += 1
    for e in chars.values():
        for d in e["derived"]:
            sp, hangul, gloss = d["hanja"], d["hangul"], d["gloss"]
            if not hangul or sp in words:
                continue
            words[sp] = {hangul: {"glosses": [gloss] if gloss else [], "score": 0.4}}
            harvested += 1
    log("  harvested %s reference-only words from derived/related lists"
        % format(harvested, ","))

    # Unihan gap-fill: thousands of rare hanja pages on Wiktionary are
    # reading-only ("no-gloss" senses). Unihan kDefinition supplies a short
    # English definition for them, and kHangul a reading where we have none.
    # The decoded readings text is kept: sino.json parses four more fields
    # (kJapanese / kMandarin / kXHC1983 / kHanyuPinlu) out of it later.
    with zipfile.ZipFile(UNIHAN_FILE) as z:
        unihan_readings_text = z.read("Unihan_Readings.txt").decode("utf-8")
    uni_defs, uni_hangul = parse_unihan_readings(unihan_readings_text)
    # Provenance is TRACKED (not emitted): a character whose only English gloss
    # had to come from kDefinition has no usable Korean Wiktionary entry of its
    # own, which is the single strongest "this is a dictionary-tail character"
    # signal available. Used by the lvl a/r predicate below.
    unihan_only_gloss = set()
    unihan_only_reading = set()
    filled_g = filled_r = 0
    for c, e in chars.items():
        if not e["glosses"]:
            unihan_glosses(e, uni_defs.get(c))
            if e["glosses"]:
                filled_g += 1
                unihan_only_gloss.add(c)
            else:
                e["glosses"] = e["notes"]
        if not e["readings"]:
            for r in uni_hangul.get(c, ())[:4]:
                push_unique(e["readings"], r, 8)
            if e["readings"]:
                filled_r += 1
                unihan_only_reading.add(c)
    log("  Unihan gap-fill: %s glosses, %s readings"
        % (format(filled_g, ","), format(filled_r, ",")))

    # Education-hanja flag (급 levels phase 1): kKoreanEducationHanja marks the
    # South Korean Ministry of Education "basic hanja for educational use"
    # list (1,800 chars, 2007 revision). Membership only — the field carries
    # no middle/high tier and no 급수. Unicode license; already cached.
    edu_set = set()
    with zipfile.ZipFile(UNIHAN_FILE) as z:
        for line in z.read("Unihan_OtherMappings.txt").decode("utf-8").splitlines():
            if "\tkKoreanEducationHanja\t" in line:
                edu_set.add(chr(int(line.split("\t")[0][2:], 16)))
    log("  kKoreanEducationHanja: %s chars" % format(len(edu_set), ","))

    # Tier (급 levels phase 2): middle/high split from the CC BY-SA Korean
    # Wikipedia table. Unihan stays authoritative for MEMBERSHIP — a tier is
    # kept only for characters already in edu_set, so eduT can never appear
    # without edu. Anything the table tiers but Unihan does not list is
    # dropped; anything Unihan lists but the table misses simply gets no tier.
    tier_raw = parse_edu_tiers(EDU_TIER_FILE)
    edu_tier = {c: t for c, t in tier_raw.items() if c in edu_set}
    untiered = sorted(edu_set - set(edu_tier))
    log("  MOE tier ∩ Unihan membership: %s tiered (%s m / %s h), %s untiered%s"
        % (format(len(edu_tier), ","),
           format(sum(1 for v in edu_tier.values() if v == "m"), ","),
           format(sum(1 for v in edu_tier.values() if v == "h"), ","),
           len(untiered), (": " + " ".join(untiered)) if untiered else ""))

    # ---- variants.json ----------------------------------------------
    # Built FIRST, ahead of words.json: the words keys are canonicalized
    # through this map (SPEC "Canonical keys"), so it has to exist before any
    # spelling is emitted or scored. It only needs to know WHICH characters
    # will have a hanja.json entry, which is decided by the char data alone.
    log("[3/5] building variants.json")
    char_keys = {c for c, e in chars.items()
                 if e["eumhun"] or e["readings"] or e["glosses"]}
    char_word_count = collections.Counter()
    for sp in words:
        for ch in set(sp):
            if ch in char_keys:
                char_word_count[ch] += 1
    with zipfile.ZipFile(UNIHAN_FILE) as z:
        unihan_text = z.read("Unihan_Variants.txt").decode("utf-8")
    cands = parse_unihan_variants(unihan_text)
    cands.extend(parse_translingual(TRANSLINGUAL_FILE))
    ja_cands, ja_words = parse_japanese(JAPANESE_FILE)
    cands.extend(ja_cands)
    src_counts = {}
    for variant, (target, prio) in wiki_alt.items():
        cands.append((variant, target, prio))

    # Glyph aliases (SPEC addendum): decided here, before the map, the words
    # canonicalization, and every later stage, so all of them see only A.
    with io.open(JA_JOYO_FILE, encoding="utf-8") as fh:
        joyo_text = fh.read()
    _, _, joyo_old2new, _ = sino.parse_joyo(joyo_text)
    # Jōyō and kyūjitai ADDENDUM: the table's pairs and the Japanese entries'
    # kyūjitai forms (払 -> 拂, 駅 -> 驛), ranked as PRIO_JOYO and PRIO_JA_KYU say.
    joyo_cands = joyo_candidates(joyo_old2new)
    kyu_cands = parse_japanese_kyujitai(KAIKKI_JA_FILE)
    cands.extend(joyo_cands)
    cands.extend(kyu_cands)
    known = {form for form, _, _ in cands} | char_keys
    for form, a in HAND_LINKS.items():
        if form in known:
            raise SystemExit("dead HAND_LINKS entry: %s" % form)
        cands.append((form, a, PRIO_HAND))
    log("  joyo table: %s new -> old pairs; wiktionary-ja kyujitai forms: %s"
        % (format(len(joyo_cands), ","), format(len(kyu_cands), ",")))
    with open(IDS_FILE, "r", encoding="utf-8-sig") as fh:
        ids_text = fh.read()
    glyph_alias, ga = glyph_aliases(chars, char_keys, char_word_count,
                                    joyo_old2new,
                                    sino.parse_zvariants(unihan_text),
                                    edu_tier, cands,
                                    decomp.parse_ids(ids_text)[0])
    log("  glyph aliases: %s candidate pairs, %s pass rules 1 to 3%s; %s "
        "cards with only a sound; %s folded"
        % (format(ga["candidates"], ","), ga["rules123"],
           (" (rule 4 excludes %s)" % " ".join(ga["excluded"]))
           if ga["excluded"] else "", ga["empty"], len(glyph_alias)))
    log("    " + " ".join("%s->%s" % (b, a)
                          for b, a in sorted(glyph_alias.items())))
    for b, a in glyph_alias.items():
        # B's curated derived terms live on A's card; their spellings
        # canonicalize to A below.
        chars[a]["derived"].extend(chars[b]["derived"])
        del chars[b]
        char_keys.discard(b)
        cands.append((b, a, PRIO_ALIAS))
    if stats.get("chars_filed_as_words"):
        log("  characters filed as words, built as characters: %s"
            % " ".join(stats["chars_filed_as_words"]))

    headwords = collections.Counter(
        c for key, rows in ko_inter["words"].items() for c in set(key) for _ in rows)

    def canon_rank(c):
        """Tie-break within one source: Unihan fields are multi-valued
        (饥 kTraditionalVariant = 飢 饑) and the first token is not always the
        form Korean actually uses. Rank by how many 우리말샘 headwords contain
        the character. Wiktionary's words are too few to count: 饑 was in
        three of them and 飢 in two."""
        e = chars.get(c)
        return (headwords[c],
                len(e["eumhun"]) if e else 0,
                len(e["glosses"]) if e else 0)

    # A form whose standard form has no card goes on to where that one leads
    # (饮 -> 飲 -> 飮). Each round follows one step more; a form that already
    # leads to a card stays where it is. The step must keep the Mandarin
    # sound: 鱿 is 魷 (squid), which one source also equates with 鰌 (loach).
    _, mandarin, _, _ = sino.parse_readings(unihan_readings_text)

    def sounds(c):
        return {sino.strip_tone(p) for p in mandarin.get(c, ())}

    chosen = {}
    n_chained = 0
    while True:
        found = {}
        for variant, canonical, prio in cands:
            # a mapping onto an aliased B lands on A
            canonical = glyph_alias.get(canonical, canonical)
            if canonical in chosen:
                canonical = chosen[canonical][0]
            if variant == canonical or variant in chosen:
                continue
            if canonical not in char_keys:
                continue                  # canonical must exist in hanja.json
            if variant in char_keys:
                # never shadow a real hanja entry; a glyph alias is the one
                # exception and has already left char_keys
                continue
            if chosen and sounds(variant) and sounds(canonical) \
                    and not sounds(variant) & sounds(canonical):
                continue
            rank = canon_rank(canonical)
            cur = found.get(variant)
            if cur is None or prio < cur[1] or (prio == cur[1] and rank > cur[2]):
                found[variant] = (canonical, prio, rank)
        if not found:
            break
        n_chained += len(found) if chosen else 0
        chosen.update(found)
    log("  forms that reach their card through another form: %s"
        % format(n_chained, ","))
    variant_map = {}
    for k in sorted(chosen):
        variant_map[k] = chosen[k][0]
        src_counts[chosen[k][1]] = src_counts.get(chosen[k][1], 0) + 1

    # Unihan-only characters ADDENDUM (2026-11-03): characters Korea uses
    # (Unihan's core set with a Korean source, or the school list) that
    # English Wiktionary gives no Korean section, so no entry existed: 垣
    # (low wall), 羔 (lamb), 羲. One is built from Unihan alone when it has a
    # Korean reading AND an English definition and nothing maps it elsewhere.
    # Decided after the variant map, so no mapping can change.
    with zipfile.ZipFile(UNIHAN_FILE) as z:
        dict_like = z.read("Unihan_DictionaryLikeData.txt").decode("utf-8")
    korea_core = set()
    for line in dict_like.splitlines():
        parts = line.split("\t")
        if len(parts) == 3 and parts[1] == "kUnihanCore2020" and "K" in parts[2]:
            korea_core.add(chr(int(parts[0][2:], 16)))
    unihan_built = []
    for c in sorted(korea_core | edu_set):
        if c in chars or c in variant_map or not uni_hangul.get(c) or not uni_defs.get(c):
            continue
        e = get_char(c)
        unihan_glosses(e, uni_defs[c])
        for r in uni_hangul[c][:4]:
            push_unique(e["readings"], r, 8)
        if not e["glosses"] or not e["readings"]:
            del chars[c]
            continue
        unihan_only_gloss.add(c)
        unihan_only_reading.add(c)
        char_keys.add(c)
        unihan_built.append(c)
    log("  characters Korea uses with no Korean Wiktionary section, built from "
        "Unihan: %s" % (" ".join(unihan_built) or "none"))

    # School level by card. The list prints some characters in a glyph that has
    # no card of its own (絕 毁 隷 for 絶 毀 隸), so membership follows the
    # variants map. A listed character two cards carry (晚 and 晩, the glyph
    # the ministry's table prints) has its level on both.
    for c in sorted(edu_set - set(chars)):
        a = variant_map.get(c)
        if a is None:
            raise SystemExit("school character without a card: %s" % c)
        edu_tier[a] = edu_tier.pop(c)
        log("  school list glyph %s: its level goes to %s" % (c, a))
    for c, listed in EDU_GLYPH_FIX.items():
        if c in chars:
            edu_tier[c] = edu_tier[listed]
            log("  school list glyph %s has a card beside %s" % (c, listed))
    edu_set = set(edu_tier)

    # "also" (variants.json): the other characters a form writes. 医 has a card
    # of its own (동개 예) and is how Japan and China write 醫; 发 is 發 and
    # 髮. The card stays what `map` says, and names these beside it.
    also = collections.defaultdict(set)
    for form, a, prio in cands + [(new, old, PRIO_JOYO)
                                  for old, new in joyo_old2new.items()]:
        a = variant_map.get(a, a)
        if (prio in ALSO_SOURCES and a in char_keys and a != form
                and (form in char_keys or variant_map.get(form, a) != a)):
            also[form].add(a)

    # Report, never hide, where the Japanese extract disagrees with the winner.
    ja_best = {}
    for variant, canonical, prio in ja_cands:
        if variant == canonical or canonical not in char_keys or variant in char_keys:
            continue
        cur = ja_best.get(variant)
        if cur is None or prio < cur[1]:
            ja_best[variant] = (canonical, prio)
    ja_new = sorted(v for v in ja_best if chosen.get(v, (None,))[0] == ja_best[v][0]
                    and chosen[v][1] in (PRIO_JA_SIMP, PRIO_JA_VAR))
    ja_conflict = sorted(v for v in ja_best
                         if v in chosen and chosen[v][0] != ja_best[v][0])
    non_ja = {v for v, c, p in cands
              if p not in (PRIO_JA_SIMP, PRIO_JA_VAR)
              and v != c and c in char_keys and v not in char_keys}
    ja_unique = [v for v in ja_new if v not in non_ja]
    log("  japanese extract: %s mappings won (%s of them provided by no other "
        "source), %s conflicts with a higher-priority source"
        % (format(len(ja_new), ","), format(len(ja_unique), ","),
           format(len(ja_conflict), ",")))
    for v in ja_conflict[:15]:
        log("    conflict %s: kept %s (%s), japanese said %s (%s)"
            % (v, chosen[v][0], PRIO_NAMES[chosen[v][1]],
               ja_best[v][0], PRIO_NAMES[ja_best[v][1]]))
    if len(ja_conflict) > 15:
        log("    ... and %d more" % (len(ja_conflict) - 15))

    # ---- words.json -------------------------------------------------
    log("[4/5] building words.json")
    log("  frequency signal: %s example sentences, %s distinct hangul n-grams"
        % (format(stats["examples"], ","), format(len(ngram_freq), ",")))

    def final_score(sp, hangul, base):
        """Entry richness + corpus frequency + inbound links.

        ngram_freq/inbound are keyed by hangul and so are identical for
        homographs; alt_inbound is keyed by the hanja spelling and is what
        separates e.g. 國家 from 國歌.
        """
        return (base
                + 2.5 * math.log1p(ngram_freq.get(hangul, 0))
                + 1.2 * math.log1p(inbound.get(hangul, 0))
                + 2.0 * math.log1p(canon_alt_inbound.get(sp, 0)))

    # Canonical keys (SPEC ADDENDUM): every words key goes through the same
    # normalization the runtime applies before lookup (NFC, then variants.map
    # per character). Without this, a key like 中腦 is UNREACHABLE — the
    # service worker canonicalizes the selection to 中匘 (a legitimate mapping:
    # 腦 has no hanja.json entry of its own) and finds no such key — and a key
    # like 一舉兩得 silently resolves through a DIFFERENT record (一擧兩得).
    # Source spellings that collapse onto one canonical key merge here, with
    # the established per-field semantics: glosses deduped via push_gloss, hp
    # any-wins, score max. `rare` is derived later from the merged key, so it
    # needs no merge rule of its own.
    def canon_sp(sp):
        return "".join(variant_map.get(ch, ch)
                       for ch in unicodedata.normalize("NFC", sp))

    canon_words = {}
    n_rekeyed = n_absorbed = 0
    for sp in sorted(words):
        bucket = words[sp]
        key = canon_sp(sp)
        if key != sp:
            n_rekeyed += 1
        tgt = canon_words.get(key)
        if tgt is None:
            canon_words[key] = {h: dict(v) for h, v in bucket.items()}
            continue
        n_absorbed += 1
        for hangul, v in bucket.items():
            cur = tgt.get(hangul)
            if cur is None:
                tgt[hangul] = dict(v)
                continue
            for g in v["glosses"]:
                push_gloss(cur["glosses"], g, WORD_GLOSSES_READ)
            cur["score"] = max(cur["score"], v["score"])
            cur["hp"] = bool(cur.get("hp")) or bool(v.get("hp"))
    # The scoring signals keyed by hanja spelling have to follow the keys.
    canon_alt_inbound = collections.Counter()
    for sp, n in alt_inbound.items():
        canon_alt_inbound[canon_sp(sp)] += n
    log("  canonical keys: %s spellings -> %s keys (%s re-keyed, %s merged "
        "into an existing record)"
        % (format(len(words), ","), format(len(canon_words), ","),
           format(n_rekeyed, ","), format(n_absorbed, ",")))
    corpus_sounds = {}
    for key, rows in ko_inter["words"].items():
        corpus_sounds.setdefault(canon_sp(key), set()).update(r[2] for r in rows)
    check_pairs(canon_words, uni_hangul, corpus_sounds)

    words_out = {}
    best_score = {}
    by_hangul_tmp = {}
    for sp, bucket in canon_words.items():
        lst = sorted(
            ({"hangul": h, "glosses": word_glosses(v["glosses"]),
              "hp": v.get("hp", False),
              "score": final_score(sp, h, v["score"])}
             for h, v in bucket.items()),
            key=lambda x: -x["score"])[:3]
        best_score[sp] = max((x["score"] for x in lst), default=0.0)
        words_out[sp] = [
            dict({"hangul": x["hangul"], "glosses": x["glosses"]},
                 **({"hp": True} if x["hp"] else {}))
            for x in lst]
        for x in lst:
            by_hangul_tmp.setdefault(x["hangul"], []).append((sp, x["score"]))

    # Repeated meanings ADDENDUM: stop rather than ship a card that lost one.
    def said(glosses):
        return {p.lower() for g in glosses for p in meaning_parts(g)}

    lost = [(sp, x["hangul"]) for sp, rows in words_out.items() for x in rows
            if said(canon_words[sp][x["hangul"]]["glosses"][:WORD_GLOSSES])
            - said(x["glosses"])]
    if lost:
        raise SystemExit("words that lost a meaning: %s" % lost[:10])

    # The everyday meaning first (pipeline/sense_order.json), before the
    # compound rows copy a word's meanings.
    for sp, gloss in urimalsaem.SENSE_ORDER["en_words"].items():
        lead_with(words_out[sp][0]["glosses"], gloss, sp)

    # ---- rare flag (SPEC addendum) -----------------------------------
    # Computed here, before hanja.json, because the character-level taxonomy
    # (`lvl`) is defined in terms of it: a character is "attested" when it
    # occurs in at least one word the frequency proxy can vouch for.
    # A sense-set is rare when the frequency proxy shows no attestation that
    # can be credited to THIS hanja spelling. ngram_freq/inbound are keyed by
    # hangul, so they are only usable when the hangul is not shared with a
    # native word and this spelling is the dominant one for that reading;
    # alt_inbound is keyed by the spelling itself and is always usable.
    # Deliberately conservative: a false positive (hedging a correct, common
    # match) is worse than a false negative. An earlier draft also flagged any
    # minority homograph lacking its own alt_inbound, which wrongly caught
    # common secondary readings - 監査 "audit", 士氣 "morale", 修道 - because
    # alt_inbound is sparse. Only the two unambiguous cases are flagged now.
    #
    # The predicate alone does not decide the flag. The interface says "a less
    # common meaning of X" and "rare homograph, likely native Korean", so a
    # flag needs another word of the same hangul: 고사성어 has none and
    # carries none, however few sources know it (SPEC "What a flag says").
    # Where the everyday word is not hanja, every hanja word is flagged, or
    # the runtime would lead with one of them. A flagged word whose spelling
    # is used inside RARE_INBOUND_K other Urimalsaem headwords is
    # `lessCommon`, the others are `rare`. Never both.
    def unattested_by_hangul(sp, hangul):
        a = canon_alt_inbound.get(sp, 0)
        if hangul in native_hangul:
            # 사랑/우리: the hangul's counts belong to the native word, so a
            # lone passing mention is not enough to call the spelling attested.
            # The external list is hangul-keyed and so is useless here for the
            # same reason - it is deliberately NOT consulted on this branch.
            return a < 2
        # nothing at all, from any signal, including the external corpus
        return (a == 0
                and ngram_freq.get(hangul, 0) == 0
                and inbound.get(hangul, 0) == 0
                and ext_freq.get(hangul, 0) == 0)

    # Corpus inbound: for every words.json spelling, the number of OTHER
    # Urimalsaem hanja-origin headwords (the intermediate's words lane, NFC
    # keys) that contain it as a proper substring, counted once per headword.
    # One pass over the corpus keys; only the lengths words.json actually has
    # are tried at each offset.
    spelling_set = set(words_out)
    spelling_lens = sorted({len(sp) for sp in spelling_set})
    corpus_inbound = collections.Counter()
    for key in ko_inter["words"]:
        n = len(key)
        hit = set()
        for i in range(n):
            for ln in spelling_lens:
                if i + ln > n:
                    break
                sub = key[i:i + ln]
                if sub != key and sub in spelling_set:
                    hit.add(sub)
        corpus_inbound.update(hit)

    # native.json (SPEC ADDENDUM 2026-08-31): its own file, NOT merged into
    # words.json, so the sino lookup path never pays for it. Entry arrays are
    # sorted by POS because sort_keys never reorders arrays.
    def canonical(stem):
        return "".join(variant_map.get(c, c) for c in stem)

    add_read_words()
    native_words = {}
    for hangul, by_pos in native_entries.items():
        rows = []
        first = NATIVE_ROWS["first"].get(hangul)
        for p, lists in sorted(by_pos.items(), key=lambda t: (t[0] != first, t[0])):
            for forms, own in split_entries(hangul, p, lists, canonical):
                g = merge_etymologies(own)
                if g:
                    rows.append({"pos": p, "glosses": g})
                    if forms is not None:
                        rows[-1]["forms"] = forms
        if rows:
            native_words[hangul] = rows
    by_hangul = order_homographs(by_hangul_tmp, native_words, ext_freq)
    n_rare = 0
    n_less = 0
    for hangul, spellings in by_hangul.items():
        native_first = native_leads(hangul, native_words)
        last = LAST.get(hangul, ())
        flags = {}
        for sp in spellings[0 if native_first else 1:]:
            unattested = unattested_by_hangul(sp, hangul)
            if native_first and LEADS.get(hangul, [hangul])[0] not in native_words:
                # A verb form (해서) or a word with a particle (일+이): only
                # `rare` lets the runtime look for the form.
                flags[sp] = "rare"
            elif unattested:
                flags[sp] = ("lessCommon" if corpus_inbound[sp] >= RARE_INBOUND_K
                             else "rare")
            elif native_first or sp in last:
                flags[sp] = "lessCommon"
        if "rare" in flags.values():        # rare words come after the others
            flags.update(dict.fromkeys(last, "rare"))
        for sp, flag in flags.items():
            next(s for s in words_out[sp] if s["hangul"] == hangul)[flag] = True
        n_rare += sum(f == "rare" for f in flags.values())
        n_less += sum(f == "lessCommon" for f in flags.values())
        by_hangul[hangul] = sorted(spellings, key=lambda sp: (
            "", "lessCommon", "rare").index(flags.get(sp, "")))
    # ---- frequency bucket (SPEC romanized-search addendum) -----------
    # `f` is derived from the hangul, so every sense-set sharing a reading
    # gets the same bucket; see freq_bucket() above for the boundaries.
    ranks = freq_ranks(ext_freq)
    f_dist = collections.Counter()
    n_f = 0
    for sp, lst in words_out.items():
        for sense in lst:
            rank = ranks.get(sense["hangul"])
            if rank is None:
                f_dist["-"] += 1
                continue
            sense["f"] = freq_bucket(rank)
            f_dist[sense["f"]] += 1
            n_f += 1

    n_sets = sum(len(l) for l in words_out.values())
    log("  freq bucket: %s of %s sense-sets ranked; %s"
        % (format(n_f, ","), format(n_sets, ","),
           " ".join("f%d=%s" % (b, format(f_dist[b], ","))
                    for b in range(FREQ_BUCKETS))
           + " unranked=%s" % format(f_dist["-"], ",")))
    log("  rare flag: %s rare + %s lessCommon of %s sense-sets (%.1f%% + "
        "%.1f%%), %s native-contested hangul, inbound "
        "K=%d over %s corpus keys"
        % (format(n_rare, ","), format(n_less, ","), format(n_sets, ","),
           100.0 * n_rare / max(n_sets, 1), 100.0 * n_less / max(n_sets, 1),
           format(len(native_hangul), ","),
           RARE_INBOUND_K, format(len(ko_inter["words"]), ",")))
    # `lvl` attestation is the predicate's own answer, not the flag's: a word
    # nobody vouches for says nothing about its characters, flagged or not.
    attested_words = {sp for sp, lst in words_out.items()
                      if any(not unattested_by_hangul(sp, s["hangul"])
                             for s in lst)}

    # ---- hanja.json -------------------------------------------------
    log("[5/5] building hanja.json (reverse index + compound ranking)")
    char_to_words = {}
    for sp in words_out:
        for ch in set(sp):
            if ch in chars:
                char_to_words.setdefault(ch, []).append(sp)

    def first_gloss(sp):
        l = words_out.get(sp)
        return l[0]["glosses"][0] if l and l[0]["glosses"] else ""

    def first_hangul(sp):
        l = words_out.get(sp)
        return l[0]["hangul"] if l else ""

    # how many different hanja pages list a given compound as a derived term
    # Keyed by CANONICAL spelling, like words_out — a derived-terms list may
    # name a variant spelling (一舉兩得) of a canonical record (一擧兩得).
    cross_derived = collections.Counter()
    for e in chars.values():
        for sp in {canon_sp(d["hanja"]) for d in e["derived"]}:
            cross_derived[sp] += 1

    # ------------------------------------------------------------------
    # LEVEL TAXONOMY (SPEC `lvl`): the a/r boundary.
    #
    # Tunable thresholds live here; the predicate is deliberately one small
    # function so a recalibration is a one-line change plus a rebuild.
    #
    # Rationale for the shape. The naive predicates (has a native hun, or has
    # >= 2 compounds) fail: they promote dead CJK-Ext-A characters like 㔏
    # ("to divide; cut into pieces" — a kDefinition gloss, zero words, zero
    # corpus evidence) into `a`, which is exactly what `a` must not contain.
    # What separates a live character from a dictionary-tail one is not its
    # own entry at all, it is whether the language uses it: does it occur in a
    # word that the frequency proxy can attest? That proxy is already
    # calibrated — it is the same `rare` decision words.json ships — so the
    # primary rule reuses it wholesale instead of inventing a second scale.
    #
    # A second, deliberately narrow rule keeps a character that the corpus
    # cannot vouch for but Wiktionary clearly can: it must have a Korean
    # entry of its OWN (glosses that did not come from the kDefinition
    # gap-fill), a native hun, and still take part in real compounds. Both
    # halves are needed — provenance alone would admit 㔏's neighbours,
    # compounds alone would admit any character sitting in one unattested
    # spelling.
    LVL_MIN_ATTESTED_WORDS = 1      # words the corpus vouches for -> advanced
    LVL_MIN_WORDS_OWN_ENTRY = 2     # compounds required on the entry-quality path

    def classify_level(c, n_attested, n_words, has_hun):
        """-> "m" | "h" | "a" | "r" for one character. School tiers first:
        MOE membership is authoritative and never overridden by usage."""
        if c in edu_set:
            # An in-membership character with no tier should not exist; if the
            # two sources ever diverge it lands in `a` and verify() fails.
            return edu_tier.get(c, "a")
        if n_attested >= LVL_MIN_ATTESTED_WORDS:
            return "a"
        if (c not in unihan_only_gloss and has_hun
                and n_words >= LVL_MIN_WORDS_OWN_ENTRY):
            return "a"
        return "r"

    def compound_score(sp, curated):
        # Frequency-first ranking. The curated bonus is deliberately modest so
        # that a very common compound missing from a Wiktionary "derived terms"
        # list (e.g. 學校 on the 學 page) can still outrank a rare curated one.
        return (best_score.get(sp, 0.0)
                + (3.0 if curated else 0.0)
                + 1.0 * cross_derived.get(sp, 0)
                - 2.0 * (len(sp) - 2))

    # School characters' eumhun (SPEC 2026-10-24): a character English
    # Wiktionary gives no 훈음 (互 has only the sound 호) takes the Korean
    # Wiktionary appendix's (서로 호). Never overrides an existing eumhun;
    # the sound is also kept in the readings so browse-by-sound finds it.
    edu_hun = parse_edu_hun(EDU_HUN_FILE)
    n_hun_filled = 0
    for c0, pairs in edu_hun.items():
        c = c0 if c0 in chars else variant_map.get(c0)
        if c not in chars or chars[c]["eumhun"]:
            continue
        for hun, eum in pairs:
            add_eumhun(chars[c], hun, eum)
            push_unique(chars[c]["readings"], eum, 8)
        if chars[c]["eumhun"]:
            n_hun_filled += 1
    log("  school eumhun: %s appendix chars, %s given a 훈음 English Wiktionary lacks"
        % (format(len(edu_hun), ","), format(n_hun_filled, ",")))

    # Names by hand (pipeline/names.json): characters neither source names
    # (酸 실 산), and the misspelled or odd ones (冒 무릅쓸 목, 踏 떨어지는
    # 소리 답). Each list is everything the card shows.
    with io.open(os.path.join(HERE, "names.json"), encoding="utf-8") as fh:
        names_file = json.load(fh)
    hand_names = names_file["chars"]
    n_named = 0
    for c, names in hand_names.items():
        before = list(chars[c]["eumhun"].values())
        chars[c]["eumhun"] = {}
        for name in names:
            hun, eum = name.rsplit(" ", 1)
            add_eumhun(chars[c], hun, eum)
            push_unique(chars[c]["readings"], eum, 8)
        n_named += not before
        if list(chars[c]["eumhun"].values()) == before:
            raise SystemExit("dead names.json entry: %s %s" % (c, names))
    log("  names by hand: %s characters without one, %s corrected"
        % (n_named, len(hand_names) - n_named))
    # Every school character leads with the appendix's first name, or with one
    # read and settled in names.json ("chars", or "kept" where ours is better).
    kept = dict(names_file["kept"])
    unread = []
    for c0, pairs in edu_hun.items():
        c = c0 if c0 in chars else variant_map[c0]
        lead = next(iter(chars[c]["eumhun"].values()))
        hun, eum = pairs[0]
        same = lead["hun"] == hun and (
            {lead["eum"]} | initial_sound_forms(lead["eum"])) & (
            {eum} | initial_sound_forms(eum))
        ours = "%s %s" % (lead["hun"], lead["eum"])
        if c in kept:
            if same or kept.pop(c) != ours:
                raise SystemExit("dead names.json kept entry: %s %s" % (c, ours))
        elif not same and c not in hand_names:
            unread.append("%s %s / %s %s" % (c, ours, hun, eum))
    if unread or kept:
        raise SystemExit("school names to read: %s; kept but not on the list: %s"
                         % (", ".join(unread), " ".join(kept)))

    # Meanings by hand (pipeline/char_glosses.json): characters whose source
    # gives no meaning Korean words use (革 is only "leather", not reform).
    # Each list is everything the card shows.
    with io.open(os.path.join(HERE, "char_glosses.json"), encoding="utf-8") as fh:
        hand_glosses = json.load(fh)["chars"]
    for c, glosses in hand_glosses.items():
        if chars[c]["glosses"] == glosses:
            raise SystemExit("dead char_glosses.json entry: %s" % c)
        chars[c]["glosses"] = glosses
    log("  meanings by hand: %s characters" % len(hand_glosses))

    en_first = urimalsaem.SENSE_ORDER["en_chars"]

    def leading(c, glosses):
        if c in en_first:
            lead_with(glosses, en_first[c], c)
        return glosses

    chars_out = {}
    for c, e in chars.items():
        cand = {}
        # (a) curated Wiktionary "derived terms" for this hanja
        for d in e["derived"]:
            # canonical, so the row's spelling is a real words.json key and the
            # UI's follow-up lookup of it resolves to this same record
            hanja = canon_sp(d["hanja"])
            gloss = d["gloss"] or first_gloss(hanja)
            hangul = d["hangul"] or first_hangul(hanja)
            if not hangul or not gloss:
                continue
            cand[hanja] = (hangul, gloss, compound_score(hanja, True))
        # (b) everything else that contains this char, from words.json
        for sp in char_to_words.get(c, ()):
            if sp in cand:
                continue
            gloss = first_gloss(sp)
            hangul = first_hangul(sp)
            if not hangul or not gloss:
                continue
            cand[sp] = (hangul, gloss, compound_score(sp, False))

        # one compound per hangul reading: 美國 and 米國 are both 미국 with the
        # same gloss, and two identical-looking rows waste popup space.
        compounds = []
        seen_hangul = set()
        for k, v in sorted(cand.items(), key=lambda kv: (-kv[1][2], len(kv[0]), kv[0])):
            if v[0] in seen_hangul:
                continue
            seen_hangul.add(v[0])
            row = {"hangul": v[0], "hanja": k, "gloss": v[1]}
            # SPEC drift fix: carry rare under EXACTLY the runtime join's
            # rule (joinSpellings in lookup.js: every sense of the spelling
            # rare), so the inline five and the show-all/used-in views are
            # incapable of disagreeing. A curated spelling with no
            # words.json record gets no flag - no join view renders it.
            flag_row(row, words_out.get(k))
            compounds.append(row)
            if len(compounds) == 8:
                break
        eumhun = list(e["eumhun"].values())
        if not eumhun and not e["readings"] and not e["glosses"]:
            continue
        chars_out[c] = {
            "eumhun": eumhun,
            "readings": card_readings(e["readings"], eumhun)[:8],
            "glosses": leading(c, e["glosses"][:6]),
            "compounds": compounds,
        }
        if by_reading.apart(eumhun):
            chars_out[c]["by"] = by_reading.english(chars_out[c], e["sounds_of"])
        # lvl ADDENDUM: exactly one level per character, always present.
        sp_here = char_to_words.get(c, ())
        chars_out[c]["lvl"] = classify_level(
            c,
            sum(1 for sp in sp_here if sp in attested_words),
            len(sp_here),
            any(x["hun"] for x in eumhun))
        # cw ADDENDUM: the COMPLETE compound index, spellings only, ranked by
        # the same score as the curated list (ranking baked into array order —
        # no scores shipped). Unlike the curated list, gloss-less words are
        # kept: the SW joins hangul/glosses from words.json when the UI asks
        # for the tail, and an empty gloss renders fine there.
        cw_scores = {sp: v[2] for sp, v in cand.items()}
        for sp in char_to_words.get(c, ()):
            if sp not in cw_scores and first_hangul(sp):
                cw_scores[sp] = compound_score(sp, False)
        cw = sorted(cw_scores, key=lambda sp: (-cw_scores[sp], len(sp), sp))
        if cw:
            chars_out[c]["cw"] = cw

    by_reading.corrected("en", {c: e["by"] for c, e in chars_out.items() if "by" in e},
                         by_reading.table()["en"])

    # Romanized search v2 (SPEC ADDENDUM 2026-08-31): no romanization index
    # is built any more. extension/rr.js computes forms at runtime and the
    # inverse generator de-romanizes typed queries, so rr.json is retired.

    # ---- decomp.json (SPEC character-decomposition addendum) ----------
    # Built last: the visibility rule and the click targets both need the
    # finished chars_out key set to know what the dictionary can open.
    # kTotalStrokes feeds the substantiality rule (a split of nothing but
    # single strokes shows no row).
    uni_strokes = {}
    with zipfile.ZipFile(UNIHAN_FILE) as z:
        for raw in z.read("Unihan_IRGSources.txt").decode("utf-8").splitlines():
            if raw.startswith("#"):
                continue
            p = raw.split("\t")
            if len(p) == 3 and p[1] == "kTotalStrokes":
                uni_strokes[chr(int(p[0][2:], 16))] = int(p[2].split()[0])
    # The phonetic match reads each character's FULL reading list: 兌 gives
    # 銳 its sound through 예, a reading 兌's card does not show (SPEC
    # "Readings follow the card" filters only what ships).
    phon_chars = {c: dict(v, readings=chars[c]["readings"]) if c in chars else v
                  for c, v in chars_out.items()}
    with zipfile.ZipFile(UNIHAN_FILE) as z:
        kphonetic = phonetic.parse_kphonetic(
            z.read("Unihan_DictionaryLikeData.txt").decode("utf-8"))
    # A simplified form is no part of an old character: 开 in 刑 is not 開.
    older = {(form, a) for form, a, prio in cands
             if prio not in (PRIO_MUL_SIMP, PRIO_UNI_TRAD, PRIO_UNI_SIMP)}

    def sound_form(g, ch):
        a = variant_map.get(g)
        return a if (g, a) in older and phonetic.gives_sound(
            ch, a, phon_chars, kphonetic) else None

    decomp_obj, decomp_stats = decomp.build(ids_text, set(chars_out),
                                            uni_defs, uni_strokes,
                                            glyph_alias, sound_form)
    log("  decomp: %s of %s chars decomposed (%s parts, %s aliased, %s named "
        "shape rows, %s unnamed)"
        % (format(decomp_stats["emitted"], ","),
           format(decomp_stats["considered"], ","),
           format(decomp_stats["rows"], ","),
           format(decomp_stats["aliased"], ","),
           format(decomp_stats["named"], ","),
           format(decomp_stats["unnamed"], ",")))
    log("  decomp suppressed: %s no IDS, %s operator (mirror/rotation/"
        "subtraction), %s unrepresentable placeholder, %s skip-through "
        "failure, %s visibility rule"
        % (format(decomp_stats["nosource"], ","),
           format(decomp_stats["operator"], ","),
           format(decomp_stats["placeholder"], ","),
           format(decomp_stats["skipthrough"], ","),
           format(decomp_stats["visibility"], ",")))
    log("  decomp suppressed: %s substantiality (splits of single strokes "
        "only)" % format(decomp_stats["insubstantial"], ","))

    # ---- phonetic pins (SPEC phonetic-components addendum) -----------
    # Rides decomp.json as a sibling map ("phon": char -> part-row index).
    # kPhonetic series numbers survive Korean sound drift (江 강 pins 工
    # 공); the exact-eum tier covers the rest. Both run under the stroke
    # rule, over the rows decomp just emitted.
    phon_map, phon_stats = phonetic.build(decomp_obj["parts"], phon_chars,
                                          kphonetic, uni_strokes)
    decomp_obj["phon"] = phon_map
    log("  decomp: %s phonetic pins (%s series, %s exact), %s ambiguous "
        "suppressed, %s stroke-rule excluded, %s override(s) fired"
        % (format(phon_stats["pinned"], ","),
           format(phon_stats["series"], ","),
           format(phon_stats["exact"], ","),
           format(phon_stats["ambiguous"], ","),
           format(phon_stats["stroke_excluded"], ","),
           phon_stats["override_fired"]))

    # ---- sino.json (SPEC "Sibling Sino readings" addendum) ------------
    # Built after chars_out and words_out are final: the card's readings
    # order is the alignment master, and the compound bridge walks the
    # emitted words.json keys.
    with io.open(JA_EXTFREQ_FILE, encoding="utf-8", errors="replace") as fh:
        ja_freq_text = fh.read()
    t_zh = time.time()
    idioms = set()
    zh_words, zh_lines = sino.parse_zh_words(KAIKKI_ZH_FILE, canon_sp, idioms)
    log("  chinese: %s lines, %s words with a Mandarin reading (%.1fs)"
        % (format(zh_lines, ","), format(len(zh_words), ","), time.time() - t_zh))
    t_ja = time.time()
    ja_en_words, ja_en_lines = sino.parse_ja_en_words(KAIKKI_JA_FILE)
    log("  japanese (English Wiktionary): %s lines, %s kanji words with kana "
        "(%.1fs)" % (format(ja_en_lines, ","), format(len(ja_en_words), ","),
                     time.time() - t_ja))
    t_jm = time.time()
    jmdict = sino.parse_jmdict(JMDICT_FILE)
    log("  jmdict: %s entries with a kanji spelling (%.1fs)"
        % (format(len(jmdict), ","), time.time() - t_jm))
    idioms.update(canon_sp(keb) for ent in jmdict if ent["idiom"]
                  for keb in ent["kebs"] if len(keb) == 4)
    ja_rank = {}
    for ent in jmdict:
        for keb, rank in zip(ent["kebs"], ent["ranks"]):
            keb = canon_sp(keb)
            ja_rank[keb] = min(rank, ja_rank.get(keb, rank))
    sino_obj, sino_report, word_readings = sino.build(
        chars_out, variant_map, words_out, joyo_text, unihan_readings_text,
        unihan_text, ja_freq_text, ja_words, zh_words, ja_en_words, jmdict)
    sr = sino_report
    log("  sino: joyo table %s rows (%s with on'yomi, %s kun-only, %s "
        "kyujitai mapped)" % (format(sr["joyo_rows"], ","),
                              format(sr["joyo_with_on"], ","),
                              sr["joyo_kun_only"], sr["old2new"]))
    log("  sino: %s kanji words, %s aligned, %s skipped (jukujikun etc.); "
        "%s shared ja/ko words feed the bridge"
        % (format(sr["ja_words"], ","), format(sr["ja_aligned"], ","),
           format(sr["ja_skipped"], ","), format(sr["bridge_shared"], ",")))
    log("  sino: ja %s chars (tier1 %s, tier2 %s: %s), zh %s chars; "
        "ja covers %.0f%% of m, %.0f%% of h"
        % (format(sr["ja_chars"], ","), format(sr["tier1"], ","),
           format(sr["tier2"], ","),
           " ".join("%s=%d" % (k, v)
                    for k, v in sorted(sr["tier2_lvl"].items())),
           format(sr["zh_chars"], ","), sr["ja_cov_m"], sr["ja_cov_h"]))
    log("  sino: %d curated zh overrides fired" % sr["overrides"])
    log("  sino: Mandarin bridge: %s Chinese words, %s split into per-char "
        "readings, %s chars repaired by word votes" % (
            format(sr["zh_words"], ","), format(sr["zh_words_split"], ","),
            format(sr["zh_bridged"], ",")))
    log("  sino words: %s of %s words.json keys carry a reading (ja %s, "
        "everyday native jn %s, zh %s)" % (
            format(sr["word_entries"], ","), format(sr["word_total"], ","),
            format(sr["word_ja"], ","), format(sr["word_jn"], ","),
            format(sr["word_zh"], ",")))

    # ---- emit ---------------------------------------------------------
    hanja_obj = {"version": 1, "chars": chars_out}
    # Length metadata (SPEC ADDENDUM): the segmentation caps in lookup.js were
    # hardcoded at 6, which made every longer headword (中華人民共和國,
    # 後天性免疫缺乏症候群) unreachable as a whole word — the scan never tried a
    # span that long. Ship the real maxima instead.
    max_word_len = max((len(sp) for sp in words_out), default=0)
    max_hangul_len = max((len(h) for h in by_hangul), default=0)
    log("  longest key: %d hanja chars (%s), %d hangul syllables (%s)"
        % (max_word_len,
           max((sp for sp in words_out), key=len, default=""),
           max_hangul_len,
           max((h for h in by_hangul), key=len, default="")))
    words_obj = {"version": 1, "words": words_out, "byHangul": by_hangul,
                 "maxWordLen": max_word_len, "maxHangulLen": max_hangul_len}
    # Only characters Korean words are written with, the busiest first.
    also_out = {}
    for form, others in also.items():
        kept = sorted((a for a in others if a in char_to_words),
                      key=lambda a: (-len(char_to_words[a]), a))
        if kept:
            also_out[form] = "".join(kept)
    log("  forms that also write another character: %s (%s of them cards)"
        % (format(len(also_out), ","),
           format(sum(f in chars_out for f in also_out), ",")))
    variants_obj = {"version": 1, "map": variant_map, "also": also_out}
    # Inflected stubs (SPEC "INFLECTED STUBS LEAVE native.json"): the
    # senses collect_native dropped that the quality bar would have
    # admitted (stub_senses; the matched total also counts senses a
    # form-of tag already kept out), and the rows and headwords with
    # nothing else left, counted against the emitted rows.
    n_stub_admissible = sum(len(g) for by_pos in stub_senses.values()
                            for g in by_pos.values())
    stub_rows = [(h, p) for h, by_pos in stub_senses.items() for p in by_pos
                 if not any(r["pos"] == p for r in native_words.get(h, ()))]
    stub_keys = sorted((h for h in stub_senses if h not in native_words),
                       key=lambda h: (-ext_freq.get(h, 0), h))
    log("  inflected stubs: %s senses matched, %s of them otherwise "
        "admissible; %s rows and %s headwords with nothing else left; "
        "most frequent headwords dropped: %s"
        % (format(stub_sense_count, ","), format(n_stub_admissible, ","),
           format(len(stub_rows), ","), format(len(stub_keys), ","),
           " ".join(stub_keys[:20])))
    # ---- place-name lane (SPEC "Place names and origin markers") ------
    # Attested by a 우리말샘 명사 sense (the place key or the noun key of
    # the natives lane) or by PLACE_MIN_SUBS subtitle hits; out when the
    # hangul is a words.json reading (미국: the hanja word is the name),
    # an existing native headword (나라), an inflected form (지난), a
    # common word by subtitle count (가자), or reviewed out.
    ko_natives_keys = ko_inter["natives"]
    place_why = collections.Counter()
    place_admit = {}
    for hangul in sorted(place_entries):
        glosses = place_entries[hangul]
        subs = ext_freq.get(hangul, 0)
        if not glosses:
            place_why["no gloss"] += 1
        elif hangul in by_hangul:
            place_why["words.json reading"] += 1
        elif hangul in native_words:
            place_why["native headword"] += 1
        elif hangul in inflected_hangul:
            place_why["inflected form"] += 1
        elif subs > PLACE_MAX_SUBS:
            place_why["subtitles > %d" % PLACE_MAX_SUBS] += 1
        elif not (hangul + "|" + urimalsaem.PLACE_POS in ko_natives_keys
                  or hangul + "|명사" in ko_natives_keys
                  or subs >= PLACE_MIN_SUBS):
            place_why["unattested"] += 1
        else:
            place_admit[hangul] = glosses
    dead = NOT_PLACE_OVERRIDES - set(place_admit)
    if dead:
        raise SystemExit("dead not-place override(s): "
                         + " ".join(sorted(dead)))
    for hangul in NOT_PLACE_OVERRIDES:
        del place_admit[hangul]
        place_why["NOT_PLACE_OVERRIDES"] += 1
    for hangul, glosses in place_admit.items():
        native_words[hangul] = [{"pos": "name", "glosses": glosses}]
    names = add_names(native_words, by_hangul, ko_natives_keys, ext_freq)
    log("  names: %s of %s candidates admitted; most frequent: %s"
        % (format(len(names), ","), format(len(name_entries), ","),
           " ".join(sorted(names, key=lambda h: (-ext_freq.get(h, 0), h))[:20])))
    alts = add_alternatives(native_words, by_hangul, words_out)
    log("  other spellings and short forms: %s of %s admitted; most frequent: %s"
        % (format(len(alts), ","), format(len(alternatives), ","),
           " ".join("%s=%s" % (h, native_words[h][0]["alt"]) for h in
                    sorted(alts, key=lambda h: (-ext_freq.get(h, 0), h))[:20])))
    # ---- words only the Korean dictionaries have (corpus_words.py) ----
    # Chosen here, where every other word of the dictionary is known, and
    # added after everything that is computed from Wiktionary's words.
    beside = corpus_words.not_hanja(ko_inter) - set(by_hangul) - set(native_words)
    chosen = corpus_words.select(
        ko_inter, canon_sp, words_out, by_hangul, native_words,
        lambda h: is_other_form(h, by_hangul, native_words), ext_freq, KO_PARTICLES,
        urimalsaem.parse_equivalence(unihan_text),
        corpus_words.kowikt_pairs(KOWIKT_FILE, canon_sp), ja_rank, idioms, beside,
        {(sp, h) for part in ADDED.values() for h, row in part.items() for sp in row},
        {h for _, h in hanja_verbs(ko_inter, canon_sp)})
    by_source = collections.Counter(
        "우리말샘" if (h + "|" + urimalsaem.PLACE_POS in ko_natives_keys
                    or h + "|명사" in ko_natives_keys)
        else "subtitles" for h in place_admit)
    log("  places: %s of %s candidates admitted (%s); excluded: %s"
        % (format(len(place_admit), ","), format(len(place_entries), ","),
           " ".join("%s=%d" % kv for kv in sorted(by_source.items())),
           " ".join("%s=%d" % kv for kv in sorted(place_why.items()))))
    two_syllable = sorted(h for h in place_admit if len(h) == 2)
    log("  places, two-syllable admits for review (%d): %s"
        % (len(two_syllable), " ".join(two_syllable)))
    # ---- one 우리말샘 headword per natives key (SPEC "DOMINANT
    # HOMOGRAPH"): needs words.json's f buckets, so it runs here and not
    # in the preprocess. Both the parts below and ko.json's natives lane
    # read the resolved tables.
    # Wiktionary's own mixed spelling of a word (願하다), as hanja stems in
    # words.json's canonical characters, keyed the way ko_inter keys natives.
    # "" is a word that Wiktionary calls native.
    mixed_stems = {}
    for (hangul, pos), entries in entry_forms.items():
        stems = {canonical(stem_of(form)) for forms, _ in entries for form in forms}
        if any(origin == "native" and not forms for forms, origin in entries):
            stems.add("")
        if not stems:
            continue
        for ko_pos, en_pos in urimalsaem.POS_MAP.items():
            if en_pos == pos:
                mixed_stems["%s|%s" % (hangul, ko_pos)] = stems

    def gloss_words(gloss):
        # A final y reads as i, so "bury" meets "burial".
        return {re.sub("y$", "i", w) for w in re.findall("[a-z]{4,}", gloss.lower())
                if w not in GLOSS_STOPWORDS}

    def share_word(a, b):
        """True when some word of one begins like a word of the other: cook
        and cooking, develop and development."""
        return any(x[:n] == y[:n] for x in a for y in b
                   for n in (min(5, len(x), len(y)),))

    ko_pos_of = urimalsaem.POS_MAP

    def means(key, stem, origin):
        """Which of the headword's glosses share a word with the stem's own,
        or with the foreign word it comes from: 0 the first one,
        FREQ_UNRANKED none."""
        hangul, _, pos = key.partition("|")
        own = [g for r in native_words.get(hangul, ())
               if r["pos"] == ko_pos_of.get(pos) for g in r["glosses"]]
        stem = canonical(stem)
        other = (chars_out.get(stem) or {}).get("glosses", ()) if len(stem) == 1 \
            else [g for s in words_out.get(stem, ()) for g in s["glosses"]]
        other = [*other, origin]
        other = set().union(*map(gloss_words, other))
        return next((i for i, g in enumerate(own)
                     if share_word(gloss_words(g), other)),
                    urimalsaem.FREQ_UNRANKED)

    def compounds_of(stem):
        # A lone character's compounds say how common the character is, not
        # the verb built on it (正 has more than 定, yet 정하다 is 定): there
        # the sense count decides.
        return corpus_inbound.get(canonical(stem), 0) if len(stem) > 1 else 0

    n_repointed, dom_report = urimalsaem.pick_dominant(
        ko_inter, words_out, mixed_stems, means, compounds_of, canonical,
        NATIVE_ROWS["hanja"])
    log("  dominant headword: %s natives keys with several headwords, %s "
        "re-pointed away from the first (%s)"
        % (format(dom_report["homograph_keys"], ","),
           format(n_repointed, ","),
           " ".join("%s=%d" % kv
                    for kv in sorted(dom_report["by_rule"].items()))))
    # ---- origin on every row: 우리말샘 word_type of the matched headword
    # (any corpus POS mapping onto the row's POS, table order), else a
    # mixed hanja+hangul form on the Wiktionary lemma (hybrid), else the
    # extract's etymology templates, else absent.
    native_types = ko_inter["native_types"]
    native_segments = ko_inter["native_segments"]
    origin_counts = collections.Counter()
    # Hybrid parts: from the origin segments of the 우리말샘 key that
    # supplied the origin, else from the lemma's mixed form; a hybrid
    # known only from the etymology templates has none.
    parts_counts = collections.Counter()
    parts_why = collections.Counter()
    mixed_admitted = []

    def own_shapes(parts):
        # The corpus and Wiktionary may write another shape of a character
        # (抛) than the tables file it under (拋).
        for p in parts:
            own = canonical(p.get("hanja", ""))
            if own in words_out or own in chars_out:
                p["hanja"] = own
        return parts

    split, row_defs = split_rows(native_words, ko_inter, words_out, canonical,
                                 own_shapes)
    log("  rows of one word each: %d headwords had several (%s)"
        % (len(split), " ".join(sorted(h for h, _ in split))))
    for hangul, rows in native_words.items():
        for r in rows:
            key = "%s|%s" % (hangul, r["pos"])
            if (hangul, r["pos"]) in split:
                origin_counts[r.get("origin", "unmarked")] += 1
                parts_counts["with"] += "parts" in r
                continue
            origin = None
            ukey = None
            for ukey in ko_keys(hangul, r["pos"]):
                origin = urimalsaem.WORD_TYPE_ORIGIN.get(
                    native_types.get(ukey))
                if origin:
                    break
            # The corpus's 아마존 is a plant first; the name's own etymology
            # says it is borrowed.
            if (r["pos"] == NAME_POS
                    and etym_origins.get((hangul, NAME_POS)) == "loan"):
                origin = "loan"
            src = "우리말샘"
            forms = mixed_forms.get((hangul, r["pos"]))
            if not origin:
                ukey = None
                if forms:
                    origin = "hybrid"
                    src = "wiktionary mixed form"
                    mixed_admitted.append(hangul)
                else:
                    origin = etym_origins.get((hangul, r["pos"]))
                    src = "wiktionary"
            if origin:
                r["origin"] = origin
                origin_counts[origin] += 1
                origin_counts["via " + src] += 1
            else:
                origin_counts["unmarked"] += 1
            if origin != "hybrid":
                continue
            parts = why = None
            if ukey is None:
                why = "hybrid by wiktionary etymology only"
            elif not native_segments.get(ukey):
                why = "no origin segments in the corpus"
            else:
                parts, why = hybrid_parts(hangul, native_segments[ukey])
            if not parts and forms:
                parts, why = mixed_form_parts(hangul, forms, words_out)
                parts_counts["via mixed form"] += bool(parts)
                if parts and src == "우리말샘":
                    parts_counts["mixed form behind 우리말샘"] += 1
            # A hanja 우리말샘 has no such word for (科擧하다, to pass the
            # examination): the definition is then the hanja's own.
            read = NATIVE_ROWS["hanja"].get(key, hangul)
            if parts and read != hangul and read != stem_of(
                    "".join(p.get("hanja", "") for p in parts)):
                parts = hybrid_parts(hangul, mixed_form_segments(
                    read + hangul[len(read):]))[0]
                row_defs[key] = (read, [])
                ko_inter["native_read"].add(key)
            if parts:
                r["parts"] = own_shapes(parts)
                parts_counts["with"] += 1
            else:
                parts_counts["without"] += 1
                parts_why[why] += 1
    idle = sorted(set(NATIVE_ROWS["hanja"]) - ko_inter["native_read"]
                  | set(NATIVE_ROWS["senses"]) - {"|".join(k) for k in split})
    if idle:
        raise SystemExit("native_rows.json, hanja or senses: nothing to do for "
                         + " ".join(idle))
    # An alternative the sources give no origin takes its full word's.
    for hangul in alts:
        for r in native_words[hangul]:
            full = [f for f in native_words.get(r["alt"], ()) if f.get("origin")]
            if "origin" not in r and full and full[0]["origin"] != "hybrid":
                r["origin"] = full[0]["origin"]
                origin_counts[r["origin"]] += 1
                origin_counts["unmarked"] -= 1
    log("  origin: native %s, loan %s, hybrid %s, unmarked %s "
        "(%s rows; 우리말샘 %s, wiktionary mixed form %s, wiktionary "
        "etymology %s)"
        % (format(origin_counts["native"], ","),
           format(origin_counts["loan"], ","),
           format(origin_counts["hybrid"], ","),
           format(origin_counts["unmarked"], ","),
           format(sum(len(v) for v in native_words.values()), ","),
           format(origin_counts["via 우리말샘"], ","),
           format(origin_counts["via wiktionary mixed form"], ","),
           format(origin_counts["via wiktionary"], ",")))
    # Rows the gate would have excluded before the mixed-form rule.
    mixed_rows = [(h, p) for (h, p) in mixed_forms
                  if any(r["pos"] == p for r in native_words.get(h, ()))]
    log("  mixed forms: %s rows (%s headwords) admitted through the "
        "mixed-form rule; origin from the form alone on %s rows, from "
        "우리말샘 on the rest; most frequent: %s"
        % (format(len(mixed_rows), ","),
           format(len({h for h, _ in mixed_rows}), ","),
           format(len(mixed_admitted), ","),
           " ".join(sorted({h for h, _ in mixed_rows},
                           key=lambda h: (-ext_freq.get(h, 0), h))[:10])))
    log("  hybrid parts: %s of %s hybrids carry parts (%s walked from a "
        "mixed form, %s of those behind a 우리말샘 origin); without: %s"
        % (format(parts_counts["with"], ","),
           format(parts_counts["with"] + parts_counts["without"], ","),
           format(parts_counts["via mixed form"], ","),
           format(parts_counts["mixed form behind 우리말샘"], ","),
           " ".join("%s=%d" % kv for kv in parts_why.most_common())))
    # ---- lemma frequency (SPEC "Lemma frequency (build)") -------------
    # `f` on verb and adj rows: the words.json bucket of the lemma's rank
    # among the verb/adj lemmas emitted here, by the summed subtitle
    # count of its conjugation forms (lemma_form_counts, gathered on the
    # stream), ties broken by the lemma string. The runtime orders
    # deconjugation survivors by it (사는: 살다 before 사다). A lemma with
    # no counted form, or absent from the extract, carries none.
    n_f_lemmas, n_f_rows = attach_lemma_freq(native_words)
    top = sorted(
        (h for h in native_words if h in lemma_form_counts
         and any(r["pos"] in ("verb", "adj") for r in native_words[h])),
        key=lambda h: (-lemma_form_counts[h], h))[:10]
    log("  lemma freq: %s verb/adj lemmas ranked (%s rows carry `f`); "
        "top ten: %s"
        % (format(n_f_lemmas, ","), format(n_f_rows, ","),
           " ".join("%s(%s)" % (h, format(lemma_form_counts[h], ","))
                    for h in top)))
    # Romanized search v2: no `rr` block. The runtime computes forms with
    # extension/rr.js, so native.json carries only the words themselves.
    native_obj = {"version": 1,
                  "maxLen": max((len(h) for h in native_words), default=0),
                  "words": native_words}

    # ---- ko.json (SPEC "Korean language mode" addendum) ---------------
    # Built last: its keys are the canonical keys of the three files it
    # decorates, and every one must exist there (build-anchored agreement).
    t_kw = time.time()
    kowikt, kw_lines, kw_entries = urimalsaem.parse_kowiktionary(
        KOWIKT_FILE, chars_out)
    log("  ko-wiktionary: %s lines, %s 한자 entries on hanja.json chars, "
        "%s chars with glosses (%.1fs)"
        % (format(kw_lines, ","), format(kw_entries, ","),
           format(len(kowikt), ","), time.time() - t_kw))
    ko_obj, ko_report = urimalsaem.build(
        ko_inter, words_out, native_words, chars_out, variant_map,
        unihan_text, row_defs, kowikt)
    kr = ko_report
    log("  ko: words %s of %s (%.1f%%; spike extrapolation ~25,500), "
        "%s via variants.json, %s via glyph-form equivalence (%s ambiguous), "
        "%s hanja keys unmatched, %s matched keys with no hangul agreement"
        % (format(kr["words"], ","), format(kr["words_total"], ","),
           100.0 * kr["words"] / max(kr["words_total"], 1),
           format(kr["words_via_variants"], ","),
           format(kr["words_via_glyph"], ","), kr["words_glyph_ambiguous"],
           format(kr["words_unmatched"], ","),
           format(kr["words_hangul_disagree"], ",")))
    log("  ko: glyph-form fan-out from direct keys: %s twins decorated, "
        "%d ambiguous%s; rescues most frequent: %s"
        % (format(kr["words_fanout"], ","), len(kr["words_fanout_ambiguous"]),
           "" if not kr["words_fanout_ambiguous"] else
           " (" + " ".join(kr["words_fanout_ambiguous"][:8]) + ")",
           " ".join(kr["words_glyph_top"])))
    log("  ko: %d curated override(s) fired, %d words with the everyday "
        "meaning first" % (kr["overrides"], kr["ordered"]))
    log("  ko: natives %s of %s (hangul, POS) rows (%s of %s headwords), "
        "%s unmatched; unmapped POS: %s"
        % (format(kr["natives"], ","), format(kr["native_rows_total"], ","),
           format(kr["native_heads"], ","),
           format(kr["native_heads_total"], ","),
           format(kr["natives_unmatched"], ","),
           " ".join("%s=%d" % (k, v) for k, v in
                    list(kr["natives_unmapped_pos"].items())[:8])))
    log("  ko: chars %s glossed of %s: %s; ko-wiktionary glosses dropped: %s"
        % (format(kr["chars"], ","), format(kr["chars_total"], ","),
           ", ".join("%s %s" % kv for kv in kr["char_sources"].items()),
           " ".join("%s=%d" % kv for kv in kr["wikt_pointers"].items())))
    rs = ko_inter["report"].get("root_stubs", {})
    log("  ko: root stubs %s matched, %s resolved, %s dropped "
        "(preprocess)" % (format(rs.get("matched", 0), ","),
                          format(rs.get("resolved", 0), ","),
                          format(rs.get("dropped", 0), ",")))
    log("  ko: entries kept only by 지명 senses: words %s, natives %s"
        % (format(kr["words_rescued"], ","),
           format(kr["natives_rescued"], ",")))
    log("  ko: %s words.json keys without a Korean definition; most "
        "frequent: %s" % (format(kr["words_koless"], ","),
                          " ".join(kr["words_koless_top"])))
    log("  ko: chars with no hun %s = %s English-only + %s with no meaning "
        "text; residue with no hun and no ko gloss from either source %s "
        "(English-only and no ko gloss %s; expect ~4,450)"
        % (format(kr["no_hun"], ","), format(kr["english_only"], ","),
           format(kr["no_text"], ","), format(kr["no_hun_no_ko"], ","),
           format(kr["english_only_no_ko"], ",")))

    n_before = len(by_hangul)
    added = add_corpus_words(chosen, words_out, by_hangul, native_words, ranks, beside)
    verbs = mark_verbs(words_out, by_hangul, ko_inter, canon_sp)
    log("  words that make a verb, beside one that does not: %s"
        % format(len(verbs), ","))
    words_obj["maxWordLen"] = max(map(len, words_out))
    words_obj["maxHangulLen"] = max(map(len, by_hangul))
    # 勞苦 was only 로고, the North's spelling and rare; 노고 is not rare.
    second = {sp for sp, _, _ in added if len(words_out[sp]) > 1}
    for e in chars_out.values():
        for row in e["compounds"]:
            if row.get("hanja") in second:
                flag_row(row, words_out[row["hanja"]])
    added_rows = collections.defaultdict(list)
    for sp, _, rows in added:
        if sp not in ko_obj["words"]:
            added_rows[sp] += rows
    ko_added = {sp: {"d": urimalsaem._defs(rows), "s": rows[0][0]}
                for sp, rows in added_rows.items()}
    sino_obj["words"].update(word_readings(added_rows))
    idle = ["%s %s" % (h, sp) for h, sp in TAIL.items()
            if sp not in by_hangul.get(h, ()) or by_hangul[h][0] == sp]
    if idle:
        raise SystemExit("homographs.json, tail: entries for nothing: " + ", ".join(idle))
    words_obj["tail"] = TAIL
    words_obj["people"], ko_people = people.add(
        people.select(ko_inter, canon_sp,
                      lambda h: h in by_hangul or h in native_words,
                      corpus_words.definition_counts(ko_inter, KO_PARTICLES)), words_out)
    # Names of two syllables that lead, and of three or more that do not.
    words_obj["peopleOrder"] = (people.BY_HAND["lead"] + " " + people.BY_HAND["after"]).split()
    log("  people: %s names, %s spellings" % (
        format(len(words_obj["people"]), ","), format(len(ko_people), ",")))
    log("  corpus words: %s chosen, %s added, %s of them open a hangul nothing "
        "opened; last ones in: %s"
        % (format(len(chosen), ","), format(len(added), ","),
           format(len(by_hangul) - n_before, ","),
           " ".join("%s(%s)" % (sp, h) for sp, h, _ in added[-10:])))

    s_h = write_json("hanja.json", hanja_obj)
    s_w = write_json("words.json", words_obj)
    variants_obj["moved"] = moved_words(words_out, native_words)
    s_v = write_json("variants.json", variants_obj)
    s_d = write_json("decomp.json", decomp_obj)
    s_n = write_json("native.json", native_obj)
    s_s = write_json("sino.json", sino_obj)
    # Firefox ADDENDUM: Mozilla's linter refuses text files over 5 MB, and
    # ko.json had grown to 6.5 MB. Its natives table (2.4 MB) is written to
    # its own file; the worker fetches both and merges them, so every reader
    # downstream sees the one object it always did. The words without English
    # have a third file, the only one the English interface reads.
    for sp, rows in words_out.items():
        if sp in ko_obj["words"] and any(not r.get("glosses") for r in rows):
            ko_added[sp] = ko_obj["words"].pop(sp)
    s_k = (write_json("ko.json", {k: v for k, v in ko_obj.items() if k != "natives"})
           + write_json("ko-natives.json", {"version": ko_obj["version"],
                                            "natives": ko_obj["natives"]})
           + write_json("ko-words.json", {"version": ko_obj["version"],
                                          "words": ko_added})
           + write_json("ko-people.json", {"version": ko_obj["version"],
                                           "words": ko_people}))
    ko_obj["words"].update(ko_added)
    ko_obj["words"].update(ko_people)

    # ---- report -------------------------------------------------------
    log("\n================= COUNTS ===================")
    log("chars      : %-9s (expect >= 5000)" % format(len(chars_out), ","))
    log("words      : %-9s (expect >= 20000)" % format(len(words_out), ","))
    log("byHangul   : %-9s" % format(len(by_hangul), ","))
    log("variants   : %-9s (expect >= 1000)" % format(len(variant_map), ","))
    log("aliases    : %-9s (glyph aliases folded out of chars)"
        % len(glyph_alias))
    log("native     : %-9s (expect ~ 16600; %s places; maxLen %d)"
        % (format(len(native_words), ","), format(len(place_admit), ","),
           native_obj["maxLen"]))
    log("sino       : %-9s (ja %s / zh %s; expect ~ 3500 ja, ~ 10000 zh)"
        % (format(sino_report["chars"], ","),
           format(sino_report["ja_chars"], ","),
           format(sino_report["zh_chars"], ",")))
    log("ko         : words %s / natives %s / chars %s (expect ~ 25500 / "
        "~ 12000 / ~ 4000, of which ~ 1800 우리말샘)"
        % (format(ko_report["words"], ","), format(ko_report["natives"], ","),
           format(ko_report["chars"], ",")))
    log("  variant sources: " + ", ".join(
        "%s=%d" % (PRIO_NAMES[k], v) for k, v in sorted(src_counts.items())))
    zones = collections.Counter(e["lvl"] for e in chars_out.values())
    log("levels     : m=%s h=%s a=%s r=%s"
        % (format(zones["m"], ","), format(zones["h"], ","),
           format(zones["a"], ","), format(zones["r"], ",")))
    # A fixed-seed eyeball sample of the calibrated boundary, printed every
    # build so a recalibration can be judged without extra tooling.
    rng = random.Random(20260817)
    for z in ("a", "r"):
        pool = sorted(c for c, e in chars_out.items() if e["lvl"] == z)
        pick = rng.sample(pool, min(10, len(pool)))
        log("  %s sample: %s" % (z, "  ".join(
            "%s(%s)" % (c, (chars_out[c]["glosses"] or ["-"])[0][:24]) for c in pick)))
    log("================= SIZES ====================")
    log("hanja.json    : %s" % mb(s_h))
    log("words.json    : %s" % mb(s_w))
    log("variants.json : %s" % mb(s_v))
    log("decomp.json   : %s" % mb(s_d))
    log("native.json   : %s" % mb(s_n))
    log("sino.json     : %s" % mb(s_s))
    log("ko.json       : %s" % mb(s_k))
    log("total         : %s" % mb(s_h + s_w + s_v + s_d + s_n + s_s + s_k))

    failed = verify(hanja_obj, words_obj, variants_obj, decomp_obj,
                    native_obj, sino_obj, sino_report, ko_obj, ko_report)
    log("============================================")
    log("done in %.1fs; %d failed check(s)" % (time.time() - t0, failed))
    raise SystemExit(1 if failed else 0)


if __name__ == "__main__":
    main(sys.argv[1:])
