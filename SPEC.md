# Hanja Hover — Shared Spec

Chrome extension (Manifest V3): highlight (select) CJK text on any page → popup shows
Korean pronunciation, eumhun (e.g. "나라 국"), definitions, and common compounds,
sourced from Wiktionary (via kaikki.org build-time extract).

## Directory layout & ownership

```
D:\Code\Hanja\
  SPEC.md                 # this file (do not edit)
  pipeline\               # Agent A owns everything here
    cache\                # downloaded raw data (gitignored-style scratch; large)
    *.py / *.mjs          # build scripts
  extension\
    manifest.json         # Agent B owns
    background.js         # Agent B owns (MV3 service worker)
    data\                 # Agent A owns final contents (see "Placeholder rule")
      hanja.json
      words.json
      variants.json
    content\              # Agent C owns
      content.js
      content.css
    options\              # Agent C owns (optional, keep minimal)
    icons\                # Agent B owns (simple generated PNGs are fine)
```

**Placeholder rule:** Agent B may create small fixture versions of the three data
files ONLY if they don't exist yet, and each must contain a top-level
`"placeholder": true` key. Agent A overwrites them unconditionally with real data
(real files have no `placeholder` key). Nobody else touches `extension\data\`.

**Manifest rule:** Only Agent B edits `manifest.json`. It MUST register
`content/content.js` + `content/content.css` as content scripts on `<all_urls>`
(run_at `document_idle`), declare `extension/data/*` as web-accessible/fetchable by
the service worker, and use `background.service_worker: "background.js"`.
No host permissions needed (all data is bundled). Permissions: none required
beyond defaults; add `storage` only if options page needs it.

## Data files (produced by Agent A)

All JSON, UTF-8, no BOM. Top-level shape:

### variants.json
```json
{ "version": 1, "map": { "国": "國", "学": "學" } }
```
`map`: variant codepoint → canonical (traditional, as used by Korean hanja) form.
Sources: Unihan kTraditionalVariant/kZVariant/kSemanticVariant + Wiktionary
"alternative/simplified form of" links. Only include entries whose canonical form
exists in hanja.json. Self-mappings omitted.

### hanja.json
```json
{
  "version": 1,
  "chars": {
    "國": {
      "eumhun": [ { "hun": "나라", "eum": "국" } ],
      "readings": ["국"],
      "glosses": ["country; state; nation"],
      "compounds": [
        { "hangul": "국민", "hanja": "國民", "gloss": "people of a nation" }
      ]
    }
  }
}
```
- `eumhun`: may have multiple entries (multiple readings). `hun` is the native
  Korean gloss word, `eum` the sound. If only a reading is known, `hun` may be "".
  Normalization (ADDENDUM): strip wiktextract markers (leading `^` — a
  capitalization flag, not content) from hun/eum, THEN dedupe pairs (韓 must
  come out as exactly [한국 한, 나라 이름 한]). A gloss in brackets inside a
  hun is dropped (2026-12-30; it was 한국(韓國) 한 before, on 64 characters).
- `glosses`: short English definitions, deduped, max ~6.
- `compounds`: top compounds containing this character, ranked most-common first,
  max 8. `gloss` is a single short English gloss.
  Rare on curated entries (ADDENDUM — drift fix, user-directed 2026-08-25):
  an entry carries `"rare": true` under EXACTLY the runtime join's rule —
  when every words.json sense of its spelling is rare-flagged (omitted
  otherwise, and omitted when the spelling has no words.json record at
  all, in which case no join view can ever disagree with it). Before this
  the inline five rendered unmarked while the same word carried the muted
  rare treatment in the show-all/used-in views and revealed rows; the two
  surfaces must agree, and the joins were the SPEC-correct side.
- `lvl` (ADDENDUM — character level taxonomy, REPLACES the earlier edu/eduT
  fields; nothing shipped them, migrate cleanly): EVERY char entry carries
  exactly one of `"m" | "h" | "a" | "r"`:
  - `m` / `h`: MOE curriculum middle/high tier — same sources and invariants
    as before (Unihan kKoreanEducationHanja membership is authoritative; the
    CC BY-SA Korean-Wikipedia tier table with the glyph-variant bridge
    assigns m vs h; an in-membership char with no tier falls back to `m`?
    NO — there are zero such chars today; if the sources ever diverge, emit
    the char as `a` and FAIL a verify anchor so the divergence is looked at).
  - `a` (Advanced): outside the curriculum but genuinely attested in use.
  - `r` (Rare): archaic/specialist/reading-only tail.
  The a/r boundary is a calibrated build-time predicate in the spirit of the
  word-rare flag: corpus-frequency signals, compound-index depth, native-hun
  presence, and gloss provenance (the build must now TRACK which glosses came
  from Unihan kDefinition gap-fill — a strong rare signal — even though
  provenance itself is not emitted). Anchors + a 10+10 random sample per zone
  in the report; naive hun/cw-count predicates admit dead Ext-A chars into
  `a` and are insufficient. Distribution sanity: m≈899, h≈895, a in the low
  thousands, r the remainder; every char has exactly one lvl (verified).
  `lvl` propagates wherever edu did: char matches, reading-index candidates,
  AND the reading-match candidate rebuild (the known trap site). The omnibox
  dim tail replaces "기초" with the school levels only (short forms 중학/고교;
  a/r add nothing there).
- `cw` (ADDENDUM — complete compound index): EVERY words.json spelling that
  contains this character, as a bare array of spellings pre-sorted by the
  build-time frequency score, best first (ranking is baked into array order —
  no scores are shipped). Superset of the spellings in `compounds`. Omitted
  when empty. Glosses/hangul are NOT duplicated here; the service worker joins
  them from words.json on request.
- No truncation (ADDENDUM): gloss strings anywhere in the data (char glosses,
  word glosses, compound glosses, part glosses) are emitted in full — never cut
  with `…`. A generous safety cap (~400 chars) may drop a whole overlong sense,
  but must never emit a cut string. Visual compactness is the UI's job (clamp +
  expander), not the data's.

### words.json
```json
{
  "version": 1,
  "words": {
    "國民": [ { "hangul": "국민", "glosses": ["the people; citizens of a nation"] } ]
  },
  "byHangul": {
    "국민": ["國民"]
  }
}
```
`words`: keyed by hanja spelling; value is an array (homograph spellings possible).
Include Korean entries (any pos) that have a hanja form of length ≥ 2.
Max ~3 glosses per sense-set.

Canonical keys (ADDENDUM — fix): every `words` key is VARIANT-CANONICAL —
each character already mapped through variants.map, using the same map the
runtime applies before lookup. Source spellings that canonicalize to the
same key merge into one bucket (glosses deduped, hp any-wins, rare
all-wins, scores max). byHangul values and the per-char `cw` indexes use
the canonical keys. Invariant (build-verified): canonicalizing any words
key is a no-op — no shipped record can be unreachable or shadowed at
lookup time.

Length metadata (ADDENDUM — fix): words.json carries top-level
`"maxWordLen"` and `"maxHangulLen"` — the actual longest hanja key and
byHangul key (data has headwords up to 11 chars, e.g. 中華人民共和國;
the old hardcoded 6 made them unreachable as whole words). Rules 3/3b and
parts segmentation use these (falling back to 6 when absent). The rule 1
input cap (20 relevant chars) is unchanged and still bounds everything.

Hanja-page flag (ADDENDUM): a sense-set gets `"hp": true` when its Wiktionary
entry was harvested from the hanja-spelling page (大韓民國, 安全) rather than
the hangul page (국민). Even stub Korean sections qualify: the hanja-titled
page carries the Chinese/Japanese entries for the same spelling, which is
where the cross-language value lives. Omitted when false. Propagated onto
word matches like `rare`; the UI uses it to pick the Wiktionary link target.

Rare flag (ADDENDUM): a sense-set gets `"rare": true` when the build-time
frequency proxy shows no attestation for it (no example-sentence n-gram hits,
no inbound links — pipeline calibrates and reports the flagged fraction).
Sanity anchors: 국민/학교/자본주의 NOT rare; 舍廊 (사랑) and 牛李 (우리) rare.
Purpose: hangul reverse lookups that hit only obscure homographs of common
native words must not present as confident matches. The flag is omitted when
false.

Curated not-rare overrides (ADDENDUM — user-directed 2026-08-25): the
native-contested branch of the predicate refuses all hangul-keyed evidence
(correct: it is what keeps 舍廊 and 假裝 flagged) but thereby also flags
everyday Sino-Korean words whose hangul collides with a common native or
grammatical word — 距離 (거리) and 無理 (무리) rendered the full hedge
banner. No automatic signal in the current inputs separates the two
classes: containment attestation ("appears inside non-rare larger words")
rescues 無理 via 無理數 but equally rescues 舍廊 via the genuinely common
사랑방, breaking the anchor. So build.py carries a hand-reviewed NOT_RARE
override set (seeded from the complete [rare & f≤5] slice, ~115 senses;
review rule: unflag words an intermediate learner meets and should see
confidently — 記者 普通 支持 被害 傳統 拋棄 無視 距離 無理 大路 以來 —
keep literary/specialist/folk-spelling flags — 生覺 梅雨 亞洲 滋味 保持).
Every override must FIRE (the predicate would have flagged it); a dead
override fails the build's verify step, so the list cannot silently rot as
the heuristic or data moves. The anchors pin both directions: overridden
words not rare, 舍廊/牛李/假裝/丁抹/生覺 still rare. A future
spelling-keyed evidence source (derived-form etymologies: 무리하다 citing
無理) may shrink this list; it must never grow except by review.

`byHangul` (ADDENDUM — reverse lookup): hangul spelling → array of hanja spellings
that appear as keys in `words`. One entry per sino-Korean word; multiple hanja
spellings for the same hangul are ALL listed, no cap, more common ones first if
a ranking signal exists. This powers highlighting 국민 and getting 國民 plus its
component hanja.

## Message protocol (content script ↔ service worker)

Content script sends via `chrome.runtime.sendMessage`:
```json
{ "type": "lookup", "text": "國民이" }
```

Service worker responds:
```json
{
  "ok": true,
  "matches": [
    { "kind": "word", "surface": "國民", "canonical": "國民",
      "hangul": "국민", "glosses": ["the people; citizens"],
      "chars": ["國", "民"] },
    { "kind": "char", "surface": "国", "canonical": "國",
      "eumhun": [{ "hun": "나라", "eum": "국" }], "readings": ["국"],
      "glosses": ["country; state; nation"],
      "compounds": [{ "hangul": "국민", "hanja": "國民", "gloss": "..." }] }
  ]
}
```
On failure: `{ "ok": false, "error": "message" }`.

ADDENDUM — `kind:"char"` matches carry `"cwCount": N` (total entries in the
char's `cw` index; omitted when 0), so the UI can render "Show 5 more (N)"
before ever requesting the full list.

ADDENDUM — used-in (larger words containing a word): `kind:"word"` matches
carry `"usedInCount": N` — the number of words.json spellings that strictly
contain the match's canonical spelling (self excluded; omitted when 0).
Derived from the first character's `cw` index (already ranked), falling back
to a wordTable scan if that char has no entry. A new request returns the full
ranked list:
```json
{ "type": "usedIn", "word": "學生" }
```
Response: `{ "ok": true, "words": [ { "hanja": "大學生", "hangul": "대학생",
"gloss": "university student", "rare": true? } ] }` — same row shape and join
rules as the compounds response. Unknown word or empty result →
`{ ok: true, words: [] }`. Pure logic in lookup.js (`buildUsedIn`), glue in
background.js.

ADDENDUM — full compound list request (powers the "show more" compounds UI):
```json
{ "type": "compounds", "char": "學" }
```
Response: `{ "ok": true, "compounds": [ { "hanja": "大學", "hangul": "대학",
"gloss": "university", "rare": true? } ] }` — every entry of the char's `cw`
index joined against words.json (first sense: hangul, first gloss or "",
`rare` propagated only when true), preserving `cw` order. NFC-normalize and
variant-map the incoming char first. Unknown char or empty index →
`{ ok: true, compounds: [] }`. Pure join logic lives in lookup.js
(`buildFullCompounds`), chrome glue in background.js.

ADDENDUM — word parts: every `kind:"word"` match whose canonical spelling is
≥ 3 chars gets a `parts` field: the word's interior re-segmented against
`words` (the full span itself excluded), covering the word in order. Parts
segmentation is NOT greedy longest-match: it picks the segmentation that
maximizes, in order of priority, (1) chars covered by gloss-bearing sub-words,
(2) chars covered by any sub-word, (3) fewest segments. (Rationale: greedy
grabs stub entries like gloss-less 資本主 and splits 資本主義 as 資本主+義;
the correct explanatory split is 資本+主義. Run segmentation in rules 3/3b
stays greedy — this applies to parts only.)
```json
"parts": [
  { "type": "word", "hanja": "資本", "hangul": "자본", "glosses": ["capital"] },
  { "type": "word", "hanja": "主義", "hangul": "주의", "glosses": ["-ism; doctrine"] }
]
```
Single characters not covered by a sub-word appear as `{ "type": "char",
"char": "資" }`. Omit `parts` entirely when no multi-char sub-word is found.
Sub-word `glosses` capped at 2 (first sense). This applies to Han-sourced and
hangul-sourced word matches alike, per homograph spelling.

ADDENDUM — a third match kind, `"reading"`, returned when the entire extracted
selection is a single hangul syllable:
```json
{ "kind": "reading", "surface": "국", "eum": "국",
  "candidates": [
    { "char": "國", "hun": "나라", "eum": "국", "gloss": "country; state; nation" }
  ] }
```
`candidates`: every hanja whose readings include that eum — ALL of them, no cap
(the UI list scrolls) — ranked by how many compounds its entry has (descending —
a rough frequency proxy). `gloss` is the entry's first gloss ("" if none). The
index (eum → chars) is derived lazily at runtime from hanja.json
readings/eumhun; it is NOT a data file.

Service worker behavior:
1. Extract Han runs (`/\p{Script=Han}/u`) AND Hangul runs
   (`/\p{Script=Hangul}/u`) from `text`, preserving order. Cap input at 20
   relevant chars total.
2. NFC-normalize, then apply `variants.map` per Han character → canonical string.
3. Han-run segmentation: greedy longest-match against `words` (max word length 6).
   Matched spans → `kind:"word"` match. Every unmatched char, AND every char that
   only appeared inside word matches when the selection contains ≤ 4 **Han**
   chars (hangul and other scripts don't count toward this threshold — the char
   cards are the educational payload, and selecting 國民이라는 must still show
   the 國/民 cards), gets a `kind:"char"` match appended after the word matches
   (deduped). A single-char selection returns just the char match.
3b. Hangul-run segmentation (ADDENDUM — reverse lookup): greedy longest-match
   against `byHangul` (min length 2, max 6). Each matched hangul span resolves
   to its hanja spelling(s) in `words` → `kind:"word"` match with `surface` =
   the hangul span, `canonical` = the hanja spelling, plus `chars`. For
   hangul-sourced word matches ALWAYS append `kind:"char"` matches for the
   component hanja (that is the educational point), regardless of selection
   length; dedupe across the whole response. If one hangul span has multiple
   hanja spellings, emit a word match per spelling — ALL spellings, no cap (the
   UI renders a selector) — component char cards only for the first.
   Rare flag (ADDENDUM): word matches carry `"rare": true` when their sense-set
   is flagged rare in words.json (omitted when false; Han- and hangul-sourced
   alike). When a hangul span has both rare and non-rare spellings, non-rare
   spellings order FIRST, and the first non-rare spelling contributes the
   component char cards.
3c. Single hangul syllable (ADDENDUM — homophone browse): when the entire
   extracted selection is exactly one hangul syllable, return a
   `kind:"reading"` match (see protocol addendum) listing every hanja with that
   eum. The UI drills into individual chars via ordinary follow-up lookups
   (`{type:"lookup", text:"國"}`), so no new request type is needed.
4. Unknown chars (no entry after variant mapping) are silently skipped; if nothing
   matches, return `{ ok: true, matches: [] }`.
5. Data files are fetched from `chrome.runtime.getURL("data/…")` lazily on first
   lookup and cached in a module-level variable (service worker may restart;
   that's fine).

## UI behavior (Agent C)

- Trigger: `mouseup` (and `keyup` for keyboard selection). If
  `window.getSelection()` text contains ≥ 1 Han char OR ≥ 1 Hangul syllable
  (and ≤ ~30 chars total), send lookup; else ensure popup hidden.
  (Hangul-only selections may return empty matches for native words — that's
  normal, just don't show a popup.)
- Reading match (ADDENDUM — homophone browse): render `kind:"reading"` as a
  scrollable list titled with the syllable (e.g. "국 — N hanja"); each row shows
  the glyph, its eumhun ("나라 국"), and the short gloss. Clicking a row sends a
  follow-up `{type:"lookup", text: "<char>"}` and replaces the popup content
  with that char card, plus a "← back" control that restores the list (cache
  the list response in-memory; don't re-query). Rows are click targets — this
  is the one place popup clicks navigate rather than just allowing text copy.
- Homograph words (ADDENDUM): when a response contains multiple word matches
  sharing the same `surface` (e.g. 사기 → 詐欺/士氣/沙器…), render ONE word
  card with a selector row of hanja-spelling chips instead of stacked cards;
  clicking a chip swaps the card body from data already in the response. The
  first spelling is selected by default. Word matches with distinct surfaces
  still stack as separate cards.
  The response only carries component char matches for the FIRST spelling
  (rule 3b), so on chip swap the UI must also refresh the char cards below:
  send follow-up `{type:"lookup", text: "<char>"}` for each character of the
  newly selected spelling (these single-char lookups return the char card
  data), replace the displayed char cards (and the word card's chips) with the
  results, and cache per spelling in-memory so revisiting a chip never
  re-queries. Char cards belonging to OTHER word/char matches in the popup
  (distinct surfaces, unmatched chars) are untouched by a chip swap.
- Word cards: display `canonical` (hanja) as the big text with `hangul` beside
  it — `surface` may be either script depending on what was highlighted.
- Rare homographs (ADDENDUM): a HANGUL-sourced word card whose spellings are
  ALL `rare: true` renders hedged — muted styling under a small label in the
  house label style, e.g. "RARE HANJA HOMOGRAPH", communicating "the word you
  selected is likely native Korean; an obscure hanja spelling happens to
  exist." The verdict is a property of the GROUP, never of the selected
  spelling: a single non-rare sibling (가장: 家長 beside rare 假裝) proves the
  word Sino-Korean, so neither the banner nor the muted card styling may
  appear on any chip of a mixed group. When a hangul
  span yields ONLY rare matches, the whole card group gets this treatment; when
  rare and non-rare spellings mix in a homograph selector, rare chips are muted
  and marked (e.g. superscript "rare") while the card stays normal. Component
  char cards nested under a hedged card inherit nothing special — the label
  reframes the whole card. Han-sourced matches (user selected the hanja
  characters themselves) IGNORE the flag and render normally.
- Popup: single host `<div>` appended to `document.documentElement` with a closed
  shadow root; all styles inside the shadow root (content.css is injected as a
  <style> tag inside shadow root — fetch its text via
  `chrome.runtime.getURL`, or inline the CSS string in JS; content.css is still
  registered in the manifest but may be a comment-only stub if styles are inlined).
- Card layout, word match: big hanja surface, hangul + glosses, then a row of small
  per-character eumhun chips (from `chars`, looked up in the same response only if
  provided — otherwise chips omitted).
- Gloss presentation (ADDENDUM): everywhere multiple senses render (word cards,
  char cards), show them as a NUMBERED sense list (1. 2. 3.) with hanging
  indent so sense boundaries are unambiguous. Capitalize the first letter of
  each sense at display time (data stays faithful to the source). Long senses
  clamp to 2 lines with an inline "more" expander that reveals the full text in
  place (popup may grow within its max-height; re-anchor after expand).
  Single-gloss lines (compounds, component-word rows) clamp to one line with
  the same expander affordance when overlong. No `…` may hide content the user
  cannot reach.
  Expander state is GEOMETRY-DERIVED (ADDENDUM — fix): whenever layout
  re-measures (panel resize, width change, content growth), each clampable
  element's control is re-derived from actual overflow: if the content now
  fits within its clamp lines un-expanded, the control disappears entirely
  and any expanded state resets; if it still overflows, the control shows
  "more"/"less" per current state. A stale "less" on text that no longer
  needs clamping (shrink → expand → widen) must be impossible.
- Card layout, char match: big glyph, "나라 국"-style eumhun line, readings if no
  eumhun, glosses line, then up to 5 compounds as "국민 (國民) — gloss" lines.
  The big glyph is ALWAYS the canonical character (same rule as word cards);
  a variant surface (highlighting 国) appears only in the "国 → 國" note.
  Variant-note scope (ADDENDUM — fix): the note renders ONLY when the variant
  surface actually occurs in the CURRENT view's source text (the text that
  view was looked up from). Cached char data reused in drill-down views must
  not drag a stale surface along: selecting 学生 shows "学 → 學" on the root
  view's 學 card, but after drilling to 文學, its 學 component card renders
  plain 學 with no note. Same rule for word cards' surface → canonical note.
- Compound navigation + pagination (ADDENDUM):
  - Compound lines on char cards are NAV ROWS, exactly like component-word
    rows: chevron affordance, hover state, click → follow-up
    `{type:"lookup", text: "<compound hanja>"}` replacing the popup content
    with that word's card, breadcrumb grows, cached per target. The gloss
    "more" expander on a row must still not trigger navigation.
  - After the inline compounds (5 shown), when the char's full index holds
    more, render a "Show 5 more (N)" control (N = remaining count). First
    press sends ONE `{type:"compounds", char}` request, caches the joined
    list for the popup session, and reveals the next 5 (skipping spellings
    already displayed, comparing by hanja spelling); each further press
    reveals 5 more locally. The control shows the updated remaining count,
    disappears when exhausted, must not be swallowed by row navigation,
    keeps itself in view (no scroll jump), and re-anchors the popup after
    growth. Revealed rows are nav rows identical to the inline five; rows
    for `rare` words render with the muted rare treatment.
  - Whole-card rule (user-directed 2026-08-18): when the inline rows plus
    the remaining count fit within the inline display cap (MAX_COMPOUNDS,
    NOT the page size — the rule tracks "what a card normally shows" and
    must follow that cap if it ever changes), fetch the index up front
    and render the section whole, no control. A curated-empty card (又:
    inline 0, index 3) must never show a Compounds header with nothing
    under it. On fetch failure the control reappears as the retry path;
    if the fetched index exceeds the estimate, the control surfaces with
    the corrected count.
  - Show-all drill (user-directed 2026-08-24): beside "Show 5 more (N)"
    sits a second control, "Show all (T)" (T = the full index count,
    from `cwCount` until the fetched index corrects it), which opens
    the COMPLETE compound index as its own view. The view is the
    used-in view verbatim — kind `usedin` with the char standing as the
    word, title "T words contain 無", crumb label "Used in", every row
    the shared entry-row builder's nav row — because a char's compound
    index IS the set of words that contain it. The view key is
    "cpds:<char>" (not "usedin:<char>", so a single-char word's own
    used-in view can never collide). The control fetches through the
    same cached `{type:"compounds"}` join, seq-guarded; on failure it
    stays pressable as the retry, exactly like the used-in row. It
    appears and disappears WITH "Show 5 more": present only when a
    genuine second page exists, absent under the whole-card rule, and
    removed once in-place reveal exhausts the index. The pushed view
    always shows the full index, regardless of how many rows were
    already revealed inline.
  - Applies to char cards everywhere they appear (top-level, nested
    component cards, drill-down views).
- Wiktionary links (ADDENDUM): every word card and char card carries a small
  "Wiktionary ↗" link in the card's TOP-RIGHT CORNER (option A: labelled text
  link, muted color, hover reveals link color + underline; a step smaller on
  nested component cards to match their reduced scale), opening in a new tab. URLs are derived at runtime, no data changes:
  char cards → https://en.wiktionary.org/wiki/<canonical>#Korean ; word cards →
  the HANGUL headword page https://en.wiktionary.org/wiki/<hangul>#Korean
  (Korean word entries live at the hangul title; fall back to <canonical> if
  hangul is missing) — EXCEPT when the match carries `hp: true`, in which case
  the link targets the hanja-spelling page <canonical>, which hosts the
  fuller CJK entry. Keep the #Korean anchor in both cases — hp pages have a
  Korean section too, and the reader can scroll up to Chinese/Japanese. Encode with encodeURIComponent. target="_blank" with
  rel="noopener noreferrer". Clicking the link must not be swallowed by popup
  click handling (and naturally ends the popup session when the tab opens).
  Reading-list rows get no link (their drill-down char card has one).
- Position near the selection rect (`getRangeAt(0).getBoundingClientRect()`),
  below by default, flip above near viewport bottom, clamp horizontally.
- Dismiss on: click outside popup, Escape, scroll, or new selection. Clicking
  inside the popup must not dismiss it (allow text copy).
- Max height ~360px with internal scroll; width ~340px. System font stack; support
  dark mode via `prefers-color-scheme`. z-index high (2147483646).
- Resizable (ADDENDUM, stage 1 — no persistence): the panel is user-resizable
  via a native drag handle (CSS `resize: both` on the panel or equivalent),
  bounded to min ~280×220 and max ~90vw × ~85vh. A user-chosen size survives
  for the lifetime of the page visit (the reused host element), across popup
  dismiss/reopen and drill-down navigation; a page reload returns to the
  default. Positioning/re-anchoring must RESPECT the current panel size
  (clamp and flip with actual dimensions, never snap back to defaults
  mid-session). Resizing must not dismiss the popup or trigger row clicks;
  re-anchor after a resize ends. (Stage 2, persisting the size via
  chrome.storage, is deferred to the options-page release.)
- Multiple matches stack vertically in one popup, words first.
- Component grouping (ADDENDUM): char cards that are components of a word match
  must be visually nested under that word's card rather than stacked as peers —
  indented with a left accent rail (or equivalent containment), under a small
  uppercase label in the style of the COMPOUNDS label (e.g. "COMPONENT HANJA"),
  so the hierarchy word → its characters is legible at a glance. Each word card
  groups its own components; char cards for unmatched/independent characters
  remain top-level peers with the current styling. This grouping is the same
  ownership relation already tracked for homograph chip swaps, and swaps must
  replace cards within the group. Component char cards keep their full content
  (eumhun, glosses, compounds).
- Component words (ADDENDUM): when a word match carries `parts` with ≥ 1
  multi-char sub-word, render a "COMPONENT WORDS" section (same label style)
  ABOVE the component-hanja section: one row per `type:"word"` part — hanja,
  hangul, first gloss — clickable exactly like a reading-list row: follow-up
  `{type:"lookup", text: "<part hanja>"}`, popup content replaced by that
  word's own card (which may itself have parts — recursion via navigation),
  "← back" restores, results cached per part. `type:"char"` parts get no row
  (they're already in the component-hanja section). Homograph chip swaps swap
  the parts section along with the rest of the card body.
- Level chips (ADDENDUM — REPLACES the Basic-1800/tier badge design; the
  taxonomy makes the field universal): every char card head and reading-list
  row renders EXACTLY ONE level chip from `lvl`, via four mutually exclusive
  badge-registry entries (exclusivity expressed in their when() conditions):
  - m → "Middle school", jade tint; title "MOE curriculum, middle school
    (중학교용)"
  - h → "High school", blue tint; title "MOE curriculum, high school
    (고등학교용)"
  - a → "Advanced", amber tint; title "Beyond the school curriculum;
    attested in real vocabulary (Okpyeon's classification)"
  - r → "Rare", grey tint; title "Archaic, specialist, or reading-only
    (Okpyeon's classification)"
  Quiet tints per zone (school zones slightly more saturated so they still
  pop); nested-card scaling as before. The a/r titles own that the boundary
  is our editorial judgment. The char-level "Rare" chip is DISTINCT from the
  word-level RARE homograph marker — both may appear in one popup; keep
  their styles distinguishable. The Basic-1800 label is retired.
- Badge registry (ADDENDUM — infrastructure, user-requested): classification
  badges are DECLARATIVE. One registry array defines them — each entry:
  { key, when(match-or-candidate) -> false | {label, title} } — and one
  renderer (appendBadges(container, m)) walks the registry in order at every
  badge site (card heads, nested component cards, reading rows). Adding or
  changing a badge must mean editing ONLY a registry entry: no per-badge
  render code, no per-site wiring, styling shared via the .edu-badge class
  family (a per-key modifier class is emitted for optional overrides). The
  Basic-1800 and tier badges are registry entries #1 and #2. Badge ORDER is
  the registry order. The registry is MULTI-BADGE by design: every matching
  entry renders, and future badges co-render freely beside existing ones;
  mutual exclusions (like basic1800 vs moeTier) are expressed inside the
  entries' own when() conditions, never as a global badge cap. This covers
  classification badges; inline semantic markers (RARE) stay as they are.
- Clickable eumhun chips (ADDENDUM): the per-character eumhun chips on word
  cards are click targets. Primary behavior: smooth-scroll the popup to that
  character's nested COMPONENT HANJA card and flash-highlight it briefly
  (~600ms tint fade) for orientation — no view push, since the full card is
  already on screen. Fallback when the char's nested card is NOT rendered in
  the current view: ordinary drill-down lookup of the character (new view,
  breadcrumb). Chips get the standard hover affordance (they may keep their
  pill look — hover + cursor signal clickability); keyboard accessible.
  Respect prefers-reduced-motion (jump instead of smooth scroll, no flash).
- Used-in disclosure (ADDENDUM — design option C, user-chosen): word cards
  whose match carries `usedInCount` render ONE collapsed nav row at the end of
  the word body (after chips, before COMPONENT WORDS): "Used in N larger
  words" with the standard chevron. Clicking navigates to a dedicated list
  view (same pattern as the homophone browser): title row, then every entry
  of the `{type:"usedIn"}` response as nav rows (hangul, hanja, gloss; rare
  entries muted) drilling into their word cards; breadcrumb back; response
  cached per word per popup session. No inline rows on the card itself — the
  single line keeps word cards focused on components, per the user's intent.
  Applies to word cards everywhere (top-level, drill-down views); homograph
  chip swaps update the row's count and target word.
- Breadcrumb ellipsis (ADDENDUM — fix): the "…" in a middle-truncated trail
  must be a BUTTON, not decoration. Pressing it expands the trail in place to
  show every crumb (wrapping to extra lines as needed), each clickable as
  usual; the trail re-collapses to the truncated form after the next
  navigation. Intermediate levels must never be unreachable.
- Cycle navigation (ADDENDUM — fix, REVISED per user): only the CURRENT view
  is protected from duplication. Target == current view → no push; scroll to
  top and flash the card head (chips-style orientation cue, reduced-motion
  respected). Target == an ANCESTOR view → push forward NORMALLY like any
  other navigation (學生 › 學校 › 學生 is a legitimate trail — forward
  navigation to a previously visited place is still forward, as in browser
  history; do NOT collapse to the ancestor crumb). Identity is the view's
  lookup key (canonical spelling / char / syllable), so 학생 vs 學生 both
  mean the 學生 view. Applies to every nav-row kind (compounds, parts,
  used-in, reading rows, chip fallbacks).
- Crumb labels are CANONICAL (ADDENDUM — fix): a crumb names the view's
  canonical identity, not the gesture that opened it — selecting 学生 roots
  the trail as 學生 (the card's "学生 → 學生" note already records what was
  selected). Word/char views label with the canonical spelling/glyph;
  reading-list views keep the syllable (국 › 國 is correct — the 국 view IS
  the homophone list, a different thing, not a variant spelling); list views
  keep their own labels; a multi-match root view keeps its surface text
  (no single canonical exists).
- Drill-down navigation polish (ADDENDUM): all click-through navigation
  (reading-list rows, component-word rows, any future drill-down) shares ONE
  sticky nav bar rendered as a clickable breadcrumb trail of the descent, e.g.
  `국 › 國` or `자본주의 › 資本 › 資本`-card views — each crumb jumps directly
  back to its cached view (scroll position restored), the current level is the
  non-clickable last crumb. Scroll restoration applies ONLY to navigation
  within a popup session: a NEW selection always opens scrolled to the top,
  with the nav stack and any retained scroll offsets cleared.
  Trail truncation is WIDTH-BASED (REVISED 2026-08-18, user-directed —
  the old fixed depth cap of 3 wasted the row): the trail renders every
  crumb and elides only on genuine overflow of the nav row, collapsing
  middle crumbs (keeping the root and as many trailing crumbs as fit,
  never fewer than the last two) behind the one "…" button, whose
  existing click behavior (expand the full trail) is unchanged.
  Re-measured on every render, on window resize (the sidebar edge drag),
  and after the in-page popup's resize gesture. Clickable rows carry a
  subtle chevron (›) affordance and a hover state; view changes use a fast,
  subtle transition (~120ms fade or slide — no jank, no layout pop), and the
  popup stays anchored to the original selection throughout. The bare "← back"
  control is superseded by the breadcrumb (crumb before last = back).

## Search popup (1.1 ADDENDUM)

A typed-search surface reusing the selection popup's renderer end to end.

- Embed mode (content.js): a host document sets `globalThis.__okpyeonEmbed =
  true` BEFORE content.js loads (a gate orthogonal to the test-hook IS_STUB
  gate — popup pages HAVE chrome.runtime). In embed mode content.js installs
  NO selection or dismissal listeners (mousedown/scroll/Escape etc. are inert
  for the popup lifecycle), and `ensureHost` mounts the host IN-FLOW (static
  position, 100% width, no floating anchor, no resize handle; the closed
  shadow root stays for style isolation) into a container supplied through
  the embed API. Skips positionAt entirely.
- Embed API (exposed as `globalThis.__okpyeonEmbedApi` when the flag is set —
  a separate gate from the IS_STUB test hooks; a page may have both):
  `mount(container)` (container must be document-connected; single mount),
  `searchFor(text) -> Promise<{ok, count}>` — structurally the selection
  handler's path (request-sequence bump, stale-response guard, then the
  normal render with an inert rect), NOT the drill-down fetch cache — and
  `clear()`. Drill-downs, breadcrumbs, show-more, used-in and badges behave
  identically to the selection popup. Normal mode must be behaviorally
  unchanged.
- Embed layout rules (from design review): installResize() must NOT be called
  in embed (its corner hit-test is geometric, not CSS-gated); the panel gets
  an `.embed` class overriding width:100%, max-height:none, overflow:visible,
  resize:none — the popup page's results area is the ONLY scroll container
  (no nested scrollbars); reposition() no-ops in embed.
- Popup page (extension/popup/): popup.html loads, in order, popup-boot.js
  (sets the embed flag, nothing else), ../content/content.js, popup.js — all
  CLASSIC scripts via src (no type=module/defer/async: modules defer and
  would break the flag-before-script ordering; MV3 extension-page CSP
  forbids inline script), placed AFTER the results-container markup so
  mount() sees a laid-out container. popup.js wires the search input:
  debounced (~200ms) search-as-you-type using InputEvent.isComposing
  (`if (e.isComposing) return` on input; compositionend as a fallback
  trigger into the same debounce; Enter forces immediate BUT no-ops while
  composing / keyCode 229), reads `?q=` for deep links (auto-search after
  mount, skipping the empty-state flash), autofocuses, and shows quiet
  empty-state / no-results states driven by searchFor's {ok, count}.
  Popup header (ADDENDUM — design D, user-chosen): above the input sits ONE
  slim header row: the brand wordmark ("玉篇", small, Batang/serif, jade
  accent, aria-label "Okpyeon") left, and a right-aligned ACTIONS container.
  Actions are declarative, mirroring the badge-registry pattern: popup.js
  holds a HEADER_ACTIONS registry ({key, label/icon, title, onClick,
  enabled}) rendered into the container by one function — adding "saved
  words" or "settings" later must mean adding ONE registry entry (a disabled
  entry renders dimmed with a title, an absent entry renders nothing). The
  registry ships EMPTY today: search's input is always visible below, so no
  search icon; no dead placeholder icons. Header adds ≤ 26px; empty popup
  stays ≤ ~105px.
  Popup sizing (REVISED per user — the popup is the SECONDARY search surface;
  a future sidebar is the primary one): compact and unobtrusive. Width
  ~340px. Height is CONTENT-DRIVEN (Chrome auto-sizes popups to the
  document): empty state is just the slim input plus ONE short hint line
  (whole popup ≈ 80px tall — no reserved empty results area); the popup
  grows with results and only caps (~480px) with internal scroll when
  genuinely tall. The input itself is slim (compact padding, ~13px font, no
  heavy chrome). The results area remains the single scroll container when
  capped. popup.css must carry its OWN prefers-color-scheme rules matching
  the panel palette (the shadow root's tokens don't reach the outer page). The page must also work opened as a
  normal tab (the omnibox target). Known limitation (document, don't fix):
  in default_popup mode the BROWSER closes the popup on Escape, which some
  IME cancel flows may trigger — tab mode is unaffected.
- Wiktionary links open in the background on EVERY surface (ADDENDUM —
  REVISED for consistency, user-reported): plain left- and middle-clicks on
  wiki links never switch tabs. Embed surfaces intercept and call
  chrome.tabs.create({active:false}) directly (also the popup-survival fix:
  browser-level link activation dismisses action popups even for background
  tabs, while API-created ones do not — verified on real Chrome 2026-08-17).
  The in-page selection popup cannot touch chrome.tabs (content script), so
  it sends a new worker message `{type:"openTab", url}` and the worker calls
  tabs.create({url, active:false}) — same UX. Both paths flash "Opened ↗".
  Modified clicks (ctrl/cmd/shift) keep native browser behavior everywhere.
  The openTab handler must validate the url starts with the Wiktionary base
  (never open arbitrary urls on a content script's say-so).
  Second known limitation (browser design, unfixable): the action popup is
  destroyed on ANY focus loss including tab switches — the future sidePanel
  is the persistence answer, not the popup.
- Manifest: `"action": {"default_popup": "popup/popup.html", "default_icon":
  <existing icons>}` and `"omnibox": {"keyword": "hj"}`. NO new permissions;
  web_accessible_resources stays absent (anti-fingerprinting stance).
- Multi-surface contract (ADDENDUM — future-proofing, user-directed): the
  embed flag + __okpyeonEmbedApi IS the official interface for every current
  and future non-content-script surface (action popup now; a sidePanel page
  with settings/saved-words later; any other extension page). To keep the
  search UI itself reusable across those surfaces, the input wiring lives in
  a standalone classic script `popup/search-shell.js` exposing ONE
  initializer (e.g. `__okpyeonSearchShell.init({input, results, status,
  autofocus, initialQuery})`) that owns debounce/IME handling, deep-link
  auto-search, and empty/no-result/error states by driving the embed API.
  popup.js is a thin bootstrapper: find the popup page's elements, read ?q=,
  call init. A future sidepanel.html reuses popup-boot.js + content.js +
  search-shell.js unchanged and writes only its own bootstrapper and page
  chrome. Nothing in search-shell.js may reference popup-specific layout,
  ids beyond what init receives, or window-close behavior.
  onInputChanged → up to 5 suggestions from a pure `buildOmniboxSuggestions
  (text, data)` in lookup.js. Each suggestion: `content` = the candidate's
  own canonical spelling/syllable, PLAIN text (never escaped — it round-trips
  into onInputEntered); `description` = the rendered label, XML-escaped.
  setDefaultSuggestion called once at wiring time. onInputEntered(text,
  disposition) respects disposition: currentTab → tabs.update, otherwise
  tabs.create (active only for newForegroundTab), with url =
  chrome.runtime.getURL("popup/popup.html") + "?q=" +
  encodeURIComponent(text).

## Sidebar (ADDENDUM — supersedes the action popup)

User decision (2026-08-17): the sidebar (chrome.sidePanel) REPLACES the
toolbar action popup. Clicking the extension icon toggles the sidebar. The
popup rendered the same cards through the same embed contract and its one
structural property (destruction on focus loss) was a liability for typed
search; quick lookups are already served by the in-page selection popup.
End state: exactly two user-facing surfaces — the in-page selection popup
and the sidebar. Everything in the "Search popup (1.1 ADDENDUM)" section
that is popup-page-specific (popup.html/popup.js/popup.css, popup sizing,
default_popup manifest wiring, the Escape-closes-popup limitation, the
searchUrl target) is superseded by this section. The embed contract, embed
layout rules, search-shell contract, omnibox suggestion rules, and
wiki-link background-open rules all stand unchanged.

- Manifest: add `"permissions": ["sidePanel"]` and
  `"side_panel": {"default_path": "sidepanel/sidepanel.html"}`. The
  `action` key KEEPS `default_icon` but DROPS `default_popup` (the icon
  must remain so it can toggle the panel). web_accessible_resources stays
  absent (anti-fingerprinting stance). No other permissions.
- Panel behavior: background.js calls
  `chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true})` at
  top level inside a capability guard (same pattern as the omnibox block:
  the file must stay importable in plain Node) and again on
  `chrome.runtime.onInstalled` — the call is idempotent and persisted by
  Chrome, belt and suspenders.
- File moves (the "popup/" name is retired): `popup/popup-boot.js` →
  `sidepanel/boot.js` (still exactly one line: the embed flag);
  `popup/search-shell.js` → `sidepanel/search-shell.js` (content
  unchanged — its contract already forbids surface-specific references).
  popup.html, popup.js, popup.css are DELETED and `extension/popup/` is
  removed. Wherever earlier addenda say "popup-boot.js" or
  "popup/search-shell.js", read the new paths.
- sidepanel.html (extension/sidepanel/): page chrome only — header row
  (brand wordmark "玉篇", small, Batang/serif, jade accent, aria-label
  "Okpyeon"; right-aligned `#okp-actions` container; a nav slot for view
  tabs), searchbar with `#okp-input`, a view container holding one child
  container per registered view, with `#okp-results` + `#okp-status`
  inside the search view's container. Classic scripts via src, AFTER the
  markup, in load-bearing order: `boot.js` → `../content/content.js` →
  `search-shell.js` → `sidepanel.js`. No inline script (extension-page
  CSP), no type=module/defer/async (ordering).
- sidepanel.css: full-height flex column (html/body/app at 100% height).
  The search view's results area is the ONE scroll container
  (`flex: 1; overflow-y: auto; overscroll-behavior: contain`) — the
  no-nested-scrollbars rule from the embed layout addendum applies to the
  panel page. Width is FLUID (the user drags the panel edge; no fixed
  340px, no max-width on the app column). Carries its OWN
  prefers-color-scheme rules with the same variable names as the panel
  palette (the shadow root's tokens don't reach the outer page) — same
  approach popup.css used.
- sidepanel.js (the surface bootstrapper — the popup.js equivalent the
  multi-surface contract reserves for each surface) owns two declarative
  registries, mirroring the badge-registry philosophy:
  - `SIDEBAR_VIEWS`: array of `{key, label, title, mount(container, ctx),
    onShow(), onHide()}` (mount required; lifecycle hooks optional; `key`
    unique, becomes a CSS modifier). Each view gets a dedicated container
    created once; switching views hides/shows containers (display toggle)
    and fires onHide/onShow — views are NEVER destroyed/rebuilt on switch,
    so search state (input, results, breadcrumb trail, scroll) survives
    visiting another view. `ctx` passes `{embedApi, shell}` so future
    views can drive lookups. Ships with EXACTLY ONE entry, `search`, whose
    mount wires `__okpyeonSearchShell.init` (respecting the shell's
    per-page singleton: init once, never re-init on view switches).
  - Nav tabs for the views render ONLY when the registry holds two or
    more entries — with one view there is NO visible nav, and adding
    "saved" or "settings" later means adding ONE registry entry, which
    makes the nav appear by itself. A disabled entry renders dimmed with
    a title; an absent entry renders nothing.
  - `HEADER_ACTIONS`: carried over from popup.js verbatim — same entry
    shape `{key, label, title, enabled (bool or () => bool), onClick}`,
    same render-into-`#okp-actions` function, ships EMPTY with the
    commented "saved" example updated to sidebar context.
  - Boot sequence: determine the initial query as `?q=` (tab mode) OR the
    worker's pending query (panel mode, see below) — `?q=` wins if both
    exist — then `init({input, results, status, autofocus: true,
    initialQuery})`. Exposes `globalThis.__okpyeonSidebar =
    {viewRegistry, actionRegistry, renderNav, renderActions, showView}`
    for the harness.
- Pending-query handshake (omnibox → panel, race-free pull model, no
  storage permission): background.js keeps a module-level `pendingQuery`
  (string or null). New message type `{type: "getPendingQuery"}` returns
  `{ok: true, query}` and CLEARS it (read-once). The sidepanel
  bootstrapper sends it once at boot before shell init. The handler is a
  pure-ish exported function like the others so Node tests can drive it.
- Omnibox retarget: `onInputEntered(text, disposition)` now (1) sets
  `pendingQuery = text`, (2) calls `chrome.sidePanel.open({windowId})`
  SYNCHRONOUSLY in the handler. The Enter gesture does NOT survive an
  awaited `chrome.windows.getCurrent()` (verified on real Chrome
  2026-08-17: open() rejects and the fallback fires) — so open() must be
  the first async call in the handler, and the worker must already hold
  the window id: a module-level `focusedWindowId`, seeded via
  `chrome.windows.getLastFocused` at module evaluation (the worker
  re-evaluates on every wake, and omnibox keystrokes wake it well before
  Enter) and kept fresh by `chrome.windows.onFocusChanged` (ignoring
  WINDOW_ID_NONE, which means focus left Chrome). chrome.windows needs
  no permission. If the panel API is missing, the id is still null, or
  open() rejects, fall back to the previous tab behavior with url =
  getURL("sidepanel/sidepanel.html") + "?q=..." respecting disposition
  (currentTab → tabs.update; otherwise tabs.create, active only for
  newForegroundTab) — and clear pendingQuery first (the tab path carries
  the query in the URL; a stale pending query must not leak into a later
  panel open). `searchUrl()` retargets to the sidepanel path. The
  sidepanel page must work opened as a normal tab (this fallback and dev
  convenience).
- Repeat omnibox searches while the panel is OPEN (ADDENDUM fix,
  user-reported 2026-08-17): the boot pull only covers a cold panel — an
  already-open panel never re-asks, so a second `hj` query sat unread
  (and, being read-once storage, would have re-run on the NEXT panel
  open). The handshake gains a push half; read-once stays central
  (pendingQuery is only ever cleared by getPendingQuery):
  - Worker: after open() RESOLVES, poke live panel pages with
    `chrome.runtime.sendMessage({type: "pendingQueryChanged", windowId:
    focusedWindowId})`, errors swallowed — the rejection when no page is
    listening IS the cold-open case, where the boot pull takes over.
  - Panel: installs a `chrome.runtime.onMessage` listener (guarded,
    real-runtime only). On pendingQueryChanged: if the message carries a
    windowId, the page knows its own (cached from
    `chrome.windows.getCurrent` at boot, guarded), and they differ →
    ignore (the poke was for a panel in another window). Else pull
    getPendingQuery again; null/empty → no-op (another panel won the
    read-once race, or the poke was stale); non-empty → write the query
    into the input AND drive the shell's immediate search (the shell's
    search does not write input.value itself).
  - The panel's message handler must be reachable on `__okpyeonSidebar`
    (e.g. `handleWorkerMessage(msg)`) so the harness can drive it
    without a real chrome.runtime. Harness checks: poke with a primed
    query updates input + results; poke with nothing pending changes
    nothing; a windowId mismatch is ignored.
- Focus rules (ADDENDUM fix, user-reported 2026-08-17): the panel input
  autofocuses ONLY when the panel boots with NO initial query — the
  icon-click open, where the user's next act is typing into the panel.
  When the initial query came from anywhere else (the worker's pending
  query after an omnibox search, or a ?q= deep link) the input must NOT
  be focused: the user just typed elsewhere and a focus grab hijacks
  their next keystrokes (observed: typing meant for the address bar
  landing in the panel input). The poke path (pendingQueryChanged on an
  already-open panel) must never focus or select the input either — it
  updates value and runs the search, nothing more. In short: autofocus
  iff the resolved initial query is empty, and no other code path
  focuses the input.
- Escape: the panel is NOT closed by the browser on Escape — the old
  popup limitation is retired with the popup. Escape during IME
  composition must still not trigger a search (existing search-shell
  behavior, unchanged).
- Wiki links: no change needed — `WIKI_TABS_DIRECT` keys off IS_EMBED,
  so the sidepanel page gets direct `chrome.tabs.create({active:false})`
  automatically.
- Harness: test-page/embed.html is REWORKED into the sidebar harness
  (same fake-worker fixture block, inlined verbatim from index.html;
  replicated sidepanel markup; real boot chain at the new paths; fake
  runtime additionally answers `getPendingQuery`). All existing embed
  checks are kept or ported; new checks cover: views registry (register
  a dummy second view → nav appears; switching hides/shows containers
  and fires onShow/onHide; search state survives a switch away and
  back), header actions on the sidepanel page, pending-query boot pull,
  `?q=` deep link still working, and the single-scroll-container
  invariant. index.html (selection popup) must stay untouched and green.
- Future-proofing (noted, NOT built): rendering in-page selection lookups
  into an open sidebar is a later feature and needs only a new worker
  message plus a `searchFor()` call on this page — nothing in this
  section may be built in a way that precludes it.

## Reading navigation (ADDENDUM)

User-directed (2026-08-18): the accent-colored readings on card heads look
clickable and must be. Two navigations, both pushed as ordinary drill-down
views (crumbs, cached scroll, cycle handling all standard):

- On CHAR card heads, every eum syllable in the eumhun line (구슬 옥 → the
  옥) and every syllable on a readings-only line becomes a nav chip
  opening the READING VIEW for that syllable — the same homophone list a
  single-syllable selection opens, crumb labeled with the syllable. The
  hun part (구슬) is NOT clickable.
- On WORD card heads, the hangul (옥편) becomes a nav chip opening the
  hangul lookup of that word — the multi-spelling selector view when
  homographs exist, the word view otherwise. Crumb label follows the
  canonical-crumb rules (the hangul is the view's identity here).
  (REVISED, user-reported 2026-08-18): when MULTIPLE spellings exist the
  chip must always land on the selector view, even clicked from one of
  those spellings' own cards — the selector is the point of the click,
  so neither the orient-in-place rule nor the drill-down path's
  single-word resolution may swallow it. The pushed view's identity is
  the hangul (e.g. `hangul:사과`), distinct from any single spelling's
  word view; re-clicking while already ON that selector view orients as
  usual. Single-spelling words keep the plain word view and the orient
  rule.
- Eumhun display (REVISED, user-chosen): the hun is NOT accent-colored —
  it renders in the normal foreground, and only the clickable eum keeps
  the accent. One color rule everywhere the eumhun pairing appears on
  card heads; the word-body eumhun chips and reading rows keep their
  existing styling.
- One shared internal primitive does both: fetchLookup(text) (the cached
  drill-down path) + the normal view push; no new worker traffic types.
- Affordance: keep the accent color, add the nav hover treatment
  (underline) and keyboard activation (role=button/tabindex, Enter/Space
  — the makeNavRow idiom). Identical in normal and embed modes.
- Reading-list ROWS are unchanged (the whole row already navigates to
  the char). Eumhun chips on word bodies are unchanged (they scroll to
  the component card).
- The sidebar's 玉篇 brand wordmark is also clickable (user-directed —
  the name is itself an entry, Yupian): click fills the search input
  with 玉篇, runs the search, and shows the search view — the saved-row
  openInSearch primitive. It becomes a real button (plain-styled, focus
  ring, Enter/Space native), aria-label "Okpyeon: look up 玉篇". Applies
  to the sidepanel page only (the in-page popup has no wordmark).
- Harness: checks in BOTH harnesses — eum click opens the reading list
  with the right candidates and crumb, back returns with scroll restored;
  readings-only syllable click works; word-head hangul click opens the
  hangul view (spelling selector where applicable); keyboard activation;
  a chip for a syllable with no homophones still renders a sane view
  (the reading view handles empty candidate lists already).

## QWERTY-to-hangul input (ADDENDUM)

User-directed (2026-08-18): typing Latin letters as if on the 2-set Korean
(Dubeolsik) layout finds the hangul — `toddlf` finds 생일. 한영타 변환,
deterministic, no data files.

- New pure ES module `extension/dubeolsik.js` (no chrome.*, like
  lookup.js): `qwertyToHangul(text)` → the composed hangul string. Key
  map: the standard Dubeolsik layout (q=ㅂ w=ㅈ e=ㄷ r=ㄱ t=ㅅ y=ㅛ u=ㅕ
  i=ㅑ o=ㅐ p=ㅔ a=ㅁ s=ㄴ d=ㅇ f=ㄹ g=ㅎ h=ㅗ j=ㅓ k=ㅏ l=ㅣ z=ㅋ x=ㅌ
  c=ㅊ v=ㅍ b=ㅠ n=ㅜ m=ㅡ; shifted Q=ㅃ W=ㅉ E=ㄸ R=ㄲ T=ㅆ O=ㅒ P=ㅖ;
  any other uppercase letter behaves as its lowercase key). Composition
  is the standard IME automaton: choseong/jungseong/jongseong assembly
  via the Unicode syllable formula, compound vowels (ㅗ+ㅏ=ㅘ etc.),
  compound finals (ㄹ+ㄱ=ㄺ etc.), and final-consonant handoff when a
  vowel follows (toddlf → 생일, not 샹딜). Jamo that never complete a
  syllable emit as bare jamo characters.
- Applied in `lookup(text, data)`: when the trimmed text matches
  /^[A-Za-z]+$/ (within the existing length cap), convert and run the
  NORMAL lookup on the conversion. The ok response then carries
  `converted: {from, to}`. A Latin query matches nothing by construction
  today, so the conversion is unconditional for pure-Latin input — no
  ambiguity handling needed.
- Surfaces: the user's typed input is NEVER rewritten. The renderer uses
  `converted.to` as the search context (srcText) when present, so the
  root view and crumbs show 생일, which is the visible cue for what the
  conversion produced. `buildOmniboxSuggestions` applies the same rule,
  so `hj toddlf` suggests 생일's entries (suggestion `content` stays the
  canonical searchable string).
- Tests: Node coverage of the automaton (table spot checks, compound
  vowels and finals, final handoff, shifted doubles, bare-jamo tails,
  mixed/non-Latin input NOT converted) plus a real-data smoke
  (lookup("toddlf") → the 생일 word match) and omnibox coverage. The
  shared harness fixture blocks (kept byte-identical) answer ONE canned
  conversion (e.g. "gkrtod" → the 학생 fixture response with
  `converted`) so the embed harness can assert the renderer's srcText
  swap; everything else stays Node-side.

## Corner seal (ADDENDUM)

The jade 玉篇 seal (낙관 style: vertical-rl, bordered, slightly rotated,
--seal color tokens, 68px) marks EMPTY PAPER in the sidebar, bottom-right
of the view. Evolved through user iterations; binding rules as of
2026-08-18:

- ONE RULE, all three views (.view--sealed set at mount; REVISED
  2026-08-18, user-directed — the earlier empty-state-only .view--blank
  mechanism on search is RETIRED): the seal is shown only when it FITS.
  After every render, and on window resize (debounced), each view
  measures the space between its content's bottom edge and the view
  bottom and toggles .view--roomy at a ~230px threshold. The seal is
  visible only on .view--sealed.view--roomy, fading via an opacity
  transition. Content can therefore never overlap it (the original
  user-reported failure: folder bands striped it and row text sat on top
  of it), and an empty view shows it by construction.
- Measurement measures CONTENT, not stretched containers: the saved view
  takes the max bottom of its in-flow children (its list is
  content-sized); the settings view takes the max bottom of the
  settings-body's CHILDREN (the body itself is a stretched flex
  scroller, whose own box always reaches the view bottom); the search
  view takes the max bottom of the results container's children (the
  shadow host and the status line). The search view has no render hook
  into the renderer, so it watches the host: a ResizeObserver on the
  results container's children (a childList MutationObserver enrolls the
  host when mount creates it) plus the shell's onState callback, both
  funneled through one debounced update.
- Layering: each .view is position:relative + isolation:isolate; the seal
  is the view's ::after at z-index -1 (behind content, above the page
  background — isolation is what keeps the page background from covering
  it). pointer-events none, no selection, not announced by screen
  readers.

## Saved words + settings (ADDENDUM)

User-directed (2026-08-17): a saved-words list with folders and Anki
export, plus the settings view arriving with its first real settings.
Decisions: one folder per item; Chrome-bookmarks save UX (instant save +
an anchored bubble to move/remove); clicking a saved row opens the full
card in the search view; saved items are IDENTITY-ONLY references joined
against live data at read time (no snapshots — duplicates structurally
impossible; every saved item corresponds to exactly one data entry).

### Storage

- chrome.storage.local; manifest permissions become
  `["sidePanel", "storage"]`. Nothing else; no unlimitedStorage, no sync.
- The WORKER is the single writer. Every surface uses worker messages;
  worker writes go through one serialized promise queue (read-modify-write
  races are impossible by construction).
- Key `okpSaved`, schema v1:
  `{v:1, folders:[{id, name}], items:[{id, kind:"word"|"char", key,
  folderId, addedAt}]}` — `key` is the canonical spelling/glyph. Folder
  `f0` "Saved" always exists and cannot be deleted or renamed to empty;
  deleting another folder moves its items to `f0`. Item identity is
  (kind, key); toggling an existing identity removes it. Ids: `f<n>` /
  `i<n>` from monotonic counters stored in the state.
- Key `okpSettings`, schema v1:
  `{v:1, defaultFolderId, anki:{wordFront, wordBack[], charFront,
  charBack[]}}`. Field tokens — word: "hanja" | "hangul" | "defs";
  char: "char" | "eumhun" | "readings" | "defs" | "lvl". Defaults:
  defaultFolderId "f0"; wordFront "hanja"; wordBack ["hangul","defs"];
  charFront "char"; charBack ["eumhun","defs"]. If the default folder is
  deleted the setting resets to "f0".

### Pure module extension/saved.js (ES module, no chrome.*, like lookup.js)

All logic lives here, Node-testable; background.js is read-state → pure
fn → write-state glue. Exports (state in, new state out, never mutate):
`normalizeSavedState(raw)`, `normalizeSettings(raw)` (defaults +
version fill), `toggleItem(state, kind, key, defaultFolderId, now)` →
`{state, saved, item?}`, `checkKeys(state, keys)` → map keyed
`"c:<key>"` / `"w:<key>"`, `createFolder(state, name)` / `renameFolder` /
`deleteFolder` (refuses f0; moves items to f0) / `moveItems(state, ids,
folderId)` / `removeItems(state, ids)`, `resolveExportSelection(state,
{ids?, folderIds?, all?})` → item list, `joinItems(items, data)` →
display rows (word: hangul, glosses, rare; char: eumhun, readings,
glosses, lvl; an entry missing from data → `{missing:true}` row), and
`buildAnkiTsv(joinedRows, settings)` → string, and
`buildCsv(joinedRows, folders)` → string (Export formats below).

### Export formats (ADDENDUM — user-directed: offer both)

- ANKI (`.txt`): header directives `#separator:tab`, `#html:false`, and
  `#tags column:3` (ADDENDUM — user-approved: folders carry into Anki as
  tags), then Front TAB Back TAB Tag per item. Front/back shaped by the
  anki settings; back fields joined with " · "; definitions rendered as
  a numbered "1. …; 2. …" string over ALL glosses. The tag is the item's
  folder name with every whitespace run replaced by "_" (Anki tags
  cannot contain spaces); buildAnkiTsv therefore takes the folders list
  (`buildAnkiTsv(joinedRows, settings, folders)`). Any field containing
  tab, newline or double quote is CSV-style quoted with doubled quotes;
  missing rows are skipped and counted.
- CSV (`.csv`): a full-data spreadsheet, independent of the anki
  settings. Header row + RFC-4180 quoting. Fixed columns: kind, key,
  hangul, eumhun (joined "하늘 천, …"), readings, definitions, level,
  folder (name), added (ISO date). Missing rows are skipped and counted
  the same way.

### Worker messages (join the existing router; handlers exported for Node)

`savedGet` → `{ok, folders, items}` with items PRE-JOINED via joinItems
(worker data cache; same join pattern as buildFullCompounds).
`savedToggle {kind, key}` → `{ok, saved, item?, folderId?, folders}` —
folders ride along so the save bubble needs no second round-trip.
`savedCheck {keys:[{kind,key}]}` → `{ok, saved:{"c:國":true, ...}}`.
`savedRemove {ids}` / `savedMove {ids, folderId}` / `folderCreate {name}`
→ `{ok, folder}` / `folderRename {id, name}` / `folderDelete {id}` /
`settingsGet` → `{ok, settings}` / `settingsSet {patch}` → `{ok,
settings}` (shallow-merge patch, then normalize) / `savedExport {ids? |
folderIds? | all?, format:"anki"|"csv"}` → `{ok, tsv, count, skipped,
filename}` (`tsv` carries the file body for either format; filename ends
`.txt` for anki, `.csv` for csv; format defaults to "anki"). Without
chrome.storage every handler answers `{ok:false, error:"storage
unavailable"}` — surfaces treat that as "feature absent", never as an
error to display. addedAt = Date.now() in the worker.

### Save affordance (content.js, every surface)

- New declarative CARD_ACTIONS registry (BADGES philosophy): entries
  `{key, when(m) → false|true, build(m) → element}`; exposed as
  `__hanjaHover.cardActionRegistry`. First entry: "save".
- A star button (☆ resting / ★ saved; classes `.save` / `.save--on`,
  `aria-pressed`) on char card heads (buildCharCard) and word card bodies
  (fillWordBody — the ACTIVE spelling's m). Placed in the `.head` flex row
  before the Wiktionary link; house interaction pattern (own listeners,
  stopPropagation on mousedown/click, Enter/Space activation).
- Saved-state: stars render HIDDEN, then one BATCHED `savedCheck` per
  render pass (all keys in the rendered view, one message) reveals and
  sets them. A `{ok:false}` answer leaves every star hidden for that
  render — graceful on old workers and bare harnesses.
- Click: optimistic flip, then `savedToggle {kind, key}`; revert on a
  failed response. kind/key: char → canonical glyph; word → canonical
  spelling of the active body.
- SAVE BUBBLE (Chrome-bookmarks UX): a successful SAVE (not unsave) opens
  one bubble anchored to that star, inside the shadow root: "Saved to"
  + a folder `<select>` (options from the toggle response's folders;
  change = `savedMove` immediately) + a Remove link (toggle off; star
  reverts; bubble closes). The select's LAST option is "New folder…"
  (ADDENDUM — user-directed): choosing it swaps the select for an inline
  name input with create/cancel; create sends `folderCreate {name}` then
  `savedMove {ids:[item.id], folderId}` to the new folder, and the select
  returns showing the new folder selected (append the created folder to
  the local options); cancel restores the select to the previous folder.
  A failed create shows the worker's error inline and keeps the input. Dismissed by clicking anywhere outside it,
  by Escape, or by starting another card interaction; one bubble at a
  time; unsaving never shows a bubble. Escape rule: while a bubble is
  open, Escape closes ONLY the bubble — the normal-mode popup-hide
  Escape handler must check bubble state first; in embed mode Escape
  does nothing else anyway.
- Star sync (REVISED, user-reported 2026-08-18 — supersedes the earlier
  "no storage.onChanged in content.js" line): stars must stay true across
  surfaces. A stale star inverts the toggle's meaning (clicking ☆ on an
  already-saved word unsaves it, and re-saving loses the folder), so
  content.js installs ONE guarded `chrome.storage.onChanged` listener
  (real chrome.storage present; area "local"; key okpSaved) that
  re-checks the identities of currently rendered stars (the existing
  batched savedCheck path, debounced ~100ms) and applies the results.
  Covers the in-page popup and the sidebar's cards alike. Bare harness
  pages have no chrome.storage, so the handler must be exposed for
  tests (e.g. `__hanjaHover.applySavedChange()`) and the listener wiring
  skipped; harness checks drive the handler directly: toggle an identity
  through the fake store, fire the handler, and the rendered star flips
  without a re-render.

### Sidebar: saved view (extension/sidepanel/saved-view.js, view 2)

Classic script loaded after sidepanel.js; self-registers via
`__okpyeonSidebar.registerView({key:"saved", label:"Saved", ...})` — the
nav appears by itself. Page-chrome DOM styled by sidepanel.css (NOT the
shadow renderer; no level chips in rows — secondary text carries the
eumhun/hangul instead).
- Top bar: folder filter select ("All" + each folder with counts), New
  folder (inline name input), Rename/Delete controls for the selected
  folder (Delete confirms and moves items to f0; f0 offers no delete).
- List, GROUPED BY FOLDER (ADDENDUM — user-directed): with the filter on
  "All", items render under folder header rows; a header row carries a
  CHECKBOX + disclosure triangle + folder name + count, and its checkbox
  selects/deselects every item in that folder (indeterminate when
  partially selected — batch selection works at both the folder and the
  item level). Folders COLLAPSE/EXPAND (user-directed): clicking the
  header outside its checkbox toggles the folder; collapsed folders hide
  their item rows but keep their count visible and their checkbox fully
  functional (batch actions on a collapsed folder work unchanged).
  Collapse state is page-session-local: default expanded, held while the
  panel stays open, reset on a fresh open. A single-folder filter renders
  that folder's band over its rows (REVISED below; it was a flat list).
  A global select-all checkbox operates on the current filter either way.
- Empty folders and folder selection (ADDENDUM 2026-09-01, user-reported):
  showing a folder is not gated on its contents. Every folder renders as
  a band, under All and under its own filter, in folder order, whether or
  not it holds items; an empty band shows the "This folder is empty."
  line under it. With nothing saved at all the bands still render, with
  the "Nothing saved yet" hint once above them. (Bands had rendered only
  around items, so emptying the last folder made every folder disappear
  and one save brought them all back; there was also no way to select
  and delete an empty folder.) An empty band's checkbox works: a folder
  checkbox selects the folder and every item in it; f0's selects its
  items only, since the default folder is never deleted, and it is
  disabled only while f0 has nothing to select. Unchecking an item takes
  its folder out of the selection. With folders checked, the actions
  bar's Delete takes them too: the confirmation is one sentence per part
  (the item-count line, then each folder in the toolbar's own delete
  copy, with its moves-to-f0 count when the folder holds items not
  themselves being deleted), and confirming removes the items first and
  then deletes the folders through folderDelete, so a mixed selection
  deletes both. A checked folder counts as a selection: no action widens
  to the whole filter while one is checked, and Move and Export stay
  inert with no items picked. The count slot says "N folders selected",
  after the item count when both apply. Clearing select-all clears the
  folders too. Rename and the toolbar's per-folder Delete are unchanged.
- Item rows = checkbox + primary text (word spelling / char glyph) +
  secondary (hangul or eumhun) + first gloss, `.missing` styling and a
  "no longer in the dictionary" note for missing rows.
- Row click (outside the checkbox) → set `#okp-input.value` to the key,
  `controller.search(key)`, `showView("search")`.
- Actions bar: "Move to…" folder select, Delete, Export — all act on the
  checked set; nothing checked = the current filter (All = everything;
  revised 2026-12-31: for Export only, see "Move and Delete wait for a
  checkbox").
  Delete requires an INLINE two-step confirmation ("Delete N items?" →
  confirm/cancel buttons in place; no window.confirm). (Verbiage ADDENDUM,
  user-directed: the batch action says "Delete"; the save bubble's link
  keeps "Remove" since it unsaves rather than deletes. Internal
  ids/classes keep the remove naming.) Export opens an
  inline FORMAT choice: "Anki" or "CSV" (see Export formats). Download:
  Blob + `<a download>` click, filename from the worker, then revoke.
- `onShow` refreshes via `savedGet`; a guarded `chrome.storage.onChanged`
  listener (real runtime only) refreshes while visible, so saves made
  from pages appear live.
- Empty state: one short line pointing at the star on cards, above the
  folder bands (see the empty-folders addendum above).

### Sidebar: settings view (extension/sidepanel/settings-view.js, view 3)

- `SETTINGS_SCHEMA`: declarative array rendered generically — a future
  setting is ONE entry, and the page is EXPECTED TO GROW (user-directed):
  entries carry a `group` string and the renderer emits a heading per
  group in schema order, so new settings slot into existing sections or
  open new ones with zero renderer changes. Entry: `{key (dot-path into
  settings), group, type: "select" | "checkset" | "folder-select",
  label, options:[{value, label}], default}`. folder-select resolves its
  options from `savedGet` folders at render time. New setting TYPES (a
  future toggle, text field, etc.) are added by extending the one
  control-builder switch — nothing else may special-case a setting.
- Rendered controls write through `settingsSet` immediately (no save
  button); `onShow` re-reads settings and folders.
- About block (ADDENDUM 2026-08-31, user-directed): the settings view
  ends with ONE static footer, the only non-schema block the page
  allows, a single sentence in the about-line format Okpyeon shares
  with its sibling app Etymikon: "Okpyeon <version>. Data from English
  Wiktionary, CC BY-SA. GitHub ↗" (the link label is GitHub, not
  Source, user-directed). The version comes from the manifest when
  chrome.runtime is reachable; the harness and staging replicas have
  no chrome.*, so they render the line with no number, which the
  harness pins. Renders after the groups, inside the seal-room
  measurement.
- Shipping entries — group "Saving": "By default, newly saved items go to"
  (user-reworded 2026-09-01 from "By default, save new items to")
  (wording user-directed: the bubble can override per save) (folder-select,
  key defaultFolderId); group "Anki export": "Word cards: front" (select
  hanja/hangul), "Word cards: back" (checkset hanja/hangul/defs),
  "Character cards: front" (select char/eumhun), "Character cards: back"
  (checkset char/eumhun/readings/defs/lvl).

### Searchbar + omnibox while on another view

Typing in the global searchbar (any input event) while the active view is
not "search" switches to the search view first. `applyPendingQuery` (the
omnibox poke path) also calls `showView("search")` — an omnibox search
must never land invisibly behind the saved or settings view.

### Harness + tests

- BOTH fixture blocks (test-page/index.html and embed.html, kept
  byte-identical to each other) gain the same minimal in-memory saved
  store answering every new message type against fixture data (join
  simplified to fixture fields; savedExport returns a real TSV built from
  the fixture store so the download check has content to assert on).
- embed.html checks: stars render + batched single savedCheck + toggle +
  revert-on-failure; bubble (opens on save only, folder select moves,
  Remove unsaves, outside-click and Escape dismiss, one at a time);
  saved view (grouped list render incl. folder-header checkboxes with
  indeterminate state and missing-row note, collapse/expand — item rows
  hidden, count visible, folder checkbox still selects the collapsed
  folder's items — folder create/filter/
  rename/delete-moves-to-f0, select-all on filter, move, remove with the
  two-step inline confirm (first click arms, cancel disarms, confirm
  removes), empty-folder bands under All and under their own filter with
  the hint above the bands at zero items, the empty band's live checkbox,
  select-and-delete of an empty folder with its confirmation, f0 never in
  the folder delete set, a mixed selection deleting items then folders,
  row click lands in search view with the card rendered,
  export format chooser with both file bodies asserted via the download
  anchor, live refresh on a simulated change); settings view
  (group headings, schema-rendered controls, immediate persist,
  folder-select options, defaults); nav shows 3 tabs; search state
  survives visiting both views; searchbar auto-switch.
- index.html: a small set of star checks in normal (selection popup)
  mode, including bubble-Escape-leaves-popup-open.
- Node: saved.js pure coverage (normalize/migration, toggle identity,
  folder CRUD incl. f0 protection and default-folder reset, move/remove,
  selection resolution, join incl. missing, TSV format + quoting,
  settings normalize/patch) and worker handler seams (storage-absent
  answers; exported handler shapes).

## Romanized search (ADDENDUM)

User-directed (2026-08-18): typing romanized Korean finds the hangul —
`gukmin` OR `gungmin` finds 국민. Architecture: forward-generate at build
time (hangul → RR is deterministic), never invert at runtime. Pure-Latin
typed queries run BOTH interpreters (Dubeolsik and romanization); when
both survive, BOTH result sets render, preferred first by frequency.
This section supersedes the QWERTY addendum's `converted` response field:
`interpretations` (below) replaces it everywhere.

### Data (pipeline/build.py)

- New RR module: decompose hangul to jamo, then THREE forms per string
  (ADDENDUM — user-raised: the per-jamo form is RR's own Article 8):
  - NAIVE: RR letter rules per syllable, positional (initial ㄱ=g, final
    ㄱ=k; initial ㄹ=r, final ㄹ=l), no cross-syllable changes: 국민 →
    gukmin.
  - TRANSLITERATION (Article 8): one fixed letter per jamo regardless of
    position (ㄱ=g, ㄷ=d, ㅂ=b, ㄹ=l, ㅅ=s always; no sound changes; no
    positional logic): 국민 → gugmin, 좋다 → johda, 먹는 → meogneun,
    값 → gabs. These four are additional BINDING anchors.
  - OFFICIAL: apply the standard's sound-change rules across syllable
    boundaries FIRST, then romanize: nasalization, liquid assimilation
    (ㄴㄹ adjacency → ll), palatalization (ㄷㅌ before 이/히), the ㅎ
    rules (aspiration merger; ㅎ before a vowel drops), and linking
    (연음). Tensification is NOT marked (per the standard).
  - BINDING anchor pairs, asserted in the build's verify step (all from
    the standard's own examples): 백마 baengma, 신문로 sinmunno, 종로
    jongno, 왕십리 wangsimni, 별내 byeollae, 신라 silla, 학여울
    hangnyeoul, 알약 allyak, 해돋이 haedoji, 같이 gachi, 좋고 joko,
    놓다 nota, 잡혀 japyeo, 낳지 nachi, 국민 gungmin (naive gukmin).
- Emit `extension/data/rr.json`:
  `{v:1, words: {rr: [hangul...]}, syllables: {rr: [syllable...]}}` —
  every byHangul key and every reading-index syllable under ALL THREE
  forms, deduped (identical forms collapse), word values sorted
  most-frequent first, sort_keys, deterministic across runs.
- Frequency bucket: words.json entries gain `f` (integer 0-9, 0 = most
  frequent, log-scaled from the hermitdave ranks the build already
  loads; absent = unranked). Deterministic; the ONLY change to existing
  data files (hanja.json and variants.json must emerge byte-identical).
- DATA-LICENSE.md: rr.json is a transform of existing sources, no new
  attribution.

### Runtime: interpreters and the input-channel rule

- Interpretation runs ONLY for free-typed user input: the search shell's
  typed path, the omnibox, `?q=` deep links, and the pending query. Every
  internal navigation (reading/homophone clicks, eum chips, saved-row
  opens, drill-downs, crumb jumps, the wordmark) requests a LITERAL
  lookup. Mechanically: the lookup path takes an `interpret` flag set
  only by the typed entry points; content.js's navigateTo/fetchLookup
  and all programmatic searches stay literal. Interpretation must never
  depend on string shape alone.
- Two generators for an interpreted Latin query. Gate (REVISED — the
  original letters-only gate made separator stripping unreachable):
  after trimming, the query must contain at least one A-Z letter and
  consist only of letters, hyphens, apostrophes, and internal spaces
  (/^[A-Za-z][A-Za-z' -]*$/ with a letter present); existing length cap.
  The Dubeolsik generator receives the RAW text (separators are not
  Dubeolsik keys and simply break composition, which the dictionary
  filter absorbs); the romanization generator receives the normalized
  form:
  1. DUBEOLSIK: qwertyToHangul → normal lookup. Validity = the
     dictionary filter (no composition gate).
  2. ROMANIZATION: normalize (lowercase; strip hyphens, apostrophes,
     spaces), expand a BOUNDED variant set — v1 list, deliberately
     short: (a) as normalized; (b) leading consonant devoiced (k→g,
     t→d, p→b, one variant each when applicable); (c) oo→u; (d) "sh"
     before a vowel → "s". Combinations capped at 8 variants total.
     Look each up in rr.words and rr.syllables; every candidate hangul
     runs the NORMAL lookup (word path or single-syllable reading path).
- Merge: interpretations that yield zero matches are dropped. One left →
  render as today. Two left → matches of both, preferred group first.
  PREFERENCE: best (lowest) `f` among each side's word matches wins;
  reading-list vs reading-list compares each side's BEST candidate
  cwCount (the max over its candidates — the index's first slot is
  arbitrary among compound-saturated chars, so "top candidate" is not
  meaningful);
  a word interpretation beats a syllable-only one; remaining ties →
  Dubeolsik first. The response carries
  `interpretations: [{kind: "dubeolsik"|"rr", from, to, start}]` where
  `start` is the index in `matches` where that group begins; present
  whenever interpretation produced the results (single or dual).
- buildOmniboxSuggestions: same generators and ordering; suggestions
  deduped by canonical content; suggestion `content` stays the canonical
  searchable string.

### Rendering and labeling (no menu may assert an unchosen reading)

- ONE interpretation: root identity and crumbs use the converted hangul
  (unchanged from the QWERTY addendum's behavior).
- TWO: the root view's identity and crumb label are the TYPED TEXT (the
  multi-match-root rule: no single canonical exists), so the trail reads
  `su › 女` whichever group was entered. Each group is introduced by a
  slim divider naming its mapping: `su → 수` for rr, `su → 녀 (keyboard)`
  for dubeolsik (the "(keyboard)" suffix appears only in the dual case).
  Inside a group, cards and list headers keep their normal labels
  ("15 hanja read 수"). No divider in the single case.
- renderCurrentView must support TWO reading-list matches in one view
  (today it assumes at most one); generalize before wiring dividers.
  Drill-downs from either group are ordinary navigation with standard
  crumbs, cache, and cycle handling.
- Group PREVIEW cap (ADDENDUM, user-reported: 수's 102 rows buried the
  녀 group): in MULTI-GROUP views only, a reading-list group renders its
  top 5 candidates plus one nav row `Show all N ›` (house nav-row
  affordance) that pushes the syllable's FULL reading view as an
  ordinary drill-down (crumb typed › syllable; back restores both
  groups). Groups at or under 5 candidates render whole, no row.
  Single-group views and every directly reached reading view stay
  complete and uncapped (the homophone browser's contract is
  unchanged).

### Tests

- Build verify: the binding anchor pairs; a determinism double-run;
  hanja.json/variants.json byte-identical to before.
- Node: rr-map consumption over schema-exact inline fixtures; variant
  expansion (bounded, each rule, cap honored); the merge matrix
  (dubeolsik-only, rr-only, both, neither); preference rule (f compare,
  cwCount compare, word-beats-syllable, dubeolsik tiebreak);
  interpretations shape incl. `start`; literal flag (interpret absent →
  Latin query returns empty as before the QWERTY feature? NO — literal
  means no interpretation: a Latin literal lookup returns empty);
  omnibox merge and dedupe. Real-data smokes: gukmin AND gungmin →
  국민; kukmin → 국민 (variant); toddlf → 생일 (unchanged); su → both
  수 and 녀 with 수 first; a literal navigateTo-style lookup of "su" →
  empty.
- Harness: shared fixture blocks (byte-identical) gain a mini rr map and
  a canned dual response; embed checks: dual groups render with dividers
  in preference order, root label = typed text, drill from the SECOND
  group and the crumb reads typed › entity, back restores both groups,
  single-interpretation rendering and labels unchanged, internal
  navigation (a homophone click) never re-interprets. index.html:
  fixture parity only (selections are never Latin).

## Card section convention (binding, all features)

User-directed (2026-08-18): every card section — existing and future —
is ONE self-contained unit: a single `appendX(card, m)` function with a
single call site in the card build, reading only its slice of the match
(plus settings through one enabled-predicate). No other code may know a
section exists. Moving a section is moving its call; removing it is
deleting its call; disabling it is one predicate. Rationale: the shell
(surfaces, saved words, settings, navigation, harness) should stay
reusable for a possible future app around a different language, without
building a speculative language-abstraction layer now. New sections MUST
follow this; existing sections are brought into line opportunistically
when touched, never in a big rewrite.

Normative section inventory (user-directed 2026-08-18, the "sections"
refactor): char cards are exactly appendCharHead (big glyph +
eumhun/readings line + badges + card actions + wiki link),
appendVariantNote, appendGlosses, appendMadeOf, appendFoundIn,
appendCompounds. The note renders inside the head's meta box, so
appendCharHead returns that box and the build hands it to
appendVariantNote; that return value is all one char-card section ever
knows about another. Word cards are appendWordHead, appendGlosses,
appendCharChips (the per-character eumhun chips, this card's
component-character list), appendSpellings (the homograph selector),
and appendUsedInRow. appendSpellings takes the card state instead of
one match, because its slice IS the group of spellings and the chips it
builds are what a swap restyles. Two word-card regions stayed outside
the convention: the hedge banner and the "Component words" region
(renderParts) are re-rendered from state on every spelling swap rather
than built once. The "Component hanja" region is view-level, not a
section: the card build makes an empty box, and renderCharRegions
decides across all cards which char card lands in it. Reading cards,
group dividers, and list views are view-level, NOT card sections, and
stay outside this convention.
Predicates: every section calls its enabled-predicate with settings from
ONE shared sectionSettings() accessor, which returns null until the
first real toggle ships (predicates return true on null); populating
that accessor is the entire plumbing left for the first toggle. The
refactor that established this was behavior-zero by contract: no CSS
renames, no DOM changes, byte-identical rendered card HTML.

## Character decomposition (ADDENDUM)

User-directed (2026-08-18): character cards show what a character is made
of (依 = 亻 + 衣), one level deep, behind a collapsed row. Source:
BabelStone IDS (public domain per its file header; chosen over
CHISE/cjkvi-ids for license, maintenance — cjkvi-ids has been static
since 2019 — and fidelity to modern glyph forms). Decisions ratified
with Jesse: expandable not always-present; the row sits AFTER the
definitions and BEFORE the compounds section; trigger styled like the
word-card used-in row (quiet, no accent color on the words, glyphs at
full text color); radical variant forms alias to their parent character;
character cards only; no level chips on part rows.

### Data source (pipeline)

- `https://www.babelstone.co.uk/IDS.TXT` alias
  `https://www.babelstone.co.uk/CJK/IDS.TXT`, cached as
  `pipeline/cache/babelstone-ids.txt` (UTF-8 with BOM, CRLF, ~3.3 MB).
  Format: `U+xxxx<TAB>char<TAB>seq...` where each sequence is
  `^IDS$` optionally followed by `(SOURCETAGS)`; a line may carry
  several tab-separated sequences for different regional forms, and a
  final `*note` field. Tag letters may be bracketed (`(G[V][B])`,
  `([G][T])`) for the virtual source forms the file's section 9
  describes; a bracketed letter counts as that tag.
- Decompositions are emitted for hanja.json characters only. The
  runtime never asks about anything else, and the other 88k IDS entries
  would be dead weight in the file.
- Sequence pick per character: prefer a sequence whose tags include K;
  else one whose tags include G or with no tag; else the first. (克 has
  `⿱十兄$(GHTJKPV)` and `⿱古儿$(X)`: pick 十+兄.)
- License: the file's header explicitly waives copyright and permits any
  use. DATA-LICENSE.md gains a decomp.json section quoting that basis
  and crediting Andrew West / BabelStone. No copyleft admixture: this
  was the deciding reason BabelStone won over the GPLv2 CHISE data.

### Build rules (binding)

- Flatten: strip IDC layout characters (U+2FF0–U+2FFF), the variation
  indicator 〾, and ASCII; what remains, in sequence order, is the part
  list. Layout/bracketing is NOT stored; the card's own glyph shows the
  arrangement.
- Sequences containing the mirror ⿾, rotation ⿿, or subtraction ㇯
  operators: drop the decomposition (affects 2 chars in our set).
- Placeholders `{n}` (unencoded components): substitute the IDS fragment
  from the file's own header table, recursively. If a `？`
  (unrepresentable) remains anywhere after substitution, drop the
  decomposition for that character.
- Skip-through (renderability): any part above the BMP (codepoint >
  U+FFFF) is replaced by its own picked decomposition, recursively,
  depth-capped at 6; if it cannot be fully reduced to BMP parts, drop
  the decomposition. BMP parts (including CJK Strokes block and radical
  blocks) are considered displayable.
- Dead-end expansion (user-directed 2026-08-18): a part with no card of
  its own (after aliasing) is replaced by its OWN parts when every
  resulting piece carries a card, recursively, same depth cap: 雔 has no
  card and splits into 隹 + 隹, so 雙 shows 隹 + 隹 + 又. All-or-nothing
  by design: a split that would introduce even one new inert piece
  teaches less than the whole glyph (虫 must never become 中 plus
  strokes), so such parts stay as they are. Graphically-true splits into
  single-stroke characters (罒 as 囗 + 丨 + 丨) are accepted; a curated
  blocklist was considered and deferred until a real card annoys.
- Radical aliasing: a display glyph maps to a TARGET dictionary
  character when one exists: NFKD over the Kangxi Radicals and CJK
  Radicals Supplement blocks, plus a pinned hand table for
  non-normalizing forms (at minimum 亻→人, 訁→言, 釒→金, 𥫗→竹,
  𤣩→王, 氵→水, 忄→心, 扌→手, 犭→犬, 衤→衣, 礻→示, 刂→刀, 灬→火,
  ⺌→小, 艹→艸, ⺼→肉, ⺝→月, 罒→网, ⻏→邑, 阝→阜, the three the IDS
  file's own section 7 names: 糹→糸, 飠→食, 牜→牛, and the Radicals
  Supplement forms Unicode gives no NFKD decomposition, targets read off
  the Unicode names: ⺂→乙, ⺄→乙, ⺆→冂, ⺈→刀, ⺊→卜, ⺕→彐, ⺗→心,
  ⺻→聿; ⺀ stays unaliased, it has no single parent). The DISPLAY glyph
  stays as written in the IDS (the card shows 亻, not 人); the alias
  affects only the reading/click target.
- Aliasing runs BEFORE skip-through, and an aliased part above the BMP
  takes its TARGET as the display glyph. Correction (Agent A, verified
  against the source): 𥫗 and 𤣩 are above the BMP and are their own
  whole IDS (`^𥫗$`), so under skip-through-first every bamboo and jade
  character would have been dropped instead of showing 竹 and 王. The
  same case pins three more aliases, without which their characters
  drop: 𩙿→食 (57 chars: 飯 館 飮), 𠆢→人 (38: 今 全 余 食), 𦥑→臼
  (11: 學 覺 興). The remaining above-BMP blockers are stroke shapes
  (𠃌 𠃊 𠃍 𠄌) and 𧘇, the bottom of 衣, which have no parent character
  to alias to, so their characters still drop.
- Visibility rule: a character's decomposition is emitted only if it has
  ≥ 2 parts AND at least one part resolves (directly or via alias) to a
  dictionary character. Stroke-soup splits of simple characters (匕 =
  乚 + ㇒) and fully-opaque splits are suppressed; the card then simply
  has no Made of row, exactly like an atomic character.
- Substantiality rule (user-directed 2026-08-18): additionally, at least
  one part must carry Unihan kTotalStrokes >= 2 (checked on the display
  glyph and its target). Rationale: every glyph is trivially made of
  strokes, so a split of nothing but single strokes carries no
  information, and cardedness alone does not filter it because Korean
  tradition gives some strokes dictionary entries (丶 점 주 let 心 =
  curve + dots through). Drops ~36 primitives (心 戈 竹 舟 小 川 寸
  numerals), every one an atom whose correct pedagogy is no row. The
  alias table must be right FIRST: 上 and 尹 fail only when their
  supplement forms (⺊ ⺕) miss their aliases.
- Emit `extension/data/decomp.json`:
  `{v:1, parts: {char: [[g], [g,t], [g,null,n], [g,null], ...]}}` where
  `g` is the display glyph, `t` the dictionary character its row opens
  (omitted when g itself is the target and is in the dictionary), and
  `n` a short English name (first clause of Unihan kDefinition) present
  only for reading-less parts that have one. Slot 2 is null for every
  reading-less part; the row is 2 long when Unihan has no definition to
  name it with (correction, Agent A: 455 of the 1,215 reading-less rows,
  e.g. the strokes ㇒ ㇂ and shapes like 龴, have no kDefinition at all,
  so `[g,null,n]` alone could not express them, and `[g]` already means
  "clickable, target is g"). A row is therefore clickable if and only if
  its length is 1 or its slot 2 is a string. Only characters passing the
  visibility rule appear. sort_keys, deterministic across runs.

### Binding anchors (build verify step)

- 依 → [亻(→人), 衣]; 國 → [囗, 或]; 明 → [日, 月]; 或 → [戈, 口, 一];
  克 → [十, 兄] (K-form pick); 誨 → [訁(→言), 每] (alias);
  乾 → [十, 早, 乞] (skip-through of 𠦝 = ⿱十早);
  疑 → [匕, 矢, 龴, 疋] (skip-through of 𠤕 = ⿱匕矢; 龴 is a
  reading-less shape row);
  飮 → [食, 欠] and 學 → [臼, 爻, 冖, 子] (above-BMP aliases 𩙿 and 𦥑
  supplying the display glyph).
- ABSENT (no entry): 無 (placeholder {56} substitutes to ？), 乙 and 一
  (atomic). Verified against the file: 無 is `^⿱{56}灬$` with `{56}` =
  ？ in the header table, 乙 is `^乙$` and 一 is `^一$`, so both flatten
  to a single part and fail the visibility rule. Agent A verifies each absence reason against the source
  before asserting, and extends the anchor set if a rule above turns
  out to bind differently than expected — SPEC updated to match, never
  silently diverged from.
- Negative invariants over the whole emit: no part above the BMP, no
  `{`, `？`, IDC, or operator character in any list, no entry with
  fewer than 2 parts, no entry violating the visibility rule.

### Runtime

- background.js getData loads decomp.json as the FIFTH file, same lazy
  cache, with a guard (shape check; on failure the feature is absent,
  lookups still work). Char lookup responses gain `parts` when the
  character has an entry.
- `parts` row shape (Agent B, recorded here because the emitted rows are
  not what the renderer receives): the worker JOINS each row against
  hanja.json, because the content script has no access to it and there is
  no message type that would give it one. A clickable row becomes
  `{g, t, hun, eum, gloss}` (`g` display glyph, `t` the character the row
  opens, the rest the TARGET's first eumhun pair and first gloss); a
  reading-less row becomes `{g}` or `{g, name}`. A row whose target has no
  hanja.json entry degrades to `{g}`, so a click can never land nowhere. The
  reading falls back to `readings[0]` when the target's `eumhun` list is empty
  (或 reads 혹 with no hun recorded), so such a row is never a bare gloss.
  Char `parts` and word `parts` (component words) are disjoint by kind and
  read by different sections.
- Part clicks are ordinary LITERAL navigation to the target character
  (input-channel rule: never interpreted), with normal breadcrumbs and
  view caching. Reading-less parts are not clickable.

### Renderer (content.js, both surfaces, char cards only)

- Placement: after the definition list, before the Compounds label.
- Collapsed (default on every card build, no persistence): one row,
  `Made of 亻 + 衣 ›` — "Made of" and the chevron in the quiet
  used-in-row style, the glyphs at full text color, plus-signs between.
  The row lists the DISPLAY glyphs in IDS order.
- Expanded (tap anywhere on the row; chevron flips): part rows in the
  compound-row format directly under the trigger, pushing the compounds
  down. A part with a target renders glyph + the target's eumhun +
  short gloss + chevron and navigates on tap. A reading-less part
  renders greyed: glyph + its `n` name when present, no chevron, inert.
- Word cards are unchanged. Characters without an entry show no row.
- MODULARITY (user-directed): the whole section is ONE self-contained
  unit — a single `appendMadeOf(card, m)` in the appendCompounds style,
  called from exactly one place in the char-card build, reading `parts`
  off the match and nothing else. No other code knows the feature
  exists. Moving the section is changing the one call site; removing it
  is deleting the one call. The function's first act is a single
  enabled-predicate check (`decompEnabled(settings)`, default true, no
  UI in this release); surfacing a settings toggle later is ONE
  SETTINGS_SCHEMA entry plus nothing — the predicate already reads it.
  The harness asserts the single-call-site property (grep-level check:
  one call, one definition).

### Tests

- Node: parse/pick/substitute/skip-through/alias/visibility as pure
  functions with inline fixtures; anchor assertions against the real
  emitted decomp.json; determinism (double build byte-identical).
- Harness (both fixture blocks, byte-identical): char card shows the
  collapsed row with correct glyph sum; expand reveals rows; alias row
  (亻) navigates to 人 with crumb; reading-less row inert; atomic char
  has no row; word card unchanged; collapsed again after re-navigation.
  The fixture character is 靴 (`[["革"],["亻","人"],["乚",null,"hidden"],
  ["㇒",null]]`), the one shape that carries all four row kinds. The
  single-call-site check reads content.js over fetch, so it needs the
  repo served over http:// and reports itself skipped on file://.

## Recomposition (ADDENDUM)

User-directed (2026-08-18): the upward mirror of decomposition. A
character used as a part in other characters gets a "Part of N
characters" row; component-only characters (辶: no compounds, no words)
finally have card content. Binding architectural property, user-raised:
recomposition is DERIVED, never stored. There is no reverse list in any
data file and no build step; the worker computes the index from
decomp.json at runtime, so any change to a decomposition (pipeline edit,
dead-end rule change, alias change) changes the Part-of lists on the
next worker start with no other work. A test pins the derivation (the
index is a pure function of the decomp table it was built from).

### Worker

- Lazily built, module-cached index in the readingIndex style: scan
  decomp.parts once, crediting each row's TARGET (the aliased character:
  an 亻 row credits 人), deduped per containing char. Cleared with the
  data cache.
- Char matches gain `foundInCount` (omitted when 0, usedInCount style).
- New message type `{type:"foundIn", char}` returns the full list as
  `{ok:true, chars:[...]}`, ranked: by each containing character's
  cwCount descending (the existing "how much Korean this unlocks"
  signal), ties by codepoint for determinism. Each entry carries what
  the reading-list rows need (char, hun, eum, gloss, lvl when known).
  The incoming char is NFC-normalized and variant-mapped like any lookup
  input. Ranking and the hanja.json join happen per query, so the cached
  index itself stays a function of decomp.json alone.
- The character itself never appears in its own list; a char containing
  the same part twice (雙 contains 隹 twice) appears ONCE in that part's
  list.

### Renderer (char cards only, both surfaces)

- One self-contained `appendFoundIn(card, m)` per the card section
  convention: single call site, reads `foundInCount` plus its predicate.
- Placement: directly after the Made of row (identity block), before
  Compounds.
- Collapsed row: "Part of N characters ›" in the used-in row's quiet
  style. Tap navigates (usedIn style, NOT in-place expansion: lists run
  to hundreds for common radicals) to a `foundin:<char>` view titled by
  the part, rows in the homophone-browser format (glyph, eumhun, level
  chip, muted rare), each an ordinary literal drill-down. Crumb label
  "Part of". Cached per view, scroll restored, no re-query on back.
- Long lists use the reading-view pagination/preview conventions, which
  for this view means UNCAPPED: the cap exists only where several lists
  share one view, and a Part-of view always shows exactly one list.

### Tests

- Node: index derivation from an inline decomp fixture (incl. alias
  crediting, dedupe of twice-used parts, self-exclusion, ranking rule);
  DERIVATION pin: rebuild the index from a mutated copy of the table and
  assert the lists follow the mutation; real-data smokes: 人's list
  contains 依; 辶's list is non-empty and contains 道; 隹's list
  contains 雙 once.
- Harness (fixture blocks byte-identical): row renders with the count;
  tap opens the view with ranked rows and crumb; drill-down from a row;
  back restores without re-query; a char used nowhere shows no row;
  word cards unchanged; single-call-site check for appendFoundIn.

## Native Korean words (ADDENDUM 2026-08-31, design settled by mockups)

One settings toggle, "Korean word search", default OFF. Off is
byte-identical to today on every surface: no pill row, no native data
loaded, no new sections, no response-shape additions consumed. Every
rendering site below sits behind one settings predicate
(`nativeEnabled`), per the card section convention.

### native.json

```json
{ "version": 1,
  "maxLen": 5,
  "rr": { "haneul": ["하늘"] },
  "words": { "하늘": [ { "pos": "noun", "glosses": ["sky", "heaven"] } ] } }
```
- `rr` (ADDENDUM 2026-08-31, QA fix: `haneul` found nothing while the
  mistype `gksmf` worked): every headword indexed under every form
  pipeline/rr.py emits for it, the same recipe as rr.json's words half.
  Values are arrays of headwords sorted LEXICOGRAPHICALLY (native
  entries carry no frequency scores; the order only has to be
  deterministic). The map lives here, NOT in rr.json: rr.json stays
  Sino-only and byte-identical, so the Sino path never pays for native
  romanization data, and the map loads exactly when native.json does,
  with no extra fetch.
- Keyed by hangul. The value is an array: one entry per part of speech
  (POS homonyms merge senses within their entry; distinct POS stay
  distinct entries). `maxLen` is the longest key's syllable count.
- Build filters (the bar is quality, NOT frequency — a cutoff was
  measured and rejected): kaikki Korean extract, `lang_code` ko; POS
  whitelist noun/verb/adj/adv/intj/det/pron/num/classifier; headword is
  hangul-only; no form TAGGED `hanja` and no `hanja` head-template arg
  (a hanja form means Sino-Korean, words.json territory). The Sino
  test is the tag, NOT the presence of Han characters: a native word
  may carry a rare untagged transcription (사랑's 思郞, tagged
  "sometimes") that must not disqualify it. Senses tagged
  alt-of/form-of/no-gloss are redirects, not definitions; senses
  tagged obsolete/archaic/dated are skipped too, which is correctness
  as well as quality (서울 has a dated common-noun sense "capital",
  and without the skip the proper-noun exclusion would not keep 서울
  out). Max 3 glosses per entry, full strings, never cut (the
  no-truncation rule applies). Proper nouns (`name`) excluded.
- Deterministic emit (sort_keys), own file, NOT merged into words.json:
  the Sino lookup path must never pay for it.
- Verify anchors: 하늘 present with a sky gloss; 사랑 present with a
  love gloss; 먹다 present (verb); 국민 ABSENT (Sino); 서울 ABSENT
  (proper noun); count logged and sane (shipped: 15,527 headwords /
  1.19 MB; the looser 2026-08-31 prototype measured 16,331, and the
  verify band is 12,000..22,000); maxLen matches the longest key.
- DATA-LICENSE.md: same source (English Wiktionary via kaikki.org,
  CC BY-SA); one line, no new licensing.

### Loading and the request flag

The worker stays stateless about the toggle: requests carry
`"native": true` when the client's toggle is on, and only flagged
requests may touch native.json. The file joins the worker's lazy
per-file cache and is loaded on the FIRST flagged request that needs
it, never at startup, never for unflagged requests (build a harness
check on that: unflagged lookups make no native.json fetch). A fetch
failure degrades THAT request to an empty native table and clears the
cache slot, so a later flagged request retries; it never fails the
whole lookup.

### Lookup semantics

- Flagged lookup responses gain `"nativeMatches": [ { "kind":
  "native", "word": "하늘", "pos": "noun", "glosses": [...] } ]`,
  parallel to `matches` and empty-omitted. Existing match shapes are
  unchanged — toggle-off responses are byte-identical to today's.
- Span resolution (selection popup): the Sino resolver runs first and
  is AUTHORITATIVE for the span when it succeeds; nativeMatches then
  joins on that resolved hangul span. Stretches the Sino resolver left
  uncovered get a native-only greedy longest-match pass under the same
  span rules (bounded by `maxLen`, josa stripping reused), so
  selecting 하늘이 finds 하늘. The native pass has a 2-syllable floor:
  single syllables remain the reading-browse channel, exactly as for
  Sino lookups. Han-run selections join native on each Sino word
  match's hangul reading (selecting 舍廊 carries the 사랑 native
  entry), because the hanja-led card's Same sound section is fed from
  the same response and no other channel supplies it. Conjugation is
  NOT deconjugated (documented gap: verbs/adjectives are reachable
  from typed search and exact-form selection only).
- Ordering: nativeMatches lists spans in text order, native.json entry
  order within a word, one match per (word, pos). For interpreted
  queries it is the flat union across interpretations in preferred
  order, deduped by (word, pos); per-interpretation grouping is not
  preserved, and a native-only hit keeps its interpretation alive with
  empty `matches`.
- Typed queries (search shell, omnibox, ?q= deep links): interpreters
  (Dubeolsik, RR) run exactly as today; each interpretation consults
  both tables when flagged. Internal navigation stays literal (the
  input-channel rule), including native drill rows.
- Romanization candidates (ADDENDUM 2026-08-31, QA fix): a flagged
  lookup's RR interpreter draws candidates from the merge of rr.json
  and native.json's `rr` map, per query variant, so the spelling-habit
  expansion reaches native headwords too. A candidate only the native
  map offers behaves like any native-only interpretation (it survives
  with empty `matches`). Unflagged lookups never read the map; rr.json
  stays Sino-only so its cost stays off the Sino path.
- LEAD RULE (the popup and every card-rendering view): the lead
  identity is the best non-rare hanja spelling; else the native entry;
  else the rare hanja. So 無理 and 家長 lead unchanged, 사랑 leads
  native, 하늘 renders the native card where today nothing renders.
  The rule is PER GROUP, and a native lead replaces its group's word
  card rather than preceding it. The whole-view native shortcut (the
  view keyed "native:<hangul>") applies only when the entire lookup is
  one such group; a view holding anything else (하늘 beside a hedged
  사랑) composes per group, so no native headword is ever dropped.
- HEDGE RETIREMENT: when nativeMatches is non-empty and every hanja
  spelling is rare, the native card leads and the rare-homograph
  banner does NOT render — the muted rare row in Same sound states
  what the banner used to guess. The banner (and today's behavior
  entirely) remains when the toggle is off, and for all-rare hangul
  with no native entry.

### Rendering

- Native card: headword, POS chip, NATIVE marker (house label style,
  jade tint), glosses list, Same sound section, "Wiktionary ↗" to
  https://en.wiktionary.org/wiki/<hangul>#Korean. NO star in v1 (saved
  words have no native key namespace yet — the star is absent, not
  disabled). No derived-words section in v1 (needs a derivation-link
  build step that does not exist). Sections that would be empty do not
  render, per the existing convention.
- Same sound section: label "Same sound", collapsed nav rows at the
  END of the word body, immediately after the used-in row's position.
  On a hanja-led card: one row per native entry (hangul, NATIVE tag,
  first gloss). On a native-led card: one row per hanja spelling
  (hangul, spelling in parens, first gloss, rare rows muted with the
  superscript marker). Tap pushes the other card as its OWN view with
  a breadcrumb — never an in-place swap. Native view key:
  "native:<hangul>"; crumb label: the hangul itself.
- The spelling chip row is UNTOUCHED: hanja spellings only, current
  population (2+ hanja spellings), current styling. Explicitly
  rejected: native as a chip, whisper cards, disclosure rows.
  Char cards are untouched entirely.

### Sidebar and omnibox

- Scope pills render under the search box ONLY while the toggle is on:
  "All words" then "Hanja only", default first, title-attribute
  tooltips "Includes native Korean words" and "Sino-Korean entries, as
  before". All words is the default (user-directed 2026-08-31 QA:
  turning the toggle on IS choosing the wide dictionary, so "Hanja
  only" is the narrowing act);
  the scope RESETS to All words whenever the panel opens and is sticky
  within a panel session. The Hanja-only scope renders exactly today's
  results; the toggle-off state remains the byte-identical one.
- Cross-scope hint: in Hanja scope only (All is a strict superset),
  when the query has native matches, a quiet row after the results
  (or under the empty-state seal): "1 native word in All words" /
  "N native words in All words", with the nav chevron. Tap switches
  the scope FOR THAT QUERY. Never an auto-switch.
- Omnibox, toggle on: the omnibox IS the All words search, remote.
  Suggestions draw from the All-scope result set, native entries
  marked "native" in the dim text (where hanja entries show school
  levels), non-rare-first ordering; picking a suggestion deep-links to
  that card (literal); raw enter opens the panel with the query IN All
  words scope. The Hanja reset governs fresh opens only; an
  omnibox-handed query carries its scope explicitly. Toggle off:
  omnibox unchanged.
- Handoff mechanics (as landed): the `getPendingQuery` response may
  carry `"scope": "all"` beside `query`, read-once together; the
  tab-fallback deep link carries `&scope=all` on sidepanel.html's URL.
  The omnibox flow reads the raw stored settings record's
  `nativeWords === true` (cached per keystroke, because
  onInputEntered cannot await storage without losing the user
  gesture); everywhere else the toggle travels as the per-request
  `native` flag set by the client.
- Settings schema entry (exact copy, user-adjusted 2026-08-31 QA for
  plain language): title "Native Korean word search", description
  "Adds native Korean words to the dictionary. Search shows all words,
  and highlighting a native word on a page shows its meaning." One
  schema row, default off.

### Tests

- Build: the anchors above; determinism; native.json absent from the
  toggle-off runtime path is a runtime concern, not a build one.
- Node: flag gating (unflagged request shapes byte-identical); span
  rules incl. josa-stripped native-only spans and Sino-span
  authority; lead rule matrix (non-rare hanja / native / rare-only /
  native-only); hedge retirement conditions; omnibox merge order;
  real-data smokes: 하늘 → native card data, 사랑 → native leads with
  舍廊 in sameSound, 무리 → 無理 leads, toggle-off 사랑 → hedged as
  today.
- Harness (fixture blocks byte-identical, mini native table): toggle
  off renders byte-identical DOM on a native-contested fixture; pills
  render/switch/reset-on-open; hint row wording and tap-switches-scope;
  popup lead rule for the four cases; Same sound rows both directions,
  drill pushes a view with "native:" key and hangul crumb, back
  restores; native card has NO star and no empty sections; unflagged
  path never requests native.json; single-call-site checks for the new
  section functions.

## Romanized search v2 (ADDENDUM 2026-08-31): function-based, maps retired

Supersedes the map-based clauses of the romanized-search addendum. The
maps kept failing by omission (native words absent, a guard stripping
a field only the worker touches, inflected forms unrepresentable), and
each failure was the same species: the map lacked a string a function
would have computed. Decided with Jesse across this QA session.

- PARITY RULE (the point of v2): a pure-Latin typed query is
  de-romanized into hangul candidate STRINGS, and each candidate then
  behaves exactly like typed hangul: same resolver, same segmentation,
  same native-table rules, same input-channel restrictions. Romanized
  input can do whatever hangul input can do, no more and no less
  (mushihaesseo resolves 무시 the way typing 무시했어 does;
  deconjugation stays out of scope for BOTH scripts).
- Forward RR moves to JS: extension/rr.js, a port of pipeline/rr.py
  producing the same forms family (naive, official with the standard
  sound changes, the Article 8 transliteration, the ambiguity
  readings). Anchored in node tests by the same pairs the build used:
  국민 gungmin, 종로 Jongno, 같이 gachi, 좋고 joko, 신라 Silla,
  한라산 Hallasan, 학여울 Hangnyeoul, 좋아 joa. One implementation of
  the phonology, in the language that runs it.
- The inverse generator is GENEROUS BY DESIGN and the dictionary is
  the gate: the same rule the Dubeolsik channel has always had (no
  validity gate; garbage matches nothing). It branches on letter
  segmentation ambiguities (ae/oe/eu/ui/ng, doubled consonants),
  sound-change preimages (nasalization, liquids, aspiration merger,
  palatalization, liaison), and the pinned spelling-habit variants
  (kukmin, guk-min, oo to u, sh to s), so its acceptance set is a
  SUPERSET of v1's maps plus expansion. Forward verification NEVER
  gates candidates at runtime (user-directed: a gate would drop the
  deliberate habit forgiveness). Forward forms are used for two
  things only: RANKING (a candidate whose forms contain the query
  exactly ranks above a habit-loosened one; remaining ties follow the
  existing frequency rules) and TESTING (below).
- Bounds: the existing 20-relevant-char input cap, plus SPEC-pinned
  generator caps (branch width and total candidates) chosen so the
  worst garbage input degrades by truncation, never by hanging; the
  caps are test-pinned.
- Completeness test (replaces map determinism as the safety story): a
  round-trip property test over every words.json byHangul key and
  every native.json headword: for each form in forms(word), the
  generator's candidates for that form include the word. Runs in node
  against the real data files.
- Deletions: rr.json (file, emit, load, guardRr), native.json's `rr`
  block (emit and the guardNative field), the map-merge path in
  lookup.js, and the mini rr maps in the test-page fakes and staging
  pages, which import rr.js and the generator instead. pipeline/rr.py
  retires with the emits once its anchors live in node.
- Unchanged: the response shape (interpretations still carry
  kind "rr" with from/to/start), the multi-interpretation rendering
  rules (su still shows 수 and 녀, 수 first), the Dubeolsik channel,
  the native flag semantics, and the input-channel rule.
- CANDIDATE COLLAPSE (ADDENDUM 2026-08-31, QA follow-up: labels follow
  the content, and fragments never pollute). Each surviving candidate
  is classed by dictionary coverage. Class A: the whole candidate is
  ONE dictionary unit (a byHangul key, a native headword on a flagged
  request, or a single syllable with a reading list). Class B: covered
  end to end by word/native entries (무시하다 flagged: 무시 word plus
  native 하다). Class C: partial. The interpretation's matches come
  ONLY from candidates of the best class present (A beats B beats C);
  within that class candidates merge under the existing dedupe rules,
  EXCEPT that class C merges only the candidates achieving the maximal
  covered-syllable count, so a fragment can never add matches a better
  candidate lacks (mushihada must never surface 아다, the splinter
  뭇이하다's suffix read, beside the legitimate 하다). An ambiguous
  romanization renders EVERY maximal parse (inclusive, user-directed:
  the romanized typist, unlike the hangul typist, chose no
  segmentation), ordered by ANCHORED COVERAGE (the covered syllables
  before the first uncovered one) then by match frequency, because a
  parse is judged before the words it found: one that skips the
  query's head is a worse reading of the input, and among equally
  anchored parses the common word is the likelier intent. So
  balgyeonhaesseo leads with 발견했어's 發見 (anchored 2) over the
  ㄺ-cluster splinter 밝연해써's 沿海 (anchored 0), and gungminmyeo,
  where both parses anchor equally, leads with 國民 over the rare
  窮民 on frequency. The frequency key is the same best-f comparator
  the interpretation preference rules use; unranked and native-only
  contributions compare as worst, and remaining ties keep the
  generator's own deterministic order. The full pool ranking is
  therefore: tier, best frequency among whole-word readings of the
  query (gungmin leads with 국민, not the rare surface reading 궁민),
  word-bearing before native-only, then the class-C keys above. `to`
  is the pool's best candidate for classes A and B, and for class C it
  is the TYPED text itself: srcText derives from `to`, and a partial
  parse has no canonical hangul spelling (the multi-match-root rule
  generalized), so mushihaesseo roots as what was typed while 무시하다
  roots as the hangul. The response shape is untouched. Pinned
  regressions (real data): flagged mushihada resolves to/srcText
  무시하다 with 無視 leading and native 하다 but never 아다; flagged
  mushihaesseo roots as typed and leads 無視 (anchoring beats the
  splinter's commoner 理解); balgyeonhaesseo renders both parses with
  發見 before 沿海 and roots as typed; gungminmyeo leads 國民 with
  窮民 still rendered; haneul roots 하늘; gukmin, gungmin and kukmin
  root 국민; su and toddlf unchanged.

## Sibling Sino readings (ADDENDUM 2026-08-31, design settled by mockups)

One quiet line on char cards showing the same Sino root's sound in
Japanese and Mandarin beside the card's eum, so a learner who knows
any of the three languages can ground the other two. On'yomi ONLY,
never kun: on'yomi is the Sino reading, the sibling of the eum; kun
is a native gloss, the analog of the hun the card already shows in
Korean. Two independent default-off toggles; off is byte-identical.

### sino.json

```json
{ "version": 1,
  "chars": { "樂": {
    "ja": [["ガク", "악"], ["ラク", "락"]],
    "zh": [["yuè", "악"], ["lè", "락"]] } } }
```
- Per char, per language: an array of `[reading, eum]` pairs, capped
  at TWO, emitted in display order (alignment is baked at build time;
  the runtime never sorts). `eum` is the aligned Korean reading when
  the aligner resolved it, else `""`; unaligned readings trail
  aligned ones. A language key is omitted when it has no readings; a
  char is omitted when neither language does. Deterministic emit.
- Coverage (as built; the spike's 2,121 predated one fix): ja tier 1
  covers 2,157 chars (94.0% of m, 86.4% of h) — the jōyō table's
  kyūjitai column is EMPTY on some rows (說 值 稅 among eight), so
  tier-1 coverage must also hop through Unihan kZVariant, which the
  說 anchor exists to catch. Kun-only jōyō chars (串 丼 咲, 77 of
  them) correctly have NO ja entry, since there is no Sino sound to
  show. Tier 2 adds 1,409 non-jōyō chars (31 m, 92 h, 728 a, 558 r).
  zh covers 9,249 chars (97.7%) via kMandarin plus kXHC1983. Emitted:
  0.4 MB, 9,249 chars.

### Build

- Sources: the jōyō table (cached as ja-wiki-joyo-kanji.wikitext, CC
  BY-SA like the MOE tier scrape; parse new AND kyūjitai forms — the
  old-form column maps straight onto our canonical chars — with
  on'yomi as the katakana tokens of the readings cell; parse through
  html.unescape, five chars ship as hex entities: 児 舎 奨 麦 晩;
  parenthesized restricted readings are real jōyō readings and stay
  in the set, trailing unless the corpus promotes them); Unihan
  kMandarin / kXHC1983 / kHanyuPinlu AND kZVariant (cached,
  attributed; kZVariant is REQUIRED in the bridging path because
  variants.json lacks glyph-twin links like 説↔說, which silently
  orphan such chars from the bridge); the ja kaikki extract (cached;
  57,231 kanji words with kana as transliteration-tagged forms, 92%
  cleanly alignable; single-char entries leak dictionary reading rows
  as transliterations and MUST be excluded from the corpus); the ja
  frequency list (cached as ja_full_opensubtitles.txt; spike-measured
  WEAK: 34,504 badly tokenized entries, so it serves as ordering
  weight ONLY, never as an attestation gate).
- Japanese readings, two tiers, one mechanism:
  - The mechanism: align kanji words' kana against each char's
    candidate on'yomi with the regular transforms (sokuon contraction
    of ク/キ/ツ/チ, rendaku voicing k→g s→z t→d h→b/p, ハ行
    p-forms), preferring the common kana variant when Wiktionary
    lists several, weighted by word frequency where the list knows
    the word. Words that do not align (jukujikun: 今日) are skipped,
    never guessed.
  - Tier 1: jōyō chars keep the canonical jōyō on'yomi set, never
    dropped even when the corpus undersamples one.
  - Tier 2 (spike-set): beyond jōyō, a reading is attested by at
    least N=3 distinct aligned kaikki words, with NO frequency band
    (the planned top-K gate died in the spike: the list is too weak
    to gate on, and 醤油 itself is absent from it). Adds 1,409 chars
    (諜 勿 獅 莫 榴 隕 彗 among them; 醬 admitted with 4 words, which
    N=5 would wrongly lose). Tier-2 readings render identically.
- Mandarin readings: the set is kMandarin plus kXHC1983's
  alternatives; kHanyuPinlu corpus frequencies order within the cap.
- ORDER ALIGNMENT (the card's eumhun order is the master):
  - Japanese aligns by the COMPOUND BRIDGE: shared spelled words
    (音樂 is 音楽 through the variants map, canonical keys both
    sides) vote, weighted by word frequency, on which eum pairs with
    which on'yomi: 음악 uses 악 and おんがく uses ガク, so
    (악 ↔ ガク). Evidence only, no phonology.
  - Mandarin aligns by CORRESPONDENCE SCORING over initial and rime
    classes (ㄹ↔l, null-ㅇ↔y/w, palatalized ㄱ↔j beside plain ㄱ↔g/k,
    and the rest of a small class table that lives in the pipeline
    with its own anchors, not enumerated here). Ambiguous chars land
    in a curated override table with the NOT_RARE discipline: every
    override must fire or the build aborts.
  - Within a language: aligned readings first in eum order, then
    unaligned by corpus weight, then source order (jōyō table order /
    kMandarin first). Cap applies after ordering.
  - MANDARIN COMPOUND BRIDGE (ADDENDUM 2026-10-24, measured): the
    scorer cannot hear a polyphone whose readings share one Korean
    sound (大 dà and dài are both 대; 和 hé and huó both 화), so it
    often picked the rare one: 159 chars, 48 of them school-level,
    showed the less-used reading first (大 dài, used in 4 attested
    words, ahead of dà, used in 1,897). Mandarin now gets the bridge
    Japanese has: the Chinese entries of English Wiktionary (kaikki
    Chinese dump; each word's Mandarin Pinyin, canonicalized through
    variants.json) are split into per-char readings, and every
    words.json word they attest votes (eum at that position, reading
    at that position). An eum takes the reading it votes for when
    the winner has at least 3 votes and at least twice the runner-
    up; otherwise the scorer's pairing stands. Precedence: curated
    override, then the bridge, then the scorer. Unaligned readings
    order by attested usage across all Chinese words before corpus
    weight. An eum the card does not show (hanja.json readings carry
    dialect forms such as 大's 데 and 色's 섹 beside the eumhun) never
    takes a pairing: that is how 大 came to show dà aligned to 데.
    Anchors: 大 [dà 대] first; 和 hé first; 傳 chuán first; 樂
    unchanged (악 yuè, 락 lè); no zh pair names an eum outside the
    char's eumhun.
- Bridge and scorer expectations (spike-measured): 273 jōyō chars
  carry 2+ on'yomi (152 excluding restricted readings), of which 223
  are single-eum so pairing is trivial and only display order
  matters; of the 50 genuinely multi-eum, the bridge resolves 13
  fully and 32 partially (often legitimately: 金's 금 and 김 both use
  キン), 5 have no shared-word evidence. Mandarin: 147 school-level
  polyphones after tone-grouping; the scorer uniquely resolves 82.3%;
  the 26 tied chars (伯 似 兒 冒 券 堤 宿 尺 巷 思 折 提 於 暴 泊 and
  the rest) plus 行 seed the curated override table (NOT_RARE
  discipline: every override must fire).
- Verify anchors (spike-verified pairings): 學 ja [ガク] zh [xué];
  樂 aligned in eum order (악↔ガク via 音樂, 락↔ラク via 娛樂 /
  악↔yuè, 락↔lè); 惡 (악↔アク↔è, 오↔オ↔wù); 讀 (독↔ドク↔dú,
  두↔トウ↔dòu); 說 (설↔セツ↔shuō, 세↔ゼイ); 車 (차↔chē, 거↔jū on
  the zh side; ja follows the data); 行 (via curated override until
  2026-10-24, scorer-resolved since; same pairing)
  (행↔xíng, 항↔háng; the bridge alone cannot place 항, both its eums
  use コウ in Japanese); 串 has no ja entry. Property tests: the
  corpus's top reading is a jōyō reading for at least 95% of
  corpus-attested jōyō chars (spike measured 99.2%; the 13 exceptions
  are real minority usage like 銀河's ガ, plus diagnosed artifacts),
  exceptions reported. Bridge/scorer agreement, operational form as
  the spike proposed: both emit injective partial maps eum→reading;
  on chars where both align 2+ eums, composing them yields
  on'yomi↔pinyin pairs, and the mechanisms agree when no alternative
  pinyin scores strictly higher for that on'yomi under a direct
  ja↔zh correspondence check; ties tolerated; disagreements REPORTED
  for curation, never silently resolved (spike: 5 of 5 agreed).

### Loading and runtime

- Settings: two rows in a new "Character cards" group, both default
  off. Keys `jaReadings`, `zhReadings`. Copy (exact, user-adjusted
  for parity: both sentences share the anatomy "[reading], in
  [notation]", since on'yomi is a reading type and pinyin a notation,
  so the original parentheticals were doing different jobs):
  "Japanese reading" / "Shows the character's on'yomi reading, in
  katakana." and "Chinese reading" / "Shows the character's Mandarin
  reading, in pinyin."
- sino.json joins the worker's lazy per-file cache, fetched only on
  the first request flagged `sino: true` (client-set when EITHER
  toggle is on; the worker stays stateless about the toggles). The
  worker attaches per-char readings onto char matches in the
  attachDecomp pattern. `guardSino` passes EVERY schema field through
  (the guardNative lesson: a guard that rebuilds the object drops new
  fields in the one path only the real worker exercises), and a node
  test drives lookup through the guarded shape itself.
- Renderer: one section function, one call site, behind the
  predicates: a muted sub-line directly under the card head, before
  the glosses (mockup variant A): marker JP then the ja readings,
  separator, marker CN then the zh readings. Only enabled
  languages render; the line renders when at least one enabled
  language has data, half-width when one does; absent entirely
  otherwise (empty sections never render). Fixed order ja then zh.
  Markers (user-adjusted after live QA): bare uppercase JP / CN in
  the small-caps register, replacing the mocked 日 / 中, which read
  as content on a card full of han glyphs. Country codes chosen for
  recognition over the language codes ja / zh, with the caveat noted
  that pinyin is not mainland-specific; the correspondence tooltip
  carries the full story either way.
  Each reading carries a title tooltip naming its correspondence
  ("악 ↔ ガク ↔ yuè") when its eum tag is non-empty. Applies wherever
  char cards render (top-level, nested component cards, drill-downs),
  a step smaller on nested cards per the house pattern.
- Both toggles off: byte-identical rendering and requests, no
  sino.json fetch ever (harness-checked, the native.json pattern).
- Anki export: the "Character cards: back" checkset gains "Japanese
  reading" (token `ja`) and "Chinese reading" (token `zh`), always
  offered and default unchecked, independent of the jaReadings /
  zhReadings display toggles (the checkset is its own deliberate
  per-field choice: JP on the Anki cards without JP on every browsed
  card is a legitimate combination). A checked field emits the
  readings text alone, the display line's cap-two order with its
  separators and nothing else (no markers, no eum tags): on'yomi
  joined with the katakana middle dot (ガク・ラク), pinyin with a
  spaced middle dot (yuè · lè). A char with no readings in that
  language emits an empty field, never a placeholder. The export
  handler loads sino.json through the same lazy path ONLY when the
  charBack checkset carries `ja` or `zh`; an export with neither
  checked never fetches it, whatever the format. The CSV keeps its
  all-columns convention: `japanese` and `chinese` columns are always
  present, filled from the same gated load and empty when the gate
  stayed shut.

### Tests

- Build: the anchors and both property reports above; determinism;
  byte-identity of every other emitted file.
- Node: guardSino pass-through driven end to end; flagged shapes;
  unflagged byte-identity; attach logic; real-data smokes on the
  anchor chars.
- Harness (fixture blocks byte-identical, mini sino table): the four
  toggle states (off / ja only / zh only / both) against a
  two-language fixture char; polyphonic order matches the fixture's
  eum order; tooltips present exactly on eum-tagged readings; nested
  component cards carry the smaller line; no sino fetch while both
  toggles are off; single-call-site sweep for the new section
  function.

### Spike (ran 2026-08-31; this section carries its results)

All five gates answered; the numbers above are the spike's. One idea
died there: the Translingual extract carries NO readings at all (樂's
entry is radical-and-stroke trivia), so there is no sense-tagged
pinyin cross-check; kMandarin, kXHC1983, and kHanyuPinlu are the
complete zh source set.

## Phonetic components (ADDENDUM 2026-09-01, design settled by mockups)

The Made of section marks which part gives the character its sound:
the phonetic in a phono-semantic (형성) character. 請 is 言 + 靑, and
靑 is there for 청. One marked part per character, phonetic only.
Marking the semantic too (mockup B) was REJECTED: the data pins only
the phonetic; the semantic would be inferred as "the other part",
which is false on oversplit multi-part decompositions, and its
MEANING marker mostly restates the gloss on the same row. The UI
claims exactly what the build verified, and absence claims NOTHING:
an unmarked section never implies the character has no phonetic.

### Data rule (build)

- Candidate parts for a char: emitted decomp rows that resolve
  (directly or via alias target) to a hanja.json char other than the
  char itself. All eums of both sides participate (readings plus
  eumhun eums).
- Three detection tiers were measured, best tier wins per char:
  1. SERIES: char and part share a kPhonetic series number
     (Unihan_DictionaryLikeData inside the cached Unihan.zip;
     values are space-separated tokens, the leading digits of each
     token are the series id). Survives sound drift: 江 강 pins 工 공.
  2. EXACT: some eum of the part equals some eum of the char.
  3. FUZZY: onset and coda match, vowel free (㑂 방 pins 丙 병).
     Measured, then REJECTED by the spot-check below; it never ships.
- Spike-measured (2026-09-01, over the 9,178 chars with usable
  candidate parts): series pins 71.9%, exact-only adds 6.8%,
  fuzzy-only 1.9%, union 80.6%. By level: m 57.6% (correctly low,
  basic chars skew pictograph), h 77.6%, a 87.6%, r 82.0%. Where a
  char has both a series and an exact-eum part, they agree 97.4%.
- Spot-check outcome (ran 2026-09-01, 50-pin deterministic samples
  per tier, judged before the pipeline was written):
  - EXACT is ADMITTED: ~94% of the sample is genuinely
    phono-semantic (㑚 나 from 那, 俥 거 from 車, 鮟 안 from 安).
    Its three errors share one shape, a pictograph pinned to a
    single-stroke part whose Korean NAME is circular: 主 and 州 both
    "pin" 丶 (점 주 is named after 主), 樂 pins 幺 via its 요
    reading. Hence the STROKE RULE: a part whose target has Unihan
    kTotalStrokes 1 never pins, in any tier. That kills the 丶
    cases structurally; 樂 (幺 is 3 strokes) is a curated no-pin
    override. Kokuji pins (込 입 from 入, 凪 지 from 止) stand: no
    Chinese etymology exists, and the Korean eum really was taken
    from that part.
  - FUZZY is REJECTED: only ~40-50% of its sample is right, and the
    errors are systematic, not curatable: when the real phonetic is
    eum-drifted or oversplit out of the part list, fuzzy latches
    onto a semantically central part by sound coincidence (膏 고
    pinned 口 구 while the true phonetic 高 was split away; 要 요
    pinned 女; 熙 희 pinned 火). This also forgoes the gukja 乙
    pins (㐏 올), which were genuine but ride a dead tier.
  - Shipping detection is therefore: SERIES, then EXACT, both under
    the stroke rule, plus overrides. Expected coverage ~78% of
    decomposable chars (the spike's 80.6% union minus the fuzzy
    tier and the stroke-rule exclusions).
- One pin per char: if distinct part glyphs qualify, the best tier
  wins; still ambiguous within a tier, emit NO pin (35 such chars at
  the exact tier in the spike). A pinned glyph appearing twice in
  the part list pins the first occurrence.
- Curated override table in the NOT_RARE discipline, seeded with
  樂 -> no pin: every override must fire (change the computed
  result) or the build aborts. Overrides can force a part index or
  force no pin.

### Storage and runtime

- decomp.json gains a sibling map: `"phon": { "請": 1 }`, the char's
  pinned row INDEX into its own parts array. Emitted only for pinned
  chars. Build-validated: every index in range and its row clickable
  (resolves to a dictionary char), so file and index cannot drift
  (the rare-flag lesson).
- guardDecomp currently REBUILDS `{v, parts}`, the exact guardNative
  trap: it must pass `phon` through explicitly, and a node test
  drives lookup through the guarded shape (the drive-through-the-
  guard regression pattern).
- attachDecomp sets `phon: true` on the joined part row at the
  pinned index, only when that row came out clickable. The renderer
  reads `p.phon`; the worker stays stateless, nothing lazy: the map
  rides the decomp file that already always loads.

### UI (mockup C1, user-picked 2026-09-01)

- Collapsed row: the pinned part's glyph in "Made of 言 + 靑" gets a
  dotted underline at TEXT color (accent blue was mocked and
  REJECTED: it reads as a link). First occurrence only, matching the
  pin. No marker text in the collapsed row (mockup C3 rejected: the
  one-line clamped summary must survive four-part characters).
- Expanded row: the pinned part's row carries a right-aligned
  small-caps PHONETIC marker in the sino-marker register (faint,
  9px, 700, letter-spaced). Wording PHONETIC over SOUND
  (user-settled): the audience already reads eumhun / on'yomi /
  pinyin, PHONETIC names the role unambiguously, and SOUND in the
  JP/CN register could be misread as labeling a reading.
- Tooltip decode on BOTH cues (title attribute, the sino-line
  pattern): "靑 gives the character its sound", built from the
  part's glyph.
- One section already exists; this is chrome inside appendMadeOf,
  not a new section function. Applies wherever char cards render;
  nested component cards inherit their existing size step.
- No settings toggle (the Made of section has none; the marker rides
  it) and no Anki field in v1. Unpinned chars render byte-identical
  to today.

### Tests

- Build: anchors (請 pins 靑; 江 pins 工 through the series tier
  despite 강/공; a no-pin char stays bare), determinism, override
  must-fire, ambiguity and per-tier counts reported.
- Node: guardDecomp phon pass-through driven end to end; attach
  marks exactly the pinned index and skips an inert pinned row;
  repeated-glyph chars mark one row.
- Harness (fixture blocks byte-identical between pages): marker on
  exactly the pinned row; collapsed underline on the pinned glyph
  only; tooltips on both cues; unpinned fixture char renders
  byte-identical to the pre-feature snapshot.

## Korean language mode (ADDENDUM 2026-09-01, design settled by mockups)

One language control switches the whole extension into Korean: every
label, marker, chip, tooltip, and settings row, AND the definitions,
which come from Urimalsaem instead of English Wiktionary. Aimed at
the Korean home market (learners of hanja in Korea, for whom English
glosses are the barrier and partly just clutter). The spikes,
corpus verification, and matching rules behind this addendum are in
korean-mode-kickoff.md; this section is the binding contract.

### Decisions (all user-settled 2026-09-01)

- ONE control, not two (mockup S1). "Language" in its own group at the
  top of settings, values English / 한국어, drives chrome and
  definitions together. Rendered as a SEGMENTED control (mockup B of
  the control round, user-picked 2026-09-01: both options visible, one
  tap; the select it replaced hid the other option behind a click).
  Recorded note: if a third language is ever added, switch this row
  back to a select rather than widening the segments. Rejected: S2 (separate chrome and definitions
  languages: real cases exist, but one control is the simpler product
  and the combinations can return later as a second value), S3 (a
  boolean 한국어 모드 needs a bilingual label and cannot grow), S4
  (follow the browser with no row: fails the common Korean user whose
  Chrome runs in English).
- DEFAULT on first run: 한국어 when the browser UI language
  (chrome.i18n.getUILanguage, falling back to navigator.language) is
  Korean (`ko` or `ko-*`), else English. "The store the user
  downloaded from" is not observable by an extension, and does not
  need to be: the store picked the Korean listing because the browser
  is Korean, so the browser rule gives the same answer. Once stored,
  the setting never re-derives.
- Word cards: Korean definitions REPLACE the English gloss (mockup
  sheet 1). Numbered senses, cap two, corpus order.
- Char cards: the Urimalsaem single-hanja gloss where one exists
  (~2,100 chars); otherwise the hun in the head IS the Korean gloss
  and the English list is simply absent; English shows only for a
  char with neither hun nor Korean gloss.
- Fallback is never a blank: an entry with no Korean definition shows
  its English one under a small marker reading 한국어 없음 (mockup
  6b, reworded from the mocked EN: in the JP/CN register EN read as a
  third pronunciation; 없음 over 없어 because UI labels take the noun
  form). The marker only exists inside the Korean UI.
- Full chrome port, with scaffolding for more languages: NO component
  holds a literal user-facing string. Everything renders through one
  lookup against a per-language message table, so the language
  control swaps JP/CN to 일/중, the level chips, 짜임, 소리, the
  fallback marker, and the settings copy from the same switch, and
  adding a language later is one message file plus one value in the
  control, with no component touched. Definitions are DATA, not
  strings: a further definitions language would be its own sidecar
  file on the same keys (one canonical entry, one field per language),
  never a second lookup system.

### Language mechanism

- Message tables live at `extension/_locales/en/messages.json` and
  `extension/_locales/ko/messages.json` in Chrome's own format
  (`{"key": {"message": "...", "placeholders": {...}}}`), with
  `"default_locale": "en"` in the manifest. Chrome's own i18n only
  follows the browser language, so the in-app switch uses OUR loader:
  a small module that fetches the active locale's file once, exposes
  `t(key, subs)`, and is the only path any surface uses. Manifest
  strings (name, description) go through Chrome's `__MSG_name__`
  mechanism and therefore follow the BROWSER language, not the
  setting; this is the one unavoidable mismatch and it is also what
  unlocks the Korean store listing (the dashboard offers a listing
  language only for locales the package declares).
- Counts and templates: messages carry placeholders (`$COUNT$`), never
  string concatenation in code. Korean has no plural forms; English
  keeps its two (" character" / " characters") inside the message
  file, selected by the loader from the count, so callers pass a
  number and a key.
- The content script, the sidebar views, the save bubble, the search
  shell messages, the settings schema, and the omnibox suggestion text
  all read `t()`. The chosen language reaches the content script the
  way settings already do (storage read at boot plus storage.onChanged
  ferry).
- Harness rule: rendering every fixture card and view under `ko` must
  produce NO English word-literal from the message inventory (a sweep
  over the fixture DOM against the en table's values, allowing the
  fixed tokens: Wiktionary, 우리말샘, Anki, GitHub, Okpyeon, CC BY-SA,
  and romanized reading text). Rendering under `en` is byte-identical to
  today. The Korean data file is never fetched under `en`.

### Korean definitions data

- Source: Urimalsaem via github.com/spellcheck-ko/korean-dict-nikl
  (`opendict/`, 25 XML chunks, 1.73 GiB, CC BY-SA 2.0 KR; the official
  download needs Korean-carrier phone verification and the mirror is a
  legitimate redistribution; attribution names NIKL / 우리말샘).
  Fetched ONCE into pipeline/cache/urimalsaem/ stored gzipped (~195
  MB); a PREPROCESS step (pipeline/urimalsaem.py, not per build)
  parses the chunks with iterparse, strips `example_info` and
  `multimedia_info` subtrees (outside the license grant), and emits
  one intermediate JSON in the cache keyed the way the build wants.
  build.py consumes only the intermediate; reparse only when the
  mirror updates.
- Two lanes, binding: hanja-origin senses (language_type 한자, the
  hanja string NFC, `/(병기)` alternatives SPLIT into separate
  origins, variants.json canonicalization applied: 145 keys such as
  絶對 and 拋棄 match only through it) route to words.json keys,
  with a GLYPH-FORM EQUIVALENCE as the third matching stage: a
  per-char symmetric closure over the cached Unihan kZVariant,
  kSemanticVariant, kSpecializedSemanticVariant, and
  kTraditionalVariant links, EXCLUDING the financial numeral forms
  (壹貳參肆伍陸柒捌玖拾) and every simplification pair that is not
  strictly one-to-one (the traditional char has exactly that one
  simplified form and the simplified char exactly that one
  traditional form, self entries counted): 穀/谷, 畫/画, and 六/陸
  are out (they produced the 陸道 <- 六道 and 穀城 <- 谷城 merges),
  while 狀/状 stays, since Unihan records 状 only as 狀's simplified
  form and a blanket kSimplifiedVariant exclusion left 状態 bare.
  Measured: 146 keys rescued (92 by substitution on the corpus side,
  54 twins fanned out from direct matches; 奇蹟 and 棊士 ambiguous
  and left bare). An origin decorates its direct key and every
  glyph-twin key reachable by single-character substitution that has
  no direct decoration of its own (映畵 from 映畫, 状態 from 狀態,
  秘密 from 祕密: words.json holds both spellings as separate keys);
  a direct decoration always wins on its own key, and a twin claimed
  by two different origins stays undecorated and is reported;
  senses of word_type 고유어, 외래어, AND 혼종어 route to native.json
  headwords by (hangul, POS) through a pinned POS mapping table
  (명사, 의존 명사 -> noun; 동사, 보조 동사 -> verb; 형용사, 보조
  형용사 -> adj; 부사 -> adv; 감탄사 -> intj; 대명사 -> pron; 수사
  -> num; 관형사 -> det; unmapped POS never match). The lane was
  widened from 고유어 alone at build time (2026-09-01): native.json's
  "no hanja" identities include loanwords (가드) and hybrids
  (가공되다), which the corpus tags 외래어 and 혼종어, and the
  (hangul, POS) match against native.json identities is what keeps
  the lane safe, not the etymology tag. Headword markup `-`, `^`, and
  spaces stripped before matching. Chars: single-syllable headwords
  whose only origin is one hanja char, routed to the canonical char.
- Sense selection (user-approved in plain terms): keep only senses of
  type 일반어 (drops 방언, 옛말, 북한어); drop senses whose cat_info
  is a proper-noun class (pinned list: 지명, 인명, 책명, 매체, 고유명
  일반) and senses whose definition marks a specific work or slang
  (pinned patterns, the SPEC minimum "이 지은", "작사", "작곡", "의
  희곡", "의 소설", "은어로", "속되게 이르는", "낮잡아 이르는"
  extended at build time by inspected film / painting / choreography
  / album patterns, with "가 지은", "이 쓴", and bare "안무" REJECTED
  as false-positive sources: 告解's "신자가 지은 죄" is a definition);
  drop cross-reference stubs ("의 방언", "의 옛말", "의 준말", "의
  원말", "의 잘못", "전 용어" bodies, and the ⇒규범 표기 trailer is
  cut from any kept sense); strip inline tags (`<FL>`, `<DR>`, and
  kin). PLACE-NAME SURVIVAL (build-time correction, 2026-09-01): a
  sense with cat 지명 is dropped only when an ordinary sense survives
  on the same key; a words or natives key that would otherwise be
  empty keeps its 지명 senses. Without this, 中國 and 美國, whose
  only senses are tagged 지명, had no Korean definition at all. The
  rule is 지명 ONLY and NEVER on the chars lane: a first cut that let
  every held sense survive gave 麥 a novella and 히어로 a pop song as
  their only definition, and the native noun 세 two economists'
  biographies (인명), so 인명, 책명, 매체, 고유명 일반, and every
  work/slang sense drop unconditionally, and chars fall back to the
  hun. CURATED OVERRIDES (KO_OVERRIDES in pipeline/urimalsaem.py,
  NOT_RARE discipline: a code missing under its key, a key outside
  the decorated file, or an override that leaves the computed result
  unchanged aborts the build): key -> ordered target_codes used as
  the definitions. Seeded with 韓國 -> its 대한민국 sense first (the
  corpus's first ordinary sense is the 대한 제국 abbreviation, and
  the 대한민국 sense is tagged 지명, so the rules alone put the
  historical sense first). Two orderings applied before the cap
  (real-Chrome corrections, 2026-09-01): SURNAME SENSES SORT LAST
  (definition matching (^|\s)성(\(姓\))?의 하나, 523 corpus-wide;
  never dropped, since for 姜 the surname IS the meaning, but 玉
  leads with the stone, not "우리나라 성(姓)의 하나"), and ROOT
  STUBS RESOLVE: a sense reading ‘X’의 어근 is replaced by headword
  X's first surviving ordinary sense with X's target_code (7,398 of
  7,518 resolved; the 120 whose target has no surviving sense drop
  like any stub), so 緊密 reads 긴밀하다's definition and links to
  it, and 緊 is no longer "‘긴하다’의 어근."), and ABBREVIATION
  SENSES SORT LAST like surnames (‘X’을/를 줄여 이르는 말, ‘X’의
  약칭, 줄임말, 줄인 말, and the bare "‘X’을 이르는 말." form that
  held 金's first slot with 금요일; 1,484 routable senses; never
  dropped, since for some keys the abbreviation is the meaning). Then
  the first TWO survivors in sense_no order. Anchors: 학생 shows "학예를
  배우는 사람." then "학교에 다니면서 공부하는 사람."; 학교 shows
  exactly ONE sense (the prison slang and the 鶴橋 / 學橋 villages
  are gone); 가족 keeps 家族's first sense only (the play by that
  title dropped; 假足 lands on its own key); 생일 shows "세상에
  태어난 날…" alone (the village and the pop song dropped); 中國 and
  美國 each have a definition; 學 glosses "어떤 원리에 따라 조직된
  지식의 체계." then "‘학문’의 뜻을 더하는 접미사."; 江 glosses
  "넓고 길게 흐르는 큰 물줄기." (its second corpus sense, the 1951
  film, dropped); 우리 the pronoun lands on the native entry and 牛李
  keeps its own. 거란 (契丹) is NOT a corpus miss after all (the
  corpus files it under the reading 계단 with origin 契丹, in a chunk
  the spike never sampled); the fallback anchor is a words.json key
  the full build proves has no corpus sense, recorded in the build's
  anchor list.
- Emitted file `extension/data/ko.json`:
  ```json
  { "version": 1,
    "words":   { "學生": { "d": ["학예를 배우는 사람.", "학교에 다니면서 공부하는 사람."], "s": 27143 } },
    "natives": { "우리|pron": { "d": ["말하는 이가 …"], "s": 12345 } },
    "chars":   { "學": { "d": ["어떤 원리에 따라 조직된 지식의 체계.", "‘학문’의 뜻을 더하는 접미사."], "s": 67890 } } }
  ```
  `d` is the kept definitions, `s` the Urimalsaem `target_code` of
  the FIRST kept sense (every `<item>` carries one beside its
  definition; it is the sense's permanent ID, and the corpus's own
  `link` field is exactly the URL pattern below, so this costs one
  integer per entry and no further download). Keys are the canonical
  keys of the entries they decorate; the build aborts on any key
  absent from the file it decorates (build-anchored agreement, the
  rare-flag lesson). Deterministic emit. MEASURED at the first full
  build (2026-09-01), replacing the spike's guesses: the corpus holds
  only 1,885 distinct single-char hanja origins before any filter
  (the ~2,100 was an extrapolation), words land near 90% of 27,627
  (the spike's 92.2% was in-range only), and the file is definition
  text, so it weighs about 4.8 MB raw and 1.7 MB gzipped rather than
  the ~1 MB guessed here; it loads only under 한국어, so English mode
  pays nothing. The 6,146 vs 6,735 discrepancy is reconciled: 6,735
  chars have no eumhun at all, 6,146 of those have an English gloss,
  and the remaining 589 have no meaning text of any kind (readings
  only). Coverage report at build: words matched, natives matched
  (rows and headwords), chars glossed, and chars with neither hun nor
  Korean gloss.
- SECOND CHAR SOURCE (ADDENDUM 2026-09-05, spike-measured; order superseded
  by "Characters defined by their hun", 2026-12-31): the chars
  lane takes ko-wiktionary's 한자 section as a lower-priority source.
  The cached kowiktionary dump carries a short Korean gloss ("눕다.",
  "수은.", "용서하다.") for 3,231 of our characters; 1,576 of them had
  neither a hun nor a 우리말샘 gloss and fell back to English under
  한국어 (22 m, 106 h, 475 a, 973 r). Rule: 우리말샘 senses first where
  they exist; otherwise the ko-wiktionary glosses, in entry order,
  cap two, pointer glosses dropped (…의 약자 / 속자 / 본자 / 고자,
  …와 같다, …의 옛말, and a bare cross-reference). A ko-wiktionary
  gloss carries no sense code, so such a card keeps its Wiktionary
  link (the definition did come from Wiktionary). No hun is
  synthesized from a gloss: the adnominal conversion (눕다 to 누울)
  with its irregulars is a separate risk and the definition slot
  already replaces the English fallback. DATA-LICENSE and the listing
  Sources name Korean Wiktionary (CC BY-SA). Anchors: 恕 glossed
  용서하다, 汞 glossed 수은, 証 (only a note on its form) stays bare, 學 still
  leads with its 우리말샘 senses. BUILT 2026-09-05: the rule fills
  every char without a 우리말샘 sense, so 2,188 chars gained a gloss
  (1,556 with no hun, 632 that had a hun and now show a gloss beside
  it), chars glossed 1,795 to 3,983; 24 stayed bare because every
  gloss was a pointer (the dump also writes 간체자, 동자, 와자, and
  formation notes, all dropped); the no-hun, no-gloss residue is
  4,471. The cached dump is used as is and refetched only on
  --force-download, since the upstream file changes daily and a
  resumed gzip download would corrupt it.
- SOURCE LINK (user-settled 2026-09-01): a card's source link points
  at where the definition on screen came from. Word and native cards
  showing a Korean definition link "우리말샘 ↗" to
  `https://opendict.korean.go.kr/dictionary/view?sense_no=<s>`, which
  opens that exact sense (verified live: 학생's first sense, code
  27143, renders the entry with pronunciation audio, the example
  sentence, related words, and a word map, none of which the license
  lets us ship, which is why the link matters). Cards falling back to
  English keep "Wiktionary ↗". Char cards follow the SAME rule
  (user-corrected 2026-09-01 after a real-Chrome look: the first cut
  kept Wiktionary on every char card because the rest of the card is
  Wiktionary-sourced, and the user read that as "all character cards
  go to Wiktionary rather than 우리말샘"): a char card showing a
  Korean gloss links 우리말샘 to that sense; a hun-only card and an
  English-fallback card keep Wiktionary. One link per card, never
  two (the header is "☆ + link" and the popup is narrow). English mode links nothing to
  우리말샘, so its byte-identity holds. The link is composed at render
  time from `s` and the fixed pattern, exactly as the Wiktionary link
  is composed from the headword; the extension still makes no
  requests of its own. Build anchors the code per canonical entry
  (학생's `s` opens a 學生 sense; 우리 the pronoun's opens the
  pronoun, never the animal pen). Message keys: `link.urimalsaem`
  ("우리말샘 ↗") and `tooltip.urimalsaem` ("$WORD$의 우리말샘 항목");
  우리말샘 joins the fixed-token list for the no-English sweep.
- Runtime: ko.json joins the worker's lazy per-file cache, fetched on
  the first request flagged `ko: true` (client-set when the language
  is 한국어; the worker stays stateless). `attachKo` hangs `ko`
  (the definitions array) on the SAME match objects, on nested
  component cards, on compound rows, on used-in rows, on native cards,
  and on reading-list rows, in the attachDecomp / attachSino idiom.
  `guardKo` spreads every field through, with the drive-through-the-
  guard node test. Renderer rule: a card whose match carries `ko`
  renders it in the gloss slot, numbered when two; compound and list
  rows show the FIRST Korean sense; anything without `ko` renders its
  English text under the 한국어 없음 marker (rows: the marker is
  omitted). Char cards apply the char rule above, and CHAR ROWS
  mirror it (build-time correction, 2026-09-01): a Made of part row,
  reading-list row, or Part-of row showing a char beside its hun
  renders the English gloss only when the row has no hun and no
  Korean sense, since the hun already glosses it (請's 言 row read
  "말씀 언 word" before the correction). Word rows without a Korean
  sense keep their English gloss. Implementation notes recorded from
  the build: the marker renders on its own line at the top of the
  gloss box, in the 9px small-caps register; the language switch
  re-requests plain lookup views (word, char, reading) and the
  sidebar re-runs its query, while used-in, part-of, and native-lead
  views keep their rows until the next navigation; the inline
  compound rows are hanja.json's own objects shared across lookups,
  so attach COPIES them rather than writing `ko` into the table; the
  Urimalsaem host joins the worker's open-tab allow list beside
  Wiktionary; the saved view's rows carry `ko` through handleSavedGet
  under the same flag.
- Export follows the language: the Anki and CSV definition fields
  emit whatever the card shows (Korean senses joined with " / ",
  English when falling back). A hun-only char, whose card shows no
  definition list under 한국어, still exports its English definitions
  in that field (the eumhun is its own field, and an empty back is
  worse than an English one). CSV header identifiers stay English
  (they are field names, not copy).

### Copy tables (binding; the message files are generated from these)

Card chrome:

| key | English (today) | 한국어 |
|---|---|---|
| level.m / h / a / r | Middle school / High school / Advanced / Rare | 중학 / 고등 / 고급 / 희귀 |
| marker.ja / marker.zh | JP / CN | 일 / 중 |
| marker.rare (sup) | rare | 희귀 |
| marker.native | native | 고유어 |
| marker.phonetic | PHONETIC | 소리 |
| marker.noKorean | (none) | 한국어 없음 |
| section.compounds | Compounds | 단어 |
| section.componentHanja | Component hanja | 구성 한자 |
| section.componentWords | Component words | 구성 단어 |
| section.sameSound | Same sound | 같은 소리 |
| row.madeOf | Made of | 짜임 |
| row.partOf | Part of $COUNT$ character(s) | 한자 $COUNT$자에 쓰임 |
| row.usedIn | Used in $COUNT$ larger word(s) | 더 긴 단어 $COUNT$개에 쓰임 |
| button.showMore | Show 5 more ($COUNT$) | 5개 더 보기 ($COUNT$) |
| button.showAll | Show all ($COUNT$) | 전체 보기 ($COUNT$) |
| hedge.label / hedge.note | Rare hanja homograph / Likely native Korean. This hanja spelling is obscure. | 희귀 한자 동음어 / 고유어일 가능성이 높습니다. 이 한자 표기는 드뭅니다. |
| hint.nativeInAll | $COUNT$ native word(s) in All words | 전체 단어에 고유어 $COUNT$개 |
| interp.keyboard | (keyboard) | (키보드) |
| tooltip.phonetic | $GLYPH$ gives the character its sound | $GLYPH$이(가) 이 글자의 소리를 나타냅니다 |
| tooltip.wiktionary | Wiktionary entry for $WORD$ | $WORD$의 Wiktionary 항목 |
| bubble.savedTo / create / cancel / remove | Saved to / Create / Cancel / Remove | 저장 위치 / 만들기 / 취소 / 제거 |

Sidebar and search:

| key | English | 한국어 |
|---|---|---|
| tab.search / saved / settings | Search / Saved / Settings | 검색 / 저장 / 설정 |
| title.search / saved / settings | Search hanja and words / Saved words and characters / Saving and export settings | 한자와 단어 검색 / 저장한 단어와 글자 / 저장 및 내보내기 설정 |
| search.empty | Search hanja, a Korean word, or a syllable. | 한자, 한국어 단어, 또는 한 글자를 검색하세요. |
| search.none | No entry for “$QUERY$”. | ‘$QUERY$’ 항목이 없습니다. |
| search.error | Lookup failed. Try again. | 검색에 실패했습니다. 다시 시도하세요. |
| scope.all / scope.hanja | All words / Hanja only | 전체 단어 / 한자만 |
| scope.all.title / scope.hanja.title | Includes native Korean words / Sino-Korean entries, as before | 고유어 포함 / 한자어만 |
| about | Okpyeon $VERSION$. Data from Wiktionary, Urimalsaem, JMdict and others, CC BY-SA. GitHub ↗ | Okpyeon $VERSION$. 자료: 위키낱말사전, 우리말샘, JMdict 등 (CC BY-SA). GitHub ↗ |

Saved view:

| key | English | 한국어 |
|---|---|---|
| saved.filter | Filter by folder | 폴더별 보기 |
| saved.newFolder / rename / delete / selectAll | New folder / Rename / Delete / Select all | 새 폴더 / 이름 바꾸기 / 삭제 / 전체 선택 |
| saved.folderName / newFolderName | Folder name / New folder name | 폴더 이름 / 새 폴더 이름 |
| saved.create / save / cancel / close | Create / Save / Cancel / Close | 만들기 / 저장 / 취소 / 닫기 |
| saved.failed | That did not work. | 문제가 생겼습니다. |
| saved.all | All ($COUNT$) | 전체 ($COUNT$) |
| saved.unavailable | Saved words are not available in this browser session. | 이 브라우저 세션에서는 저장한 단어를 사용할 수 없습니다. |
| saved.emptyFolder | This folder is empty. | 이 폴더는 비어 있습니다. |
| saved.emptyAll | Nothing saved yet. Tap the ☆ on a card to save it. | 아직 저장한 항목이 없습니다. 카드의 ☆을 눌러 저장하세요. |
| saved.moveTo | Move to… | 폴더로 이동… |
| saved.moved | Moved $COUNT$ to $FOLDER$ | $COUNT$개를 ‘$FOLDER$’ 폴더로 이동 |
| saved.deleteN | Delete $COUNT$ | $COUNT$개 삭제 |
| saved.export | Export | 내보내기 |
| saved.exportN | Export $COUNT$ | $COUNT$개 내보내기 |
| saved.anki / anki.desc | Anki / Anki tab-separated import file | Anki / Anki 탭 구분 가져오기 파일 |
| saved.csv / csv.desc | CSV / Spreadsheet with every field | CSV / 모든 항목이 들어간 스프레드시트 |
| saved.exportUnavailable | Export is not available. | 내보내기를 사용할 수 없습니다. |

Settings:

| key | English | 한국어 |
|---|---|---|
| group.language | Language | 언어 |
| language.label / sub | Language / Also changes the definitions. | 언어 / 화면과 뜻풀이의 언어 |
| group.search | Search | 검색 |
| nativeWords.label / sub | Native Korean word search / Also finds words without hanja, like 하늘. | 고유어 검색 / 하늘처럼 한자가 없는 단어도 찾습니다. |
| group.readings | Readings | 읽기 |
| jaReadings.label / sub | Japanese reading / Hiragana for compound words, katakana for characters. | 일본어 읽기 / 단어는 히라가나, 글자는 가타카나로 보여 줍니다. |
| zhReadings.label / sub | Chinese reading / Mandarin in pinyin. | 중국어 읽기 / 병음으로 보여 줍니다. |
| group.saving | Saving | 저장 |
| defaultFolder.label | Default folder | 기본 폴더 |
| anki.wordFront / wordBack | Word card front / back | 단어 카드 앞면 / 뒷면 |
| anki.charFront / charBack | Character card front / back | 글자 카드 앞면 / 뒷면 |
| anki.field.hanja / hangul / defs / char / eumhun / readings / lvl / ja / zh | Hanja / Hangul / Definitions / Character / Eumhun / Readings / Level / Japanese reading / Chinese reading | 한자 / 한글 / 뜻풀이 / 글자 / 음훈 / 읽기 / 등급 / 일본어 읽기 / 중국어 읽기 |

Manifest (follows the browser, via `__MSG_`): name "옥편: 한자 팝업 사전";
description "한자 학습 도구. 한자·한자(간체)·일본어 한자를 드래그하면
한국어 음훈과 뜻을, 한글 단어를 드래그하면 한자를 보여 줍니다."
(132-char store limit applies; final wording at upload). Fixed tokens
that never translate: Wiktionary, Anki, CSV, GitHub, Okpyeon, JP/CN
readings text, romanized text. Any string found in the code that is
missing from these tables gets added to BOTH message files during
the build, and to this section.

### Korean store listing (same release)

The `_locales/ko` file plus `default_locale` unlock 한국어 in the
dashboard's listing-language dropdown; the Korean detailed
description is store-listing.md's text translated after Jesse's edit
of the English (his 1.2 rewrite is the reference voice), pasted per
locale. Korean screenshots optional. Korean-browser visitors see the
Korean listing; everyone else the English one.

### Tests

- Build: the sense-selection anchors above; key agreement (abort on
  a foreign key); determinism; the coverage report; DATA-LICENSE.md
  gains the 우리말샘 / NIKL (CC BY-SA 2.0 KR) section with the
  example-sentence exclusion stated.
- Node: guardKo pass-through driven end to end; attach onto every row
  kind; fallback when `ko` is absent; POS mapping anchors; first-run
  language default from a stubbed UI language.
- Harness (fixture blocks byte-identical between pages; a mini ko
  table in the fixtures): the `ko` no-English sweep; the `en`
  byte-identity check; no ko.json fetch under `en`; the fallback
  marker on exactly the ko-less fixture entry; the language row
  present and switching live via storage.onChanged; export fields
  follow the language; the source link follows the definition (a
  Korean-defined word card links 우리말샘 with the fixture's sense
  code in the URL, the ko-less word card and every char card link
  Wiktionary, and no 우리말샘 link exists under `en`).

### Spike record

2026-09-01: two spikes (ko-wiktionary rejected on tail coverage and
homograph contamination; Urimalsaem verified on 150k sampled senses:
92.2% in-range Sino coverage, flat 87-97% across frequency buckets,
~2,100 single-hanja glosses, 6,146 or 6,735 English-only chars by
two criteria to be reconciled at build). The mockup rounds settled
S1, replace-on-word-cards, the char rule, 한국어 없음, and the term
table. Full detail: korean-mode-kickoff.md.

## Rare and lessCommon (ADDENDUM 2026-09-01, user-directed)

The rare flag did two jobs with one bit: it decided ORDERING (the native
card leads for 사랑, the spelling sorts last, the toggle-off banner
fires) and it made a VISIBLE CLAIM (RARE marker, grey rows, "this hanja
spelling is obscure"). The claim was wrong for ordinary words that
merely lose a popularity contest with a native homograph: 肝臟 (간장,
the liver) rendered grey and RARE because 간장 usually means soy sauce.
User rule: rare shows up only when a spelling is actually rare, not
when it is less common than a native word. Two flags, never both on
one sense-set, names user-settled:

- `rare`: the spelling is unattested. The old predicate (no
  hangul-keyed evidence creditable to this spelling: native-contested
  hangul with alt_inbound < 2, or nothing from any signal) AND the
  spelling is used inside FEWER THAN TWO other Urimalsaem headwords'
  hanja origins (the corpus inbound count over the preprocess
  intermediate's words lane, a dense spelling-level signal Wiktionary's
  cross-references never were). Keeps the marker, the grey rows, and
  the "obscure" hedge copy.
- `lessCommon`: the old predicate fires but the spelling IS attested
  (inbound >= 2): a real word whose hangul usually means something
  else. No marker, no grey. Keeps the ordering job: it sorts after
  unflagged spellings and before rare ones (byHangul order, chip
  order, the lead rule), and the toggle-off banner still fires with
  copy that claims only what is true. Carries a hover tooltip wherever
  the spelling appears as a chip or a row, since nothing visible marks
  it.
- Measured 2026-09-01 over the 3,666 rare spellings: 1,420 become
  lessCommon at K=2 (肝臟 15 inbound, 假裝 27, 理想 83, 連絡 58, 遊離
  55, 舍廊 9), 2,246 stay rare (生覺 0, 牛李 0, 來駕 0, 佳芳 0, 牙旗
  0, 丁抹 1; glyph variants of living spellings such as 聯絡 beside
  連絡 stay rare on their own count). K=2 chosen over K=1 (1,953) and
  K=3 (1,144) as the lowest bar that still needs two independent
  words to vouch.
- NOT_RARE_OVERRIDES suppress BOTH flags (they were reviewed as
  everyday words that should render and lead confidently); the
  must-fire discipline is unchanged (the old predicate must fire on
  every override). The list is re-reviewed at build: any entry that
  would now compute lessCommon rather than rare is reported, kept
  only if the reviewer wants it to lead over the native word.
- Anchors: 舍廊 (사랑) lessCommon, 肝臟 (간장) lessCommon, 假裝 (가장)
  lessCommon, 理想 (리상, the northern reading; 이상 itself was never
  flagged, the measurement counted spellings not sense-sets)
  lessCommon; 牛李, 生覺, 丁抹 rare; 記者 and
  the other overrides neither; no sense-set carries both; byHangul
  order is unflagged, then lessCommon, then rare; inline compound rows
  carry lessCommon under the same every-sense rule as rare.

### Runtime

- Lead rule (native words ADDENDUM, amended): best unflagged hanja,
  else native, else best lessCommon hanja, else rare hanja.
- Marker and grey: rare only (chips, compound rows, used-in rows, Same
  sound rows, saved rows). lessCommon renders as an ordinary chip or
  row.
- Hedge banner (hangul-sourced lookup, native toggle off, every
  spelling flagged): rare keeps "Rare hanja homograph" / "Likely
  native Korean. This hanja spelling is obscure."; lessCommon renders
  "Less common homograph" / "Usually the native word. This hanja
  spelling is a homograph." (ko: "덜 흔한 동음어" / "보통은
  고유어입니다. 이 한자 표기는 동음어입니다."). A group mixing the
  two takes the lessCommon copy (the milder true claim).
- Tooltip (user-requested): a lessCommon chip and a lessCommon row
  carry title "A less common meaning of $HANGUL$" (ko "$HANGUL$의 덜
  흔한 뜻"); rare chips and rows keep their marker and gain no
  tooltip.
- Everything else byte-identical: an unflagged entry renders exactly
  as today, and English rendering of the snapshot fixtures is
  unchanged.

### Tests

- Build: the anchors above, both-flags-never check, byHangul order,
  compound-row rule, override report, determinism.
- Node: lookup ordering with the three states; joins carry lessCommon
  through guards.
- Harness (fixture blocks byte-identical; fixture gains a lessCommon
  spelling beside a rare one): lead rule with a lessCommon spelling
  and a native word; chip order; no marker and no grey on the
  lessCommon chip and rows; tooltip present on both; hedge copy in
  both states; rare unchanged; snapshot byte-identity.

## Glyph aliases (ADDENDUM 2026-09-01, user-raised: 黃 and 黄 were separate)

The variants build keeps an invariant: a variant mapping never shadows
a character that has its own Korean Wiktionary entry (医, 県, 缶 style
protection for genuinely distinct characters). Wiktionary also gives
Korean entries to Japanese new-form and other glyph-style twins of
Korean-standard characters, so 黄 got a card of its own beside 黃, with
no vocabulary on it, and a selection of 黄 on a Japanese page opened the
empty card instead of 黃. The invariant gains one exception, the GLYPH
ALIAS: character B is folded into character A (B leaves hanja.json,
variants.json maps B -> A, every surface already handles it exactly as
学 -> 學: A's card with the "B -> A" variant note) when ALL hold:

1. A source says same character, two styles, not merely related: the
   jōyō table's old/new pair or a Unihan kZVariant link (the first
   target, the link the sino bridge already follows). The pair is
   tried in BOTH directions and rule 3 decides which side is A: for
   敕/勅 and 衞/衛 Korea's standard is the jōyō NEW form. Semantic-
   variant links are NOT a source (they produced 面/麵, 後/后, 制/製,
   六/陸, which are distinct characters).
2. A and B have identical eum sets.
3. Lopsided vocabulary: A appears in at least 5 words.json keys and B
   in at most 2 (the keys that do carry B canonicalize to A).
4. B is not a financial numeral (壹貳參肆伍陸柒捌玖拾弍叁) and B is not
   a curriculum character (lvl m or h): 余 (나 여, middle school) is a
   character in its own right beside 餘 and stays.

Measured 2026-09-01: 108 candidate pairs, 55 pass rules 1 to 3, 54
after rule 4 (余 excluded). Every one is a shinjitai or new-form twin:
対/對, 説/說, 黄/黃, 変/變, 状/狀, 処/處, 労/勞, 当/當, 歩/步, 称/稱,
圏/圈, 総/總, 乗/乘, 装/裝, 衞/衛, 鉱/鑛, 聴/聽, 効/效, 宝/寶, 郷/鄕,
横/橫, 増/增, 鎮/鎭, 継/繼, 禅/禪, 弥/彌, 潜/潛, 偽/僞, 瓶/甁, 徴/徵,
寝/寢, 蛍/螢, 胆/膽, 触/觸, 蛮/蠻, 庁/廳, 值/値, 随/隨, 陥/陷, 惨/慘,
敕/勅, 砕/碎, 尽/盡, 囲/圍, 巻/卷, 翻/飜, 概/槪, 誉/譽, 並/竝, 鋭/銳,
県/縣, 稲/稻, 渉/涉, 奨/奬. Balanced pairs where both forms carry
Korean vocabulary (晚/晩 33/9, 祕/秘 12/15, 艶/艷 22/3) stay separate;
the Korean-definitions glyph hop already shares their definitions.
(2026-12-31: 106 pairs now. See "Character data" for the second group.)

Build: the alias set is computed after hanja entries and words keys
exist and BEFORE words canonicalization, compounds, decomposition, and
sino, so every downstream file sees only A; a folded twin that appears
as a decomposition part resolves to A as a clickable row (讏's 衞 opens
衛, 普's 並 opens 竝). The build prints the alias list and verify pins
it equal to the 54 above; anchors 黄 -> 黃, 説 -> 說, 県 -> 縣 in
variants.json (県 was the never-shadow guard's own example and now
demonstrates the exception; 医 and 缶 keep guarding), 余, 晩, 秘
present. Built 2026-09-01: hanja.json 9,469 -> 9,415 characters,
variants 3,737 -> 3,791; eleven words keys merged into their A
spelling (入鄕循俗, 槪念, 英語圈, 藥甁 gained senses); sino.json lost
the 54 twins and re-aligned three readings the bridge now sees through
the alias. Everything outside the alias set is byte-identical.

## Place names and origin markers (ADDENDUM 2026-09-05, design settled by mockups)

Two changes to the non-hanja lane, user-directed after a spike:

### Place-name lane

native.json gains hangul-only place names with pos `name`. 서울 had
no card in any language; foreign places written in hangul (런던, 뉴욕,
러시아, 몽골, 뮌헨) likewise. Korean place names mostly have hanja and
are already served by their hanja cards, which the rules preserve.
- Source: the Korean Wiktionary extract's `name` entries, hangul only
  (2 to 8 syllables), whose categories place them (Countries, Cities,
  Towns, Villages, Capital cities, Provinces, States, Regions,
  Districts, Counties, Municipalities, Prefectures, Political
  subdivisions, Rivers, Mountains, Islands, Seas, Lakes, Oceans,
  Deserts, Continents, Planets). Surnames, given names, transliterated
  foreign given names, dynasties, and works are NOT places and stay
  out (수 the Sui, 이 the surname, 누가 Luke, 애가 Lamentations were
  the top of the raw list by frequency, all homographs of common
  words).
- Attestation: a 우리말샘 명사 sense for the headword (the natives
  lane, cat 지명 surviving on an otherwise empty key), OR a subtitle
  count of at least 20. Measured 2026-09-05: 88 by subtitles, 545 by
  우리말샘 only (153 countries, 296 cities, 49 regions, 17 features;
  the subtitle list never mentions 280 of them, which says more about
  subtitles than about 네팔). User-decided: all ride along, 부탄
  included despite its butane homograph.
- Exclusions: a hangul that is a words.json key (433: 미국, 한국, the
  hanja word IS the name); an existing native.json headword (16: 나라
  would otherwise gain "Nara, Japan" beside the word for country;
  파리 Paris is the accepted loss); a Wiktionary inflected form of a
  non-name (지난, 기니); a subtitle count above 1,000 (가자 Gaza
  3,852 is "let's go", not in the extract as a form); and
  NOT_PLACE_OVERRIDES, a curated list in the NOT_RARE discipline,
  with the build printing every two-syllable admit for review. Seeded
  2026-09-05 from that list, user-delegated: 빠리 (a nonstandard
  spelling of Paris, whose standard form 파리 is a native headword),
  미러, 순이, 자이 (a Yunnan city, a Beijing district, and Chiayi,
  which every reader will take for mirror, a girl's name, and the
  apartment brand). Built: 604 place rows (580 by 우리말샘, 24 by
  subtitles), 573 with Korean definitions; origins on 14,091 of
  16,405 native rows (7,056 native, 3,753 loan, 3,282 hybrid).
- Entry shape: a native.json entry with pos "name", glosses from the
  extract, and the origin field below. The 우리말샘 natives lane maps
  a 명사 sense with cat 지명 onto "hangul|name" as well as
  "hangul|noun", so Korean mode attaches the definition and the
  우리말샘 link to the place card (서울 gets its definition at last).
- UI: the POS chip reads "Place" / 지명 (keys pos.name). Place cards
  render exactly like native cards otherwise (All words scope, Same
  sound rows, saved, export). Expected size: about 630 entries.

### Origin markers

The NATIVE marker meant "not hanja" and so labelled 런던 and 가드 as
native. It now states the word's origin, one marker per card and per
Same sound row, from data:
- `origin` on each native.json entry: "native" (고유어), "loan"
  (외래어), "hybrid" (혼종어); absent when unknown. Source order: the
  우리말샘 word_type of the matched headword (the preprocess keeps the
  tag it used to drop; 12,071 rows), else the Wiktionary extract's
  etymology templates (borrowing templates bor / lbor / slbor / ubor
  and transliteration -> loan; inherited or derived from Middle or Old
  Korean -> native; a compound of a hanja word and a native affix
  where the extract says so -> hybrid), else absent.
- Markers: NATIVE / 고유어, LOAN / 외래어, HYBRID / 혼종어 (message keys
  marker.native, marker.loan, marker.hybrid; the existing marker.native
  key keeps its values). No marker when origin is absent: never a
  guessed one. HYBRID is deliberately marked (user-decided): a hybrid
  like 가공되다 has a hanja root the card does not otherwise show, and
  telling the reader so is the point of a hanja dictionary. Follow-up
  recorded, not built: showing a hybrid's hanja part (加工 + 되다) from
  the 우리말샘 origin field.
- Applies wherever the native marker renders today: card heads, Same
  sound rows, the omnibox native tail, reading-list rows if any.
  English rendering of a fixture whose origin is "native" is
  byte-identical to today; the build reports how many native.json
  entries end up in each origin class and how many stay unmarked.

### Tests

- Build: 서울, 런던, 몽골, 부탄 present as name entries with origins
  native / loan / loan / loan; 미국, 나라, 지난, 가자 absent from the
  lane; 가드 origin loan, 하늘 native, 가공되다 hybrid; every override
  fires; lane count reported; ko.json natives carries 서울|name with a
  sense code.
- Node: native matching admits name entries; guards spread `origin`
  through; the ko attach reaches "hangul|name".
- Harness: a place card (chip, marker, gloss, link) in both languages;
  a loan card marked LOAN; a hybrid card marked HYBRID; an unknown-
  origin card unmarked; Same sound rows carry the markers; the
  pre-feature native fixture (origin native) renders byte-identical.

## Whole-word native precedence and hybrid parts (ADDENDUM 2026-09-05, design settled by mockups)

Typing or selecting 가공되다 showed the 加工 card and a 되다 card and
never the word itself: the Sino resolver is authoritative for a span
it resolves, so the native pass only ever saw the tail. Once hybrid
cards carry an origin marker and a 우리말샘 definition, that hides the
very card the feature exists for. Two rules, user-picked as mockup C:

### Whole-word precedence

- The native whole-string check runs on every hangul candidate
  REGARDLESS of whether the Sino resolver claimed a prefix: when
  native.json holds the entire josa-stripped candidate as a headword,
  that native match joins the candidate and classes it CLASS_WHOLE,
  exactly as a whole hanja word does. The split (加工 + 되다) is then a
  lower class and is not rendered. A string that is both a hanja
  word's hangul and a native headword keeps today's identity-group
  behaviour (the lead rule decides). Pure hanja words and native
  words that never split are unchanged.

### Hybrid parts

- Data: a native.json entry with origin "hybrid" may carry
  `"parts": [{"hanja": "加工", "hangul": "가공"}, {"hangul": "되다"}]`,
  from 우리말샘's origin segments for the matched headword (each
  original_language_info segment: a 한자 segment contributes its hanja
  string and consumes one headword syllable per character; a 고유어 or
  외래어 segment contributes its own hangul). The build emits parts
  only when the segments reassemble the headword exactly; otherwise
  the entry has no parts and the card degrades to the marker alone
  (hybrids known only from Wiktionary's etymology likewise).
- Card head: beside the hangul, the mixed-script spelling (加工되다:
  hanja parts in the accent colour, hangul parts muted), the 한자 병기
  form Koreans read. Below the gloss: component chips in the word-card
  idiom (資本 + 主義): a hanja part's chip shows the hanja with its
  hangul and opens the hanja word's card when words.json has it (else
  the character cards); a native part's chip opens its native card
  when native.json has it (되다), else is inert. Both languages; the
  Korean chrome uses the same chips.
- HEAD SPELLING AND ROW GLOSSES (user-raised 2026-09-05 on the 전쟁하다
  card in real Chrome: "blue without being clickable is a no go", and
  the rows "look weirdly bare compared to other menus"). The house rule
  the hanja word card already follows: accent-coloured text in a head is
  a nav chip (the hangul beside 國民 opens its lookup). So the hanja part
  of the mixed spelling (戰爭 in 戰爭하다) is a navChip that opens the
  hanja word's card, with the same tooltip the head hangul uses; the
  hangul part stays muted and inert. And the part rows render in the
  component-word row idiom in full: hanja, hangul, first gloss (戰爭 전쟁
  war; 하다 to do), Korean definition under 한국어. Wire: each hybrid
  part carries `glosses` (a hanja part: the words.json sense set for
  that hanja whose hangul is the part's hangul, else the first sense
  set; a native part: the native.json entry's glosses, first entry) and
  the worker attaches `ko` on the rows as it does on component-word
  rows (hanja parts key into ko.json words by hanja; native parts key
  into natives by "hangul|pos" of the entry the glosses came from). A
  part with nothing to say (no words.json entry, no native entry) keeps
  its bare row, exactly as an inert chip does today.
- Tests for the above: node (parts carry glosses for 加工 and 되다 on
  the fixture; a part the tables lack has no glosses; ko rides the rows
  through attachKo); harness (the hybrid head's hanja is a nav chip that
  opens the hanja word card, its hangul is not; each part row shows a
  gloss; Korean mode shows the definitions; English snapshots for
  non-hybrid cards unchanged).
- MIXED-FORM ADMISSION (build-time correction, 2026-09-05): the native
  admission gate treated any hanja tag on a Wiktionary lemma as "this
  is Sino-Korean", which excluded lemmas whose only tag is a MIXED
  hanja+hangul form (工夫하다, 全혀, 別로, 先生님, 必要하다, 虎狼이,
  色깔): 544 everyday words in neither file, so 전혀 and 선생님 had no
  card at all. A mixed form now means HYBRID: such lemmas join
  native.json with origin "hybrid" and parts walked from the mixed
  form; 우리말샘's word type and segments take precedence where the
  headword is matched. A pure-hanja tag still means Sino-Korean.
- DOMINANT HOMOGRAPH: a natives-lane key with several 우리말샘
  headwords (연습하다: 練習하다 beside 沿襲하다) takes the headword whose
  hanja stem is the words.json key with the lowest f bucket, else the
  most senses, else the first, and uses that ONE headword for both the
  parts and the Korean definition, so the mixed-script spelling and
  the definition agree. Before this rule, first-wins gave 연습하다 the
  rare 沿襲.
- Messages: none new (chips carry data, not copy).

### Tests

- Build: 가공되다 parts [加工/가공, 되다]; 공부하다 [工夫/공부, 하다]
  (admitted through the mixed-form rule); 전혀 [全/전, 혀]; 선생님
  [先生/선생, 님]; 연습하다 uses 練習; a hybrid whose segments do not
  reassemble has no parts (reported count); parts never on
  non-hybrids; 국민 still absent from native.json.
- Node: whole-string native precedence (가공되다 leads, no split
  survivors; 국민 unchanged; 하늘 unchanged; a string that is both a
  hanja word and a native headword keeps the lead rule); guards spread
  parts through.
- Harness: the hybrid fixture card shows the mixed spelling and both
  chips, the hanja chip navigates to the hanja word card and the
  native chip to the native card; typing the fixture hybrid yields one
  lead card and no split cards; English snapshots unchanged.

## Deconjugation (ADDENDUM 2026-09-05, design settled by mockups)

Native verbs and adjectives were reachable only in dictionary form: a
selected or typed 먹었어 found nothing, and 공부했어 found the 工夫 split.
Measured need (deconjugation-kickoff.md): of the 20,000 most frequent
subtitle tokens, 31.6% of the token mass is a verb or adjective form the
dictionary cannot reach. This addendum maps an inflected surface form to
its lemma so the lemma's card renders. It supersedes the "conjugation is
not deconjugated" gap in the native-words addendum and the "deconjugation
stays out of scope for BOTH scripts" clause of romanized search v2: by
the parity rule, a romanized query resolves through this stage exactly
as typed hangul does (mushihaesseo becomes 무시했어, which resolves to
무시하다).

### Decisions (user-settled 2026-09-05)

- RENDERING (mockup A): the lemma's ordinary card, untouched, with one
  muted note line above the head where the hedge box sits on a hedged
  card: the selected form in bold, an arrow, then "form of 먹다" (한국어:
  "먹다의 활용형"). No grammar labels. Naming the endings (mockup C:
  "past, casual" / "과거, 해체") is recorded in ROADMAP.md as a later
  item; the note line is its container if it ever comes.
- SURFACES: every hangul candidate. The selection popup, typed search,
  romanized search (through parity) and the omnibox all go through the
  same hangul resolver; internal navigation is literal as always. Runs
  on the flagged (native) path only; unflagged responses stay
  byte-identical, as for every native-lane feature.
- AMBIGUITY: several lemmas for one form (사는: 살다 and 사다) render as
  one lemma card each, in response order, each with its own note.
  Order is the lemma frequency bucket (below), then generator order.
- PRECEDENCE: a resolved lemma is a whole-word native match. It claims
  the run the way a native headword does under the whole-word
  precedence addendum, so the Sino split of the form (工夫 for 공부했어)
  is not rendered and the candidate is CLASS_WHOLE for the romanized
  collapse.
- A FORM THAT IS ALSO A WORD does not deconjugate (measured decision,
  reversing the kickoff's identity-group idea): the prototype turned
  7.7% of hanja words' hangul into some lemma, and among the 54 most
  frequent hanja keys 16 did (남자 to 남다, 여자 to 열다, 전화 to 접다,
  사실 to 살다). A run that a dictionary word explains whole is that
  word, and a stack of lemma cards after it would be noise far more
  often than help. The one exception follows the lead rule: a run whose
  only whole explanations are RARE hanja spellings does not block, and
  the lemma leads the rare group as a native entry would.
- KOREAN MODE: the lemma's 우리말샘 definition rides the lemma card as
  it does today (ko.json natives are keyed by lemma and POS); a
  conjugated surface has no definition of its own.
- LENGTH FLOOR: two syllables. Single syllables stay the reading-browse
  channel.
- INFLECTED STUBS LEAVE native.json (build rule, found 2026-09-05 when
  있어 turned up as its own lemma): Wiktionary carries some inflected
  forms as entries whose only gloss is "form of" something (있어 "해체
  present tense form of 있다", 해요, 하세요, 와서, 대한 "formal non-polite
  form of 대하다", and the josa-marked 사는, 나는, 저는, 우린 "topic-marked
  form of 사"). As headwords they block deconjugation (사는 would never
  reach 살다) and render a stub instead of the lemma's card. The native
  admission drops a SENSE whose gloss names a grammatical form "of" a
  hangul lemma ("form of", and Wiktionary's wordings without "form":
  "realis adnominal of 빨갛다", "formal indicative assertive of 감사하다",
  "hortative of 팔다") together with a grammatical term (topic-marked,
  nominative, possessed, infinitive, conjunctive, conjugated, present,
  non-past, past, imperative, hortative, determiner, determinative,
  declarative, exclamatory, sequential, retrospective, assertive,
  adnominal, realis, irrealis, indicative, interrogative, plain, polite,
  non-polite, informal, formal, cause/reason, adverbial), and an entry
  with no sense left is not emitted. Regional forms ("Pyongan form of
  넣다") are real dialect headwords and stay; 어떻게 keeps its other
  senses; 그러나 ("contraction of 그러하나") stays; 감사합니다 keeps its
  interjection row "thank you" and loses the verb rows. Anchors: 있어,
  해요, 사는, 나는, 빨간, 강한 absent; 돟다, 어떻게, 그러나, 감사합니다
  (intj only) present.

### The generator: extension/deconjugate.js

A pure function, no data, exported as `deconjugate(surface)` and
returning candidate lemma strings (each ending in 다) in a
deterministic order. It is GENEROUS BY DESIGN and the dictionary is the
gate, the romanized-search v2 principle: it may propose 사다 and 살다 and
싸다 for one form, and only native.json decides which survive. It ships
no tables of forms.

- Ending stripping follows the layer grammar [요] FINAL [TENSE]{0,2}
  [HON] stem: an optional polite 요, exactly one final ending, up to
  two tense infixes (었 았 였 겠), an optional honorific (시 으시 셨 으셨),
  then the stem (셨어요 is 시 + 었 + 어요). Free stacking of finals was
  measured and rejected: it doubled the false positives (자손 became
  자다 through 소 + ㄴ) for no recall. The bare form is also tried as a
  stem so fused infinitives (지칭해) restore. The FINAL inventory covers
  sentence enders (습니다 ㅂ니다 습니까 어요 아요 여요 에요 어 아 여 지
  지요 죠 네 네요 군요 구나 자 라 세요 셔요 십시오 읍시오 ㅂ시오 습디다
  읍시다 ㅂ시다 소 오 우 구려 냐 느냐 나 나요 대 더라 더군), tense, mood
  and honorific infixes (었 았 였 겠 시 으시 셨 으셨 셔 으셔 세 으세),
  connectives (고 서 면 으면 면서 며 니 니까 려고 러 게 든 든지 거나 다가
  지만 는데 은데 ㄴ데 던데 더니 도 야 어서 아서 어야 아야 어도 아도 라고
  다고 자고 냐고 다면 려면, and since 2026-10-25 the colloquial 다구 냐구
  자구 라구), adnominal and nominal endings (는 은 ㄴ 을 ㄹ 던 기 음 ㅁ 는지
  은지 을지 ㄹ까 을까 ㄹ게 을게 ㄹ래 을래 ㄹ수록 을수록, and since
  2026-10-25 the question endings 는가 은가 ㄴ가),
  and the imperatives 거라 너라 어라 아라 여라 으라. The jamo-initial
  endings (ㄴ다 ㄹ까 ㅂ니다 ㅁ) match as the coda of the preceding
  syllable. The kickoff's diagnosed misses (bare 요 서 야 도 after a
  fused vowel: 해요 가서 해야; 으셔 and 셔 followed by another ending:
  읽으셔서 하셔야; 읍시오 and ㅂ시오; 거라) are in the inventory. Dialect
  alternatives (허다, 카다 for 하다) are deliberately not.
- Stem restoration on the syllable the stripping leaves: fused past (갔
  to 가, 했 to 하, 됐 to 되, 봤 to 보); fused infinitive vowels (봐 to
  보, 줘 to 주, 해 to 하, 돼 to 되, 써 to 쓰, 켜 to 키); 으-drop (바빠 to
  바쁘); ㅎ-irregular (그래 to 그렇, 빨간 to 빨갛); 르-irregular (몰라 to
  모르); ㅂ-irregular (더워 to 덥, 도와 to 돕); ㅅ-irregular (나아 to 낫);
  ㄷ-irregular (들어 to 듣); ㄹ-drop (사는 to 살, 압니다 to 알); ㄹ-stems
  kept (살 to 살다); honorific fusion (하세 to 하, 셔 to 시).
- PRECISION CONDITIONS (the prototype lacked them, and they are where its
  false positives came from): an irregular restoration applies only
  where the phonology allows it. ㅂ-, ㅅ- and ㄷ-irregular restorations
  require the syllable after the stem to be vowel-initial (ㅇ) and the
  stem syllable to be open (전화 must not become 접다); ㄹ-drop applies
  only before an ending beginning with ㄴ, ㅂ, ㅅ or 오 (미안 must not
  become 밀다); 르-irregular requires a 라 or 러 syllable after a
  vowel-final syllable; 으-drop requires the fused syllable to be open.
  A candidate equal to the surface itself is dropped (the whole-word
  check owns that case), and a stem is never emptied.
- ORDER: candidates sort by restoration cost (a bare stem plus one
  ending before a fused past before an irregular), then by generation
  order, so the sort is stable and pinned. The gate's survivors then
  re-order by lemma frequency (below).
- BOUNDS: the layer grammar bounds the stripping, and a pinned
  candidate cap (DECONJUGATE_CAP, 64) bounds the output, so the worst
  input degrades by truncation. Input is the run itself, already under
  the relevant-character cap.
- REFERENCE (removed 2026-12-29; test/deconjugate.test.mjs measures the
  shipped generator directly): pipeline/spike_deconjugation.py was the Python
  rule set the module ports (not part of the build); the node test
  below is what pins the port.

### Lemma frequency (build)

native.json verb and adjective entries gain `"f"`, the words.json bucket
(min(9, floor(log4(rank)))) of the lemma's rank among verb and adjective
lemmas by SUMMED subtitle count of its Wiktionary conjugation forms (the
`forms` array of the cached kaikki extract, hangul-only forms, plus the
lemma itself), ranks broken by the lemma string. A lemma with no counted
form has no `f`. This is data, computed once at build; the runtime never
touches the tables. Anchors: 하다, 있다, 되다, 가다 are bucket 0 or 1;
살다's bucket is no higher than 사다's; a lemma absent from the extract
has no `f`.
Non-verb entries never carry `f` (the guard strips it).

### Gate and lookup semantics (extension/lookup.js)

- deconjugatedLength(chars, bundle): for a hangul run of two syllables or
  more that the native whole-word check declined, try the whole run,
  then the run minus a one-syllable remainder (the same remainder rule
  nativeWholeLength has, so 먹기가 finds 먹다 and the josa goes on to the
  ordinary flow). For each length, `deconjugate(form)` filtered to
  native.json headwords that have a verb or adj entry; the first length
  with a survivor claims that many syllables. Blocked, returning 0, when
  a dictionary word explains the run whole at that length or longer: a
  native headword (already handled by the whole-word check), or a rule
  3b span anchored at the first syllable reaching as far, unless every
  spelling of that span is rare. In that rare case the claim still takes
  the syllables off rule 3b (the claim mechanics are one rule), so the
  rare spelling is not rendered and the lemma is the whole answer:
  selecting 살기 shows 살다 with its note, and the rare 殺氣 stays
  reachable by typing the hanja. Built 2026-09-05 this way; a Same
  sound row for the rare spelling on the lemma card is a possible later
  refinement, not part of this addendum.
- Claim mechanics: identical to the whole-word check in BOTH
  buildMatches and buildNativeMatches (the flagged path only): rule 3b
  and the native pass never see the claimed syllables; what the claim
  leaves goes through the ordinary flow. coverageOf counts the claim as
  covered and anchored, so a deconjugated candidate is CLASS_WHOLE in
  the romanized collapse.
- The match: for each surviving lemma, its verb and adj entries only (a
  lemma's other POS entries do not join through a form) as ordinary
  nativeMatches entries carrying `"form": "<the claimed surface>"`, the
  existing fields (origin, parts, glosses) unchanged. Dedupe by (word,
  pos) is unchanged; a lemma reached directly as a whole word keeps the
  direct match without `form`. Survivors order by `f` (absent compares
  as worst), then generator order. The bucket is coarse on purpose (the
  words.json scale): 살다 and 사다 sum to 8,976 and 7,467 subtitle
  tokens over their forms, both bucket 2, so 사는 renders 사다 first on
  generator order (bare stem before ㄹ-drop). Both cards render; which
  leads is not a claim worth a finer key.
- Response shape otherwise untouched; `form` is the only new field, and
  the guard (guardKo/attachKo paths and the worker's native guard)
  passes it through as a non-empty hangul string or drops it.
- Omnibox: a form-derived native match suggests the lemma exactly as a
  direct native match does; no new copy.

### Rendering (extension/content/content.js)

- On the native card (buildNativeCard), when the entries carry `form`:
  a note line before the head, class `formnote`, holding the form in
  bold, an arrow glyph, and t("form.note", {LEMMA}). Only the first
  entry's `form` is read (entries of one lemma agree). aria-label
  t("aria.formOf", {FORM, LEMMA}) on the card.
- View keying: a single surviving lemma keys and crumbs the view as the
  lemma ("native:먹다"), srcText the surface, so the whole-view native
  lead applies unchanged. Several lemmas compose per group, one native
  card each in response order, and the crumb is the surface itself.
- Hybrid lemmas render exactly as today under the note (mixed spelling,
  chips); place, loan and every other native card is untouched.
- Export and saved words: unchanged. The lemma card exports as it does
  today; the note is not part of the export. Saved words still have no
  native namespace.
- Korean mode: the note reads "먹었어 → 먹다의 활용형"; nothing else
  changes.

### Copy (binding)

| key | English | 한국어 |
|---|---|---|
| form.note | form of $LEMMA$ | $LEMMA$의 활용형 |
| aria.formOf | $FORM$, form of $LEMMA$ | $FORM$, $LEMMA$의 활용형 |

### Tests

- Node, the generator against real data (the kickoff's ground truth):
  recall over every distinct (hangul form, lemma) pair in the cached
  extract's conjugation tables for lemmas native.json holds as verb or
  adj, PINNED as a floor the build must clear: 99.5% (the Python
  reference measured 99.90% of 335,835 pairs on 2026-09-05; what it
  misses is dialect, "alternative" spellings and a few 러-irregular
  pasts). Precision: the share of words.json byHangul keys (two
  syllables or more) that deconjugate to any lemma, pinned as a ceiling
  of 4% (measured 3.52%, nearly all of it real forms that coincide with
  a hanja word: 하자, 사고, 보도, 가면; the form-that-is-also-a-word rule
  is what keeps those off the screen). The ambiguity distribution
  (survivors per hit; measured 97.2% one, 2.3% two) is
  reported. Both read pipeline/cache/kaikki-Korean.jsonl and skip with a
  notice when the cache is absent, like the other data-backed tests.
- Node, lookup: 먹었어 resolves to 먹다 with form 먹었어; 좋은 to 좋다;
  공부했어 to 공부하다 with no 工夫 split; 사는 to both 살다 and 사다
  (fixture pins the `f` ordering with distinct buckets; real data leaves
  the order to the generator);
  먹기가 to 먹다 with the josa left; 남자, 사실, 학생은 and 국민이 never
  deconjugate; a run whose only whole explanation is rare deconjugates
  and the lemma leads; 하늘, 가공되다 and every unflagged response are
  byte-identical to today; `f` never on non-verb entries.
- Node, romanized parity: mushihaesseo now resolves `to` 무시했어 (the
  hangul candidate stays the from/to mapping) with an empty `matches`
  and the native match 무시하다 carrying form 무시했어 and its 無視 + 하다
  parts (CLASS_WHOLE, superseding the class-C pin); balgyeonhaesseo
  likewise resolves to 발견했어 with 발견하다 (the 沿海 splinter is shut
  out by the class rule); the unflagged class-C pins stand; gukmin,
  gungmin, kukmin, haneul, su and toddlf unchanged. The renderer keys
  the view by the lemma and uses the surface as srcText.
- Harness (both pages, fixtures extended with 먹다, 좋다, 살다, 사다):
  먹었어 opens 먹다 with the note; 좋은 opens 좋다; 공부했어 opens the
  공부하다 hybrid card with its chips and no split cards; 사는 renders
  both 살다 and 사다 (fixture buckets decide the order), each noted;
  남자 renders 男子 with no lemma card; the crumb reads 먹다 for a single
  lemma and 사는 for two; Korean-mode note copy; English snapshots
  unchanged.
- Build verify: `f` present on 하다 and 살다, absent on 하늘, 살다 below
  사다.

## Hybrid card depth (ADDENDUM 2026-09-05, design settled by mockups)

The hybrid card (전쟁하다) stopped at its head, gloss and two part rows,
while the hanja word card beside it in the panel (工夫) carried
character chips, a Used-in row and nested component hanja cards with
their compounds. Jesse: "it still looks sparse compared to the other
cards". Three mockups were drawn: A nests the hanja word's own card;
B gives the hybrid the hanja word card's shape (character chips, a row
for the hanja word, its Used-in row, the component hanja cards); C
keeps the part rows and adds the root's body under them. A was
user-picked, 2026-09-05, as "the most consistent with design": a
hybrid is made of a word and a native part, and the card nests them
exactly as a word card nests its characters.

Supersedes, in the hybrid parts addendum: the "Below the gloss:
component chips" clause and the part-row half of HEAD SPELLING AND ROW
GLOSSES. The head chip (戰爭 in 戰爭하다 opens the hanja word card)
stays. The `glosses` and `pos` the parts carry on the wire stay too:
they feed the fallback row below.

### Rendering (extension/content/content.js)

- Hybrid card body: head unchanged; gloss block unchanged; then a
  COMPONENT WORDS section (the existing section.componentWords key) on
  the nested rail, one nested card per part, in the parts' order:
  - A hanja part words.json knows (戰爭): that hanja word's FULL card,
    rendered by the same builder a lead word card uses: head (hanja,
    hangul chip, save star, source link), gloss, component hanja chips,
    Used-in row, and its COMPONENT HANJA cards with their full bodies
    (readings line, Made of, Part of, Compounds with the show-more
    buttons). The part's hanja is the one spelling; no spelling
    selector, no hedge box.
  - A hanja part words.json lacks (工夫 on the fixture): its character
    cards nested directly on the rail, the way an unmatched hanja
    segment shows its characters; with no character either, the bare
    row of today (hanja, hangul, gloss when carried).
  - A native part native.json knows (하다, 되다): the native card
    (head with POS chip, origin marker and source link; definitions;
    no star, natives have no save namespace). A native part that is
    itself a hybrid with parts does NOT nest its parts (depth bound).
  - A native part native.json lacks: the bare inert row of today.
- Depth: hybrid, then word, then character is the maximum. Nested
  cards never nest a hybrid. Built 2026-09-06: a native part that is
  itself a hybrid (가공되다 under 재가공되다) nests as a native card with
  no mixed spelling and no parts section, since the wire omits its
  parts on purpose; the head chip on the outer card is the way to its
  own card.
- A deconjugated hybrid (공부했어): the form note above, the same body.
- Korean mode: every nested card carries its 우리말샘 definition, as
  the same card does when it leads.
- Export (embed) follows the rendered card, as nested component cards
  export today. Saved words: the nested word card's star saves that
  hanja word, as it does anywhere.

### Wire (extension/background.js, extension/lookup.js)

- Each hybrid part may carry `lookup`, a sub-response the worker builds
  on the flagged path for native matches that carry parts:
  - hanja part: the UNFLAGGED literal lookup of the part's hanja
    string (`lookup(hanja, bundle, { interpret: false, native: false })`)
    put through the same attach pipeline as the outer response
    (decomp, foundIn, sino when the request is flagged for it, ko when
    the request is flagged for it), so `lookup.matches` holds the word
    match and the character matches exactly as a direct lookup of 戰爭
    would. Unflagged means natives never join, so a sub-lookup never
    contains a hybrid and depth is bounded by construction.
  - native part native.json knows: `lookup.nativeMatches`, the entries
    of that hangul (every POS, in table order) shaped as native matches
    (word, pos, glosses, origin; `parts` deliberately omitted), with ko
    attached when flagged.
  - A part the tables lack has no `lookup`.
- Cost: one extra Sino lookup per hanja part of each hybrid match in a
  response, at most a handful; nothing on unflagged requests, which stay
  byte-identical.
- Guards: a `lookup` sub-response that is not an object with an array
  `matches` or `nativeMatches` is dropped; the existing per-match guards
  apply inside it. The test pages' miniature worker builds the same
  payload from its fixtures.

### Tests

- Node: on the fixture, 가공되다's 加工 part carries `lookup.matches`
  with the 加工 word match (usedInCount, parts, chars) and the 加 and 工
  character matches; 공부하다's 工夫 part carries no `lookup`; the 되다
  part carries `lookup.nativeMatches` with the verb entry and no
  `parts`; a hybrid native part's own parts never appear; unflagged
  responses byte-identical; attachKo reaches inside `lookup` (word,
  char and native keys); a junk `lookup` is dropped by the guard.
- Harness (both pages): the 가공되다 card shows COMPONENT WORDS with a
  nested 加工 word card (its head, hangul chip, star, chips, Used-in
  row, nested 加 and 工 cards with compounds) and a nested 되다 native
  card; the nested star saves 加工; the 공부하다 card shows the fallback
  rows (or nested character cards where the fixture has the
  characters) and its head chip still navigates; 공부했어 shows the
  form note over the same body; Korean-mode definitions on the nested
  cards; embed export of the hybrid includes the nested cards; English
  snapshots for non-hybrid cards unchanged.

## Firefox and the English name (ADDENDUM 2026-10-14, user-directed)

Jesse: "let's do it" (a Firefox port, after an assessment the same
day), and "the word 'korean' should be in the title on the English
store so that people can more easily find it in search".

### English name

- appName in _locales/en (and the built-in EN table in i18n.js):
  "Okpyeon: Korean Hanja Popup Dictionary" (38 characters; both stores'
  name limits are wider). The one inserted word is the whole change, so
  the name still reads as the product people already know. The Korean
  name 옥편: 한자 팝업 사전 is unchanged (한자 already says Korean to a
  Korean searcher). README, privacy policy and store-listing.md follow.
  Chrome shows the new name after the next package upload; the side
  panel header in the existing screenshots keeps the old one until the
  screenshot sets are retaken.

### One source tree, two packages

- extension/ stays the Chrome package exactly as it is. The Firefox
  package is generated from it at zip time by pipeline/make_firefox.py,
  which copies the tree to dist/firefox/ (gitignored), rewrites only
  manifest.json, and zips it to okpyeon-firefox-<version>.zip. No
  Firefox-only file lives in extension/; Firefox-only code paths live
  in the shared files behind feature checks.
- Manifest transform (Chrome to Firefox):
  - background: {"scripts": ["background.js"], "type": "module"}
    replaces the service worker (Firefox runs MV3 background scripts as
    event pages, never as service workers).
  - side_panel and the sidePanel permission are removed;
    sidebar_action is added: default_panel sidepanel/sidepanel.html,
    default_title __MSG_appName__, the same icons, open_at_install false.
  - host_permissions ["<all_urls>"] is added, matching the content
    script's existing reach, so Firefox asks for it at install instead
    of leaving the content script dormant until the user grants access
    per site.
  - browser_specific_settings.gecko: id "okpyeon@jjm4000.github.io"
    (permanent once submitted; change before the first upload if a
    different id is wanted), strict_min_version "140.0",
    data_collection_permissions {"required": ["none"]} (Okpyeon collects
    nothing; Mozilla requires the declaration for new add-ons, and the
    key exists from Firefox 140 on desktop). No gecko_android key, so
    addons.mozilla.org does not offer Okpyeon on Android (removed
    2026-12-29): Firefox for Android has no sidebar, where search, saved
    words and settings live, and the popup was never tested there.
  - Everything else (name, description, locales, omnibox keyword,
    content scripts, icons, action) carries over unchanged.
- The script validates its output: every file the manifest names
  exists in the copy, no Chrome-only key remains, the version equals
  the Chrome manifest's. Mozilla's `web-ext lint` must report no errors
  on dist/firefox/ (warnings listed in the release notes).

- DATA FILES UNDER 5 MB (found by the first lint, 2026-10-14): Mozilla's
  linter refuses any text file over 5 MB, and ko.json was 6.5 MB. The
  build writes its natives table to ko-natives.json; the worker fetches
  both files and merges them before guardKo, so the response shape and
  every reader are unchanged, and a missing natives file costs only the
  native definitions. Both packages ship the split (one source tree). A
  build verify check keeps every emitted JSON file under 5 MB.

### Runtime (extension/background.js)

- Feature checks, never user-agent sniffing: the Chrome paths keep
  testing chrome.sidePanel; the Firefox paths test
  globalThis.browser?.sidebarAction. In Chrome the Firefox paths are
  unreachable and the Chrome package is byte-identical in behaviour.
- Toolbar button: Chrome keeps setPanelBehavior. Firefox gets an
  action.onClicked listener that calls browser.sidebarAction.toggle()
  synchronously (a user-action handler, so the gesture holds).
- Omnibox Enter: where chrome.sidePanel is absent and sidebarAction is
  present, Enter sets the pending query and calls
  browser.sidebarAction.open() synchronously, exactly the Chrome
  handshake (the panel pulls the pending query at boot, an already-open
  panel is poked). If open() throws or rejects (Firefox may not count
  omnibox Enter as a user action), the pending query is cleared and the
  existing search-tab fallback runs. The window tracking stays
  Chrome-only (Firefox opens the sidebar in the current window).
- Nothing else changes: storage, messaging, data loading, i18n and the
  omnibox suggestions are the same calls on both browsers.

### Tests

- Node (test/lookup.test.mjs or a new test file): the background
  module still imports in Node with neither chrome nor browser defined;
  with a stub `browser.sidebarAction` and no `chrome.sidePanel`, Enter
  calls open() synchronously with the pending query set, and a
  rejecting open() clears it and opens the tab; the Chrome path is
  untouched with a stub chrome.sidePanel.
- Build: make_firefox.py's own checks, plus `web-ext lint` (via npx)
  with zero errors.
- Manual, in real Firefox (Jesse, after install): load the package
  with `web-ext run`; popup on a Korean page (selection and the
  hanja/hangul cards); toolbar button toggles the sidebar; omnibox
  `hj 국민` Enter opens the sidebar with the query, or the search tab
  if Firefox refuses the gesture (record which); Korean mode; saved
  words survive a browser restart; a fresh profile asks for site
  access at install.
- Manual result (Jesse, 2026-10-14, Firefox release, web-ext run): popup
  on selection, toolbar button opens the sidebar (left side, Firefox's
  default), omnibox Enter opens the sidebar directly (Firefox honours
  the gesture; 140, the oldest supported, refuses it and the search page
  takes the tab, seen 2026-12-31), Korean mode
  works. The restart check could not run: web-ext installs a temporary
  add-on, which Firefox removes on close. It is deferred to the first
  signed install from addons.mozilla.org.

### Store

- addons.mozilla.org listing from store-listing.md (English and Korean
  text, both screenshot sets), the privacy policy URL, and the source
  is the package itself: the code is hand-written and unminified, and
  the generated files are JSON data, so no separate source upload
  should be needed (if the reviewer asks, the repository holds the
  pipeline). Chrome and Firefox
  ship the same version number.

## Word-level sibling readings (ADDENDUM 2026-10-24, design settled by mockups)

The character cards' JP · CN line, on word cards: 學校 shows がっこう and
xuéxiào. Measured first (pipeline/spike_word_readings.py): the roadmap's
plan to build Mandarin by aligning per-character readings through the
hangul is wrong 8 to 9% of the time where it yields anything (乘客
shèngkè for chéngkè), so BOTH languages are attested-only, read from
English Wiktionary's Chinese and Japanese entries via kaikki (Jesse's
suggestion). Coverage of common words: Mandarin about 72%, Japanese 78%;
most misses are Korean-only coinages (代身, 今方), where no line is the
right answer. Decisions (Jesse, 2026-10-24): mockup A; Japanese first
chose the Sino reading first, then, the same day, the everyday reading
first with the Sino reading in parentheses when the two differ.

### Rendering (mockup A)

- On every word card, lead or nested (a hybrid's 戰爭 card, a component
  word card), one line under the head in exactly the character card's
  sino-line idiom: marker JP then the Japanese reading, a dot, marker CN
  then the Mandarin reading. Same two toggles (jaReadings, zhReadings),
  same markers (marker.ja / marker.zh: JP / CN, 일 / 중 under 한국어), same
  class and size rules as the character line. A language with no reading
  is omitted; with neither, no line. Toggles off: byte-identical.
- Japanese: the everyday reading first, in hiragana. When it is a native
  reading and the word also has a Sino one, the Sino reading follows in
  parentheses, muted: あした (みょうにち). When the everyday reading is
  itself Sino (がっこう), it stands alone. A word attested only with a
  native reading shows it alone. The character line keeps katakana for
  on'yomi; words are written in hiragana, as Japanese writes them.
- Mandarin: the word's attested pinyin as Wiktionary writes it (dàxué,
  biàn'ān, Dīngmǒ), one reading.
- The line follows the selected spelling: a homograph swap (사기: 詐欺 /
  士氣) re-renders it for the new spelling, as the rest of the body does.
- No tooltip, no new copy. Export, saved words and the omnibox are
  unchanged (word cards' Anki fields stay as they are; a JP/CN field for
  word cards is a later item if wanted).

### Data (pipeline, sino.json)

- sino.json gains a `words` table beside `chars`, keyed by words.json
  canonical key: `{"ja": "みょうにち", "jn": "あした", "zh": "míngrì"}`.
  `ja` is the Sino reading, `jn` the everyday native reading when it
  differs, `zh` the pinyin; each key is omitted when absent and a word
  with none is omitted. Display: `jn (ja)` when both are present,
  otherwise whichever one is. It rides in the file the toggles already load,
  so no new fetch.
- EVERYDAY READING FROM JMDICT (measured 2026-10-24, replacing a
  first-listed rule): Wiktionary orders a word's readings by etymology,
  not usage (相對 lists あいたい before そうたい; 終日 lists ひねもす before
  しゅうじつ), so it cannot say which reading is everyday. JMdict (EDRDG,
  CC BY-SA 4.0) marks each reading that appears in its frequency lists
  (ichi, news, spec, nf) and lists an entry's readings in usage order.
  Sino or native is decided by the existing on'yomi aligner (the one the
  Japanese compound bridge uses): a reading that parses into the
  characters' on'yomi, rendaku and sokuon allowed, is Sino.
- The rule, per words.json key (JMdict spellings canonicalized through
  variants.json): `ja` is the first common (frequency-marked) Sino
  reading, entries taken in order of their best marker. `jn` is set only
  when, inside the SAME JMdict entry as that Sino reading, the first
  listed reading is common, native, and starts with a different kana:
  明日 (あした, あす, みょうにち): ja みょうにち, jn あした. 今日 (きょう,
  こんにち): ja こんにち, jn きょう. 日本 (にほん, にっぽん): にほん does not
  align (ニチ shortens to に) but starts like にっぽん, so the word shows
  にほん alone, as jn. 相對: あいたい and そうたい are separate entries, so
  ja そうたい alone. 反應 (はんのう, はんおう): はんおう is unmarked, so no
  common Sino reading exists and the word shows はんのう alone, as jn. A
  word whose common readings are all native or mixed (場所 ばしょ, 先手
  せんて) shows its first common reading alone, as jn.
- Words JMdict lacks, or lists with no frequency marker, fall back to
  Wiktionary: the first Sino reading from English Wiktionary's Japanese
  entries (kaikki Japanese dump, head-template kana, kyūjitai forms
  joined) or the Japanese-language extract the build already parses. A
  fallback never sets `jn`.
- Mandarin source: the kaikki Chinese dump the Mandarin compound bridge
  already reads, the word's first Mandarin Pinyin, kept as written for
  display (the bridge strips spaces and apostrophes only to split).
- Anchors (build verify): 學校 ja がっこう zh xuéxiào; 明日 ja みょうにち jn
  あした zh míngrì; 今日 ja こんにち jn きょう; 日本 jn にほん, no ja; 相對 ja そうたい,
  no jn; 反應 jn はんのう, no ja; 終日 ja しゅうじつ, no jn; 國民 ja こくみん,
  no jn; 大學 zh dàxué; 音樂 ja おんがく
  zh yīnyuè; 代身 absent; every key is a words.json key; sino.json stays
  under 5 MB.

### Runtime

- background.js: attachSino hangs the word entry on each word match as
  `sinoWord` (keyed by the match's canonical spelling), on the same
  flagged path that hangs `sino` on char matches, including word matches
  inside hybrid part sub-lookups and component-word cards. guardSino
  already spreads unknown keys through; `words` is defended like
  `chars` (an object, else empty).
- content.js: the word card's body renders the line from
  `m.sinoWord` with the enabled languages, through the same helper the
  character line uses where it can.

### Tests

- Build verify: the anchors above.
- Node: attachSino hangs sinoWord on word matches by canonical key and
  only when flagged; nested sub-lookup word matches get it too; junk
  `words` reads as empty; unflagged responses byte-identical.
- Harness (both pages, fixtures extended with a words table): the line
  renders under a word card's head with each toggle alone and both; the
  everyday reading with the Sino one in parentheses (あした (みょうにち)); a word with only `jn`; Korean markers;
  a homograph swap updates it; a word with no entry renders no line;
  toggles off byte-identical; nested word card (the hybrid's 加工) shows
  it; English snapshots unchanged with toggles off.

## Readings follow the card, and school characters' eumhun (ADDENDUM 2026-10-24, measured)

Found in the cleanup survey Jesse asked for. Selecting the single
syllable 데 listed 大 待 臺 袋 as hanja read 데; 섹 listed 色, 첵 listed
冊. A character's `readings` carried 160 spellings its card never
showed, on 142 characters: about half are word-initial forms that
belong there (令 영 for 령, 年 연, 樂 낙), the rest spellings that merge
vowels the standard keeps apart (大 데, 色 섹, 冊 첵, 塊 궤, 戲 희 as 히)
plus junk (酉 닭, a hun). The same survey found 401 school-level
characters with no eumhun at all (互 showed only 호, never 서로 호),
because English Wiktionary gives them the sound alone.

- SCHOOL EUMHUN: Korean Wiktionary's appendix of the 1,800 school
  characters (부록:한문 교육용 기초 한자 1800, CC BY-SA, cached like the
  curriculum table) gives each its 훈음. A character with no eumhun takes
  the appendix's (互 서로 호, 仰 우러를 앙, 策 꾀 책); two huns written
  with one sound ("지날, 글 경") both take it. An existing eumhun is never
  overridden: where both exist, the sound agrees on 1,390 of 1,391. 407
  characters filled; no school-level character is left without eumhun.
- READINGS FOLLOW THE CARD: a character whose card shows eumhun emits
  only those readings and their word-initial forms (두음법칙: ㄹ to ㅇ
  before ㅣ and the y-vowels, ㄹ to ㄴ elsewhere, ㄴ to ㅇ before ㅣ and
  the y-vowels), so browse-by-sound still finds 令 under 영. A character
  without eumhun shows the list itself, minus a merged-vowel spelling of
  an earlier reading (策's 책 and 첵 kept 책 before 策 got its eumhun).
  The phonetic-component pass still reads the full list (兌 gives 銳 its
  sound through 예, which 兌's card does not show).
- Knock-on, reviewed by hand: the Mandarin pairing now names the eum
  the card shows (昭 zhāo 소, not 조; 異 yì 이, not 리). Secondary
  pairings with readings the card does not show go unpaired (徵 zhǐ, 革
  jí). Curated overrides: 行 and 尺 retired (the scorer now pairs them
  unaided, same result), 趣 keeps only 취 qù, 塞 (새 sài, 색 sè) and 罷
  (파 bà) added where the scorer ties.
- Anchors (build verify): 互 서로 호, 仰 우러를 앙, 策 꾀 책, 侵 침노할 침;
  every school-level character has eumhun; 大 without 데, 色 without
  섹, 冊 and 策 without 첵, 塊 without 궤; 令 keeps 영, 六 육, 樂 낙, 年
  연; 塞 and 罷 pairings.

## Word-parts tie-break (ADDENDUM 2026-10-24, measured)

Found when the test pages moved onto the real lookup code: the word
parts of a three-character word are a tie whenever both of its
two-character pieces are glossed words (大學生: 大學 + 生, or 大 + 學生),
and the dynamic program resolved every such tie toward the bare first
character, so 大學生's component row read 學生 and 韓國語's read 國語.
364 words.json words tie this way. Wiktionary's etymologies name the
split for 144 of them: the word plus a suffix for 119 (韓國語, 日本人,
月曜日, 中國語), a prefix plus a word for 25 (不可能, 無關心, 未完成).

- Rule: in a three-character word, a tie between a word here and a
  bare character here goes to the word, unless the character is a
  bound prefix: 不 無 未 非 再 反 一. Measured agreement with the 144:
  128 (the old tie-break: 25). 354 words change their parts.
- Longer words keep the old tie-break, which serves them better
  (三民 + 主義 and 人海 + 戰術 were broken by the general rule), and the
  measurement covered only three characters.
- Node test (real data): 大學生 大學+生, 韓國語 韓國+語, 中學生 中學+生,
  地下水 地下+水; 不可能 不+可能, 無關心 無+關心, 再放送 再+放送, 一部分
  一+部分; 三民主義 三+民+主義 and 人海戰術 人+海+戰術 unchanged.

## Test harness: one fixture file (ADDENDUM 2026-10-24)

The fake service worker and its fixture data, which every harness
addendum above calls "the fixture blocks, kept byte-identical between
the two pages", now live in ONE file, test-page/fixture.js, loaded by
both test-page/index.html and test-page/embed.html with a plain
<script src> (so file:// still works). Read every earlier mention of the
byte-identical blocks as this file. It must load before content.js.
- Same day, second step: the file no longer re-implements the worker's
  lookup rules. It loads extension/lookup.js and extension/background.js
  and answers every lookup through background.js's answerLookup (the
  worker's handleLookup minus the file loading, split out for this) and
  the compounds, used-in and found-in requests through the real
  builders, over the fixture tables in their file shapes. 860 lines of
  look-alike code went (whole-word precedence, the deconjugation gate,
  the romanized coverage collapse, hybrid parts, the sino and ko attach,
  the keyboard and romanized interpreters). The fixture data became
  faithful where the real code reads it differently: each char's `cw`
  rides on its entry and is the complete index (學's gained the five
  學生 compounds, so the pagination checks count 22), and 水 has a
  compound so "su" ranks 수 first as in the real data. The pages need
  http (ES modules); run_selfchecks serves them. The switch surfaced a
  real bug, the word-parts tie-break above. The saved-words store and
  its export remain an in-memory fake.
- 2026-10-25, third step: the saved-words store answers through
  extension/saved.js too. Each of the eleven saved and settings messages
  reads two in-memory records the way the worker reads
  chrome.storage.local (normalized on every read), calls the same
  saved.js function the worker's handler calls (toggleItem, checkKeys,
  moveItems, deleteFolder, normalizeSettings and the rest), and for the
  saved view and the export joins through joinItems and builds the file
  with buildAnkiTsv or buildCsv, behind background.js's own exportWantsSino
  and exportWantsKo gates. background.js exports two more pure helpers
  for this, mergeSettings and exportFilename (given a fixed date). What
  stays fake is the storage itself and the fixed stamps: every save is
  dated 2026-08-17 and so is the file. The starting settings are an
  explicit v2 record with native words off, the state the checks were
  written against. 207 lines of look-alike store, join and exporter code
  went, no check changed, and a deliberately broken separator in
  saved.js now fails an export check.

## Second-pass resolver: particles and contractions (ADDENDUM 2026-10-24, measured)

Measured with the real lookup over the 20,000 most frequent subtitle
tokens (native words on): a word, or a word plus one leftover
syllable, for 86.2% of the token mass; something found but two or more
syllables left over for 3.1%; nothing at all for 10.7%. The earlier
estimate (2.75% for nouns before two-syllable particles) overstated
that class: the greedy match already finds 사람 in 사람들이. The real
gaps are a one-syllable noun before a particle (집에, 돈을, 것을, 너도,
그는: the native pass has a two-syllable floor), contractions (그건,
이건, 그걸, 거예요, 거죠, 뭐야, 얘기, 제가, 니가), and false matches
inside particles (엄마한테 showed 馬韓, 일이에요 showed 一二).

- Where: the flagged (native words on) path only, after the existing
  claims (whole native headword, then conjugated form), for a hangul
  run neither claims and that is not itself a hanja word's hangul with
  a non-rare spelling. Unflagged responses stay byte-identical.
- PARTICLE STRIP: the run ends in a particle from a fixed list (longest
  first: 에게서 한테서 에게 한테 에서 까지 부터 으로 처럼 보다 마다 밖에
  조차 마저 이랑 이나 이든 이야 이에요 예요 이죠 이지 이고 이란 이며
  이면 께서 에는 에도 에만 들이 들은 들을 들의 들도 들과 들로 들에 들만
  들에게 들한테 and the one-syllable 이 가 은 는 을 를 에 의 도 와 과 로
  만 야 랑 나), and the remainder is explained whole: a remainder of two
  syllables or more is a native headword or a hanja word's hangul, and
  the run resolves as the remainder (엄마한테 is 엄마, no 馬韓); a
  one-syllable remainder with a noun or pronoun entry resolves to that
  native card (집에 is 집, 일이에요 is 일, no 一二).
- CONTRACTIONS: a fixed table to the full form's native card: 그건 그걸
  to 그것, 이건 이걸 to 이것, 저건 저걸 to 저것, and as a remainder before
  a particle 거 to 것 (거예요, 거죠, 거야), 뭐 to 무엇 (뭐야, 뭐가), 얘기 to
  이야기, 제 to 저 (제가), 내 to 나, 네 and 니 to 너 (니가).
- As built (2026-10-24), the lists also take the plural 들 alone (애들),
  the copula forms 입니다 인가 인데 이네 이다 (것입니다), numerals as a
  one-syllable remainder (둘이), 뭔 as a base (뭔가), and endings after a
  contracted base (거죠 거요 거다 거에요, 뭐지 뭐라고 뭐든, 제게). A
  contraction answers with the noun, pronoun and numeral senses only (제게
  is the pronoun 저, not the determiner).
- Measured after: nothing found for 4.95% of the subtitle token mass
  (was 10.65%). What remains is mostly one-syllable hanja nouns before a
  particle (전에, 문을, 차를: no native entry to answer with),
  interjections and loanwords the dictionary lacks (아뇨, 닥터, 헤이), and
  bound-noun constructions after a verb form (하는거야 still finds 去夜).
- Rendering is unchanged: the remainder's or full form's ordinary card,
  with no note, the way a one-syllable particle is skipped today.
- Tests: node (집에, 엄마한테 without 馬韓, 일이에요 without 一二, 그건,
  거예요, 니가, 사람들이; a hanja word ending in particle-like syllables
  keeps its card; unflagged byte-identical), and the subtitle measurement
  rerun with the before and after shares recorded in ROADMAP.md.

## Native words on by default (ADDENDUM 2026-10-25, user-directed)

Measured with the real lookup over the 20,000 most frequent subtitle
tokens: with native words off (the old default), 2.5% of the token
mass answered with only a mid-word hanja fragment, the wrong word
outright: 이야기 showed 夜氣, 그대로 大路, 저기요 紀要, 아무도 武道,
대해서 楷書, because the native word holding them was invisible to the
lookup. With native words on the share is 1.3%. Jesse: turn it on by
default.

- saved.js settings v2: `nativeWords` defaults to true. A record from
  before v2 (every record written while the default was off, first-run
  records included, since the first run writes the defaults) reads as on
  once; the first settings write after that stores the user's choice in
  a v2 record, which is then respected. A user who had switched native
  words off before v2 gets them on once; that cannot be told apart from
  the default and is accepted.
- MIGRATION (added the same day, found while measuring the content
  script): the page popup reads the stored record itself, not through
  the worker, and 1.4 wrote nativeWords:false into every record. Read
  rule alone, an updated user would get native words in the sidebar but
  not in the popup. So the worker rewrites a pre-v2 record as v2 when the
  extension installs or updates (runtime.onInstalled), keeping every
  other choice (language, readings toggles, default folder, Anki
  fields). A v2 record and a missing one are left alone. The popup's
  predicate is unchanged: it reads the stored nativeWords, and an absent
  record reads as off until the worker writes the first one.
- Everything native-off still exists and stays byte-identical when a
  user turns the setting off. The test harness keeps its own starting
  state (native off), which the checks are written against.

## Bound nouns after a verb form (ADDENDUM 2026-10-25, measured)

Measured with the real lookup over the 20,000 most frequent subtitle
tokens, native words on: after the second pass, 1.34% of the token mass
answered with only a mid-word fragment. The largest class was a verb's
modifier form plus a bound noun written without the space: 할거야,
않을거야, 있을거야 and 하는거야 all showed 去夜 (last night), the hanja
word inside 거야. 거 is short for 것 ("thing"), and the part in front is
the verb in the form that modifies a noun (할 is 하다, 하는 is 하다).

- BOUND-NOUN CLAIM: a hangul run that is a prefix plus a bound noun
  plus a tail, where the prefix closes in ㄴ or ㄹ (the modifier endings)
  and deconjugates to a verb or adjective headword, claims the whole run
  as a form of that lemma. The card is the lemma's, with the usual note
  ("할거야 → form of 하다"). The bound nouns and their tails:
  - 거: 야 예요 에요 죠 지요 지 요 다 고 라고 니 냐 든 잖아, or none.
  - 것: 이야 이다 입니다 이에요 이죠 이지 이고 이라고 은 을 이 도 만,
    or none.
  - 건 (것은, 것인): 가요 가 데 데요 지 지도, or none (하는건가요, 할건데).
  - 걸 (것을): 요, or none (하는걸). 게 (것이): none (하는게).
- Order: the whole run as a conjugated form first, then the bound-noun
  claim, then the run minus its last syllable. The bound-noun claim
  covers the whole run, so it goes before the shorter try (하는걸 is
  하는걸, not 하는 plus a stray 걸).
- A word wins: when a native headword or an attested hanja word
  anchored at the first syllable reaches the bound noun, the claim
  stands down. 선거야 is 選擧 (election) plus 야, never 서다's 선 plus
  거야; 근거야 is 根據. Scanned over every words.json and native.json key
  ending in 거 or 것 after an ㄴ or ㄹ syllable: one rare word (一擧 in
  일거라고) yields to a verb form.
- The generator gains a one-syllable opt-in (`minSyllables: 1`) for the
  prefix only, since 할 and 될 are one syllable. Its default floor of two
  syllables stays: a lone syllable selected on a page is still the
  reading browse.
- A run that is a bare 건 or 걸 plus one of its tails (건가요, 건데, 걸요)
  is 것, answered by the second pass. The generator would read 건가요 as
  걸다 ("to hang") plus ㄴ가요, which is far rarer.
- Also found in the same measurement and fixed the same way:
  - The question ending ㄴ가 (아닌가요, 그런가) and the colloquial 다구
    (있다구요) join the generator's inventory, as listed in the
    Deconjugation section. Recall over the Wiktionary tables is
    unchanged at 99.90%; the share of hanja keys that deconjugate went
    from 3.52% to 3.58%, inside the 4% ceiling.
  - A contracted lemma head: 얘기해 deconjugates to 얘기하다, which the
    dictionary holds as 이야기하다; the claim answers 이야기하다. Was 己亥.
  - Second-pass tails after a contracted base: 라고요 라구요 냐고요 라구
    냐고 래요 래 데요 고요 (뭐라고요 was 고요), and 뭔가 as a base and a
    whole run (뭔가가 is 무엇, was 假家).
  - Second-pass copula endings: 인지 인가요 인데요 이라면 이라고 이라서
    이라도 이라는 이니까 이지만 이었다 이었어 이었고 이잖아 (사실이라면 is
    事實, no 라면). The forms that drop the 이 (라면 라고 라서 라도 라는
    니까 지만 였다 였어 였고 잖아) follow a vowel only, as the copula does:
    친구라면 is 親舊, and 컵라면 keeps its 라면.
  - Second-pass particles, contracted or stacked: 에겐 한텐 에선 으론
    에게도 한테도 에서도 까지도 에게는 한테는 에서는 으로는 으로도
    (나에겐 is 나). 보고 and 이서 come off a one-syllable word only (나보고
    is 나, 둘이서 is 둘), so 경과보고 keeps 報告.
- Measured after: a mid-word fragment alone for 0.51% of the token
  mass, counting a contraction answer (거예요 is 것) as a whole answer;
  the same count before this change was 0.91%. What remains is mostly
  loanwords and names (프랭크 finds 랭크, 브라이언 俚言) and verbs with a
  helper verb written without the space (보여주고 finds 驪州, 말해주지
  海州), both separate items.
- Left out: the bound noun 리 (그럴리가). Names such as 빌리가 and 찰리가
  (Billy, Charlie plus 가) would read as 빌다 and 차다.
- Tests: node (each bound-noun case answers its lemma with the whole run
  as the form and no hanja; 선거야 and 근거야 keep their words; 아닌가요,
  얘기해, 건가요, 뭐라고요, 사실이라면, 친구라면, 컵라면, 경과보고;
  unflagged untouched) and the generator's opt-in and new endings.

## Unknown loanwords (ADDENDUM 2026-10-25, measured)

After the bound-noun claim, the largest class of fragment answers in
the subtitle measurement was names and loanwords the dictionary lacks:
프랭크 (Frank) showed 랭크 (rank), 브라이언 (Brian) 俚言, 엘리자베스
(Elizabeth) 利子, 크리스티나 크리, 빈센트 (Vincent) 센트. The
longest-match passes find a word inside the transliteration.

- LOANWORD SYLLABLES: 55 syllables that are no hanja's reading and lean
  hard to loanwords in native.json, measured 2026-10-25: at least 10
  loanword headwords hold the syllable, at least three times as many as
  native and hybrid headwords together. The list, by loanword count:
  스 트 크 프 카 테 티 플 페 케 브 커 션 클 퍼 즈 블 콘 링 늄 폰 륨 쿠
  텔 츠 펜 쇼 콜 슈 롤 즘 웨 센 램 핑 랜 셔 텐 벨 멘 켓 킹 킬 팅 딘 몬
  팬 턴 큐 벤 릴 셀 닝 딩 컨. Two native suffixes spell with them and do
  not count: the 스 of -스럽다 before 럽 러 런 레 (사랑스런, 유감스럽게도)
  and the 컨 of -컨대 before 대 데 (맹세컨대).
- THE RULE: on the flagged path, for a hangul run that no claim covers
  (no headword, conjugated form, bound noun or second-pass answer), the
  words the lookup would find are worked out first: rule 3b spans, then
  native words in the gaps, as coverageOf already does. If the run holds
  a loanword syllable and those words either leave one unexplained
  (프랭크: 랭크 leaves 프) or miss the run's first syllable (빈센트: 센트
  leaves 빈), the run is a transliteration and answers nothing, hanja
  and native alike. coverageOf counts it as covering nothing, so the
  romanized search agrees.
- Kept: a compound whose words explain every loanword syllable and the
  start (버스정류장 is 버스 plus 停留場, 스트레스해소 is 스트레스 plus 解消,
  영국스타일 is 英國 plus 스타일), and every dictionary loanword (스트레스,
  테스트), since a claim covers those first.
- Measured with the real lookup over the 20,000 most frequent subtitle
  tokens: the answer changes for 113 tokens, 0.18% of the token mass,
  all from a fragment to nothing. One lost a right answer: 번역싱크, a
  subtitle credit, loses 飜譯 (번역) to its 싱크. A mid-word fragment alone
  now answers 0.41% of the token mass, down from 0.51%.
- Left: names whose syllables are all Sino readings or native-leaning
  (헤일리 finds 一理, 라이언 俚言, 오말리 말리). A name list would be a
  separate data source.
- Tests: node (프랭크, 프랭크가, 브라이언, 엘리자베스, 빈센트, 그레이스,
  크리스토퍼 and 오스카 answer nothing; 버스정류장, 스트레스해소,
  영국스타일, 컴퓨터게임, 스트레스, 테스트, 사랑스런, 유감스럽게도 and
  맹세컨대 keep their words; unflagged 브라이언 untouched).

## Start word (ADDENDUM 2026-10-25, measured)

Found while checking the loanword rule on compounds: 드라마같은 showed
羅馬 (Rome, read 라마) and no 드라마; 택시기사 showed 猜忌 (시기) and no
택시. For a run no claim covers, rule 3b's spans were placed first and
native words only filled the gaps between them, so a hanja word
beginning inside the run's first native word won. Over the 20,000 most
frequent subtitle tokens this lost the start word for 19 tokens, 0.02%
of the token mass, with answers such as 다음주에 (next week) showing 飮酒
(drinking), 마찬가지예요 讚歌 and 혼자서는 字書.

- THE RULE: on the flagged path, for a run no claim covers (after the
  second pass and the loanword rule), when the longest native headword
  at the start is shorter than the run and the first rule 3b span begins
  inside it, the headword keeps its syllables. The native pass answers
  with it, and rule 3b sees only what follows. coverageOf counts it the
  same way.
- When what follows is particles only, up to three from the second-pass
  list (누구보다도 is 누구 plus 보다 plus 도), it goes with the start word
  and nothing is found inside it.
- A hanja word that starts the run still wins (대학에서 is 大學), and a
  native word that ends before the first span was already found.
- Measured: 15 of the frequent subtitle tokens change, every one now
  showing its start word (다음주에 다음, 마찬가지에요 마찬가지, 걱정말아요
  걱정, 장난치는 장난). Four keep a fragment from the verb ending after it
  (혼자서도 書道, 장난치지 差池). Spot-checked compounds hold: 나무의자,
  바다낚시, 아침식사, 엄마친구, 하루종일. A mid-word fragment alone now
  answers 0.39% of the token mass, down from 0.41%.
- Left: a rare hanja word at the start still beats a common native word
  there (우리회사 shows 牛李 first, 이사람 shows 移徙).
- Tests: node (다음주에, 마찬가지에요, 드라마같은, 택시기사, 누구보다도;
  대학에서 and 나무의자 hold; unflagged 다음주에 untouched).

## Popup off per site, and recent lookups (ADDENDUM 2026-10-26, design settled by mockups)

Two roadmap items, built together because both are settings plus one
small surface each. Mockups of three options per feature, drawn into the
real popup and sidebar; Jesse picked option A for both. A third item, a
keyboard shortcut for the current selection with an "only with the
shortcut" mode, was mocked and set aside: turning the popup off per site
covers the same complaint. It is in ROADMAP.md.

### Popup off per site

- SETTING: `offSites`, a list of host names, in the settings record
  (no version bump: an absent field reads as an empty list). The worker
  normalizes it: each entry through normalizeSite (below), duplicates
  dropped, first 500 kept. A listed site covers its subdomains: an entry
  `example.com` turns the popup off on `example.com` and on
  `news.example.com`.
- normalizeSite(text): a typed site or URL to a bare host name, or ""
  when it is not one. A scheme is optional (`https://www.Example.com/a`
  and `www.example.com` both give `www.example.com`); the host is what the
  URL parser makes of it, lowercased, so a Korean domain comes out in its
  punycode form, the form `location.hostname` has. Ports, paths and a
  trailing dot go. Accepted: dotted names, single labels (`localhost`),
  IPv4, bracketed IPv6.
- THE POPUP FOOTER (superseded 2026-12-31 by "The popup's menu"; the
  notice, Undo and the gate below are unchanged)
  (page popup only, never the sidebar, never on a page
  without a host name such as a local file): one line at the bottom of
  every popup view, sticky at the panel's bottom edge (revised 2026-11-11:
  it scrolls with the cards, see "The popup footer scrolls with the
  cards"), the wordmark 玉篇
  on the left and a button on the right, "Turn off on <host>"
  (`<host>에서 끄기`), the host in bold. It is chrome, outside the view, so
  it survives navigation inside the popup.
- Clicking it sends {type: "siteSet", site, off: true}. On success the
  popup shows a notice in place of the cards: "Okpyeon is off on <host>.",
  a muted line ("Selecting text on this site no longer opens the popup.
  The sidebar still works here. To turn it back on, use Settings."), and
  an Undo button. Undo sends {type: "siteSet", site, off: false} and
  brings the cards back. The notice closes like the popup does (Escape, a
  click outside, scrolling).
- THE GATE: on a page whose host an `offSites` entry covers, selecting
  text does nothing: no lookup is sent and no popup opens. The content
  script reads the stored record it already keeps (and takes the worker's
  answer to siteSet at once, so the gate holds before the storage event
  lands). The sidebar is never gated.
- SETTINGS: a "Sites" group at the very bottom of the settings view,
  after Anki export: one row, "Popup off on these sites", with a note
  ("Selecting text on these sites does nothing. The sidebar still works
  everywhere."), the list (each host with a "Turn back on" button), and a
  box to add a site by name with an Add button. An unusable entry shows
  "That is not a site name." under the box. An empty list says "None yet.
  The line at the bottom of the popup turns it off on a site."
- {type: "siteSet", site, off} → {ok: true, settings} with the stored,
  normalized record, or {ok: false, error: "not a site"}. The worker
  reads, changes and writes inside its storage chain, so two tabs cannot
  lose each other's change.

### Recent lookups

- WHAT IS RECORDED: every new root view the popup or the sidebar search
  shows, as ONE entry for its first card: a hanja word (the spelling, its
  hangul, the first definition), a character (the glyph, its eumhun, the
  first definition as character rows show it), or a native word (the
  headword, the first definition). The definition is the one the card
  shows, so under 한국어 it is the first Korean sense. A reading list (a
  selected syllable) and a view with no cards record nothing; navigating
  inside a view records nothing.
- STORAGE: a third record, `okpRecent` = {v: 1, items: [{kind, q, head,
  sub, gloss, at}]}, newest first. `kind` is word, char or native; `q`
  is what clicking searches (the spelling, the glyph, the headword);
  `at` is the time. A repeat (same kind and q) moves to the top instead
  of appearing twice. The last 20 are kept. The worker is the only
  writer, like the other two records.
- SETTING: `recentLookups`, a boolean, on by default; an absent field
  reads as on. Off records nothing, and turning it off clears the record.
  The row sits in the Search group: "Recent lookups", with the note
  "Keeps your last 20 lookups on this computer and lists them when the
  search box is empty. Nothing is sent anywhere.", the toggle, and a
  "Clear now" button.
- THE LIST: in the sidebar's empty search state, under the hint line, a
  "Recent" heading with a Clear button, then the first 8 entries as rows
  in the Saved view's row style (head, sub, gloss). Clicking a row puts
  its `q` in the search box and searches it. The list is hidden while
  results show, when there are no entries, and when the setting is off.
  It refreshes when the record changes (a lookup on a page while the
  sidebar sits empty appears at once).
- Messages: {type: "recentAdd", entry} (a no-op when the setting is off),
  {type: "recentGet"} → {ok: true, items}, {type: "recentClear"}.
- PRIVACY: the store's privacy policy said lookups are never recorded.
  It now says the last 20 are kept on the computer for this list, can be
  turned off and cleared, and are never sent anywhere; the per-site list
  is described the same way. Neither leaves the device, so the store
  disclosures ("no data collected") stand.

### Shared

- Both lists' rules are pure functions in saved.js (normalizeSite,
  siteIsOff, withSite, normalizeRecent, addRecent), used by the worker and
  by the test fixture. The content script is a classic script and cannot
  import them; it carries its own two-line copy of siteIsOff.
- The harness's fake worker answers the four new messages through those
  functions, and counts them as storage traffic, not lookups.
- Tests: node (normalizeSite, siteIsOff and the subdomain rule, withSite,
  the settings defaults, normalizeRecent, addRecent's move-to-top and cap,
  the routed message set); harness (the popup footer and its notice, Undo,
  the gate, the recorded entry for a word, a character and a native word,
  the Sites group last in settings with add and remove, the recent row and
  Clear now, the empty-state list, its click, and its Clear).

## Jōyō and kyūjitai variant links, and characters filed as words (ADDENDUM 2026-11-03, measured)

Reported by Jesse: selecting 払 found nothing. 払 is the Japanese new
form (shinjitai) of 拂 (떨칠 불), and no variant source linked the two:
Unihan has no variant field for 払, English Wiktionary's Translingual
entry has no related form, and Japanese Wiktionary has no entry. The
"See also: 拂" line at the top of the English Wiktionary page is the
page-level also note, which links look-alikes too (己 lists 已 and 巳),
so it is not used. Two sources already in the cache do state the pair.

- JŌYŌ PAIRS: the English Wikipedia jōyō table (cached since sino.json
  tier 1) gives each jōyō character's kyūjitai. Its pairs become variant
  links, new form to old, ranked below the Korean, Translingual and
  ja.wiktionary sources and above Unihan's inverted simplified, Z and
  semantic links. A new form with two or more old forms is skipped.
  Measured against the 1.5 data: 15 gaps filled (仏 剰 壌 恵 慎 払 拠 斎
  桟 渓 焼 舎 鋳 駅 髄), 235 links agree, and 2 disagree, where a source
  ranked higher keeps its link (壱 stays 一, 叙 stays 敘).
- JAPANESE KYŪJITAI FORMS: English Wiktionary's Japanese character
  entries list the old form under forms, tagged kyūjitai (払: 拂). They
  become the lowest-ranked source, so they only fill gaps: 125 more
  forms (壷 壺, 篭 籠, 蝋 蠟, 鴎 鷗 and many rare ones). Where they
  disagree with a link that exists they lose: 开 stays 開 (the entry
  names 幵).
- CHARACTERS FILED AS WORDS: 腦 had no hanja.json entry. Its Korean
  section files it as a noun ("hanja form of 뇌 (brain)", eumhun 머릿골
  뇌), and only entries filed as characters reached the character
  handler. Unihan's semantic link then sent 腦 to 匘, an obscure form: a
  selected 腦 showed a 匘 card, every word was keyed with 匘 (뇌졸중 as
  匘卒中), and 脳 (Japanese) and 脑 (Simplified) mapped to nothing. A
  single-character entry that is not filed as a character but carries an
  eumhun form now goes to the character handler when the dump has no
  character entry for that character. Three are: 腦 (머릿골 뇌), 謂 (이를
  위) and 圕 (도서관 서, no longer read as a form of 圖). The 28 others
  have character entries and are left as they were. 匘 keeps its own
  entry.
- Verify anchors: 払 to 拂, 仏 to 佛, 駅 to 驛, 脳 and 脑 to 腦; 腦 has
  머릿골 뇌; 腦卒中 is a words key and 匘卒中 is not; 謂 has 이를 위.
- Built 2026-11-03 (192 verify checks): hanja.json gains 圕 腦 謂 (腦 at
  the high-school level, 匘 now rare); variants.json gains 128 links and
  drops 圕 to 圖 and 腦 to 匘; 44 word keys move from 匘 to 腦 (匘卒中 is
  腦卒中 again), their Korean definitions with them; sino.json gains
  Japanese readings on 鑪 馱 鹼 and on words now reachable through a new
  form (支拂, 始發驛, 佛殿), and 平壤 reads ピョンヤン. Nothing else
  changed.

## Lone syllables, fused particles, and characters with no Korean section (ADDENDUM 2026-11-03, measured)

Measured with the real lookup over the 20,000 most frequent subtitle
tokens, native words on: 9.64% of the token mass found nothing at all.
Half of that was one syllable, and most of those were native words (그 좀
더 못 때 밤 옷 몸): native lookup has a two-syllable floor, and a syllable
no hanja is read as has no reading list either. Jesse: fix them.

- LONE SYLLABLES: a selection of exactly one syllable that some hanja is
  read as keeps its reading list alone, as before (말, 일: what to add
  there is a mockup question). One that no hanja is read as answers
  natively, flagged path only: first the word under a fused particle
  when the base is a pronoun or a contraction base (넌 is 너 + 는, 널 is
  너 + 를, 뭘 is 무엇), then the syllable's own headword (좀, 밤; 널 the
  plank), and a verb form only when neither exists (돼, 될, 큰: 되다,
  되다, 크다, with the usual "form of" note). A one-syllable particle
  selected alone (는, 를) answers nothing. The generator's one-syllable
  opt-in serves the verb forms.
- FUSED PARTICLES on a longer run: when no particle split explains the
  run and it ends in ㄴ or ㄹ that is a fused 는 or 를, the run without
  that consonant answers if it is a native noun, pronoun or numeral, or
  a contraction base (자넨 is 자네, 소릴 is 소리, 그땐 is 그때, 얘길 is
  이야기). It comes after the ordinary split, so 이만 stays 이 + 만, not
  이마, and a last syllable that is itself a particle (는 은 을 를) is never
  read as fused (차를 is 차 + 를, never 차르).
- ONE-SYLLABLE HANJA NOUNS before a particle (전에, 후에, 문을, 차를):
  the last resort of the second pass answers with that syllable's
  reading list, since one syllable cannot say which hanja it is (문 is
  門 or 文). Only when no other split explains the run, the run is no
  word itself, native or hanja (주로 keeps its card), no native word
  starts it (아이에요 is 아이), and the particle is not 나 or 야, which
  follow verbs and names as often as nouns (아나). The list renders after
  the run's other matches, as a selected syllable's does.
- ROMANIZED SEARCH: a reading list counts as a whole answer only for the
  syllable it browses, and the second pass's lists cover nothing, so a
  romanized candidate like 한을 never rivals 하늘.
- Measured after: nothing found for 4.00% of the token mass (was 9.64%).
  Nine frequent tokens changed an existing answer, each from a fragment
  to the right syllable's reading list (전에도 was 에도, 전부터 全部,
  편이에요 便易, 전보다 電報). Left: 아나 (the generator does not drop
  알다's ㄹ before 나), 제길 reads as 제기.
- CHARACTERS WITH NO KOREAN SECTION: English Wiktionary gives no Korean
  section to nine characters Korea uses (Unihan's core set with a Korean
  source). One is built from Unihan alone when it has a Korean reading
  and an English definition and nothing maps it elsewhere, decided after
  the variant map so no mapping changes: 㥠 䨒 垣 羔 羲. Their cards show
  the reading and the definition, with no hun. The four without a
  definition stay out.
- SCHOOL LIST GLYPHS: Unihan's school list and the tier table record 衰
  as U+2E569 𮕩, a code point no page uses, so 衰 read as Advanced. A
  listed character with no entry passes its membership and tier to the
  one character the Korean Wiktionary appendix lists in its place
  (outside Unihan's list, with an entry, sharing its reading): 𮕩 to 衰,
  now High school.
- Left: 舗 (Japanese for 鋪) has no stated link in any source.
- Tests: node (lone syllables, fused particles, the reading fallback and
  its guards, 垣 羔 衰); the build verifies 垣 and 羔 and 衰's level (195
  checks).

## A native word above its reading list, and helper verbs (ADDENDUM 2026-11-03, design settled by mockups)

Two layouts drawn into the real popup; Jesse chose option A on each. A
data fix found while measuring the first rides along.

- A SYLLABLE THAT IS A READING AND A WORD (말, 일, 수, 집): a selected
  syllable that some hanja is read as now also answers natively, flagged
  path only, with the words the lone-syllable rule finds: the word under
  a fused particle, then the syllable's own headword (말; 날 the day,
  after 나 for 나를). Verb forms stay out here: 산 is far more often 山
  than a form of 살다, and 간 than 가다's.
- FUSED PARTICLES ON ONE SYLLABLE, revised: the base must be one speech
  fuses 는 or 를 into, a short grammar list: 나 너 저 걔 얘 쟤 and the
  contraction bases 거 (것) and 뭐 (무엇). So 난 날 넌 널 전 절 걘 얜 쟨 건
  걸 뭔 뭘 fuse. 이 and 그 do not (인 and 일 are no contractions), nor do
  내 제 네, which change shape only before 가 (젤 is not 제 + 를).
- A PARTICLE SELECTED ALONE, revised: it is still never a verb form (는
  is not 늘다's), but a particle that is also a headword keeps it (나 the
  pronoun, 이 this).
- Rendering (option A): in a view of one group whose matches are reading
  lists and nothing else, the native cards render above the list. The
  view's key and crumb stay the syllable ("reading:말"). A view of two
  interpretations keeps today's order, the native cards last. Recent
  lookups record the native card that now leads (말), as they record any
  native lead; a reading list alone is still not recorded.
- Measured: 287 of the 20,000 most frequent subtitle tokens are lone
  syllables some hanja is read as, 12.32% of the token mass, and 191 of
  them (10.90%) gain a native card.
- NATIVE SENSES WRITTEN AS HANJA: six native.json entries list a
  Sino-Korean sense as a hanja and a colon (난's "亂: revolt", 작's "作: a
  work by"). The build drops such a sense, since the hanja's own card
  holds it, and an entry left with no sense leaves the table: 난 균 작 허
  go, 척 keeps "pretense" and 환 keeps its two native senses. 난's
  Korean entry (naan bread, a mismatch) goes with it.
- HELPER VERBS (보여주고 is 보이다 + 주다, 해봐 is 하다 + 보다): Korean
  writes a helper verb after the main verb's -어 form, often with no
  space. A run the conjugated-form claim cannot take whole is tried as a
  main part in its -어 form plus a helper part, after the bound noun and
  before the run minus one syllable:
  - The main part is an -어 form: its last syllable is open with the
    vowel the ending leaves (ㅏ ㅓ ㅕ ㅘ ㅝ ㅐ ㅙ ㅔ ㅒ: 가, 먹어, 보여, 도와,
    줘, 해, 돼), and the generator's new infinitiveLemmas proposes the
    lemma, reading the part only as that form (보여 is 보이다, never
    보다). The dictionary keeps a lemma with a verb or adjective entry;
    얘기 expands to 이야기 as elsewhere. A native pronoun is never a main
    part (나봐 is 나 + 봐).
  - The helper part deconjugates to one of 주다 드리다 보다 가다 오다
    버리다 놓다 두다 내다 대다 치우다 있다 보이다. 지다 and 하다 are left
    out: their glosses do not say what they do as helpers, and the
    common compounds (만들어지다, 좋아하다) are headwords.
  - Split points are tried from the longest main part down. The main
    part is at most native.json's longest headword (an -어 form is no
    longer than its lemma) and the helper part at most six syllables
    (주시겠습니까), which keeps the romanized path's 256 candidates of a
    garbage query inside its budget. A word that explains the whole run
    blocks the split, as it blocks the whole-run form (매주 is 每週). A helper part that is also a particle where it
    stands (가 and 와 after any word, 보고 after one syllable, 보다) is
    left to the particle split: 내가 is 나 + 가, 차가 is 차 + 가, 나보고
    is 나 + 보고.
  - Lexicalized compounds are headwords and claim first (도와주다,
    알아보다, 들어가다); this rule only reaches the ones the dictionary
    lacks.
- Wire: every match of a helper claim carries `form` (the run) and
  `helper` (the helper's lemma). The main lemma's verb and adjective
  entries come first, ordered as joinForm orders them, then the helper's
  verb entries. A main lemma that is the helper itself (봐봐) is one
  card.
- Rendering (option A): the first native card in the view whose entries
  carry `helper` draws one note, "보여주고 → 보이다 + 주다"
  (t("form.helper", {LEMMA, HELPER}) after the bold form and the arrow),
  and every later card of the same form draws none, so the helper's card
  sits under the main verb's with no note of its own. aria-label
  t("aria.helperOf", {FORM, LEMMA, HELPER}). With two main lemmas
  (들어봐: 듣다, 들다) the note names the first.
- Copy (binding):

  | key | English | 한국어 |
  |---|---|---|
  | form.helper | $LEMMA$ + $HELPER$ | $LEMMA$ + $HELPER$ |
  | aria.helperOf | $FORM$, $LEMMA$ plus $HELPER$ | $FORM$, $LEMMA$와 $HELPER$ |

  Every lemma ends in 다, so 와 is always the right particle.
- Measured over the same 20,000 tokens: 294 (0.56% of the token mass)
  are helper claims. 150 of them found nothing before (해봐, 해줘, 살아있는),
  and 144 replace a fragment (보여주고 was 驪州, 해주세요 海州, 죽어가는 御街)
  or one verb without its helper (말해봐 was 말하다 alone, 보여줘 보다 and
  보이다). Nothing found overall: 3.72% of the token mass (was 4.00%).
- Left: 해보고 stays 해 (the sun) + 보고, since 보고 is a particle after one
  syllable; 해 and 할 show no verb form beside their lists; 드리다 is not
  in the native table, so 도와드릴까요 finds no helper.
- Tests: node (infinitiveLemmas; 말 with its card and its list; 난 with
  나; 산 with no verb form; 보여주고, 해봐, 해주세요, 죽어가는, 들어봐 and
  봐봐 as helper claims; 내가, 차가, 나보고, 나봐 and 매주 never; the
  romanized collapse counts a helper claim whole); harness (말 renders the
  native card above the list; 보여주고 renders one note and both cards;
  Korean copy); build verify (난 has no native entry, 척 keeps pretense).

## Lone verb forms, 보고, and 드리다 (ADDENDUM 2026-11-03, measured)

What the helper-verb round left. Jesse: fix those.

- LONE VERB FORMS: a lone syllable's verb forms now also join beside its
  own words or its reading list when the lemma is in lemma-frequency
  bucket 0 or 1, fifteen verbs: 하다 가다 보다 되다 알다 있다 없다 같다 좋다
  모르다 아니다 않다 그러다 그렇다 그리다. When nothing else answers, every
  form joins as before (돼, 될, 큰), and a particle selected alone still
  gets none (는). Order: the fused word, the headword, the forms, then the
  reading list, so 해 shows the sun, then 하다 under "해 → form of 하다",
  then the hanja read 해. 산 stays 山 alone (살다 and 사다 are bucket 2).
- BARE STEMS: an open syllable read as its own stem is no form unless it
  is its own -어 form: 가 is 가다's (가 + 아), but 하 is never 하다's (해 is)
  and 되 never 되다's (돼 is). infinitiveLemmas says the same for any stem
  ending in 하. A closed ㄹ stem is its own modifier form and stays (쓸 is
  쓸다's, 알 알다's).
- Measured on the 20,000 most frequent subtitle tokens: 13 lone syllables
  gain a verb card, 2.02% of the token mass (안 한 할 해 가 갈 본 볼 알 간 함
  봄 감). The gate cannot see context, and that costs three cards: 안 gains
  알다 (its past modifier) under the adverb's card, and 봄 and 감 gain 보다
  and 가다 (their -ㅁ noun forms) under spring and persimmon.
- 보고 AFTER AN -어 FORM: the particle 보고 is said to a person, and a
  pronoun never starts a helper split, so after an -어 form 보고 is the
  helper: 해보고 is 하다 + 보다 (138 subtitle tokens; 가보고 43, 써보고 9)
  against one 애보고. 보다 stays a particle where it stands: 차보다, 개보다
  and 배보다 outnumber 해보다 and 가보다.
- 드리다: Wiktionary files both its senses as form-of ("humble form of 주다
  (juda); to offer, to give, to present"), so the quality bar dropped
  them as pointers, and the inflected-stub rule read "to present" as the
  tense. A sense tagged honorific or humble whose gloss opens "honorific
  form of" or "humble form of" and goes on, after a semicolon, to define
  the word is now kept, and the stub rule passes it. Only 드리다 enters
  the table; 여쭈다 gains "to ask; to enquire", and 제게 ("dative form of
  저; 제 + -게") stays out. 26 frequent tokens now reach 드리다 (2,370
  occurrences), 12 of them as a helper (도와드릴까요 is 돕다 + 드리다,
  해드릴게요 하다 + 드리다). With 드리다 ranked, 돌리다 and 예약하다 move down
  one lemma bucket.
- Nothing found overall: 3.69% of the token mass (was 3.72%).
- Tests: node (해 with the sun and 하다, 할 with 하다, 하 and 되 with no
  lemma, 쓸 keeping 쓸다, 해보고 and 가보고 as helper claims, 나보고 and
  해보다 as particles, 도와드릴까요; infinitiveLemmas never reads 하 as
  하다's); build verify (드리다 present with its giving sense, 내게 and 제게
  absent, the stub scan exempting a defined honorific form).

## The popup footer scrolls with the cards (ADDENDUM 2026-11-11, user-directed; superseded 2026-12-31)

Jesse: the "Turn off on <host>" line should not stay pinned at the bottom
however the popup scrolls; it takes up too much room.

- The footer line (Popup off per site ADDENDUM) is no longer sticky. It
  stays chrome outside the view, the panel's last child after the cards,
  and scrolls with them: a short popup ends in it, a long one shows it
  once scrolled to the end. Everything else about it is unchanged.
- Test: harness (the footer's position is static, right after the view).

## Everyday verb forms and unspaced words (ADDENDUM 2026-12-29, measured)

From a review of the whole codebase. A sample of subtitle tokens the rules
were never tuned on showed common forms finding nothing (있거든요, 할수) or a
hanja word inside the form: 하지마 ("don't") answered 夏至, 보고싶어 ("I miss
you") 寶庫, 가야겠어 ("I should go") 伽倻.

- ONE READING PER RUN: readRun (lookup.js) decides how the flagged path
  reads a hangul run, once. buildMatches, buildNativeMatches and coverageOf
  act on its answer; each used to derive it separately. The change alone was
  byte-identical over 280,651 lookups.
- ENDINGS: 거든 도록 느라 길래 자마자 더라도 더라고 려는 다는 단다 다니 다며 답니다
  는걸 ㄹ지도 ㄹ까봐 나봐 야지 야죠 야만, 야겠 as a tense layer (해야겠어), their
  -요 forms, and ㄹ께 for ㄹ게. The one-syllable contractions 진 긴 단 곤 질 길 군
  (싶진, 있긴, 좋군) are a second tier the caller asks for only when the full
  inventory explains nothing, so 가진 stays 가지다's; 군 follows a closed
  syllable only (누군 is 누구).
- PRECISION, each checked against Wiktionary's conjugation tables:
  - Irregular restorations are refused for the regular stems of each class
    (ㄷ 뜯굳받믿얻쏟곧뻗돋, ㅂ 잡씹입접뽑집좁업, ㅅ 빗웃씻벗앗솟뭇뺏, ㅎ
    낳닿빻찧땋좋놓넣쌓). 밀었어 offered 믿다 before 밀다, 낼 offered 넣다 and 낳다,
    씨와 answered 씹다.
  - The 여 endings are 하다's alone: 죽였어 offered 죽다 ("die") before 죽이다
    ("kill").
  - An ㄹ stem takes no 은, 을 or 으: 말을 is the noun 말.
  - ㄹ drops before 나요 (아나요 is 알다's), and before the bare 나 for 알다 only.
  - The 러-irregular past (이르렀다).
  - Recall over 310,899 (form, lemma) pairs: 99.92% (was 99.90%). Forms with
    a single lemma: 98.3%.
- UNSPACED BOUND NOUNS: 수 때 텐데 테니 줄 만하다 만큼 뿐 대로 듯 동안 적 after a
  modifier form claim the verb, as 거 and 것 do (할수있어, 있을때). They are
  ordinary syllables too, so a word that covers the part in front keeps them
  out (사실대로 is 事實). 대로 만큼 뿐 엔 join the particle list; 침대로 stays 寢臺
  + 로. 겁니다 and the spelling 꺼 join 거.
- HELPERS AFTER OTHER CONNECTIVES, with the helper split's one note: 지 +
  않다 말다 못하다 (하지마 → 하다 + 말다), 고 + 있다 싶다 계시다 (보고싶어 → 보다 +
  싶다), 야 + 하다 되다 (가야해 → 가다 + 하다).
- NEGATION: 안 and 못 typed against a verb ride as the form's `helper`
  (안했어: 하다, then 안, the adverb), under the note "안했어 → 안 + 하다". Asked
  after the particle split, and never when the run is a hanja word (안전, 안내).
- NOUN OR VERB: 물을 is 물 + 을 and also 묻다's. When the first syllable is one
  of 62 everyday nouns and the verb is not in lemma bucket 0 to 2, both cards
  show; the noun leads when the verb is in bucket 4 or rarer, or before 을.
- INVISIBLE CHARACTERS: a zero-width space or joiner, a soft hyphen or a
  variation selector inside a selection is dropped. It used to split the word.
- Measured on the 20,000 most frequent subtitle tokens: nothing found for
  3.22% of the token mass (was 3.69%).

## Saved words across a data rebuild (ADDENDUM 2026-12-29)

The saved list stores spellings, and a rebuild can re-spell an entry. 1.3 to
1.5 filed 腦 under 匘, so 44 words (匘卒中, 뇌졸중) would have come up as "no
longer in the dictionary" after the next update; 1.1 and 1.2 users had 11
more. On install and update the worker checks the list once: a key the tables
do not know is re-spelled character by character through variants.json, plus
匘 to 腦, and kept only if the result is an entry. Two items that become the
same entry keep the first. Checked against the tables of every tagged
release: no saved key from any of them is lost.

## Popup and sidebar behaviour (ADDENDUM 2026-12-29)

- A NEW SELECTION is one the page reported (selectionchange) since the last
  answer, or one with different ends or text. After Escape, an arrow key that
  scrolls the page opens nothing. Only the main mouse button counts, and a
  press that began inside the popup never does, wherever it ends.
- DISMISS ON SCROLL, narrowed: only a scroller that contains the selected
  text dismisses the popup. A chat log scrolling by itself does not.
- PLACEMENT: for a selection inside a modal dialog or a full screen element
  the host moves into it, since both are drawn above the whole page. The
  panel never exceeds the viewport less 16px. On a page without a doctype the
  body is the viewport.
- The host sets `all: initial` inline, so page rules on every element
  (letter-spacing, transition) reach neither it nor its text.
- One request per drill-down: a second tap, or a crumb, cancels a row's
  unanswered request.
- In the sidebar the results box is the scroller, so back, eumhun chips and
  "Show 5 more" scroll it. A card that loads its short compound list by
  itself does not scroll.
- The Korean message table loads with the first selection on a page, not with
  the page.
- PRIVATE WINDOWS: a lookup made in one is not added to Recent lookups.
- SAVED VIEW: actions reach only what the filter shows; changing the filter
  closes an open form; "Move to…" with nothing checked asks first (since
  2026-12-31 it is off until something is checked); an export
  that leaves entries out says how many; rows and folder bands work from the
  keyboard; the CSV starts with a byte order mark, which Excel needs to read
  hangul, and dates are the reader's own calendar day.
- SETTINGS: the page re-reads when another surface writes, except while a
  site name is being typed.

## Homonyms and everyday meanings in the data (ADDENDUM 2026-12-29)

From the same review. Each of these showed a wrong meaning to someone who
looked up a common word.

- SENSES PER ETYMOLOGY (English): a native row pooled every etymology of a
  spelling and stopped at three senses, so 눈 never said "snow", 배 never
  "ship" or "pear", and 쓰다 never "to write" or "to use". The row now takes
  the first sense of each etymology, then second senses. Three senses, or
  four when four etymologies share the spelling. Letter names, dialect words
  and cross-references only fill what room is left. A nested sense brings its
  general one with it (쓰다 "to use (in general)" before "to spend").
- HOMONYMS OF ONE KEY (Korean definitions, and a hybrid's hanja): the corpus
  numbers its homonyms and the preprocess did not read the number, so 달 was
  defined as a reed and 개 as an inlet. Headwords are now told apart by it,
  and "DOMINANT HOMOGRAPH" picks by, in order: the hanja Wiktionary writes for
  the word (원하다 is 願, not 怨); a hanja whose English gloss shares a word
  with the headword's first gloss (조사하다 is 調査, not 照射); the f bucket;
  native before loanword; the number of senses in the corpus; a match on a
  later gloss; how many other words the hanja builds; corpus order. Two keys
  are set by hand (DOMINANT_OVERRIDES: 구하다, 심심하다). Hybrid parts are
  written in the tables' own characters. 96 hybrids changed their hanja and
  1,044 native words their Korean definition; reading the 90 most frequent
  hybrid changes, about nine in ten are corrections.
- ROOT STUBS (Korean): "X하다의 어근" takes the sense of the X하다 with the
  same hanja. 簡單 said "to be interrupted" (間斷하다) and 傷 "to marry off a
  princess". 261 words and 100 characters changed.
- Korean definitions are decoded (&lt;) and lose tags without a stray space
  (C8H10); the dictionary font's private glyphs are dropped.
- EVERYDAY WORDS BEHIND A HANJA HOMONYM: FORCE_RARE, 32 spellings whose hangul
  is an everyday form and whose own word is scarcely met. 거야 opened 去夜
  ("last night"), 가서 佳壻, 해서 楷書. Flagged rare, they give way to the
  everyday word and stay reachable by their hanja. Words people do use
  (가면 mask, 보고 report) are not on the list.
- A verb or adjective headword must end in 다 (five exceptions), and three
  more wordings count as inflected stubs. 16 headwords leave native.json
  (사고 "buy, and", 해라, 누난). Usage examples filed as glosses go too.
- "(“history”) (South Korea" and glosses holding raw templates are cleaned.
- `--verify` fails on a missing or unreadable data file. It used to skip that
  file's checks and pass.
- Tests: build verify, 211 checks (eleven hybrids by hanja, 눈 배 쓰다 by
  meaning, no odd verb headword, no Korean-only gloss).

## Which hanja word leads (ADDENDUM 2026-12-29, user-directed)

A hangul with several hanja words shows them all; the first leads. Every
count the order rested on is keyed by hangul, so homophones tied and entry
richness decided: 결정 led with 結晶 (crystal), 취소 with 臭素 (bromine).

- SIGNAL: JMdict's frequency marks (`ke_pri`), read as one rank (nfNN is NN,
  ichi1 20, news1 and spec1 24, other marks 40, none 99). Most of these words
  are shared with Japanese. Japanese spellings are matched in words.json's
  characters (jōyō new forms, then variants.json). The hanja that an everyday
  하다 or 되다 verb is written with counts as rank 8.
- RULE: among the spellings that are neither rare nor lessCommon, the best
  ranked moves to the front when it has a gloss, its rank is 24 or better and
  at least 12 better than the leader's, and JMdict knows the leader. A leader
  JMdict lacks is usually a Korean word (代身, 美國) and stays, unless it has no
  gloss or the verb names the other. Nothing else is reordered.
- NOT_LEADING: 25 pairs the rule gets wrong for Korean (赤軍 for 적군, 病氣 for
  병기), found by reading all 225 changes. 212 hangul changed their lead.
- 우리말샘's example sentences are still never read, not even counted.

## A verb beside a hanja word (ADDENDUM 2026-12-29, option A of the mockups)

가면 is 假面 (a mask) and "if you go". A run that is a hanja word and also a form
of one of the fifteen commonest verbs (lemma bucket 0 or 1) now shows both.

- LOOKUP: the hanja word keeps the run; the lemma joins as a native match
  carrying `form`, as on a claim. 사고 stays 事故 alone (사다 is bucket 2).
- RENDERING: the verb's card leads, under its usual note, directly above the
  hanja word whose surface it is. Alone, 가면 is nearly always the verb, since
  the noun takes a particle. The view's key and crumb stay the word's. Recent
  lookups record the card that leads.
- The generator's bare 서, 야 and 도 now follow an -어 form only, so 보도 (報道)
  is no form of 보다. The recall floor holds at 99.92%; 3.32% of the hangul
  keys deconjugate (was 3.55%).

## A star on native cards (ADDENDUM 2026-12-29, user-directed)

Native words have been on by default since 1.5 and could not be saved.

- IDENTITY: a third kind, `native`, keyed by the hangul headword; map key
  "n:<hangul>". One star per card, whatever the number of parts of speech,
  nested cards included. The saved record keeps version 1: the kind is new,
  nothing else is.
- JOIN: the worker loads native.json for the saved list and the exports only
  when the list holds a native word. The row carries every sense of the
  headword, its Korean definitions, and a hybrid's mixed spelling (願하다).
- SAVED VIEW: the row shows the word, the mixed spelling if there is one, and
  the first definition. Opening it searches all words.
- EXPORT: CSV kind `native`. For Anki, the hanja field holds the mixed
  spelling or the word itself, and the back never repeats the front.

## Other spellings, short forms and names (ADDENDUM 2026-12-29, measured)

갖고, 재밌다, 아뇨 and 크리스마스 found nothing. The data now has a row for each
of two kinds of word.

- OTHER SPELLINGS AND SHORT FORMS: English Wiktionary's "alternative form of"
  entries, for hangul with no entry of its own. The row copies the full word's
  meanings and names it in a new field, `alt` (갖다: 가지다). The sense
  Wiktionary quotes for the form comes first (바램 is 바람 the hope, not the
  wind). Left out: regional, North Korean and old forms; a form that is short
  for several words (담주 is 다음 and 주); and NOT_ALTERNATIVES, ten forms that
  mean something else first (젓갈). 382 rows.
- NAMES: the extract's `name` entries that are no place, given name or
  surname, as the new pos "proper". A name needs an entry in 우리말샘 or a
  place in the subtitle list, or to be in NAME_ALWAYS (카카오톡). First names
  stay out: 헨리 as "a male given name" tells the reader nothing. 371 rows.
- KOREAN DEFINITIONS: the preprocess drops 우리말샘's people, books and other
  proper nouns, so that 강산 is not a village. It now keeps those senses under
  a key of their own ("다윈|고유명"), which only name rows read. Fifteen names
  are pointed at the right sense by hand (Charles Darwin, not Erasmus), and
  한나라 at 漢 (DOMINANT_OVERRIDES). Ten whose only entry is another word (요크셔 the pig) show their English meaning
  in both languages. A short form takes its full word's definition.
- LOOKUP: `nameClaim` runs before the other claims. A name answers when it is
  the whole run or has only particles after it, and yields to any word that
  reaches as far, so 마가 (Mark) never comes out of 마가렛. A short form drops
  out when its full word is an answer too: 머물러 is 머무르다 alone.
- RENDERING: a name's chip reads Name / 고유명사. Under the head of a short
  form stands "Same as 가지다" / "같은 말: 가지다"; the word opens its card.
  The part of speech and origin labels wrap beside a long word.
- MEASURED on the subtitle tokens: nothing found for 2.92% of the commonest
  20,000 (was 3.22%), 11.33% of the next 20,000 (was 12.01%) and 14.05% of the
  20,000 after those (was 14.63%). Every changed answer was read. Three small
  losses are accepted: 이따위, 애니까, 그치지. No existing row changed.

## The popup inside frames (ADDENDUM 2026-12-29)

A post on a Naver blog or cafe is a frame of the page (`mainFrame`,
`cafe_main`), and the content script ran in the outer page only.

- MANIFEST: `all_frames`, and `match_origin_as_fallback` for frames written
  into the page (srcdoc, about:blank). Each frame draws its own popup.
- SITE: "this site" is the one in the address bar, for the footer line and for
  the per-site list. A frame reads it from `location.ancestorOrigins`, then
  from the top window. Where the browser hides it (Firefox, a frame from
  another site) the frame's own host stands in.
- PLACEMENT: a cafe post is a frame of several thousand pixels that the page
  scrolls, so the frame's viewport says nothing about what is on screen. The
  visible box comes from an IntersectionObserver on the frame's root element,
  measured with each lookup and each time the popup is placed again.
- A frame smaller than 280 by 180 pixels gets no popup.
- DISMISSAL: a click in another frame never reaches this one as a mousedown.
  The window's blur does, and it dismisses when the focus went to another
  frame of the page. Leaving for another window or the sidebar keeps the
  popup.
- COST, on a page with 40 frames: 13 ms of script and 10 MB of memory in all.
  A page without frames is unchanged.

## A popup beside its word (ADDENDUM 2026-12-30)

With room for the card on neither side of the selection, the popup covered the
selected word: a quarter of the positions in a window 627 pixels tall.

- It now takes the roomier side and is made as short as that side allows; the
  rest scrolls. Under 160 pixels it keeps its full height and covers the word,
  as before.
- The cap goes as soon as a placement no longer needs it. A size the reader
  dragged is never changed by this.
- A definition that starts with a suffix keeps its small letter ("-logy").

## Backup of saved words (ADDENDUM 2026-12-29)

A row in Settings under Saving: "Save backup", "Load backup" and a line for
the result.

- FILE: okpyeon-backup-YYYYMMDD.json, holding `app`, `kind` ("saved-words"),
  `v` (1), `exportedAt`, the folders, and each item's kind, key, folder and
  date. Settings and recent lookups are not in it.
- LOADING ADDS. Nothing in the list is removed, moved or renamed. An item that
  is already saved stays where it is. Folders match by name, the default
  folder to the default folder. A missing folder is made, unless everything
  it held is saved already. Keys are repaired as on an update ("Saved words
  across a data rebuild").
- A file that is no Okpyeon backup is refused, and so is one with a later
  `v`, each with its own message.
- Messages: `backupGet` and `backupLoad`. The merge is in saved.js.

## Right-click lookup (ADDENDUM 2026-12-29)

The popup cannot run in Chrome's PDF viewer, and does not see a selection in a
text box. The browser's own menu does.

- Permission `contextMenus`, which shows the user no warning. One item, for
  selected text on any page: Look up “…” in Okpyeon / 옥편에서 ‘…’ 찾기. It is
  made on install, update and browser start, and again when the language
  setting changes.
- A click opens the sidebar on the selection, made one line and cut to 30
  characters, in All words when native words are on. It uses the omnibox's
  handover. The sidebar has to open before anything is awaited, so the
  setting travels as a promise that the pending query waits for.
- With no window to open it in, or when the browser refuses, the search opens
  in a tab, as it does for the omnibox.
- Not tested by a script: the real menu in a PDF. A headless browser draws no
  menu.

## The popup's menu (ADDENDUM 2026-12-31, user-directed)

Jesse: the "Turn off on this site" line takes too much room. It was 34 of the
113 pixels of 읽다. Option A of the mockups.

- The line and its wordmark are gone. A "..." button (More / 더 보기) sits at
  the popup's top right, once per popup, never in the sidebar. The first row
  of the view makes room for it, so it adds no height. Beside a breadcrumb
  trail it stays in place with the trail.
- ITEMS: "Turn off on <host>", which does what the line did and is left out on
  a page without a host, and "Settings".
- SETTINGS opens the sidebar on its Settings view: message
  {type: "openSettings"} → {ok: true}. It uses the handover of the pending
  query, whose answer carries `view: "settings"` once. Where the browser
  refuses to open the sidebar (Firefox does not count a click in a page), the
  sidebar page opens in a tab with `?view=settings`.
- The menu closes on a second click, a press anywhere else, Escape (the popup
  stays), navigation and dismissal. It and the save bubble are never open
  together.
- On a popup too short to hold it, the menu or the save bubble hangs out over
  the page and the popup keeps its size. Near the window's bottom edge it moves
  up to stay in sight.
- Settings, with no site listed: "None yet. The popup's ... menu turns it off
  on a site."
- Test: harness (menu), firefox.test (handover and the tab), embed (the view).

## A shorter word card in the popup (ADDENDUM 2026-12-31, user-directed)

- In the page popup a word lists its characters one row each: the glyph, its
  eumhun, its level and its first meaning, two lines at most. They replace the
  chips and the nested character cards. A row opens the character's card, which
  has everything the nested card had.
- The rows follow the chosen spelling. A character that occurs twice has one
  row. A hybrid's hanja word (加工 in 가공되다) lists its characters the same way.
- Unchanged: the sidebar, component words, and characters selected on their
  own.
- MEASURED, content height in pixels before and after (a popup shows 360):
  국민 761 to 213, 결정 823 to 248, 자본주의 1,649 to 420.
- Test: harness. Its older sections on nested cards run in the sidebar's layout
  through a test hook.

## Move and Delete wait for a checkbox (ADDENDUM 2026-12-31, user-directed)

- With nothing checked, "Move to…" and Delete are disabled. They used to take
  everything the filter shows, after a question. Export still does, and needs
  no question since it changes nothing.
- A checked folder with no checked item arms Delete only, as before.
- With nothing checked the count reads "5 items" / "항목 5개". `saved.moveN`,
  `saved.move` and `saved.allShown` are gone.
- Test: embed.

## Examples on first open (ADDENDUM 2026-12-31, user-directed)

- The empty search with no recent lookups lists four examples under the hint
  line, each with a few words on what it is: 國民, 하늘, 국 and gungmin. A click
  searches it like typed text.
- 하늘 is a native word. Where the search would not find one (native words off,
  or Hanja only), the example is 학교.
- They go once something has been looked up, and come back after Clear. With
  recent lookups turned off in Settings the space stays empty: `recentGet`
  then answers with `off: true`.
- Test: embed.

## Repeated meanings (ADDENDUM 2026-12-31, user-directed)

- A hanja word shows up to three English lines, taken from two or more places
  on Wiktionary. 旅行 said "trip, journey, travel, voyage, tour", then "travel",
  then "journey, trip, voyage". It now has the first line only.
- THE RULE: a line goes only if everything it says is in a line that stays. A
  line's parts are what stands between its commas and semicolons. A stretch
  with a bracket counts whole, so "winsomeness, charms (of women)" does not
  replace "charms". Capitals count ("the Holy Land" does not replace "holy
  land"), except the one a line starts with. "to drop" and "drop" are different.
- A line that only adds up two others goes first: 杜鵑 "cuckoo, azalea" beside
  "cuckoo" and "azalea" leaves the two.
- The line that stays takes the earlier place, so 結果 opens with "result;
  outcome" where it had "result".
- A freed place goes to the next meaning the source has, if there is one: 時間
  gains "lesson".
- MEASURED: 1,386 of the 4,297 hanja words with several lines changed, 1,021 of
  them to a single line, and 27 gained a meaning. The removals that rest on a
  comma were read one by one.
- NOTHING IS LOST: the build stops if any part of a word's lines before the
  cleanup is missing after it, and `--verify` checks that no word repeats
  itself. A separate comparison with the previous data also found no loss.
- Hanja words only. Characters (13 with a repeat) and native words (24) are as
  they were. Saved words read their meanings from the data, so they follow.

## Switches in Settings (ADDENDUM 2026-12-31, user-directed)

- The four on/off settings have a switch at the right end of the title's line
  in place of a checkbox line reading "Enabled". A click on the title works too.
- It is a checkbox with `role="switch"`, so keyboard and screen readers treat it
  as before. In high contrast mode the browser's own checkbox shows.
- "Clear now" sits under the note of Recent lookups. `toggle_enabled` is gone.
- Test: embed.

## Closer rows (ADDENDUM 2026-12-31, user-directed)

- "Made of", "Part of" and "Used in" stand as close as the compounds under
  them: 2px of padding where they had 4, and 5px above the first where it had 9.
- MEASURED: the popup for 學 is 320px high, from 341.
- Test: harness.

## Alt+click (ADDENDUM 2026-12-31, user-directed)

- Some pages block selecting, Naver blogs among them, so there is nothing for
  the popup to read. Alt+click (Option on a Mac) on a hanja or hangul word opens
  its popup without a selection, on any page and in frames.
- THE TEXT is the run of hanja or of hangul under the pointer, read from the
  page's own text. A run ends at a space, at punctuation, where the script
  changes and where the element ends.
- HANGUL is looked up as if that run had been selected.
- HANJA is written without spaces, so the worker finds the word. The request
  carries `at`, the clicked character's place in the run, and the answer names
  the word in `word`. `wordAt` takes the longest dictionary word over that
  character, and the commonest of those as long: 憲 in 大韓民國憲法 is in 憲法,
  not 國憲. With no word it is the character alone.
- MEASURED on 40,000 pairs of common words written together: right for 99.7% or
  more, also when the text starts in the middle of a word. The browser's own word
  splitting keeps 52% of the dictionary's hanja words whole.
- The click that follows does not reach the page, so a link is neither followed
  nor downloaded. On other text, inside the popup and on a site that is off,
  Alt+click is the page's own. A press that moves 5px or more is a drag.
- No setting. The first-open examples end with a line about it:
  `example.page`, "On a page, highlight a word or Alt+click it."
- NOT COVERED: text drawn as a picture, text under another element, and the
  browser's own PDF viewer, where no extension can run.
- Tests: node (`wordAt`), harness, embed (the line).

## Readings: wording and kana (ADDENDUM 2026-12-31, user-directed)

- The two reading settings named only characters, though words have had readings
  since 1.5. Their group is "Readings" and the Japanese note names both.
- Words stay in hiragana and a character's on'yomi in katakana, as Japanese
  dictionaries print them.
- Kana are set in a Japanese font. They fell to the Korean one, which sets them
  wide and thin.

## Settings wording (ADDENDUM 2026-12-31, user-directed)

Jesse: the language in Settings is awkward and not his writing style. The notes
now say what a setting does for the reader in a sentence or two, the way the
README does. These replace the copy quoted in earlier sections; the message
table above is current, and the rest is:

| Setting | Text |
|---|---|
| Recent lookups | Shows your recent lookups when the search box is empty. Only the last 20 are kept, and they stay on your computer. (button: Clear list) |
| Backup | Save your words and folders to a file. Loading a backup adds to your list and won't delete anything. |
| Disabled sites | The popup won't open on these sites. The sidebar still works. (button: Enable) |
| Popup menu | Disable on <host>, then "Okpyeon is disabled on <host>." |

- "Native Korean word search" is Jesse's own title and stays.
- The reading notes first carried examples (がっこう, xuéxiào). Jesse: not needed,
  and they look weird. Out.
- The front of an Anki card is one of two choices, so it is the two-button
  control of the Language setting in place of a dropdown. The back can hold
  several and keeps its checkboxes.
- Test: embed, harness.

## Cards in the order of the text (ADDENDUM 2026-12-31, user-directed)

Jesse, on 서울여행: "wrong order?" The popup showed 旅行 and then 서울, since native
words without a hanja word of their own were all added at the end.

- A native match that the text puts ahead of a hanja word carries `before`, that
  word's surface as it stands in the text, and its card is drawn above that
  word's. A word that comes again counts where it came first.
- Ahead of a hanja on its own (하늘 山), `before` is that character, and the card
  is above it.
- Without `before`, a native card stays below, which is where the text has it.
  A native word that a hanja word sounds like is still on that word's card.
- The first card is also the one Recent keeps.
- Reading lists stay where they were.
- Test: node (`before`), harness (the order drawn).

## Characters defined by their hun (ADDENDUM 2026-12-31, user-directed)

Jesse: "just fix that in 1.6, that sounds important, most of our userbase is
korean". In Korean mode a character showed 우리말샘's entry for the Korean word of
that one syllable, which is seldom what the character means: 民 was a pronoun of
old petitions, 本 a sewing pattern, 之 a musical notation, 乃 a surname. Of the
1,797 school characters, 270 had no Korean definition and about 330 led with
their meaning.

- A character shows the definition of the word its hun names: 백성 for 民, 가다 for
  之 (갈 지). Two huns give two definitions, in the card's order (便: 편하다, 똥오줌).
  This replaces "우리말샘 senses first" and "SECOND CHAR SOURCE" above.
- With one hun, the second definition is what the character means inside other
  words, if 우리말샘 has it as a prefix or suffix and it says more than the hun: 學
  is 배우다, then ‘학문’의 뜻을 더하는 접미사.
- A hun in -(으)ㄹ is looked up as a noun and as each verb it can come from (갈: 갈,
  가다, 갈다; 추울: 춥다). `ko_huns.dictionary_forms`.
- Which word, when several fit (배: ship, belly, pear): the English meanings the
  character and the word share, the vocabulary of the definitions of the
  character's own words, and the character standing in the word itself.
- MEASURED: that choice alone was wrong for 311 of 1,969 school entries (16%)
  and 192 of 930 rarer ones with several senses (21%). So every school entry and
  every rarer one with a choice was read, and the corrections are in
  `pipeline/ko_hun_senses.json`. A correction whose sense is gone from the corpus,
  or that changes nothing, stops the build.
- Without a hun the dictionary knows: Korean Wiktionary's glosses, and after them
  the character's own entry. Its glosses for sounds of old languages ("깜박거리다를
  뜻하는 고구려어.") are dropped, 50 of them, and surnames go last. Own entries that
  are something else (剝 a hexagram, 雉 a wall) are replaced in the same file by the
  word of the usual hun, or removed.
- The 우리말샘 link opens the sense shown, so 民's opens 백성.
- After: 4,846 of 9,423 characters have a Korean definition (3,985 before): all
  1,797 school characters (1,527 before), 1,287 of 1,830 advanced and 1,762 of
  5,796 rare ones. Words and native words keep theirs.
- READ TWICE. A reader who knew neither the rule nor the corrections checked 400
  school characters picked at random and found 7 wrong (1.75%), and 6 of 200
  rarer ones (3%). Over 1% meant reading every school character again, and this
  time the question was also whether the sense in everyday words is there: 電 said
  lightning and not electricity, 株 a tree stump and not a share. 573 school
  characters changed; 890 now show two definitions. The rarer ones were read
  once, so expect a few in a hundred to be off.
- The everyday sense goes second, after the hun's ("+" in the corrections file).
  If two huns fill both places and one is rare (契 애쓸 결), the rare one gives way.
- Powers in 우리말샘 keep their raised digits: 京 is 10¹⁶, and used to say 1016.
- Build: 17 new anchors (배, 말, 눈 and 길 on two or more characters each), and
  every school character must have a Korean definition.

## Names and the everyday meaning first (ADDENDUM 2026-12-31, user-directed)

Eight reviewers looked at the store listing before 1.6. Three things they saw were in
the data: characters with only a sound where a Korean dictionary has a name (酸 산,
never 실 산), meanings in an order nobody would pick (主 "monarch" in 資本主義, 生
"raw; uncooked" in 學生, 經濟 "governing the world and relieving the people"), and
Korean text that read like a translation. Jesse approved fixing them.

- NAMES. `pipeline/names.json` gives the whole list of names for 472 characters. 381
  had none and are in three or more words (and 幺, which is a part of 樂). 91 had
  names that English Wiktionary misspells or that no Korean list uses: 冒 무릅쓸 목
  (모), 單 홀 단 (홑), 忍 참다 인 (참을), 踏 떨어지는 소리 답 (밟을). For those the
  Korean Wiktionary appendix of school characters is the source, and the usual name
  goes first (主 주인 주, then 임금 주).
- No free list names characters outside the school list, so two readers named the 380
  apart from each other, with 40 characters of known names mixed in unannounced. They
  agreed on 360 of the 380. On the 40 they gave the name in the appendix every time;
  the 8 that differed from our card were our own odd ones. The other 20 were settled
  by hand.
- Readings still follow the card, so a name must cover every sound the character has
  in a Korean word. Checked: what is left out is transliteration (拉麵 라멘) and
  irregular words (櫻桃 앵두).
- About 850 advanced characters and most rare ones still have no name (1.7).
- MEANINGS. `pipeline/sense_order.json`: `ko_words` gives the one or two 우리말샘
  senses a word shows, by code; `en_words` and `en_chars` the English meaning that goes
  first. It covers the words of frequency 6 or better that have a choice (1,632 Korean,
  846 English) and the English of the school characters and common advanced ones (984).
  All were read; 416 Korean, 69 and 154 English entries changed. Where the name and the
  common words disagree, the words decide: inside a word card only the first meaning
  shows, and 卒 is in 卒業 more than it is a soldier.
- A Korean sense may come from another entry of the same word, since the dictionary
  files 동생 without its hanja (同生) and 심각하다 beside 深刻.
- Entries that no longer change anything stop the build, like every hand-made list.
- Characters whose common sense is missing from the English altogether (革 reform, 部
  part, 豫 beforehand; about 60) are for 1.7.

Interface, same review:

- Korean: no more 국(으)로 or 國民이(가). A name's sound reads 음이 ‘국’인 한자, which
  needs no particle; the list's own heading sets the syllable large, without quotes.
  한자만 is 한자어만, the saved tab 단어장, 읽기 as a label 독음, 더 긴 단어 3개에 쓰임 is
  이 단어가 들어간 단어 3개.
- A row in that list stops after two lines, like the character rows on a word card:
  the Korean definition of 菊 ran to nine.
- Both short descriptions are new. The Korean one no longer calls the dictionary a
  study tool.
- The empty sidebar says that tabs opened before the install need a reload. Chrome puts
  content scripts only into pages loaded afterwards; Firefox also into open ones, so it
  does not show the line there.

## Sidebar, worker and saved words (ADDENDUM 2026-12-31, fixes after the first adversarial round)

Private windows. One function in the worker, isPrivateLookup(message, sender), decides whether a lookup may be written down, and handleRecentAdd writes only on a plain `false`. The browser vouches for a tab (sender.tab.incognito). The sidebar has no tab, and chrome.extension.inIncognitoContext is false there even in a private window, so its page asks its own window and sends the answer as `private`. No answer counts as private. A right-click or `hj` lookup that has to open a tab does so in an ordinary window in Chrome. Unless it is known not to be private, the address is sidepanel.html?private=1, the word stays pending in the worker's memory and the page fetches it once, so the word is not in the browsing history. Lookups on that page are not recorded. Nothing else is written because of a lookup: storage.session is not used.

Settings change in place. The page is built when it is shown and when the language changes. Each control has a paint() that shows the current value. An own write marks its control until the worker answers, and storage events from any surface are painted into the other controls. A refused write puts the control back. A rebuild keeps the scroll offset and the control in use. Before, all six controls tried went from offset 252, 402 or 552 to 0; now none moves.

The keyboard. Tabs are kept and repainted. The inline rows of the Saved tab take the keyboard when they open (a question takes it on the question itself), Escape closes them, and the button that opened them gets it back. A control that goes out of use hands it to the folder list. Groups of radio buttons have arrow keys and one Tab stop.

Screen readers. Every group and control in Settings is named by its row's title. Search says "N results". The count in the Saved tab is a status. The seal has empty alternative text.

Fonts. Hanja in Saved, Recent and the 玉篇 button use the cards' font. Batang is a bitmap font below about 20 px on Windows. Only the 68 px seal keeps it.

Colors. Text has at least 4.5:1 on every ground it is drawn on, also under the mouse, light and dark. A check in embed.html measures it: 76 combinations failed before, the lowest 2.85, and none does now. --page-faint is #70707a in light mode. It passes on the page only, so placeholders and text on rows use --page-muted. In dark mode --danger is #ec857c and --action-hover 7% white. In forced colors what is chosen takes Highlight.

Narrow panels. Nothing is wider than a 280 px panel in either language, with folder names of 100 characters and unbroken words. "Move to..." is as wide as its label.

Exports. Levels are written by name. Under 한국어 the CSV's header and its kinds are Korean; under English they are as before. The extension never reads a CSV back, so the header is free to change. A cell that starts with = + - @, their wide forms, a tab or a return gets an apostrophe in front, and so does one with apostrophes before such a sign, so taking one off gives the text back. Of the 598,224 cells of an export of all 54,384 entries this touches none in English and one in Korean (카르복실기, whose definition starts with －COOH). A saved word says what its first card says: of the 279 spellings with two readings, 199 rows had more or other text than the card, now 0.

Limits, on what is added only. A typed folder name has at most 100 characters. A backup brings only words the dictionary or the list has, folder names are cut to 100 characters, a list grows to at most 500 folders (words of further folders go to the default folder), and a file over 20 MB is not read. The result line counts what was left out and what was shortened. A list that is already over a limit is kept as it is. 80,000 junk words: loaded before, and the Saved tab took 7.3 s; now 0 added, 0.06 s.

Repair on update covers Recent as well as Saved, by one function (currentKey).

No side panel (Chrome before 114): the toolbar button opens the sidebar page in a tab.

First open under 한국어: the fourth example is 사과, "소리가 같은 여러 단어", instead of gungmin. An empty Saved tab says once that it is empty.

## Character data (ADDENDUM 2026-12-31, fixes after the first adversarial round)

Names. Every school character leads with the first name of the Korean Wiktionary
appendix of the 1,800, or with a name read by hand in pipeline/names.json:
"chars" gives the whole list of names, "kept" records the 101 characters whose
own name is better than the appendix's (山 메 산, 樂 노래 악). The build stops at a
school character that is neither, and at an entry that no longer does anything.
"덜다덜 손" came from [[덜다]]덜, a link to the verb before its form. A hun written
with a slash or a comma is two names.
Meanings. A gloss that is a note on the character is not a meaning: a reading
table, a radical number, a hexagram, "form of X". It is kept apart and used only
for a character nothing else describes. pipeline/char_glosses.json gives the
English of 181 characters whose sources have no everyday sense or lead with a
rare one (革 reform, 部 part, 裁 judge). They are written for this dictionary.
Levels. The level belongs to a card. The list prints 絶 毀 隸 衰 in glyphs without
a card (絕 毁 隷 and U+2E569), so membership follows variants.json. The ministry's
table prints 晩 and 玆, Unihan lists 晚 and 茲, and all four have cards and the
level. m is 901 and h is 901: 900 each and one second glyph each.
Forms. variants.json follows links until they reach a card: 饮 is the simplified
form of 飲, a form of 飮. After the first step a link must keep the Mandarin
sound. 127 forms open a card this way. HAND_LINKS has the forms no source links:
舗 to 鋪, 働 to 動, U+2E569 to 衰.
"Glyph aliases" gains a second group. A card with no name and in no Korean word
holds nothing but a sound. When a source says it is a form of another character
with the same sound it folds into it (税 决 恋 仮 亀): 52 cards, 106 with the
first group. 范 stays, since Unihan also lists it as a traditional character.
离 stays, since it is a part of 離.
"also". variants.json has a second table beside "map". Its key is a form, its
value a string of the characters that the form also writes, busiest first:
  "医": "醫", "复": "復複覆", "发": "髮"
The form keeps the card it has. The table has 187 forms, from the simplified,
shinjitai, kyūjitai and orthodox-form sources, and only targets that Korean words
use. A word is looked up with the spelling "map" gives first, and with "also"
characters swapped in when that finds nothing.
Sound parts. A sound on top of another part is drawn in a reduced shape above the
BMP and was split into strokes. 𫩠 is 尙 (堂 當 賞), 𤇾 is 熒 (榮 營 螢), 𤴓 正 (定),
𢎨 弟 (第), 𦍌 羊 (養). 常 is given as 龸 + 吊 and is read as 尙 + 巾. A part with no
card that is an older form of a character opens that character when it is the
sound (兹 in 慈 is 茲). A simplified form never does (开 in 刑). phonetic.py has
overrides where the series link is with the meaning part (受 采 是).

## Popup: input, privacy, layout (ADDENDUM 2026-12-31, fixes after the first adversarial round)

1. Only real input opens or drives the popup. Every listener on the page's window or document goes through listen(), which drops events with isTrusted false (the test stub may switch this off). Why: a page could select a word, send a mouseup and read the answer. In the reviewers' attack a page learned all 5 saved words of a list of 67, and a 300x250 ad frame 3 of 3; now none, and nothing enters Recent.
2. The saved state of a word is not readable from the page in Chrome. Firefox hands nodes of a closed shadow root to the page (caretPositionFromPoint, originalTarget), so there a page can read the whole card, the star included. The privacy policy says so. The star is an SVG without text; filled and empty have the same size and the same label ("Save X"), and only aria-pressed and the title differ. The save bubble has a fixed width of 168 px. Folder names use only system-ui and sans-serif.
3. The host element is guarded. If the page changes its style, moves it or takes it out of the top layer, the popup closes. What the style should be is kept on an element outside the page, because showPopover() fires beforetoggle before it returns and a page can change the host there.
4. Known limits. One real click on a hostile page can look up a word the page selected. A page can cover the popup with its own drawing that lets clicks through. A page can find the text of an open card, see that the save bubble opened, and hear keys typed in the folder field.
5. Fonts: system-ui, okpyeon-ko (local Malgun Gothic), sans-serif, okpyeon-han (local Microsoft YaHei). The okpyeon names are FontFace objects with local() sources, added at the first popup. No other named font may be used, because a page can define it and its file would then be fetched for our characters. Measured on Windows with all 9,423 characters, kana, pinyin and hangul: the same fonts draw the same number of glyphs as in 1.6.0. Kana keep the browser's Japanese font through lang="ja".
6. A frame costs nothing until it is used. Settings are read each time the pointer comes into the frame and at each lookup; storage.onChanged is registered only while a popup is visible. Saving with 5,000 saved words and 40 frames: 233 ms before, 7.7 ms after. Main thread per save with 200 frames: 1,096 ms before, 0.2 ms after. A site that is turned off stays off from the first selection, in frames too.
7. The host is shown in the top layer (popover="manual"), inside the nearest modal dialog or open popover around the selection, else in the root element. Zoom on the page is undone with 1/currentCSSZoom. This replaces the special case for full screen. Tried in Chrome and Firefox 159: plain page, transformed dialog, popover, zoom 1.5. A .svg file opened by itself has the popup in Chrome only: Firefox gives the host no box there.
8. Heads: headword, tags and buttons sit in one wrapping row, and no part breaks inside. Of 197 heads, 126 broke or overlapped at 280 px and 84 at 340 px; now 0 from 280 to 700 px in both languages.
9. Resizing starts when the mouse has moved 3 px with the button down. A plain click goes to the row under it. The grip takes the press only over the scrollbar, which would keep it.
10. Colors: --faint and --hedge-fg #70707a, Rare level text #6b6b73 (dark: #93939e, #a6a6b0). On a hovered row and on chips the faint text uses --muted, because #70707a is 4.33:1 and 4.41:1 there. A check computes the ratio of every text color on every background it is used on; the floor is 4.5:1.
11. Forced colors: the chosen chip is Highlight with HighlightText. A focused menu item has an outline in every mode. The popup is hidden in print.
12. Text carries lang (ko, en, ja, zh-Latn). Escape gives the focus back to where it was.
13. Line ends: word-break: keep-all with overflow-wrap: anywhere. Of 312 line ends in Korean cards at 280 px, 179 fell inside a word; now 5 of 242, all in words wider than the line or in lines cut to one.
14. A character beside a word (rows and chips) leads with the name whose reading the word uses, counting the initial sound law. Of 67,229 rows in 27,902 words, 494 rows (479 words, 85 characters) led with another reading. All 494 now lead with the right one. The definition beside it is that reading's: see "Definitions by reading". The full character card keeps its order.

## Definitions by reading (ADDENDUM 2026-12-31, fixes after the first adversarial round)

1. A character that occurs in words and has two or more names and two or more readings carries `by`, {reading: definition}, beside `glosses` in hanja.json and beside `d` in ko.json. 174 characters have it in hanja.json, 173 in ko.json. A reading and its form at the start of a word (락, 낙) are one reading. 량 and 냥 are two. A character with one name for all its readings (不 아닐 불, 아닐 부) has no `by`.
2. A reading that no source gives a meaning is not in `by`. The word row then shows the name and no definition.
3. English (pipeline/by_reading.py): a Wiktionary entry with one reading gives its meanings to that reading, and "hanja form of 균 (“crack”)" names the reading itself. The first gloss on the card with that reading is taken, else one the card has no room for. A first gloss that no source files under a reading goes with the first name.
4. Korean: each name is defined through the word it stands for (ko_huns.define), so the definition of a name is the definition of its reading.
5. pipeline/by_reading.json holds what was settled by reading the words: 21 characters in English, 4 in Korean. null takes a definition away. The build stops at an entry that changes nothing.
6. Two names with one reading (與 더불 여, 줄 여, 참여할 여) cannot be told apart by sound. The row lists all names of the reading and shows the definition of the first one that has any, as it does for characters with one reading.
7. charInWord() in content.js: the names with the word's sound come first, and the row shows the definition of the first of them that has one. If no name has the word's sound (菩提 보리), the first name of the card counts. The full card keeps its own order and definitions. lookup.js passes `by` on; `ko` was already passed whole.
8. Measured over 66,909 rows (each character once per word). In 352 rows a name other than the first leads. 346 of them had no definition. Now 2 have none in English and 44 in Korean.
9. Names: 覆 뒤집힐 복, 다시 복, 덮을 부. 畫 and 畵 그림 화, 그을 획. 倭 is defined as Japan in Korean and 串 땅 이름 곶 as a headland.
10. Build checks: `by` is on exactly the characters of point 1, its keys are readings of the character, at most 3 (English) and 30 (Korean) readings used by words have no definition, and 16 readings are checked by content.

## Word data (ADDENDUM 2026-12-31, fixes after the first adversarial round)

Which word leads. Every frequency list counts the hangul, so no count tells 事故
from 思考. The 3,419 hangul with two or more hanja words, or with a native word
beside a hanja word, were read. Their order is in pipeline/homographs.json:
"leads" for the order, "last" for the 32 hangul where a sexual or violent word
comes after the others. The JMdict rule and three hand lists are gone.
Flags. `lessCommon` and `rare` compare a word with others of its hangul. A word
without a rival has no flag (2,819 hangul lost a false one). `rare` also means
that a verb form or a word with its particle goes first: 입고 is 입다, then 入庫.
Words whose hanja is another word's. Each pair of hanja and hangul is compared
syllable by syllable. pipeline/pairs.json has what the odd ones should be: 70
corrected, 5 dropped, the rest kept with a reason. A new odd pair stops the build.
Definitions. sense_order.json gives the everyday sense first for 185 more hanja
words. Its part "ko_natives" names the 우리말샘 sense of a native or loan word
whose hangul has several headwords. A loanword goes by its foreign word.
Terms with spaces. Wiktionary's titles of several words (국제 통화 기금) are kept
without the spaces: 183 terms.
Words only the Korean dictionaries have. Wiktionary has no entry for 결재, 위법 or
촉구. pipeline/corpus_words.py adds 15,174 words from 우리말샘. 12,804 of them open
a hangul that opened nothing before. The score is the sum of
  2 when Korean Wiktionary writes the hangul with this hanja,
  ln(1 + other 우리말샘 headwords that contain the word),
  ln(1 + uses of the hangul in 우리말샘's definitions),
  ln(1 + its count in the subtitles), at most as much as the first two together.
The last two count for the likeliest spelling of the hangul only, where a common
Japanese word is likelier. A word joins at 3. Four-character idioms join when Chinese entries or JMdict call
them idioms. Places, people, dialect, old and North Korean words stay out.
Below 3 little is gained: of 64 everyday words that were missing, 3 found 32 with
17,700 words, 2.6 found 34 with 22,600 and 2 found 38 with 32,200.
They have no English, and the row has no `glosses` key. (Until 2027-01-01 a word
stayed out when the page showed a part of it with a meaning; see "Words left out,
endings and people", which has the later numbers.) An added word is
never shown as a part: 人海戰術 stays 人 + 海 + 戰術. An added word does not come
before a word the dictionary had, unless homographs.json, "added", says so (증시
is 證市, not 贈詩). "after" and "out" hold the ones that would hide a verb form or
a name. An entry that does nothing stops the build.
Two rows of one part of speech. 심심하다 is a native word and also 甚深하다, 반하다
also 反하다. The entry with hanja has its own row. A row is known by word, part of
speech and hanja. The second row takes the Korean definition of its hanja.
A form of two characters. "map" in variants.json takes the one that more 우리말샘
headwords use: 饥 is 飢, and "also" has 饑.

## Weighing the readings of a run (ADDENDUM 2026-12-31, fixes after the first adversarial round)

A hangul run can be a noun with particles, a form of a verb, a verb with a helper or
several words. decideRun in lookup.js collects the best noun reading (nounReading) and
the best verb reading (verbReading) and weigh() compares them.
Weight. log2 of how often the word is met in the subtitle list, less what its ending,
particle or helper costs: a common one nothing, an uncommon one 3 bits, a rare one 5 or
6. A noun gets 1 bit more, because a page has more nouns than speech.
Doubt. Two readings within 3 bits are both shown, the likelier first. A run that is a
hanja word always shows it, and the verb goes above it only when it leads by 2 bits.
weights.js. A bucket f counts a run for every word that spells it. pipeline/weigh.mjs
shares each run's count out among its readings (expectation maximization) and writes
the words whose bucket misleads: 599 of 3,333 nouns and 510 of 682 verbs.
RUN_LEADS. The words that lead a single run against the weights: 45 where the run's own
count is clear, 135 from pipeline/run_leads.json, which are read by hand with a reason
(배우는 배우다, 숨은 숨다, 한대 하다). A key with * speaks for every form that starts so
(들었*). Its "read" part lists 486 runs that were read and left as the weights say.
Run weigh.mjs after build.py when words.json or native.json change. It names each run
nobody has read and each entry that does nothing, and exits 1 until run_leads.json has
the first and has lost the second.
Copula. A form of 이다 alone finds nothing (이라고, 일지도, 이었어요). 이었다, 이었고 and
이었던 are 잇다. 에요 after a word in 이 is weak: 길이에요 is 길.
Particles. AFTER_PARTICLE lists what may follow one. 란 and 라 follow a vowel. 하고
follows the pronouns 나 너 저 걔 쟤 얘; elsewhere it is 하다.
Split. splitHangulRun splits a run no reading claims by the lowest price (SPLIT). An
uncovered syllable costs more than a word, most of all the first; 이 그 저 한 and the
usual prefixes and suffixes cost less. Native words count. What can follow a noun costs
less than a word: particles, the copula, 적, forms of 하다, and a verb form that is read
as a verb on its own. That verb is shown too: 필요없어 is 必要 and 없다. Ties go to the
longer first word. A run that is a word is that word. This replaces rule 3b's longest
word from the left, the native pass over its gaps and the start-word rule.
Nothing is shown for an unknown loanword (unknownLoanword) or a word cut out of an
unknown one (strayWords), unless one usual prefix stands before it (비현실적인).
Measured on the data with the 16,434 new words.
  501 verb forms, first/later/missing: 1.5.0 325/36/140, 1.6.0 413/39/49, now 472/11/18.
  821,418 nouns with particles: 457 that 1.5.0 had right are not shown.
  40,000 compounds, all parts/first only/first wrong/none: 1.5.0 24032/4464/10149/1355,
  now 28084/3863/6963/1090. Microseconds a lookup: 35 to 37, on compounds 115 to 189.

## Words without English, and the review link (ADDENDUM 2026-12-31, user-directed)

Words without English. About 25,000 hanja words (35,000 since 2027-01-01) have no English definition, and
nearly all of them have a Korean one. In the English interface the card of such
a word shows the Korean definition where the English one would be, with no label,
and links to its 우리말샘 entry, since Wiktionary often lacks the word. A word
with an English definition is unchanged. The same holds for a word nested in a
hybrid's card, for the saved list, and for the definitions field of both exports.
Rows that name a word in a list (compounds, component words, used in) stay as
they are, and so do characters, whose hun is on the card.
The worker adds `ko` to those matches only. Their definitions are in a file of
their own, `ko-words.json`, which it loads when an answer has such a word. The
English interface reads no other Korean table.

Review link. Settings end with "Write a review" on a line of its own under the
about line. It opens the reviews page of the store the browser uses: Mozilla's
in Firefox, the Chrome Web Store in the others.

## Added words read by use (ADDENDUM 2026-12-31, second adversarial round)

An added word never makes a card worse than it was without it. A word the reader
does not mean is worse than no card.
Headwords that contain the word. 우리말샘 marks where a headword divides (협심-증).
A headword counts only when it divides inside the word where the word itself does:
狹心症 is not evidence for 心症. The intermediate keeps the marks as `joints`.
The count in the subtitles can add as much as the other evidence together, and a
common Japanese word is part of that evidence. So 心證 passes, and 心症 does not.
Forms. A hangul stays out when it is a word with 인 (일부+인, not 日附印) or when
우리말샘 has a verb or adjective that is the hangul with 다 (중시하 of 중시하다).
Words that end in 인 or 하 and are everyday words were read and are in "lead"
(發信人, 過負荷).
A native or borrowed word of the same hangul. Wiktionary has no entry for 엄살, a
pretence, so the data cannot tell that the word is not 掩殺. 우리말샘 can. Where it has
a headword of the same hangul without hanja, an added word joins only when it was
read: 430 were, about 140 joined.
Everyday words that share a hangul with a hanja word, and that Wiktionary lacks, are
in native_rows.json, "words", with our English: 입안 the inside of the mouth before
立案, 비전 a vision before 祕傳. So are three that begin like a hanja word (발차기 a
kick, 發車) and the three of 1.5.0 that had lost their entry (시안화수소).
Order. The added words that lead most often were read by use, in the subtitles and
in the definitions, with the other 우리말샘 words of the same hangul. The everyday
one goes in and leads: 各級 before 刻急, 檢算 before 劍山, 舊型 before 球形 and 求刑.
An added word that was not read follows every word that was: 有利 before 有理. It is
flagged `lessCommon` there.
Parts of speech. Where a hangul is a verb and an adjective, native_rows.json,
"first", names the everyday one: 정하다 is 定 before 淨, 가하다 is 加 before 可. All
251 headwords with several parts of speech were read and 56 have an entry.
`do`. A row of words.json has `do: 1` when 우리말샘 makes a verb of the word with
하다, 되다 or 시키다, and another word of the same hangul has no such verb. 인상 is
印象 first, 인상했다 is 引上. lookup.js puts the marked words first before those
endings and keeps the order of the data among them. 2,496 rows have it, 17 KB
(4 KB compressed).
Measured on samples of 200 uses, drawn by use from the runs an added word leads.
Wrong is a word the text does not mean. Five of the wrong uses were corrected after
the count.
                     subtitles                      definitions
  runs led           29,064 uses, now 25,257        383,564, now 361,991
  wrong              25 of 200, now 11              18 of 200, now 4
  a piece of a name  27 of 200, now 6               12 of 200, now 13

## Saved words the build moved (ADDENDUM 2026-12-31, second adversarial round)

A saved list holds the spellings of its words. 1.5.0 filed 25 words under another
word's hanja or a Japanese form (증인 under 証人, 대충 under 大總), and the corrections in
`pairs.json` moved them. `variants.json` has `moved`: the old key and the new one, or
`n:` and the hangul for a word that is native now. The repair on update uses it for
the saved and the recent list. Five old pairs were no words and have no entry.
`pipeline/check_saved_keys.mjs v1.5.0` repairs every key of a release and lists the
ones that are lost. It is run before each release.

## Lookup rules (ADDENDUM 2026-12-31, second adversarial round)

Words in 的. Before 인, 으로, 이고, 이며 and 이지 the spelling in 的 leads (성적인 性的, 성적이
成績). Before 이다 at the end of a sentence the order stays, because print has 成績 and 指摘
there. 적 alone follows any noun: 전기적인 is 電氣.
하다. A row of words.json with `do: 1` is a spelling that takes 하다. Before a form of 하다,
되다 or 시키다 those spellings go first (인상했다 引上, 인상을 印象), also at the end of a
compound.
Endings. deconjugate.js knows the endings of print and of old speech (고자, 도다, 므로, 나니,
거늘). They count as rare, and only the copula and a run nothing else reads take them.
다시피 is a common one. 마 follows 주 alone.
Short copula. After a vowel the copula loses its 이: 고양이지, 고양이고, 고양이든, 고양이라니. A
word that makes a verb with the same letters is that verb (여기고 여기다).
Compounds. After a syllable no word covers, an ending costs more where that syllable and
the next make a word: 경제위기에 is 經濟 and 危機 + 에, not 위 + 기에. A verb that is the end
of a longer word costs more too (물주머니 is 주머니).
A word of three syllables costs more where its last one makes a word with the next
syllable and the first two are a word: 경제성장 is 經濟 and 成長, not 經濟性 + 장. 적 is
left out, since it follows any noun.
Word lists. A word of two syllables whose rows have no `glosses` key does not lead a card
when it starts after letters no word covers (류진호, 괴산군에). It may where one prefix
stands before it, it ends the run, and the prefix makes no word with the next syllable
(부총재, but 무용단 is 舞踴). Longer words may (레닌주의자).
Lists of readings. A selection of several runs that finds a word leaves the lists out
(사진을 벽에). One run keeps its list (전에).
Short headwords. A noun or adverb of one or two syllables that is also a form of a verb at
least 16 times as common has the verb under it (비게 비다). Where a single syllable is the
verb's own -어 form, the verb leads (켜, 써). Nominals in 기 and ㅁ are left as they are.
Rare forms. 시 + ㅁ (주심이), a noun in 기 with the copula (사기다), and 는 or 를 run into a
noun hardly met in speech (골문) give way to other words or show nothing. 안 + X하다 goes
under the hanja word 안X (안일한 安逸).
weights.js. Every native noun has a weight. WEIGHED is a hash of words.json, native.json,
hanja.json and run_leads.json. The test fails when it no longer fits: run weigh.mjs.
Order of the cards. A noun and the verbs it is a form of stand in the lookup's order,
also above a rare hanja word: 가지 (kind) before 가다, 죽다 before 죽지 (shoulder blade).

이서 follows a one-syllable number and takes the particles that 로서 takes: 둘이서만 is 둘.
The short copula 고 counts more after 라, where 라고 is meant: 나라고 is 나, not 나라 + 고.

## Firefox (ADDENDUM 2026-12-31, second adversarial round)

1. Firefox shows an address bar suggestion as it is, tags and all, and reads the
   first line before it reports the keystroke. `plainSuggestion` takes the markup off
   the rows, and the first line there is `omnibox_plain`, which has no `%s`.
2. A shadow root has no `getSelection` in Firefox. `hasShadowSelection` uses the
   window's and checks that it starts inside the popup, so a drag that copies text out
   of a row does not open the row.
3. When the extension updates, Firefox runs the new content script in the open tabs.
   It removes the old script's popup first.

The suite is `test/firefox.test.mjs`. All three were tried in Firefox 140 and 159.

## Speed (ADDENDUM 2026-12-31, second adversarial round)

1. The words that contain a word come from the `cw` list of its first character. A
   character without one had the whole word list scanned for each such word, 416
   words by then, and "junjungyeolseung" took 350 ms. `unlistedWords` reads the list
   once and keeps the spellings of every such character.
2. `conjugatedReadings` keeps its last 2,000 answers, since several rules ask for the
   same tail.
3. In the English interface a word without English loads `ko-words.json` and not all
   three Korean tables.

## A row for each word (ADDENDUM 2026-12-31, user-directed)

지원하다 is 支援하다, to support, and 志願하다, to apply. It was one row with the
hanja 支援 and both meanings. A row of native.json is now one word: its meanings,
its hanja and its Korean definition belong together. 93 rows became 206 (17,724
rows in all, 17,347 headwords as before, 17,377 since the third round), and two had been split already.
Which hanja an entry has. Wiktionary's tagged form comes first (願하다), also when
it leaves out the ending (滯 for 체하다), then the compound in the etymology,
지원(支援) + -하다. Entries of one part of speech with different hanja are
different words. Entries without hanja beside them are one more row, without
parts. It is `native` or `loan` when 우리말샘 or the etymology says so, and has no
origin when neither does. This covers nouns too (술병 is 甁 and 病).
A meaning only 우리말샘 has gets no row, because a row needs a meaning in English.
Rows that were not split. The same reading of the etymology also decides which
우리말샘 headword a row takes, so 격하다, to be furious, is 激 and no longer 隔. This
and the table corrected 14 rows. 14 entries of sense_order.json became idle or
were wrong, and are gone.
pipeline/native_rows.json has what was read by hand: "hanja" for a row where
Wiktionary has another word's hanja (수교하다 as 垂敎) or 우리말샘 has only other
words (과거하다 as 寡居), "senses" where one entry joins two words (임하다 is 臨 and
任), "order" where the order below is wrong. An entry that changes nothing stops
the build.
Order. A word 우리말샘 has comes before one it does not have, then the order of
homographs.json for the hanja, then the headword chosen for the row, then
Wiktionary's order.
Definitions. In ko-natives.json the first row of a part of speech has the key
지원하다|verb, a later one has its hanja, 지원하다|verb|志願, and a native one
nothing after the last bar, 체하다|verb|. The definition is the one of the
headword with that hanja. A verb or adjective 우리말샘 does not have takes its
hanja's (科擧 for 과거하다). A row with neither has no key and shows its English:
it never takes the other word's definition. There are 14 of these.
The card. When two entries have different hanja, each names its own and the head
names none. An entry without hanja is a word of its own when it is native or
borrowed, or has the part of speech of the entry with hanja. 18 more words changed
through this, where the adjective and the verb are two words (유리하다 is 有利 and
遊離). The component words are those of every entry, each once, the ending last.
Saved words. The list and the exports show every spelling (支援하다, 志願하다), and
the definitions field has each before its meanings:
지원하다 · 支援하다 1. to support, to aid / 志願하다 1. to apply.

## Component words first in long words (ADDENDUM 2026-12-31, user-directed)

In the popup, a word of four or more characters that has component words shows
them above its character rows (option A of the mockups). 고속도로 is 高速 + 道路
before it is 高, 速, 道 and 路. Both groups then have their label, COMPONENT WORDS
and COMPONENT HANJA. A shorter word, a word without component words and the
sidebar keep their order.

## Words left out, endings and people (ADDENDUM 2027-01-01, user-directed)

Jesse asked for the words that were still wrong to be fixed before 1.6.

WORDS. corpus_words.py left a word out when the page showed a part of it with an English
meaning (手術 for 수술실). Of the 7,679 left out so, 552 showed something else or nothing:
三形 joined, and 삼형제 no longer showed 兄弟. The rule is gone. A long word shows its
component words (Component words first in long words), so 手術室 has a card and 手術
"surgery" in it. A word below the score joins as well when it has three or more
syllables, three or more uses, and a page would take a part of it for another word (현상금
懸賞金 as 現象, 부원장 副院長 as 部員). corpus_words.py now adds
25,535 words, and 23,089 of them open a hangul that opened nothing. Used words that opened
another word: 2,341 before, 142 after. Those end like a particle or are forms of a verb (기능도, 대조하). A word in 한,
할 or 해 stays out where 우리말샘 makes a verb of what is before it: 정의한 is 정의하다's, and
not 正義漢.

With 10,000 more words, a word can cut a compound in two: 선거제도 opened 選擧制 and not 選擧
+ 制度. `isCutCompound` keeps a word out of a run when it has no English, its last
syllable begins a word that people meet more, the run goes on with that word, and what is
before is a word too. It does not apply before a particle (다양성과 is not 成果), except for
制度, which ends many compounds, nor before 하다 (실용화해 is not 和解). With a particle, a
shorter noun goes before a word without English (광고지만 is 廣告 + 지만, and then 廣告紙 + 만).
Of 54,457 compounds that 우리말샘 divides, 53,788 show both parts or the whole.

ENDINGS. homographs.json "tail" names the word a hangul is at the end of a longer one,
where it is not the one that leads alone: 주의 is 主義 after another word and 注意 by
itself. Read by hand from the 195 endings for which 우리말샘 has another word three times
as often. Most of them are terms of science and stay out (영어회화 is 會話, not 繪畫).
words.json has them as `tail`, and spellingsOf puts that word first when its span does
not begin the run.

NUMBERS. 삼 사 오 육 칠 팔 구 십 and 양 stand before a word as 비 and 무 do: 삼형제 is 兄弟.

PEOPLE. 우리말샘 has thousands of people with hanja. A name that opens nothing else used to show
a word cut out of it: 박정희 was 薄情 "heartless". words.json has `people` (hangul ->
spellings), apart from byHangul, so a name is never a part of another word and never
comes up in a romanized search. `personClaim` takes a run that is a name, whole, with its
particles or before another noun (이순신장군). A name of three or more syllables goes before
the other readings of its run (이승만 is not 이승 + 만), and one of two syllables after them.
Of 4,582 names, about 200 have another reading. Those were read, and pipeline/people.json has
the exceptions: "after" (유일한 is "only", and then 柳一韓) and "lead". The card is a word
card with the chip "Name" and the Korean definition. A president's card has no link, since
neither dictionary has an entry.
Names of three or more syllables go in, and those of two that other definitions mention
three times, but for the ones in "out": 이천 is a city and a number, and not 李蕆.
people.json also has the presidents, whom 우리말샘 leaves out, and "first", the
best known of several people of one name.
The definitions are in ko-people.json, since no file may pass 5 MB in Firefox.

UNKNOWN NAMES. A run of three syllables opens nothing when it begins with a surname and the
other two are a word seldom met (송강호 is not 江湖, 김민수 not 民需), or when a word is followed
by a syllable that ends many given names (박지훈 is not 薄志).

SHORT FORMS. 땐 is 때 + 는 before 때다.

## Everyday words (ADDENDUM 2027-01-01, user-directed)

Jesse asked for the everyday words that open the wrong card to be fixed before 1.6. The
first cards of most of the 9,000 commonest runs of the subtitle list were read, and about
40 were clearly wrong, 수도 (首都 for "might") the most used.

THE NEXT WORD. 수도 있다 is 수 + 도, and 수도 이전 is 首都. A lookup of the popup carries
`next`, the word of hangul that follows the selection on the page with only a space
between, and the field is absent where there is none. Inside a selection of several words
each run has the one after it. The next word never leaves the extension. It decides only
where grammar leaves little doubt: 수도, 적도 and the like before 있다 and 없다, 화가 before
나다, a verb in -지 before 않다, 못하다 and 말다 (가지 마), in -고 before 싶다, 있다
and 계시다 (보고 싶다), and in -기 before 전에, 위해 and the like (자기 전에).

NUMBERS WITH A COUNTER. 한 두 세 네 몇 and the like stand before a counter and are typed
against it: 한가지 is 가지 and not 閑暇, 두명의 is 명 and not 名義. The counter answers, with its
native word or its list of hanja. A run whose number and counter are a word of their own
(세대, 두통) stays that word, but for the few met mostly as a number (두개). In 수십개 the
number is a word (數十), and it answers.

A PARTICLE INSIDE A WORD. 지구의 is 地球 + 의 before 地球儀. run_leads.json may name a hanja
word as the lead of a run that is a longer hanja word, and both are shown, the shorter first.
The 135 such words of three or more syllables that the subtitle list has, or whose shorter
word it has, were read.

ONE SYLLABLE. 방에 opened the native 방 "dragnet" above the hanja 房. Where a lookup gives a
list of hanja and the native word of the same syllable, the list comes first for 중 방 신 약 간
암 시 성 금 독 조 창 대, and with a particle for 자 예 열 한, which alone are "yes", "ten" and the
like. The entry of the native word carries `hanjaFirst`. Such a lookup is not kept in the
recent words, as with every list of hanja that leads.

ENDINGS. 달라고 after an -어 form is 달다 as a helper (해달라고 is 하다), 구요 is 고요, and
-지가, -인지도, 이군, 일세 and -기전에 are read as endings.

FOREIGN NAMES. A name that is in no table showed a word cut out of it (마이클: 마이 "jacket"). The
subtitle list tells a name by what follows it: a run that many different particles follow and
that the tables explain only in part, or as a verb's form, is a noun they lack. weigh.mjs
lists those, run_leads.json has them read, and such a run opens nothing, unless it is a word
or a verb's form as well (비키니, 미치겠네). A name nobody listed opens nothing where the one
syllable left over is one of loanwords (스타크), or where its first syllable is no word and
no reading of a hanja (헤일리).

## Verification expectations

- A: after build, spot-check in the output: 國 has eumhun 나라/국 and compounds;
  variants map 国→國 and 学→學; words.json has 國民 → 국민. Print counts
  (expect roughly: chars ≥ 5000, words ≥ 20000, variants ≥ 1000).
- B: unit-test lookup logic with a tiny fixture (e.g. node script importing the
  pure functions); verify segmentation of "國民" and variant lookup of "国".
- C: test popup on a local HTML file with mixed Korean/hanja text.
