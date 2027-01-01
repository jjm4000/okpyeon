# Dictionary data license and attribution

The JSON files in this directory (`hanja.json`, `words.json`, `variants.json`,
`decomp.json`, `native.json`, `sino.json`, `ko.json`, `ko-natives.json`,
`ko-words.json`, `ko-people.json`) are a derived database
compiled from the following sources by `pipeline/build.py`:

- **English Wiktionary** (https://en.wiktionary.org) and the
  **Japanese-language Wiktionary** (https://ja.wiktionary.org), via the
  machine-readable extracts published by **kaikki.org** (https://kaikki.org),
  themselves produced by the wiktextract project. Wiktionary text is
  dual-licensed under the **Creative Commons Attribution-ShareAlike License
  (CC BY-SA)** and the GNU Free Documentation License. English Wiktionary's
  Chinese entries (also via kaikki.org) decide the order and pairing of the
  Mandarin readings in `sino.json` and supply its word-level Mandarin
  readings; its Japanese entries supply word-level Japanese readings JMdict
  lacks, and their kyūjitai forms supply variant links in `variants.json`
  (払 to 拂). The Japanese extract
  supplies variant links plus the word-reading evidence that attests and
  aligns the Japanese readings in `sino.json`.
- **JMdict** (https://www.edrdg.org/wiki/index.php/JMdict-EDICT_Dictionary_Project),
  the property of the Electronic Dictionary Research and Development Group,
  used in conformance with the Group's licence
  (https://www.edrdg.org/edrdg/licence.html), Creative Commons
  Attribution-ShareAlike 4.0. It decides which Japanese reading of a word
  `sino.json` shows as the everyday one (明日: あした, with みょうにち as the
  Sino reading), and its frequency marks decide which of several hanja words
  leads for a hangul in `words.json`.
- **The Unicode Unihan Database** (https://www.unicode.org/charts/unihan.html),
  used under the Unicode License (https://www.unicode.org/license.txt) for
  variant mappings, supplementary definitions, and readings (including the
  Japanese and Mandarin readings behind `sino.json`).
- **Korean Wiktionary** (https://ko.wiktionary.org), appendix
  「부록:한문 교육용 기초 한자 1800」, under CC BY-SA: which 훈음 of a school
  character comes first, and the 훈음 of those English Wiktionary gives only a
  sound (互 서로 호).
- **Korean Wikipedia**, article 「대한민국 중고등학교 기초한자 목록」
  (https://ko.wikipedia.org/wiki/대한민국_중고등학교_기초한자_목록), used under
  the **Creative Commons Attribution-ShareAlike 4.0 International License**
  (https://creativecommons.org/licenses/by-sa/4.0/) for the middle-school /
  high-school tier (`eduT`) of the Ministry of Education basic-education hanja
  list. (The underlying 교육부 고시 list is itself excluded from copyright by
  저작권법 제7조.)
- **English Wikipedia**, article "List of jōyō kanji"
  (https://en.wikipedia.org/wiki/List_of_jōyō_kanji), used under
  the **Creative Commons Attribution-ShareAlike 4.0 International License**
  for the jōyō on'yomi sets and kyūjitai links in `sino.json`, and the
  new-form to old-form links in `variants.json` (仏 to 佛, 駅 to 驛). (The
  underlying 常用漢字表 is a Japanese government notice, itself outside
  copyright.)
- **hermitdave/FrequencyWords** (https://github.com/hermitdave/FrequencyWords)
  by Hermit Dave, word counts of the OPUS OpenSubtitles 2018 corpus. Its content
  is under the **Creative Commons Attribution-ShareAlike 4.0 International
  License**. The Korean list gives the frequency bucket `f` (0 to 9) in
  `words.json` and `native.json` and the word weights in `extension/weights.js`,
  which are logarithms of its counts. It is also one of the signals for the
  `rare` flag. The Japanese list decides the order of readings in `sino.json`.

- **BabelStone IDS** (https://www.babelstone.co.uk/CJK/IDS.TXT, file date
  2025-06-27), Ideographic Description Sequences maintained by **Andrew West**.
  The only source of `decomp.json`. The file's own header waives copyright: it
  states that IDS descriptions are facts rather than creative compositions and
  so are not eligible for copyright protection, that anyone is free to use the
  data for personal or commercial purposes without permission or attribution,
  and that the author further waives any copyright claim to the presentation
  format. The credit here is given because it is deserved, not because it is
  required. `decomp.json` also carries short part names taken from the Unihan
  `kDefinition` field, covered by the Unicode License above.

`native.json` (Korean words without hanja, and mixed words) takes its words and
meanings from the English Wiktionary extract above. 우리말샘, below, gives the
full words of some short forms and the hanja and origin of some entries.

- **우리말샘 (Urimalsaem)** (https://opendict.korean.go.kr), the open Korean
  dictionary of the **National Institute of Korean Language** (국립국어원),
  used under the **Creative Commons Attribution-ShareAlike 2.0 Korea License**
  (https://creativecommons.org/licenses/by-sa/2.0/kr/) as the primary source
  of `ko.json`, `ko-natives.json`, `ko-words.json` and `ko-people.json`: the Korean definitions
  shown for words, native words and single characters when the extension's
  language is 한국어, and in English for the words without an English one. It
  is the only source of 25,479 of the words in `words.json`, and of the people there. The data was obtained
  through the spellcheck-ko/korean-dict-nikl mirror on GitHub
  (https://github.com/spellcheck-ko/korean-dict-nikl, `opendict/`), a
  redistribution of NIKL's bulk download; the mirror is provenance only, and
  attribution belongs to NIKL / 우리말샘. The example sentences
  (`example_info`) and multimedia (`multimedia_info`) carried by the source
  are excluded from the license grant at the source and are not read by the
  pipeline; nothing from them is in these files. Each entry keeps the
  Urimalsaem sense code (`s`) so the popup can link the exact sense at
  `https://opendict.korean.go.kr/dictionary/view?sense_no=<s>`.
- **Korean Wiktionary** (https://ko.wiktionary.org), via the raw
  machine-readable dump published by **kaikki.org**, under the same
  **CC BY-SA** terms as the other Wiktionary editions above, as the second
  source of character glosses in `ko.json`: where Urimalsaem has no
  definition for a character's Korean name, its 한자 section supplies the gloss
  (at most two per character). Such an entry carries no sense code, and the
  popup keeps the Wiktionary link for it.

Accordingly, the derived dictionary data in this directory is distributed
under **CC BY-SA 4.0** (https://creativecommons.org/licenses/by-sa/4.0/).
This is separate from the license of the extension's source code (GPL-3.0;
see /LICENSE at the repository root).

Changes made here: entries were selected, shortened, merged and reordered. The
order of some meanings and words and the names (훈음) of some characters were edited
by Okpyeon; the edits are in `pipeline/names.json`, `pipeline/sense_order.json`,
`pipeline/ko_hun_senses.json`, `pipeline/homographs.json` and `pipeline/pairs.json`.
The English meanings of 181 characters were written for Okpyeon and are in
`pipeline/char_glosses.json`.

Per-entry attribution: every entry links back to its source page on
en.wiktionary.org via the popup's "Wiktionary" link; a card showing a
Korean definition from Urimalsaem links its sense instead via the "우리말샘"
link. A character whose Korean gloss comes from Korean Wiktionary keeps the link
to English Wiktionary; its source is the page of the same character on
ko.wiktionary.org.

## Unicode License

This notice covers the Unihan data named above.

```
UNICODE LICENSE V3
COPYRIGHT AND PERMISSION NOTICE
Copyright © 1991-2026 Unicode, Inc.
NOTICE TO USER: Carefully read the following legal agreement. BY
DOWNLOADING, INSTALLING, COPYING OR OTHERWISE USING DATA FILES, AND/OR
SOFTWARE, YOU UNEQUIVOCALLY ACCEPT, AND AGREE TO BE BOUND BY, ALL OF THE
TERMS AND CONDITIONS OF THIS AGREEMENT. IF YOU DO NOT AGREE, DO NOT
DOWNLOAD, INSTALL, COPY, DISTRIBUTE OR USE THE DATA FILES OR SOFTWARE.
Permission is hereby granted, free of charge, to any person obtaining a
copy of data files and any associated documentation (the "Data Files") or
software and any associated documentation (the "Software") to deal in the
Data Files or Software without restriction, including without limitation
the rights to use, copy, modify, merge, publish, distribute, and/or sell
copies of the Data Files or Software, and to permit persons to whom the
Data Files or Software are furnished to do so, provided that either (a)
this copyright and permission notice appear with all copies of the Data
Files or Software, or (b) this copyright and permission notice appear in
associated Documentation.
THE DATA FILES AND SOFTWARE ARE PROVIDED "AS IS", WITHOUT WARRANTY OF ANY
KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF
THIRD PARTY RIGHTS.
IN NO EVENT SHALL THE COPYRIGHT HOLDER OR HOLDERS INCLUDED IN THIS NOTICE
BE LIABLE FOR ANY CLAIM, OR ANY SPECIAL INDIRECT OR CONSEQUENTIAL DAMAGES,
OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS,
WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THE DATA
FILES OR SOFTWARE.
Except as contained in this notice, the name of a copyright holder shall
not be used in advertising or otherwise to promote the sale, use or other
dealings in these Data Files or Software without prior written
authorization of the copyright holder.
```
