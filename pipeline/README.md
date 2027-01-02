# Okpyeon data pipeline

Builds the nine data files the extension ships with:

```
extension/data/hanja.json      per-character: eumhun, readings, glosses, compounds
extension/data/words.json      per-hanja-spelling words + byHangul reverse index
extension/data/variants.json   variant character -> canonical (traditional) form
extension/data/native.json     native words, loanwords and hybrids, by hangul
extension/data/decomp.json     character -> its parts, for the Made of row
extension/data/sino.json       Japanese and Mandarin readings
extension/data/ko.json         Korean definitions of words and characters
extension/data/ko-natives.json Korean definitions of native.json's words
extension/data/ko-words.json   Korean definitions of the words without English
extension/data/ko-people.json  Korean definitions of the people in words.json
```

All ten are UTF-8 **without BOM** and compact (no indentation, no newlines).
Schemas are defined in `../SPEC.md`; this pipeline is the only thing that may
write to `extension/data/`.

## Requirements

* **Python 3** (built and verified on 3.12.10 — standard library only, no pip
  installs). On this machine the interpreter is at
  `C:\Users\Jesse\AppData\Local\Programs\Python\Python312\python.exe`.
* **curl** on `PATH` (ships with Windows 10/11).

## Run it

```sh
python build.py
```

From anywhere — paths are resolved relative to the script, not the cwd. On
Windows, if `python` still resolves to the Microsoft Store stub:

```powershell
& "C:\Users\Jesse\AppData\Local\Programs\Python\Python312\python.exe" D:\Code\Hanja\pipeline\build.py
```

The script does **download-if-missing → parse → emit → verify** in one pass and
takes about a minute once the downloads are cached. It exits non-zero if any
verification check fails.

After a build that changes `words.json` or `native.json`, run

```sh
node pipeline/weigh.mjs
```

It writes `extension/weights.js`: how common each noun and verb is that shares a run
of hangul with another (우는 is 울다, not 右 + 는), from the subtitle list. It exits 1
and names the runs nobody has read and the entries of `run_leads.json` that do nothing.
It also lists runs that are in no table and that many particles follow, which are mostly
foreign names (마이클). `names` of `run_leads.json` has those that are, and they open
nothing; `no_names` has the others.
The file also holds a hash of the tables and of `run_leads.json`; `test/lookup.test.mjs`
fails when they have changed since.
`--show 우는 자를` prints what the counts say about a run.

Before a release, run `node pipeline/check_saved_keys.mjs v1.5.0` with the tag of
the last one. A saved list holds the spellings of its words, so each word of that
release must still be found: under its own spelling, through `map`, or through
`moved` in `variants.json`, which the build writes from `pairs.json`. It lists the
words that are lost and exits 1.

The cache is a pinned snapshot. A cached source is used as is, whatever the
server now holds, and only `--force-download` replaces it; a download in
progress lives in `<file>.part` and only a `.part` is ever resumed. Until
2026-10-14 the downloader compared the cached size with the remote one and
resumed onto the cached file whenever they differed. kaikki publishes new
dumps regularly, so the first build after a new dump appended the tail of
the new file onto the old one: the Korean, Translingual and Japanese dumps
were spliced that way on 2026-10-14. They were recovered by cutting each
back at the join (the first unparseable line; the end of the first gzip
stream), and words.json, native.json, decomp.json, sino.json, variants.json
and ko.json then rebuilt byte-identical. hanja.json rebuilt with one
difference, the order of 綠汁機 and 搾汁機 in the compound lists of 綠, 汁,
搾 and 機, explained on 2026-10-24: the Korean dump had been spliced TWICE.
A build in early September already appended a newer dump's tail (15 KB)
onto the August file, so the file September's data was built from held
a nine-entry block twice (즐거이 through 公領, the juicer words among
them), and the duplicates inflated those words' scores. Rebuilding from
the reconstructed September file (the first 198,689,756 bytes of the
spliced copy) reproduces every committed data file byte for byte, which
confirms it. The recovered file is the clean August download, so its
order is the correct one, and hanja.json was rebuilt from it. Unihan is pinned to a Unicode
release (17.0.0) for the same reason: `latest` moved to 18.0, which changes
three output files, and moving is a deliberate data change.

### Flags

| flag               | effect                                                        |
| ------------------ | ------------------------------------------------------------- |
| *(none)*           | full build                                                     |
| `--verify`         | re-run the spot-checks against the already-emitted JSON only    |
| `--force-download` | delete and re-fetch the cached sources (e.g. for a data refresh)|

## Sources

| file                             | URL                                                                  | size    |
| -------------------------------- | -------------------------------------------------------------------- | ------- |
| `cache/kaikki-Korean.jsonl`      | `https://kaikki.org/dictionary/Korean/kaikki.org-dictionary-Korean.jsonl` | ~190 MB |
| `cache/Unihan.zip`               | `https://www.unicode.org/Public/17.0.0/ucd/Unihan.zip` (pinned)      | ~8 MB   |
| `cache/kaikki-Translingual.jsonl`| `https://kaikki.org/dictionary/Translingual/kaikki.org-dictionary-Translingual.jsonl` | ~136 MB |
| `cache/kaikki-Chinese.jsonl`     | `https://kaikki.org/dictionary/Chinese/kaikki.org-dictionary-Chinese.jsonl` | ~1.2 GB |
| `cache/kaikki-Japanese.jsonl`    | `https://kaikki.org/dictionary/Japanese/kaikki.org-dictionary-Japanese.jsonl` | ~390 MB |
| `cache/JMdict_e.gz`              | `http://ftp.edrdg.org/pub/Nihongo/JMdict_e.gz` (EDRDG, CC BY-SA 4.0) | ~10 MB (gz) |
| `cache/ja-extract.jsonl.gz`      | `https://kaikki.org/dictionary/downloads/ja/ja-extract.jsonl.gz` | ~62 MB (gz) |
| `cache/ko_full_opensubtitles.txt`| `https://raw.githubusercontent.com/hermitdave/FrequencyWords/master/content/2018/ko/ko_full.txt` | ~11 MB |
| `cache/ko-wikt-edu-1800.wikitext` | `https://ko.wiktionary.org/w/index.php?title=부록:한문_교육용_기초_한자_1800&action=raw` (percent-encoded in `build.py`) | ~110 KB |
| `cache/ko-wiki-edu-tier.wikitext` | `https://ko.wikipedia.org/w/index.php?title=대한민국_중고등학교_기초한자_목록&action=raw` (percent-encoded in `build.py`) | ~22 KB |
| `cache/babelstone-ids.txt`       | `https://www.babelstone.co.uk/CJK/IDS.TXT`                           | ~3 MB   |
| `cache/urimalsaem/*.xml.gz`      | `https://raw.githubusercontent.com/spellcheck-ko/korean-dict-nikl/master/opendict/<name>.xml` (25 chunks, listed via the GitHub contents API) | ~182 MB (gz) |

The Chinese extract is English Wiktionary's Chinese entries. Its only use is
the Mandarin compound bridge in `sino.py`: each word's Mandarin reading
(大學 dàxué) is split into per-character readings, and the Sino-Korean words
it attests vote on which Mandarin reading pairs with which Korean one, so a
character card shows 大 as dà rather than dài. Only lines naming a Pinyin
pronunciation are parsed, about ten seconds per build. The same dump gives
`sino.json`'s `words` table its Mandarin readings (大學 dàxué).

The Japanese word readings in that table come from JMdict, which marks the
common readings of each word and lists them in usage order: the everyday
reading leads (明日 あした) with the Sino one beside it (みょうにち) when the
two differ. English Wiktionary's Japanese entries fill in Sino readings for
words JMdict lacks or leaves unmarked. The rule is in SPEC.md, "Word-level
sibling readings".

The Translingual and Japanese extracts are used **only to establish variant
links**. Nothing from them is ever displayed: every gloss, reading and eumhun
the extension shows comes from the Korean hanja entry of the *canonical*
character, which the "canonical must exist in hanja.json" rule guarantees. The
Japanese file is read with `gzip` and never decompressed to disk.

### Provenance of the MOE tier table (`lvl` = `m` / `h`)

The 중학교용 / 고등학교용 split of the Ministry of Education's 1,800 기초한자 comes
from the Korean Wikipedia article 「대한민국 중고등학교 기초한자 목록」, fetched as
raw wikitext (`&action=raw`) and cached like any other source. It is **CC BY-SA
4.0** — the same licence the shipped data bundle is already under, so it adds no
new licence surface; attribution is in `extension/data/DATA-LICENSE.md`. The
underlying list is a 교육부 고시 annex, which 저작권법 제7조 excludes from copyright
altogether, so the wiki page is a convenience mirror rather than the rights
source.

The page is a single `wikitable`: one row per 음, two data columns
(중학교용 || 고등학교용), characters separated by the `{{·}}` template. Parsed to
900 + 900 = 1,800 tiers.

**Unihan stays authoritative for membership.** `kKoreanEducationHanja` decides
who is in the 1,800; the wiki table only decides middle vs high. A tier is kept
only for a character Unihan already lists, so the curriculum zones can never be
inflated by the wiki. The two sets disagree on exactly four glyphs — the wiki
table prints the pre-2007 forms 戱/晩/玆/產 where Unihan uses the forms fixed by
교육인적자원부 고시 제2007-79호 (자형 corrections only, no membership change):
戲/晚/茲/産. That four-entry map is hardcoded in `build.py`
(`EDU_TIER_GLYPH_FIX`); after it, the intersection is a clean 1,800 with 0
untiered. If the sources ever diverge, an in-membership character with no tier
is emitted as `a` and a verify anchor fails, so the divergence gets looked at
rather than silently absorbed.

Unlike the other sources, this one is a live wiki page that can be edited, so it
is fetched **without** `curl -C -` resume (a grown page would corrupt a resumed
download). A file already in the cache is never fetched again.

### Provenance of the external frequency list

`ko_full.txt` comes from **hermitdave/FrequencyWords**. Its README puts the code
under the MIT License and the content, which this is, under **CC BY-SA 4.0**.
The counts are of the **OPUS OpenSubtitles 2018** corpus (opensubtitles.org); OPUS
asks that the corpus be cited. The list holds words and counts, not subtitle text.

It feeds the 0 to 9 frequency buckets (`f`), one part of the `rare` flag, and the
common-word test that keeps everyday words out of the place-name lane. Logarithms
of its counts ship in `extension/weights.js`, which `pipeline/weigh.mjs` writes.
`extension/data/DATA-LICENSE.md` credits it.

Rejected alternatives: the Leipzig Corpora Collection Korean news set covers the
formal register better (it is the one corpus that would attest 익월) but ships
as a 255 MB archive under a non-commercial licence, which fails the
open/redistributable bar; `wordfreq`'s Korean data is msgpack inside a pip
package rather than a fetchable file; the NIKL (국립국어원) list needs
registration.

`cache/` is scratch — safe to delete, it just costs a re-download. Downloads use
`curl -C -` so an interrupted fetch resumes instead of starting over, and a file
whose size already matches the remote `Content-Length` is skipped entirely. The
190 MB JSONL is **streamed line by line** and never loaded into memory whole.
The Unihan zip is read in-place; nothing is extracted to disk.

## What it extracts

**Characters** — `lang_code: "ko"`, `pos: "character"`.

* *eumhun* from forms tagged `eumhun` (`"나라 국"` → hun `나라`, eum `국`) and from
  `ko-hanja` head templates (`{1: hun, 2: eum}`, or `{1: dict-form, 2: hun,
  3: eum}` as on 小, or `{1: eum}` alone on reading-only pages).
  **Normalized then deduped** per the SPEC addendum: wiktextract passes
  template markers through verbatim, so 韓 arrives as both `한국(韓國) 한` and
  `^한국(韓國) 한` — `^` is a capitalization flag, not content. `strip_markers`
  removes a leading `^`, `-` or `*` from hun and eum before the pair is keyed,
  so the duplicate collapses and 韓 comes out as exactly
  `[한국(韓國) 한, 나라 이름 한]`. Only 韓 and 漢 carry `^` today; the build asserts
  no marker survives anywhere.
* *readings* from forms tagged `hangeul`, `ko-hanja/old` `hangeul=` args, and the
  `sounds[].hangeul` pronunciation block. A single arg can pack several values
  and is split on `, 、 ; > /`: `설, 세, 열` is three readings, `벼슬 위; 다리미 울`
  is two full hun+eum pairs, and `륜>윤` is an initial-sound alternation where
  **both** are valid readings (580 args use `>`; before this split their
  readings were being dropped on the floor).
* *glosses* from `senses[].form_of[].extra` / `senses[].alt_of[].extra`
  (`"hanja form of 국 (“country; state; nation”)"` → `country; state; nation`),
  falling back to Unihan `kDefinition` for the ~5,300 reading-only pages that
  Wiktionary leaves undefined.

**Words** — three separate shapes, all of which matter:

1. hangul headword with a form tagged `hanja` (국민 → `國民`); a single form may
   carry several spellings (`美國/米國`).
2. **hanja headword** with the hangul in a form tagged `hangeul` (安全 → 안전).
   This is ~12,000 entries and is easy to miss entirely.
3. (hangul, hanja) pairs asserted in any entry's `derived` / `related` /
   `synonyms` list (`{word: "국민", alt: "國民"}`), for words with no page of
   their own.

**Variants**, merged from seven sources.

*Korean Wiktionary*: "alternative form of" senses, and forms tagged
`alternative` on the canonical page (inverted).

*Unihan*: `kTraditionalVariant` (source → traditional), `kSimplifiedVariant`
*inverted* (value → source), `kZVariant`, `kSemanticVariant`.

*Translingual* (kaikki `mul` extract): Japanese shinjitai are **not** in Unihan
— it records PRC simplifications, not Japanese ones — and have no Korean
Wiktionary page, so 気/実/戦/続/楽 were unmappable without this source. English
Wiktionary does state the relationship, but on the Translingual section, which
the Korean-only extract cannot see. Two shapes carry it:

* `etymology_templates` `{"name": "Han simp", "args": {"1": "戰"}}` on the
  simplified page → 戦 → 戰.
* `related[]`, either tagged (實 → `{tags:[Japanese,shinjitai], word:実}`, so 実
  is the variant) or labelled (気 → `{alt:"Kyūjitai form of 気", word:氣}`, so 氣
  is the canonical). Ambiguous labels like "Variant form" are skipped rather
  than guessed at.

*Japanese* (ja.wiktionary `ja-extract.jsonl.gz`): the last source, needed for
characters Wiktionary classes as "simplified differently in Japan and China" —
図 among them — where no English-Wiktionary section states the link. ja
.wiktionary's 漢字 sections state it as prose in `etymology_texts`:
`図 → 「圖」の略体` ("abbreviated form of 圖"). Two shapes are read, `略体/略字/
新字体/俗字/変形` and the lower-confidence `異体字`. The match is **anchored to
the start of a sentence** and may not step over another bracketed character:
relation phrases also occur mid-sentence about *other* characters — 親's
etymology contains `（「新」の略字）`, which an unanchored regex would turn into
親 → 新. It contributes 95 winning mappings, 64 of which no other source
provides (亜→亞, 剣→劍, 単→單, 図→圖, 売→賣, 徳→德, 桜→櫻, 薬→藥, 覚→覺 …).

*Jōyō table and Japanese kyūjitai forms* (2026-11-03, SPEC "Jōyō and kyūjitai
variant links"): 払 → 拂 was stated by none of the above. Unihan has no variant
field for 払, its Translingual entry has no related form, and ja.wiktionary has
no entry. (The "See also" line at the top of an English Wiktionary page is a
page-wide note that also links look-alikes, so it is not read.) Two cached
files do state it: the English Wikipedia jōyō table (`sino.parse_joyo`, new
form → its kyūjitai, skipped when a new form has two old forms) and English
Wiktionary's Japanese character entries, whose forms carry the old form
tagged `kyūjitai` (`parse_japanese_kyujitai`, from `kaikki-Japanese.jsonl`).
The jōyō table filled 15 gaps (仏 恵 焼 駅 …); the kyūjitai forms, ranked last,
filled 125 more (壷 篭 蝋 鴎 …) and lose every conflict (开 stays 開).

**Characters filed as words.** A Korean section can file a character under
another part of speech: 腦 is a noun ("hanja form of 뇌", eumhun 머릿골 뇌).
Such an entry, when it carries an eumhun form and the dump has no entry filed
as a character for it, goes to the character handler after the dump is read.
Three do: 腦, 謂, 圕. Before 2026-11-03 腦 had no entry, Unihan's semantic link
sent it to 匘, and every brain word was keyed with 匘.

**Characters with no Korean section.** English Wiktionary gives no Korean
section at all to some characters Korea uses (Unihan's `kUnihanCore2020` with
a `K` source). After the variant map is built, one of them that nothing maps
elsewhere is built from Unihan alone when it has both a `kHangul` reading and
a `kDefinition`: 㥠 䨒 垣 羔 羲. Those without a definition stay out, since a
card with no meaning helps nobody.

**School list glyphs.** Unihan's `kKoreanEducationHanja` list and the Korean
Wikipedia tier table record 衰 as U+2E569 𮕩, a code point no page uses. A
listed character with no entry passes its membership and tier to the one
character the Korean Wiktionary appendix lists in its place: outside Unihan's
list, with an entry, sharing its reading. Only 𮕩 → 衰 qualifies.

**Invariants** (all asserted every run). A mapping is kept only when the
canonical exists in `hanja.json`, the variant does **not** have its own
`hanja.json` entry, and the two differ. The never-shadow rule is deliberate and
load-bearing: 医 has a real Korean entry (동개 예, "quiver") that has nothing to
do with 醫, and 缶 likewise, so those stay unmapped even though a
shinjitai link exists. The output is also chain-free — no canonical is itself a
variant key — so the service worker's single-pass mapping is sufficient.

**Glyph aliases** (SPEC "Glyph aliases" addendum) are the one exception to
never-shadow. Wiktionary also gives Korean entries to Japanese new-form twins of
Korean-standard characters, so 黄 used to get an empty card beside 黃. When the
jōyō old/new column or a Unihan `kZVariant` link joins two characters that both
have entries, their eum sets are identical, one appears in at least 5 `words`
keys and the other in at most 2, and the minor one is neither a financial
numeral nor a middle/high curriculum character, the minor one (B) is folded
into the other (A): B leaves `hanja.json`, `variants.json` maps B → A, and the
`words` keys spelled with B canonicalize to A before anything downstream runs.
The pair is tried in both directions and the vocabulary count picks A; for 勅
and 衛 that is the jōyō new form. The build prints the list (54 pairs; 余 is
excluded by the curriculum rule and keeps its card beside 餘) and `verify()`
checks it against the SPEC's list, so a data refresh that changes the set is
caught rather than shipped.

**Conflict resolution.** Sources are ranked (see `PRIO_*` in `build.py`):
Korean Wiktionary → Translingual `Han simp` → Unihan `kTraditionalVariant` →
ja `略体` → Translingual `related[]` → ja `異体字` → the jōyō table → the
remaining Unihan fields → the Japanese kyūjitai forms. This order was tuned against the characters where two sources both name
a viable canonical. Within one source, ties are broken by how many sino-Korean
words in `words.json` actually contain the candidate — Unihan fields are
multi-valued (药 `kTraditionalVariant` = 葯 藥) and the first token is often not
the form Korean uses. When a form belongs to two characters that are equally
close, the one that more 우리말샘 headwords use wins (饥 is 飢).

Every build prints the cases where the Japanese extract disagreed with the
winning source rather than letting them pass silently. No hand-curated mapping
table is used anywhere in this pipeline.

## Glosses are never truncated

Per the SPEC "No truncation" addendum, every gloss — char, compound and word —
is emitted in full. The build produces **no truncation marker at all**; visual
compactness is the UI's job (clamp + expander). An overlong sense is dropped
whole rather than cut.

Two filters sit in `clean_gloss`:

* **`GLOSS_MAX_CHARS = 600`** — a safety valve, not a style rule. The SPEC
  suggests ~400, but 400 silently dropped genuine definitions for 世襲巫 (407),
  降神巫 (418) and `-더-` (547), which is exactly the loss the addendum exists to
  prevent. 600 keeps every real definition; the longest surviving gloss in the
  shipped data is 418 chars.
* **`RE_GLOSS_ARTIFACT`** — 4,819 "senses" are really wiktextract dumping a
  reading table into the gloss field (`More information(eumhun reading: 하나 일
  (hana il)) (MC reading: …`, 728+ chars). These are matched by shape, not
  length, so the cap never has to do that job. Before this change they were
  being cut to 74 chars and shipped as junk.

A few glosses legitimately contain `…` from the source (Wiktionary's `[…]`
elision, and 點點點 which literally means "dot dot dot"), and four end in a
source `...` (一色, "all, totally, nothing but..."). The verify check therefore
tests for a **trailing U+2026**, the only marker this build ever emitted, and
reports the source ellipses separately instead of failing on them.

## Repeated meanings

A hanja word's lines come from its Korean entry, its hanja page and other
spellings of it, so they often say the same thing twice. `drop_repeats` removes
a line only when every part of it is in a line that stays, and
`word_glosses` gives the freed place to the next meaning the source has. The
build stops if a word lost any part of what it said. The rule is in SPEC
"Repeated meanings".

## Which word leads, and the flags

`homographs.json` has the order of every hangul that several words share
("leads", 3,419 hangul), because every frequency list counts the hangul and not
the word. A native word in a row is written in hangul. "last" has the words with
a sexual or violent meaning, which come after the others. A new hangul with two
words takes a computed order until it is read.

`rare` and `lessCommon` on a sense-set say that another word of the same hangul
is the likelier one (사랑 is "love" before 舍廊). A word without a rival has
neither, and none has both. `rare` is for a spelling that fewer than two other
우리말샘 headwords contain (`RARE_INBOUND_K`), and for a word whose hangul is
first of all a verb form or a word with its particle (입고). The popup looks for
that form before it shows a rare word. `byHangul` lists the words without a flag
first, then `lessCommon`, then `rare`.

## Words whose hanja is another word's

`pairs.json` has the Wiktionary pairs whose hangul is not a reading of the hanja.
"correct" gives the right pair, "drop" leaves the word out, "keep" lists altered
sounds that are right (滋味 재미). A new odd pair stops the build.

Titles of several words (국제 통화 기금) are kept without the spaces when their
hanja fills all the syllables.

## Words only 우리말샘 has

`corpus_words.py` chooses hanja words that Wiktionary lacks (SPEC "Words only the
Korean dictionaries have"). It reads the intermediate, the subtitle list, JMdict,
the Chinese extract and Korean Wiktionary. The words join `words.json` without a
`glosses` key, which tells the popup that there is no English and that the word is
not a part of longer words. Their definitions go to `ko-words.json`.

The words that were read are in `homographs.json`, "added":

    lead   "증시": "證市"      comes first, also before a word Wiktionary has
    after  "입고": "入庫"      comes after the verb form or the native word, flagged
                              `rare` or `lessCommon`
    out    "이건 보성 ..."     hangul that no added word opens

A word in lead or after joins whatever its score. Four kinds stay out by rule, and
join only when lead or after names them: a form the build knows, a word with 인, a
word in 한, 할 or 해 after a noun that takes 하다, and a hangul that is also a native or
borrowed headword in 우리말샘. "tail" is another table: the word a hangul is at the end
of a longer one (주의 is 主義 there). An entry that changes
nothing stops the build. `MIN_SCORE` is the bar. After changing it or the count in
`inside()`, list the added words that lead, by use, and read the most used ones
beside the other 우리말샘 words of the same hangul.

`do: 1` on a row says that 우리말샘 has the hangul with 하다, 되다 or 시키다 and this
hanja. It is written only where another word of the hangul has no such verb. The
lookup puts the marked words first before those endings (인상했다 is 引上).

## The `f` frequency bucket

Romanized search generates its candidates at runtime (`extension/deromanize.js`),
so no romanization index is emitted. `pipeline/rr.py` stays as the reference the
node tests check `extension/rr.js` against, form by form.

`f` on a words.json sense-set is a 0-9 frequency bucket, 0 = most frequent,
absent when the hangul is unranked. It is `floor(log4(rank))` clamped to 9,
over the hermitdave stem ranks the build already loads; the romanized-search
merge uses it to order two competing interpretations of a latin query.

## The character level taxonomy (`lvl`)

Every `hanja.json` entry carries exactly one of four levels. There is no
"unflagged" state — the field is universal, which is what lets the UI render
one chip per character instead of a badge that is sometimes absent.

| `lvl` | zone | source |
| --- | --- | --- |
| `m` | MOE curriculum, middle school (중학교용) | Unihan membership ∩ wiki tier table |
| `h` | MOE curriculum, high school (고등학교용) | same |
| `a` | Advanced — outside the curriculum, genuinely in use | calibrated predicate |
| `r` | Rare — the archaic / specialist / reading-only tail | calibrated predicate |

Current distribution: **m 899, h 898, a 1,834, r 5,792** of 9,423 characters.
(The curriculum zones are 899/895 rather than 900/900 because six of the 1,800
have no Wiktionary or Unihan entry at all and so never enter the corpus.)

### The a/r predicate, and why it is shaped this way

`classify_level()` in `build.py` is the whole boundary; its two thresholds sit
directly above it for recalibration. School membership wins first and is never
overridden by usage. For everything else:

1. **Attested in a real word** — the character occurs in at least one
   `words.json` spelling that is not flagged `rare`. → `a`
2. **Own Wiktionary entry plus real compounds** — its glosses did *not* come
   from the Unihan `kDefinition` gap-fill, it has a native hun, and it appears
   in ≥ 2 words. → `a`
3. Otherwise → `r`

Rule 1 does the work (1,837 of the 1,840); rule 2 rescues exactly three
characters the corpus cannot vouch for but Wiktionary plainly can — 丕, 彬, 耀,
all common in personal names.

The reasoning behind rule 1 is that a character's own entry says very little
about whether the language *uses* it. The obvious predicates — "has a native
hun", "has ≥ 2 compounds" — promote dead CJK-Ext-A characters such as 㔏 ("to
divide; cut into pieces", zero words, zero corpus evidence) straight into `a`,
which is precisely what `a` must not contain. Usage is the discriminator, and
the pipeline already has a calibrated usage judgement: the `rare` flag on
words.json sense-sets. So the taxonomy reuses that decision wholesale rather
than inventing a second, unvalidated scale — which is also why the rare pass
now runs *before* `hanja.json` is built.

**Gloss provenance is tracked, never emitted.** The Unihan gap-fill records
which characters had to borrow their English gloss from `kDefinition`
(`unihan_only_gloss`); having no Korean Wiktionary entry of one's own is the
strongest single tail signal available, and it is what keeps rule 2 narrow.
The set stays internal to the build.

Anchors checked every run: 學/國/民 are `m`; 雰 (분위기), 祠 (사당), 娑 (娑婆),
膵, 腺, 癌, 鰐, 醬 are `a`; 㔏, 朞, 柶, 刋, 俴 are `r`. The build also prints a
fixed-seed 10 + 10 sample of the `a` and `r` zones on every run, so a
recalibration can be eyeballed without extra tooling.

## Character decomposition (`decomp.json`)

`pipeline/decomp.py` turns the BabelStone IDS file into the part list a
character card shows (依 = 亻 + 衣). One level deep: the parts are the
characters the picked IDS names, with the layout removed, because the card's
own glyph already shows the arrangement.

Per character the build picks the K (ROKorea) sequence where there is one,
else a G or untagged one, else the first; substitutes the `{n}` unencoded
components from the table in the file's own header; and drops the
decomposition on a mirror, rotation or subtraction operator, or on a `？` left
behind by an unrepresentable placeholder. A part above the BMP cannot be
trusted to render, so it is replaced by its own decomposition (乾 = 𠦝 + 乞
becomes 十 + 早 + 乞), depth-capped at 6, dropping the character if it will
not reduce. A part written as a glyph-alias twin (the IDS says 衞 or 並) keeps
its display glyph and opens the Korean-standard card, like 亻 → 人: 讏 shows
衞 → 衛 and 普 shows 並 → 竝.

Radical display forms alias to the character they stand for: NFKD covers the
two radical blocks (⺊ → 卜), a pinned table covers the forms encoded as
ordinary ideographs (亻 → 人). The alias decides what the row opens, not what
it shows — the card renders 亻, not 人 — except for an aliased part above the
BMP, where the target has to supply the display glyph as well (𥫗 → 竹).

A decomposition is emitted only if it has at least 2 parts and at least one
part the dictionary can open. That suppresses stroke soup (匕 = 乚 + ㇒) and
fully opaque splits; those cards simply have no Made of row. Parts with no
dictionary target carry a short name from Unihan `kDefinition` when there is
one, and are inert in the UI. Of 9,423 characters, 9,137 get an entry; the
build log says why each of the rest has none.

## Korean definitions (`ko.json`)

The output is four files: `ko.json` (the words and chars tables),
`ko-natives.json` (the natives table), `ko-words.json` (the words without
English) and `ko-people.json` (the people). The English interface reads the last two only. In one file they would be over
the 5 MB limit Mozilla's store linter puts on any text file. Under 한국어 the worker
fetches all four and merges them, so nothing downstream sees the split. A verify check
keeps every emitted JSON file under 5 MB.

`pipeline/urimalsaem.py` supplies the Korean definitions for the 한국어
language setting from 우리말샘 (NIKL's open dictionary, CC BY-SA 2.0 KR),
fetched from the spellcheck-ko/korean-dict-nikl mirror. The corpus is 25 XML
chunks, 1.73 GiB, one `<item>` per sense. It runs in three steps:

* **fetch** (`python pipeline/urimalsaem.py fetch`): reads the chunk list from
  the GitHub contents API, downloads each chunk with curl and stores it
  gzipped as `cache/urimalsaem/<name>.xml.gz` (~7.5 MB each, 182 MB total).
  Chunks already present are skipped, a partial download resumes, and an
  uncompressed chunk left in the directory is size-checked and gzipped in
  place. `--force` re-fetches everything; `build.py --force-download` does
  not touch this corpus.
* **preprocess** (`python pipeline/urimalsaem.py preprocess`, about 35 s):
  iterparses every chunk from gzip, never reads the `example_info` and
  `multimedia_info` subtrees (outside the license grant), applies the SPEC's
  sense selection (type 일반어 only; cross-reference stubs, the proper-noun
  categories 인명, 책명, 매체 and 고유명 일반, and the work or slang
  patterns "이 지은", "작사", "은어로" and the rest of the pinned list
  dropped; inline tags and the ⇒규범 표기 trailer removed) and keeps the
  first two survivors per headword and origin. One class survives: a 지명
  (place name) sense is dropped only when the same key has an ordinary
  sense, and a key with nothing else keeps it, which is how 中國 and 美國
  get their definitions while 生日 loses its village. That rule never
  applies to single characters, whose cards fall back to the hun.
  Two more orderings: a surname sense ("우리나라 성(姓)의 하나", about
  520 senses corpus-wide) is kept but sorts after every other sense on
  its key, so 玉 leads with the stone and 姜 still shows the surname, and
  an abbreviation sense ("‘X’를 줄여 이르는 말", 줄임말, 줄인 말, 의 약칭,
  and a definition that is just "‘금요일’을 이르는 말."; about 1,500
  senses) sorts last the same way, so 金 leads with the
  metal (the pointer form "‘X’의 준말." stays a dropped stub);
  and a root stub ("‘긴밀하다’의 어근.", the corpus files the meaning on
  the -하다 headword) is replaced in place by the first surviving sense
  of that headword with its sense code, so 緊密 reads 긴밀하다's
  definition and links its entry (about 7,500 stubs resolve, 120 with
  no target sense drop). The
  result is one file, `cache/urimalsaem/intermediate.json.gz` (~39 MB),
  with three lanes: hanja-origin senses keyed by the NFC hanja string,
  senses of every word that is not a pure hanja-origin word (word types
  고유어, 외래어, 혼종어) keyed by `hangul|pos` in Urimalsaem's own POS
  terms (a 명사 sense with cat 지명 also lands on `hangul|지명`; each
  key keeps every 우리말샘 headword behind it, word_type and origin
  segments, and each sense names its headword, so the build can pick
  one headword per key; the per-headword cap of two senses counts per
  homograph), and single-character senses keyed by the character. It also
  collects the definitions named by `KO_OVERRIDES` and `sense_order.json`.
  Rerun it only when the mirror updates or either list changes.
* **build** (inside `build.py`): reads only the intermediate. On a cold cache
  it runs fetch and preprocess itself. Hanja senses match `words.json` keys
  directly, else through `variants.json` (絕對 reaches 絶對), else through a
  glyph-form equivalence built from Unihan's kZVariant, kSemanticVariant,
  kSpecializedSemanticVariant and kTraditionalVariant fields, minus the
  financial numerals 壹貳參肆伍陸柒捌玖拾 and every simplification pair
  that is not one-to-one (谷 stands for 穀 and for itself, so 穀/谷 is
  out; 状 stands for 狀 alone, so 狀/状 stays), substituting one
  character per position. A direct match always wins and a variant match
  never touches a directly decorated key; the reverse also runs: a
  directly decorated key fans out to every glyph-twin key that has no
  direct decoration (映畫 decorates 映畵, 狀態 decorates 状態, 祕密
  decorates 秘密), and a twin claimed by two different direct keys stays
  undecorated. The `hangul|pos` lane matches
  `native.json` rows through the pinned POS table (명사 and 의존 명사 to
  `noun`, 동사 and 보조 동사 to `verb`, and so on; any other POS never
  matches); single characters match `hanja.json` characters through
  `variants.json`. `KO_OVERRIDES` in `urimalsaem.py` then replaces the
  computed definitions of a key with the listed Urimalsaem sense codes, in
  order (seeded with 韓國, whose 대한민국 sense the corpus files under 지명
  behind the 대한 제국 abbreviation); an override whose code is missing or
  that changes nothing aborts the build, the same discipline as
  `homographs.json`. Every emitted key must exist in the file it
  decorates or the build aborts. The verify step anchors 學生, 學校, 家族,
  生日, 學, 江, 우리, 契丹, 中國 and the other place names, 韓國, 麥, 히어로
  and the ko-less 生覺, and prints the coverage report with the glyph-form
  rescues and the ten most frequent keys still lacking a Korean definition.

**Characters** are defined by their hun (`ko_huns.py`, SPEC "Characters defined by
their hun"): 民 shows the definition of 백성, not of the one-syllable word 민. The
module turns each hun into the words it can stand for, collects their Urimalsaem
senses (cached in `cache/urimalsaem/huns.json.gz`, about 6 s when the huns or the
corrected codes change) and picks one. The pick is wrong about one time in six
where a hun has several meanings, so all of those were read by hand and corrected in
`ko_hun_senses.json`:

    "約 맺을": 148173      the sense this hun has on this character
    "介 낄": null          no sense fits; use the next source
    "大 +": null           leave out the affix sense (‘대학교’)
    "電 +": 21762          the everyday sense, shown second (전기)
    "雉": 526853           a character without a usable hun; [code, code] for two

An entry whose code is missing from the corpus, or that changes nothing, aborts the
build. After a data update that adds characters or changes huns, read the new picks:
compare `ko.json` with the committed one.

These files were written by reading, beside `homographs.json` and `pairs.json`:

    people.json        "노무현": [...]   people 우리말샘 leaves out, and the order of
                       names and other readings; read by people.py
    names.json         "主": ["주인 주", "임금 주"]     every name the card shows
    sense_order.json   ko_words: "經濟": [4447, 63795]  the senses shown, by code
                       en_words, en_chars: "生": "of life; to be born"  goes first
                       ko_natives: "날씨|noun": [code]  the sense of a native or
                       loan word whose hangul has several headwords; [] shows none
    char_glosses.json  "革": [...]    the meanings of a character whose source has
                       none that Korean words use
    by_reading.json    the definition of a character under one reading (樂 악)
    run_leads.json     "배우는": "배우다"   the word that leads a run of hangul, where
                       the counts cannot tell; read by weigh.mjs
    native_rows.json   hanja: "수교하다|verb": "修交"      the hanja of a row
                       senses: "임하다|verb": {"任": [...]}  the meanings of each word
                       order: "구하다|verb": "求 救"      the everyday word first
                       words: "입안": a native or mixed word Wiktionary lacks, with our English
                       first: "가하다": "verb"      the part of speech that leads

After changing `ko_words` or `ko_natives`, rerun `python pipeline/urimalsaem.py preprocess` (about a
minute). A changed name can leave notes in `ko_hun_senses.json` without effect; the
build lists them so they can be removed.

Two more sources follow, for characters whose hun gives nothing. `parse_kowiktionary`
reads the cached kaikki dump of Korean Wiktionary
(`cache/kowiktionary-raw-wiktextract-data.jsonl.gz`, ~25 MB, fetched only when
missing or with `--force-download`, since kaikki regenerates it continuously) and
keeps each character's glosses in entry order, without pointers (`…의 약자`, `속자`,
`본자`, a bare `→`), formation notes and sounds of old languages. Such an entry has
no `s`, and the card keeps its Wiktionary link. Last comes the character's own
one-syllable entry in Urimalsaem. The build log reports how many came from each.

## Native words (`native.json`): the place lane and origin markers

`native.json` holds the hangul words with no hanja spelling (SPEC "Native
Korean words"), one row per (headword, POS) with English glosses. Two
additions from the SPEC "Place names and origin markers" addendum:

**Place lane.** Rows with pos `name` are place names written in hangul.
The candidates are the Korean Wiktionary extract's `name` entries with no
hanja form, hangul only, 2 to 8 syllables, whose categories place them: a
category counts when the head of its name, before " in " or " of ",
carries one of the words in `PLACE_CAT_WORDS` (countries, cities, towns,
villages, capitals, provinces, states, regions, districts, counties,
municipalities, prefectures, subdivisions, rivers, mountains, islands,
seas, lakes, oceans, deserts, continents, planets), so "Cities in
England", "Countries in Asia", "National capitals" and "States of the
United States" qualify and surnames, given names, dynasties and works do
not. A candidate is admitted when a 우리말샘 명사 sense attests it (the
`hangul|지명` or `hangul|명사` key of the intermediate's natives lane) or
its subtitle count is at least 20. It is excluded when the hangul is a
`words.json` reading (미국: the hanja word is the name), an existing
`native.json` headword (나라 keeps its one card; 파리 the city is the
accepted loss), a Wiktionary inflected form of a non-name (지난, 기니), a
common word by subtitle count above 1,000 (가자), or listed in
`NOT_PLACE_OVERRIDES`, which follows the discipline of `homographs.json`: an entry the rules would not have
admitted anyway aborts the build. The build prints every two-syllable
admit for review. Glosses are the entry's first two, cleaned the same way
as the other native rows. Measured 2026-09-05: 608 places of 903
candidates (584 attested by 우리말샘, 24 by subtitles alone).

**Mixed-form admission.** The candidate gate reads a Wiktionary lemma's
`hanja` form tags (and the head template's `hanja` argument). A form
that is all han characters means Sino-Korean and keeps the lemma out of
`native.json` (국민 with 國民). A form that mixes han characters and
hangul (工夫하다, 全혀, 別로, 先生님, 虎狼이, 그女) means a hybrid (SPEC
"MIXED-FORM ADMISSION"): the lemma is admitted under the usual sense
filters, marked `hybrid`, and the form is kept for its parts. A lemma
with both kinds of form stays out. Measured 2026-09-05: 550 rows (528
headwords; 245 nouns, 162 verbs, 105 adjectives, 35 adverbs, 2
interjections, 1 pronoun) enter this way; by subtitle frequency the top
ten are 정말, 그녀, 선생님, 세상에, 전혀, 별로, 충분히, 특히, 사실은 and
절대로.

**Names and short forms.** Two more kinds of row (SPEC "Other spellings,
short forms and names"). `add_names` admits the extract's `name` entries
that are no place, given name or surname, with pos `proper` (크리스마스).
`add_alternatives` admits its "alternative form of" entries for hangul with
no row of its own; the row copies the full word's glosses and names it in
`alt` (갖다: 가지다). `NOT_NAME_OVERRIDES` and `NOT_ALTERNATIVES` hold the
reviewed exclusions. The preprocess keeps 우리말샘's proper-noun senses under
"<word>|고유명", read by `proper` rows only, and `KO_OVERRIDES` points fifteen
of them at the right sense. Measured 2026-12-29: 371 of 497 names and 382
of 627 short forms admitted.

**Dominant homograph.** A natives-lane key can carry several 우리말샘
headwords (연습하다: 練習하다 and 沿襲하다). `pick_dominant`, run by the
build once `words.json` has its frequency buckets, chooses one per key:
the headword whose hanja stem (its 한자 segments joined, NFC) is a
`words.json` key with the lowest `f` bucket, else the headword with the
most kept senses, else the first in corpus order (SPEC "DOMINANT
HOMOGRAPH"). That headword supplies the origin, the parts and the
ko.json definition, so the mixed-script spelling and the definition
agree. Measured 2026-09-05: 7,204 keys with several headwords, 1,537
re-pointed away from the first (1,873 keys decided by the f bucket,
1,424 by sense count, 3,907 kept the first). A loanword takes the headword
whose foreign word its English meaning names, and `ko_natives` settles the rest. A Wiktionary lemma with
several mixed forms (始作하다 and 詩作하다) takes them in the same order.

**Origin.** Every row may carry `origin`: `native` (고유어), `loan`
(외래어) or `hybrid` (혼종어); absent when no source says. The first
source is the 우리말샘 word_type of the dominant headword behind the
matched natives-lane key. The second is a mixed form on the Wiktionary
lemma, which gives `hybrid`. The third is the extract's etymology
templates: a borrowing template (`bor`, `bor+`, `lbor`, `slbor`, `ubor`,
`borrowed`, `transliteration`) gives `loan`; `inh` or `der` from Middle
or Old Korean (`okm`, `oko`) or Wiktionary's own `ko-etym-native` box
gives `native`; a compound or affix template (`com`, `compound`, `af`,
`affix`, `suffix`, `prefix`) whose parts mix a hanja-marked part and a
hangul-only part (가공(加工) + -되다) gives `hybrid`. A borrowing wins
over an inheritance, which wins over a compound. Measured 2026-09-05
over 16,915 rows: native 7,023, loan 3,762, hybrid 3,847, unmarked
2,283 (13,115 from 우리말샘, 71 from a mixed form, 1,446 from the
etymology templates).

When 우리말샘 calls a word native and one of its Wiktionary entries is written
with hanja, that entry gets a row of its own (심심하다: bored; 甚深하다: sincere).
So does each entry with other hanja (支援하다, 志願하다). SPEC "A row for each word".

**Parts.** A hybrid row may carry `parts`, the segments of its headword in
order: a 한자 segment as `{"hanja": "加工", "hangul": "가공"}`, a 고유어 or
외래어 segment as `{"hangul": "되다"}`. The build walks the 우리말샘
origin segments of the dominant headword (the first alternative of a
병기 origin) against the headword: a 한자 segment consumes one syllable
per character, a hangul segment must match the headword literally at
that position, and the walk must consume the headword exactly. When
that gives nothing and the Wiktionary lemma carries a mixed form, the
form is walked the same way, its han runs as 한자 segments and its
hangul runs as literal text (affix hyphens dropped; a form with any
other character does not walk). Any other outcome leaves the row
without parts, and so does a hybrid marked only by the etymology
templates. A loan segment carries its source spelling ("guard" typed
영어), never hangul, so a hybrid with a loan part has no parts. Parts
never appear on a non-hybrid. Measured 2026-09-05: 3,117 of 3,847
hybrid rows carry parts, 98 of them walked from a mixed form (27 where
우리말샘 supplied the origin but no usable segments); the 730 without
are 381 marked by the etymology templates only, 209 with an English
segment, 111 with a segment of undeclared language (안 밝힘), 15 with
non-hanja text inside a 한자 segment, 13 with a segment in another
language, and 1 whose hangul segment does not match the headword.

**Inflected stubs.** Wiktionary carries some conjugated and josa-marked
forms as their own untagged entries whose only gloss points at the lemma
(있어 "해체 present tense form of 있다", 해요, 대한 "formal non-polite form
of 대하다", 사는 and 나는 "topic-marked form of 사 / 나"). As headwords
they would block deconjugation and show a stub instead of the lemma's
card, so `is_inflected_stub` drops a sense whose gloss says "form of"
(or "forms of") together with a grammatical term (topic-marked,
nominative, possessed, infinitive, conjunctive, conjugated, present,
past, imperative, hortative, determiner, declarative, exclamatory,
sequential, retrospective, polite, non-polite, informal, formal,
cause/reason, adverbial), both matched as whole words, before the other
sense filters; a row with no sense left is not emitted, and neither is
a headword with no row left. A stub entry's forms never reach the lemma
frequency pass. Regional forms (돟다 "Pyongan form of 좋다") name no term
and stay, as do "contraction of" (그러나) and "alternative form of"; 어떻게
loses "adverbial form of 어떻다" and keeps its other senses.

**Lemma frequency.** Every verb and adjective row may carry `f`, the
`words.json` bucket (min(9, floor(log4(rank)))) of the lemma's rank among
the verb and adjective lemmas in the file, ranked by the summed subtitle
count of its Wiktionary conjugation forms (the hangul-only strings in
the extract's `forms` array plus the lemma itself, each distinct form
counted once), ties broken by the lemma string (SPEC "Lemma frequency
(build)"). The dictionary form alone would mislead: 먹다 is rare in
subtitles while 먹어, 먹었어 and 먹는 are not. The runtime orders
deconjugation survivors by it, so 사는 shows 살다 before 사다. A lemma
whose forms are all uncounted, or that is absent from the extract, has no
`f`; no other POS ever carries one. Measured 2026-09-05, after the
inflected-stub rule: 3,649 lemmas ranked (3,735 rows), the top ten by
summed count 있다, 그렇다, 그러다, 하다, 알다, 없다, 좋다, 아니다, 않다 and
같다; 하다 is bucket 1, 있다 0, 살다 and 사다 both 2, 공부하다 4.

**ko.json.** The preprocess files a 명사 sense with cat 지명 under the
pseudo-POS 지명 as well as under 명사, and `POS_MAP` maps 지명 to `name`,
so a place row gets its Korean definition and 우리말샘 link
(`서울|name`). The survival rule is unchanged on the noun key. The
natives-lane definitions come from the dominant headword only. The
intermediate is version 10 and holds `joints`, the places where a headword
divides (협심-증). An older cache aborts with a rerun message.

The verify step anchors 서울 (native), 런던, 몽골 and 부탄 (loan) as place
rows, 미국, 나라, 지난 and 가자 as absent from the lane, 가드 loan, 하늘
native, 가공되다 hybrid, every `NOT_PLACE_OVERRIDES` entry absent, the
lane count band, the origin vocabulary, and `서울|name` in ko.json with a
sense code and a 수도 definition. For parts: 가공되다 is 加工/가공 + 되다,
이해하다 is 理解/이해 + 하다, 공부하다 is 工夫/공부 + 하다, 전혀 is 全/전 +
혀 and 선생님 is 先生/선생 + 님 (the last three admitted through the
mixed-form rule, each marked hybrid), 연습하다 is 練習/연습 + 하다 and
its ko.json definition is the practice sense, 상하다 is 傷/상 + 하다, no
non-hybrid carries parts, every parts list reassembles its headword
with one syllable per hanja character, and at least 1,000 hybrids carry
parts. For the lemma frequency: 하다 and 살다 carry `f` and 하늘 does not,
하다 is bucket 0 or 1, 살다's bucket is no higher than 사다's, no row of
another POS carries `f`, and every `f` is an integer 0 to 9.

## Canonical words keys, and how long a key can be

The service worker NFC-normalizes a selection and maps every character through
`variants.map` **before** it touches `words`, so a shipped key that is not
itself canonical is either unreachable or a silent redirect. Both happened: 131
keys resolved to nothing, and 130 more (一舉兩得 → 一擧兩得) answered from a
different record.

So the build canonicalizes every key at emission, which forces the pipeline
order **variants → words → hanja**: `variants.json` is built first, from the
character data alone (a canonical must have a hanja.json entry, and a variant
must not), and its map then re-keys the word buckets. Source spellings that
collapse onto one key merge with the same semantics used everywhere else:
glosses deduped through `push_gloss`, `hp` any-wins, score max, hangul senses
merged per hangul; `rare` needs no rule because it is derived after the merge.
`byHangul` values, `cw` indexes and compound rows all use the canonical keys.
Current effect: 27,759 source spellings → 27,627 keys (261 re-keyed, 132
absorbed into an existing record). The variant-map tie-break (`canon_rank`)
counts pre-canonical spellings, since it runs before the re-keying; it is a
heuristic between equal-priority sources, not a correctness input.

`words.json` also carries top-level **`maxWordLen`** and **`maxHangulLen`** —
the longest keys actually shipped (both 11: 朝鮮民主主義人民共和國 /
조선민주주의인민공화국). `lookup.js` segments up to those lengths; its `6`
constants are now only the fallback for a bundle without the fields. With the
old hardcoded 6, all 30 hanja keys and 31 byHangul keys longer than that came
back as fragments instead of whole words.

## Compound ranking

`compounds` per character is a reverse index over `words.json` capped at 8, one
row per hangul reading. Wiktionary carries no frequency data, so ranking uses a
composite proxy:

* **corpus frequency** — every hangul 2–4-gram in all ~9,800 Wiktionary example
  sentences is counted; a word scores on how often its hangul spelling occurs.
  This is the strongest available signal and dominates the ranking.
* **inbound references** — how many entries link to the word.
* **`alt_inbound`** — inbound references keyed by *hanja spelling* rather than
  hangul; this is what separates homographs (國家 vs 國歌, both 국가).
* **entry richness** — senses, examples, synonyms, derived terms, etymology.
* modest bonuses for being on the character's own Wiktionary "derived terms"
  list and for appearing on several such lists; a penalty per character beyond
  two.

## Verification

Every run ends with counts, output sizes, and spot-checks:

* 國 has eumhun 나라/국, a "country" gloss, and 국민/國民 among its compounds.
* 国→國, 学→學, and the shinjitai set 気→氣 実→實 図→圖 戦→戰 続→續 楽→樂 広→廣.
* `rare` anchors: 國民/學校/資本主義/感謝/士氣/史記/監査/修道/意中/正史/療養院
  and every override carry neither flag, 牛李/丁抹/生覺 rare, 舍廊/肝臟/假裝
  lessCommon, no sense-set carries both, `byHangul` ordering puts unflagged
  spellings first and rare last, and inline compound rows agree with the
  every-sense rule.
* No gloss anywhere ends in `…`, and 韓's eumhun is exactly
  `[한국(韓國) 한, 나라 이름 한]` with no marker left in any hun or eum.
* 医, 缶 keep their own Korean entries and stay **unmapped** (regression
  guard on the never-shadow invariant); the 54 glyph aliases match the SPEC
  list, with 黄 → 黃, 説 → 說, 県 → 縣 mapped and gone from `hanja.json`, while
  余, 晩, 秘 keep their own cards.
* 國民 → 국민 in `words`, and 國民 in `byHangul[국민]`.
* Every `words` key is variant-canonical (canonicalizing it is a no-op),
  `byHangul` points only at existing keys, `cw`/compound spellings are
  canonical too, and the re-keyed anchor survives: 一舉兩得 exists only as
  一擧兩得.
* `maxWordLen` / `maxHangulLen` match a recomputation over the shipped keys.
* Every character has exactly one valid `lvl` and no legacy `edu`/`eduT`
  field; the zone sizes sit in their expected bands; the a/r boundary anchors
  hold; 學/國/民 are middle school.
* 20 very common characters are present, including 文/金/小/中/時, which use an
  older template shape (`alt-of` senses pointing at a hangul reading) that a
  naive parser silently drops.

* `decomp.json` anchors: 依 = 亻(→人) + 衣, 或 = 戈 + 口 + 一, 克 = 十 + 兄
  (the K pick), 誨 = 訁(→言) + 每, 乾 = 十 + 早 + 乞 and 疑 = 匕 + 矢 + 龴 + 疋
  (skip-through), 飮 = 食 + 欠 and 學 = 臼 + 爻 + 冖 + 子 (above-BMP aliases);
  無, 乙 and 一 have no entry. Over the whole file: every part is in the BMP,
  no IDC, operator, placeholder or `？` survives, every entry has 2+ parts and
  a dictionary part, and every stated target exists in `hanja.json`.

A failed check exits non-zero.

## Store screenshots

```sh
python make_screenshots.py
```

Regenerates all nine shots twice from one scene list: the English UI in
`screenshots/` and the Korean UI (the 한국어 language setting, with Korean
definitions and 우리말샘 source links) in `screenshots/ko/`. The numbers are the
order on the store page, which takes the first five; the README uses some of the
rest. Both sets are committed. The two sets show different words and pages,
because the readers differ: `SHOTS` in the script has a list for each. Every
picture is the green frame of `shots-frame.html` with a caption (`caption`) and
the captures on it, 1280x800 24-bit RGB with no alpha, which is what the store
accepts. The captions are set in Noto Serif KR and the articles in Noto Serif KR
and JP, which must be installed. The promotional tiles have their own script, see
"Store tiles".

`--lang en|ko|both` picks the set (default both); the Korean run appends
`lang=ko` to every staging URL. `--only parts,character` limits the run to those
shots, `--out DIR` writes them somewhere else, and `--keep-temp` leaves the
working directory behind. Nothing is written until every shot has passed every
assertion, so a broken run leaves the committed sets alone.

### Why there are staging pages

Chrome 151 headless ignores `--load-extension`. There is no way to have the
real extension inject itself into a real page in a headless capture, and a
headful capture cannot be scripted to a stable pixel.

So `pipeline/screenshots/shots-page.html` and `shots-panel.html` stage the
scenes instead. They are not mockups. `stage.js` runs the shipped
`extension/background.js` in a Web Worker (`worker.js`), with a `chrome` object
that holds only file addresses, the message listener and a storage area in
memory. The page then loads the shipped `content.js` and sidebar scripts, which
send their messages to that worker through `__hanjaHoverTestRuntime`, the hook
those scripts already accept in place of `chrome.runtime`. So the settings are
the ones a new user has, plus whatever the scene turns on with `set=`, and every
answer is the worker's own over the shipped data. The panel page copies the
sidepanel markup verbatim, ids and all, and starts with a small list of saved
words. Selections are real DOM ranges handed to the content script's own
`handleSelection()`. A popup keeps its default size unless the scene gives a
width; then the product's own `resizePanel` sizes it, the code path a drag runs.

The script serves the repo root over http on a free port, because the staging
pages use ES modules and `fetch`, neither of which works from `file://`. It
drives one headless Chrome over CDP, one tab per shot, using the small
websocket client in `cdp.py`: stdlib plus PIL, no Node and no pip installs. The viewport is always set **before** navigation: `content.js` hides
the popup on resize, so a viewport that changes afterwards captures an empty
page.

The pages behind the popup are in `articles.js`: made-up newspaper pages with no
real names in them. `shots-page.html` moves the text sideways until the popup is
in the middle, and sets the lines so that none is cut by the popup's lower edge
or by the end of the picture.

### What is asserted

Per shot, before the pixels are kept:

* the scene signalled `data-shot-ready`, and its DOM checks pass: the popup is up
  and in the middle, no line of the article is cut, the card headline is the
  expected hanja, the variant note reads `学生 → 學生`, no Japanese or Chinese
  readings show where they are not the subject (they are off by default), and so
  on. The Korean shots also check for a Korean definition and the 우리말샘 link;
* the caption's font is installed and the caption fits on its line;
* the image is exactly 1280x800, mode RGB, with no transparency key.

### Adding a scene

1. Add the page to `articles.js`, with the word to highlight in `[[ ]]`, or a new
   query parameter to `shots-panel.html`.
2. Add an entry to the language's list in `SHOTS` in `make_screenshots.py`:
   `kind` is `page` for the popup on an article, `docked` for an article beside
   the sidebar, or `solo` for the sidebar alone, `zoom` is how much larger than in
   a browser it is drawn, `page` and `panel` are the staging query strings, and
   `checks` are JS expressions that must every one evaluate `true` before anything
   is captured.
3. Run `python make_screenshots.py --only <name>` and look at the result.

## Store tiles

```sh
python make_promo.py
```

Renders `screenshots/promo-440x280.png` and `screenshots/promo-1400x560.png`:
a hanja dictionary open at its title page, with 玉篇, 옥편 and Okpyeon on it.
Chrome shows the same two tiles for every language, and Firefox has none.

It takes about a minute with a graphics card and needs Blender 5.2, Chrome and
the variable font Noto Serif KR. `make_promo.py` says what each file in
`promo/` does. Size, camera, leaves and light are in `promo/shots.py`. `tile`
or `wide` makes only that one, and `--draft` makes a quick, grainy one in
`promo/build/` for trying a change.

The thumb tabs are numbered 一 to 五 because a 옥편 lists radicals by stroke
count. `lang="ko"` in `promo/page.html` gives 篇 its Korean form.

## Browser self-checks, headless

```sh
python pipeline/run_selfchecks.py            # both pages; --page index|embed, --port N, --keep
```

Runs `test-page/index.html` and `test-page/embed.html` in headless Chrome on the
shared CDP client in `cdp.py`, prints the check count per page and every
failing check by name, and exits non-zero on any failure. Header docstring has
the details.

Both pages load `test-page/fixture.js`: the fixture tables plus a fake service
worker that answers through the REAL `extension/lookup.js` and
`extension/background.js` (`answerLookup` and the compounds, used-in and
found-in builders), so the checks exercise the shipped lookup code. The fake
keeps only what a fake must: the counters, the failure switches, the table
swaps, and an in-memory saved-words store. ES modules need http, so the pages no
longer run from `file://`.
