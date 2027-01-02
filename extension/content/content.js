/*
 * Hanja Hover — content script (Agent C)
 *
 * Selection-triggered popup. Listens for mouseup/keyup, checks the current
 * selection for Han characters or Hangul syllables, asks the service worker
 * for a lookup, and renders the result in a closed shadow root anchored to the
 * selection rect.
 *
 * All page data and dictionary data is treated as untrusted text: the DOM is
 * built exclusively with createElement/textContent. innerHTML is never used
 * with anything but the static stylesheet string below.
 */
(function () {
  "use strict";

  /* ------------------------------------------------------------------ *
   * Runtime shim
   *
   * In the real extension `chrome.runtime` always exists. A plain page (the
   * test pages, the screenshot staging pages) installs its own fake at
   * globalThis.__hanjaHoverTestRuntime before this script runs; without one,
   * every request goes unanswered and nothing renders.
   * ------------------------------------------------------------------ */

  var HAS_CHROME_RUNTIME =
    typeof globalThis.chrome !== "undefined" &&
    globalThis.chrome !== null &&
    typeof globalThis.chrome.runtime !== "undefined" &&
    globalThis.chrome.runtime !== null;

  var RUNTIME = HAS_CHROME_RUNTIME
    ? globalThis.chrome.runtime
    : (globalThis.__hanjaHoverTestRuntime ||
      { sendMessage: function () { return Promise.resolve(null); } });
  var IS_STUB = !HAS_CHROME_RUNTIME;

  /* ------------------------------------------------------------------ *
   * Copy
   *
   * Every user-facing string is a message key read through the loader in
   * i18n.js (SPEC "Korean language mode"), which the manifest and every
   * extension page load before this script. A page that loaded this script
   * alone still renders, with the keys standing in for the copy.
   * ------------------------------------------------------------------ */

  var I18N = globalThis.__okpyeonI18n || null;

  function t(key, subs) {
    return I18N ? I18N.t(key, subs) : String(key);
  }

  // Message text into DOM: a placeholder named in `build` becomes that
  // builder's element; everything else is one text node per run.
  function tRender(parent, key, subs, build) {
    if (I18N) return I18N.render(parent, key, subs, build);
    parent.appendChild(document.createTextNode(String(key)));
    return parent;
  }

  function bold(text) {
    return el("b", null, text);
  }

  /* ------------------------------------------------------------------ *
   * Embed mode
   *
   * A host page (the search popup page, or its test harness) sets
   * `globalThis.__okpyeonEmbed = true` BEFORE this script runs. The popup is
   * then a component of that page rather than an overlay on someone else's:
   * no selection/dismissal listeners, no floating anchor, no resize handle —
   * the host supplies a container through globalThis.__okpyeonEmbedApi.
   *
   * This gate is ORTHOGONAL to IS_STUB: an extension popup page has a real
   * chrome.runtime (IS_STUB false, IS_EMBED true), and the embed test harness
   * has neither (both true).
   * ------------------------------------------------------------------ */

  var IS_EMBED = globalThis.__okpyeonEmbed === true;

  // Frames ADDENDUM: the script runs in every frame of a page, and each frame
  // draws its own popup (a Naver blog post is a frame of the blog's page).
  var IN_FRAME = !IS_EMBED && window.top !== null && window.top !== window;

  /* ------------------------------------------------------------------ *
   * The reader's own input
   *
   * Only the reader opens the popup or acts in it. A page can make any event
   * itself, and a popup it could drive would look words up in the reader's
   * name: they land in Recent lookups. So every listener on the page's window
   * and document is added here, and an event a script made is dropped. What is
   * inside the closed shadow root is out of the page's reach. The test pages
   * have no real input, so there a made event counts.
   * ------------------------------------------------------------------ */

  var realInputOnly = !IS_STUB;

  // Returns the function that takes the listener off again.
  function listen(target, type, handler, capture) {
    function heard(ev) {
      if (ev.isTrusted || !realInputOnly) handler(ev);
    }
    target.addEventListener(type, heard, capture === true);
    return function () { target.removeEventListener(type, heard, capture === true); };
  }

  /* ------------------------------------------------------------------ *
   * Constants
   * ------------------------------------------------------------------ */

  var HAN_RE = /\p{Script=Han}/u;
  // A single syllable is enough: it triggers the homophone-browse reading match.
  // A page may write one as separate letters (NFD, as macOS file names are), so
  // those count as hangul too, and pageText() puts them together.
  var HANGUL = "가-힣\\u1100-\\u11FF\\uA960-\\uA97F\\uD7B0-\\uD7FF";
  var HANGUL_RE = new RegExp("[" + HANGUL + "]");
  var RUN_RE = new RegExp("\\p{Script=Han}+|[" + HANGUL + "]+", "gu");
  var NEXT_WORD_RE = new RegExp("^\\s+([" + HANGUL + "]+)");
  var MAX_SELECTION_CHARS = 30;
  var MAX_COMPOUNDS = 5;
  var COMPOUND_PAGE = 5; // compounds revealed per press of "Show 5 more"
  // Homophone rows a reading group shows when it SHARES a view with another
  // interpretation. Alone, a reading list is never capped.
  var READING_PREVIEW = 5;
  // (The trail once capped at a fixed depth of 3. It elides by WIDTH now —
  //  see fitCrumbs — so there is no depth constant left to tune.)
  var GAP = 8;          // gap between selection rect and popup
  var VIEWPORT_MARGIN = 8;
  var Z_INDEX = "2147483646";
  // Resize bounds. A size lasts for the page visit, by design (ROADMAP).
  var MIN_PANEL_W = 280;
  var MIN_PANEL_H = 220;
  var DEFAULT_MAX_H = 360;   // the stylesheet's cap on an unsized panel
  var MIN_BESIDE_H = 160;    // shorter than this, covering the word is better
  // The smallest frame that gets a popup (Frames ADDENDUM).
  var MIN_FRAME_W = 280;
  var MIN_FRAME_H = 180;
  var MAX_PANEL_VW = 0.9;
  var MAX_PANEL_VH = 0.85;
  var RESIZE_ZONE = 18;      // hit area of the resize corner, bottom-right
  var DRAG_START = 3;        // a press that moves less than this is a click
  var RESIZE_DEBOUNCE = 120; // a drag has no end event; settle after a pause
  var FLASH_MS = 600;        // eumhun chip → component card orientation flash
  // Character level taxonomy: every char entry carries exactly one `lvl`, and
  // every char card head / reading row shows exactly one chip for it. The
  // chip text is message key level.<zone>, the tooltip level.<zone>.title;
  // the a/r tooltips name Okpyeon as the classifier on purpose (that boundary
  // is our editorial judgment, not a ministry's), and "attested", not
  // "common": the build-time predicate admits a character on a single
  // attested compound.
  var LVL_ORDER = ["m", "h", "a", "r"];
  var SCROLL_SETTLE_MS = 700; // smooth-scroll watchdog (see revealCharCard)

  var CSS = [
    ":host { all: initial; }",
    "* { box-sizing: border-box; }",
    "[hidden] { display: none !important; }",
    ".panel {",
    "  --bg: #ffffff;",
    "  --fg: #1b1b1f;",
    "  --fg-soft: #33333a;",
    "  --muted: #6b6b73;",
    "  --faint: #70707a;",
    "  --accent: #2f57c9;",
    "  --rule: rgba(0, 0, 0, 0.09);",
    "  --edge: rgba(0, 0, 0, 0.12);",
    "  --chip-bg: #f1f3f8;",
    "  --chip-fg: #3a3a42;",
    "  --chip-edge: rgba(0, 0, 0, 0.06);",
    "  --rail: #c3d0ee;",
    "  --hedge-bg: #f6f6f9;",
    "  --hedge-fg: #70707a;",
    "  --hover: #eef1f8;",
    "  --shadow: 0 8px 28px rgba(0, 0, 0, 0.18), 0 1px 3px rgba(0, 0, 0, 0.12);",
    "  --scroll: rgba(0, 0, 0, 0.22);",
    "  --flash: rgba(47, 87, 201, 0.16);",
    /* Level-chip tints. Quiet enough to sit at the end of an eumhun line
       without competing with the glyph, but the two SCHOOL zones carry more
       saturation and a stronger edge than advanced/rare — those are the ones
       a learner is scanning for. Rare is deliberately the flattest: it is
       information, not a warning. */
    "  --lvl-m-bg: #e2f1e9; --lvl-m-fg: #1f6b4d; --lvl-m-edge: rgba(31, 107, 77, 0.26);",
    "  --lvl-h-bg: #e5ecfb; --lvl-h-fg: #2a4ea6; --lvl-h-edge: rgba(42, 78, 166, 0.26);",
    "  --lvl-a-bg: #fbf1de; --lvl-a-fg: #8a5810; --lvl-a-edge: rgba(138, 88, 16, 0.20);",
    "  --lvl-r-bg: #f0f0f3; --lvl-r-fg: #6b6b73; --lvl-r-edge: rgba(0, 0, 0, 0.10);",
    /* Native-word family: the sidebar's brand/seal jade (#2e6b57), so the
       NATIVE marker and the scope hint read as one voice with the wordmark. */
    "  --native-bg: #e6f1ec; --native-fg: #2e6b57;",
    "  --native-edge: rgba(46, 107, 87, 0.28);",
    "  width: 340px;",
    "  max-width: calc(100vw - 16px);",
    "  max-height: min(360px, calc(100vh - 16px));",
    "  overflow-y: auto;",
    // The size bounds of a resize are NOT declared here: min-height would
    // inflate every short card, and max-height is the 360px default cap until
    // the user takes over. Both are applied inline the moment a drag starts —
    // see beginUserResize.
    "  overscroll-behavior: contain;",
    "  -webkit-user-select: text;",
    "  user-select: text;",
    "  text-align: left;",
    "  direction: ltr;",
    "  color-scheme: light dark;",
    // Only the browser's own names and the private ones of addFonts(). A page
    // that defines a web font under a name in this list has its font files
    // fetched for the popup's text, and this extension makes no requests.
    "  font-family: system-ui, okpyeon-ko, sans-serif, okpyeon-han;",
    "  font-size: 13px;",
    "  line-height: 1.45;",
    "  font-weight: 400;",
    // Korean has spaces and a line ends at one, not inside a word. What has
    // none and is wider than the line (hanja, kana, a long word) breaks where
    // the line is full.
    "  word-break: keep-all; overflow-wrap: anywhere;",
    "  color: var(--fg);",
    "  background: var(--bg);",
    "  border: 1px solid var(--edge);",
    "  border-radius: 10px;",
    "  box-shadow: var(--shadow);",
    "  padding: 0;",
    "}",
    "@media (prefers-color-scheme: dark) {",
    "  .panel {",
    "    --bg: #23232a;",
    "    --fg: #e6e6ea;",
    "    --fg-soft: #d2d2d9;",
    "    --muted: #9a9aa4;",
    "    --faint: #93939e;",
    "    --accent: #96b4ff;",
    "    --rule: rgba(255, 255, 255, 0.12);",
    "    --edge: rgba(255, 255, 255, 0.14);",
    "    --chip-bg: #32323b;",
    "    --chip-fg: #cfcfd7;",
    "    --chip-edge: rgba(255, 255, 255, 0.08);",
    "    --rail: rgba(150, 180, 255, 0.38);",
    "    --hedge-bg: rgba(255, 255, 255, 0.035);",
    "    --hedge-fg: #93939e;",
    "    --hover: #2e2e38;",
    "    --shadow: 0 8px 28px rgba(0, 0, 0, 0.55), 0 1px 3px rgba(0, 0, 0, 0.4);",
    "    --scroll: rgba(255, 255, 255, 0.24);",
    "    --flash: rgba(150, 180, 255, 0.2);",
    /* Dark: the light tints go muddy on #23232a, so the fills become low-alpha
       washes of the same hue and the text carries the colour instead. */
    "    --lvl-m-bg: rgba(88, 190, 148, 0.15); --lvl-m-fg: #7fd2ab;",
    "    --lvl-m-edge: rgba(127, 210, 171, 0.30);",
    "    --lvl-h-bg: rgba(120, 160, 255, 0.15); --lvl-h-fg: #9fbcff;",
    "    --lvl-h-edge: rgba(159, 188, 255, 0.30);",
    "    --lvl-a-bg: rgba(230, 170, 70, 0.13); --lvl-a-fg: #e0b271;",
    "    --lvl-a-edge: rgba(224, 178, 113, 0.24);",
    "    --lvl-r-bg: rgba(255, 255, 255, 0.06); --lvl-r-fg: #a6a6b0;",
    "    --lvl-r-edge: rgba(255, 255, 255, 0.13);",
    /* Same wash-plus-coloured-text move the level chips make; the hue is the
       sidebar's dark-mode jade. */
    "    --native-bg: rgba(124, 195, 163, 0.14); --native-fg: #7cc3a3;",
    "    --native-edge: rgba(124, 195, 163, 0.30);",
    "  }",
    "}",
    /* ---- embed mode: in-flow, flat, and NOT a scroll container ----
     * The popup page's results area is the one and only scroller, so the
     * panel gives up overflow (no nested scrollbars) and its own size caps.
     * There is no grip and no drag gesture either: the host page sizes it. The
     * card chrome (border, radius, shadow) goes too: in-flow, it should read as
     * part of the page, not as a floating card sitting on it. */
    ".panel.embed {",
    "  width: 100%;",
    "  max-width: none;",
    "  max-height: none;",
    "  height: auto;",
    "  overflow: visible;",
    "  border: none;",
    "  box-shadow: none;",
    "  border-radius: 0;",
    "}",
    // A page printed with the popup open: a fixed box would be on every sheet.
    "@media print { .panel:not(.embed) { display: none; } }",
    /* ---- view container: the unit that swaps on navigation ---- */
    "@keyframes hh-view-in { from { opacity: 0; } to { opacity: 1; } }",
    ".view { animation: hh-view-in 120ms ease-out; }",
    "@media (prefers-reduced-motion: reduce) { .view { animation: none; } }",
    /* ---- Popup menu ADDENDUM: the "..." button and its menu ----
     * Outside the view, so it survives navigation. A float: whatever the
     * view starts with (a card head, spellings, a form note) makes room for
     * it by itself, and it costs no height. Beside a breadcrumb trail, which
     * stays in place while the cards scroll, it stays with the trail. */
    ".menu {",
    "  position: relative; z-index: 3; float: right;",
    "  margin: 9px 8px 0 2px;",
    "}",
    ".menu.trail { position: sticky; top: 0; float: none; height: 0; margin: 0; }",
    ".menu.trail .menu-button { position: absolute; top: 6px; right: 8px; }",
    ".menu.trail .menu-list { top: 26px; right: 8px; }",
    ".menu.trail + .view > .crumbs { padding-right: 36px; }",
    ".menu-button {",
    "  display: block; width: 20px; height: 20px; margin: 0; padding: 0;",
    "  border: 0; border-radius: 5px; background: transparent;",
    "  color: var(--muted); cursor: pointer;",
    "}",
    ".menu-button svg { display: block; margin: 0 auto; }",
    ".menu-button:hover, .menu-button[aria-expanded='true'] {",
    "  background: var(--hover); color: var(--accent);",
    "}",
    ".menu-button:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }",
    ".menu-list {",
    "  position: absolute; top: 100%; right: 0; z-index: 3;",
    "  margin-top: 3px; padding: 4px 0; width: max-content;",
    "  min-width: 120px; max-width: 290px;",
    "  background: var(--bg); border: 1px solid var(--edge); border-radius: 8px;",
    "  box-shadow: var(--shadow);",
    "}",
    ".menu-item {",
    "  display: block; width: 100%; margin: 0; padding: 5px 13px; border: 0;",
    "  background: transparent; font: inherit; font-size: 12.5px;",
    "  color: var(--fg); text-align: left; cursor: pointer;",
    "  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;",
    "}",
    ".menu-item:hover { background: var(--hover); }",
    ".menu-item:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }",
    ".menu-item b { font-weight: 600; }",
    // A bubble or menu on a popup too short to hold it hangs out over the
    // page instead of turning the popup into a scroller (see openFloat).
    ".panel.spill { overflow: visible; }",
    ".panel.spill .crumbs { border-radius: 9px 9px 0 0; }",
    ".siteoff { padding: 12px 14px 13px 12px; }",
    ".siteoff p { margin: 0 0 7px; }",
    ".siteoff-sub { color: var(--muted); font-size: 12.5px; }",
    ".siteoff-undo {",
    "  font: inherit;",
    "  font-size: 12.5px;",
    "  padding: 3px 12px;",
    "  border-radius: 6px;",
    "  border: 1px solid var(--edge);",
    "  background: var(--chip-bg);",
    "  color: var(--fg);",
    "  cursor: pointer;",
    "}",
    ".siteoff-undo:hover { background: var(--hover); }",
    /* ---- top-level cards: word cards and the independent-char list ---- */
    ".view > .card, .top-chars > .card { padding: 10px 12px 11px; }",
    ".view > .card + .card, .top-chars > .card + .card,",
    ".view > .card ~ .top-chars { border-top: 1px solid var(--rule); }",
    // A head has two parts: what the word is (its spelling, big, and beside it
    // the reading, the mixed spelling, the tags) and the actions in the corner.
    // Each part asks for the room its longest word needs. Beside a spelling
    // that leaves less, the rest goes on a line below it, and where even the
    // spelling needs the whole width, the actions do. A word breaks only when
    // it is wider than the popup.
    ".head { display: flex; flex-wrap: wrap; gap: 2px 9px; }",
    ".headword {",
    "  flex: 1 1 0; max-width: 100%;",
    "  display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 9px;",
    "  overflow-wrap: break-word;",
    "}",
    ".surface {",
    "  font-size: 26px;",
    "  line-height: 1.15;",
    "  font-weight: 600;",
    "  letter-spacing: 0.02em;",
    "  flex: 0 1 auto;",
    "  max-width: 100%;",
    "}",
    ".headmeta { flex: 1 1 0; max-width: 100%; }",
    // The save bubble hangs from the actions, hence `position`.
    ".headacts {",
    "  flex: 0 0 auto; margin-left: auto; position: relative;",
    "  display: flex; align-items: flex-start; gap: 9px;",
    "}",
    ".hangul, .eumhun { font-size: 15px; font-weight: 600; }",
    ".readings { font-size: 14px; font-weight: 600; }",
    /* ---- navigating readings: eum syllables, and a word head's hangul ---- */
    // ONE colour rule on a head: what is clickable carries the link colour and
    // nothing else does. So the eum chip keeps the accent these lines always
    // had, and the hun beside it (구슬 in 구슬 옥) is ordinary foreground text —
    // it names the character, it does not go anywhere.
    ".hun { color: var(--fg); }",
    ".rnav { color: var(--accent); cursor: pointer; border-radius: 3px; }",
    ".rnav:hover { text-decoration: underline; }",
    ".rnav:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }",
    ".canonical { font-size: 11px; color: var(--muted); margin-top: 1px; }",
    /* ---- sense lists: numbered, hanging indent, clamped ---- */
    ".glosses { margin: 7px 0 0; }",
    ".gloss { display: flex; align-items: baseline; gap: 6px; color: var(--fg-soft); }",
    ".gloss + .gloss { margin-top: 3px; }",
    // The number is its own column, so wrapped lines hang under the text.
    ".gloss-num {",
    "  flex: 0 0 auto; min-width: 1.05em; color: var(--faint);",
    "  font-variant-numeric: tabular-nums;",
    "}",
    ".gloss > .clampwrap { flex: 1 1 auto; min-width: 0; }",
    ".clampwrap { display: flex; align-items: flex-end; gap: 2px; }",
    ".clampwrap > .clamp { flex: 1 1 auto; min-width: 0; }",
    ".clamp {",
    "  display: -webkit-box; -webkit-box-orient: vertical;",
    "  overflow: hidden;",
    "}",
    // A single line is cut where it is full, so there it may be inside a word.
    ".clamp-1 { -webkit-line-clamp: 1; word-break: normal; }",
    ".clamp-2 { -webkit-line-clamp: 2; }",
    ".clamp.expanded {",
    "  display: block; -webkit-line-clamp: none; overflow: visible; word-break: keep-all;",
    "}",
    ".more {",
    "  flex: 0 0 auto; font: inherit; font-size: 11px; font-weight: 600;",
    "  line-height: 1.35; margin: 0; padding: 0 3px; border: 0; border-radius: 4px;",
    "  background: transparent; color: var(--accent); cursor: pointer;",
    "  white-space: nowrap;",
    "}",
    ".more:hover { background: var(--hover); }",
    ".more:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }",
    /* ---- Wiktionary link: top-right corner of every word / char card ---- */
    ".wiki {",
    "  font-size: 11px; line-height: 1.6; font-weight: 500;",
    "  color: var(--muted); text-decoration: none; white-space: nowrap;",
    "}",
    ".wiki:hover { color: var(--accent); text-decoration: underline; }",
    ".wiki:focus-visible {",
    "  color: var(--accent); text-decoration: underline;",
    "  outline: 2px solid var(--accent); outline-offset: 1px; border-radius: 4px;",
    "}",
    // A step smaller inside a nested component card, matching its 22px glyph.
    ".card.component .wiki { font-size: 10px; }",
    /* ---- save star: the card action that sits beside the Wiktionary link ---- */
    ".save {",
    "  padding: 3px; margin: -1px 0 0; border: 0; border-radius: 4px;",
    "  background: transparent; color: var(--muted); cursor: pointer;",
    "}",
    ".save svg {",
    "  display: block; width: 15px; height: 15px;",
    "  fill: none; stroke: currentColor; stroke-width: 1.7; stroke-linejoin: round;",
    "}",
    ".save:hover { background: var(--hover); color: var(--accent); }",
    ".save:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }",
    ".save--on { color: var(--accent); }",
    ".save--on svg { fill: currentColor; }",
    // Until a savedCheck answers, the star has no state to show — and a star
    // that guesses would either lie or flip under the reader on every render.
    // It keeps its BOX, though, hiding with visibility rather than display:
    // the answer arrives a tick after the cards are laid out, and a head that
    // changed width on it would reflow every card. Under a restored scroll
    // offset (crumb-back into a scrolled parent) Chrome's scroll anchoring
    // then slides the reader to a position they never scrolled to.
    ".save--unknown { visibility: hidden; }",
    ".card.component .save svg { width: 13px; height: 13px; }",
    /* ---- save bubble: the confirmation anchored to a star that just saved ---- */
    ".savebubble {",
    "  position: absolute; top: 100%; right: 0; z-index: 3;",
    // One width whatever the folders are called: the page can find the edges
    // of a bubble that hangs out over it.
    "  margin-top: 3px; padding: 8px 10px 9px; width: 168px;",
    "  background: var(--bg); border: 1px solid var(--edge); border-radius: 8px;",
    "  box-shadow: var(--shadow);",
    "  font-size: 12px; line-height: 1.4; color: var(--fg); text-align: left;",
    "}",
    ".savebubble-title {",
    "  display: block; margin-bottom: 5px; font-size: 11px; font-weight: 700;",
    "  letter-spacing: 0.05em; text-transform: uppercase; color: var(--faint);",
    "}",
    ".savebubble-folder, .savebubble-name {",
    "  width: 100%; font: inherit; font-size: 12px; color: var(--fg);",
    "  background: var(--bg); border: 1px solid var(--edge); border-radius: 5px;",
    "  padding: 2px 4px;",
    "}",
    // The names of the reader's folders, in no font a page could have taken
    // over: not even in the private ones, whose names it can find out.
    ".savebubble-folder, .savebubble-name { font-family: system-ui, sans-serif; }",
    ".savebubble-controls { display: flex; gap: 6px; margin-top: 6px; }",
    ".savebubble-create, .savebubble-cancel {",
    "  flex: 0 0 auto; font: inherit; font-size: 11px; font-weight: 600;",
    "  padding: 2px 8px; border: 1px solid var(--edge); border-radius: 5px;",
    "  background: var(--chip-bg); color: var(--fg); cursor: pointer;",
    "}",
    ".savebubble-create { border-color: var(--accent); color: var(--accent); }",
    ".savebubble-create:hover, .savebubble-cancel:hover { background: var(--hover); }",
    ".savebubble-create:focus-visible, .savebubble-cancel:focus-visible {",
    "  outline: 2px solid var(--accent); outline-offset: 1px;",
    "}",
    // Empty until the worker refuses a name, so it takes no space until then.
    ".savebubble-error:not(:empty) {",
    "  margin-top: 5px; font-size: 11px; color: var(--hedge-fg);",
    "}",
    ".savebubble-remove {",
    "  display: inline-block; margin: 7px 0 0; padding: 0; border: 0;",
    "  background: transparent; font: inherit; font-size: 11px; font-weight: 600;",
    "  color: var(--accent); text-decoration: underline; cursor: pointer;",
    "}",
    ".savebubble-remove:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }",
    ".chips { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }",
    ".chip {",
    "  display: inline-flex; align-items: baseline; gap: 4px;",
    "  padding: 2px 7px; border-radius: 999px;",
    "  background: var(--chip-bg); border: 1px solid var(--chip-edge);",
    "  font-size: 11px; color: var(--chip-fg); white-space: nowrap;",
    "}",
    ".chip-glyph { font-size: 13px; font-weight: 600; color: var(--fg); }",
    // Clickable eumhun chips keep the pill look; hover and cursor carry the
    // affordance, since a chevron would crowd a row of five or six of them.
    ".chip.nav { cursor: pointer; }",
    ".chip.nav:hover { background: var(--hover); border-color: var(--accent); }",
    ".chip.nav:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }",
    // Orientation flash on the card a chip points at: the card is already on
    // screen, so this beats pushing a duplicate view.
    "@keyframes hh-flash { from { background-color: var(--flash); }",
    "  to { background-color: transparent; } }",
    ".flash { animation: hh-flash " + FLASH_MS + "ms ease-out; border-radius: 7px; }",
    "@media (prefers-reduced-motion: reduce) { .flash { animation: none; } }",
    ".label {",
    "  margin-top: 9px; font-size: 10px; font-weight: 700;",
    "  letter-spacing: 0.07em; text-transform: uppercase; color: var(--faint);",
    "}",
    /* ---- interpretation divider: which reading the group below came from ---- */
    // Same voice as the section labels above (small, faint, weighted), but it
    // spans the panel because it introduces a whole group rather than a region
    // inside a card. NOT uppercased: it quotes what the reader typed, and
    // "SU → 수" would misquote it.
    // Deliberately NOT a flex row: the spacing here is real text (" → "), and
    // a flex container would collapse it away as inter-item whitespace, so the
    // reader would see "su→수" while the markup said otherwise. As a block of
    // inline spans the two agree, and the mixed type sizes sit on the baseline
    // by themselves.
    ".interp {",
    "  padding: 6px 12px 5px; font-size: 11px; font-weight: 600;",
    "  color: var(--faint); background: var(--hedge-bg);",
    "  border-bottom: 1px solid var(--rule);",
    "}",
    // Every group after the first closes off the one above it.
    ".view > * + .interp { border-top: 1px solid var(--rule); }",
    ".interp-from { color: var(--muted); }",
    ".interp-to { font-size: 13px; font-weight: 600; color: var(--fg-soft); }",
    /* ---- compounds: nav rows + "show more" pagination ---- */
    // The negative side margins let a row's hover background bleed into the
    // card padding, so the compound text still lines up with the label above.
    ".compounds { margin-top: 2px; margin-left: -6px; margin-right: -6px; }",
    // .entry-row is shared by compound rows and the used-in list rows.
    ".entry-row {",
    "  display: flex; align-items: baseline; gap: 6px;",
    "  padding: 2px 6px; border-radius: 6px;",
    "}",
    ".entry-row > .clampwrap { flex: 1 1 auto; min-width: 0; }",
    // Hangul-only compounds have nothing to look up: no pointer, no chevron.
    ".entry-row.nav { cursor: pointer; }",
    ".cpd-hangul { font-weight: 600; color: var(--fg); }",
    ".cpd-hanja { color: var(--muted); }",
    ".cpd-gloss { color: var(--fg-soft); }",
    // Same muted treatment a rare homograph chip gets.
    ".entry-row.rare .cpd-hangul,",
    ".entry-row.rare .cpd-hanja,",
    ".entry-row.rare .cpd-gloss { color: var(--hedge-fg); }",
    ".cpd-rare {",
    "  font-size: 8px; font-weight: 700; letter-spacing: 0.06em;",
    "  text-transform: uppercase; margin-left: 4px; vertical-align: super;",
    "  color: var(--hedge-fg);",
    "}",
    ".cpd-more {",
    "  display: inline-block; font: inherit; font-size: 12px; font-weight: 600;",
    "  line-height: 1.3; margin: 5px 0 0; padding: 3px 9px; border-radius: 6px;",
    "  background: var(--chip-bg); border: 1px solid var(--chip-edge);",
    "  color: var(--accent); cursor: pointer; white-space: nowrap;",
    "}",
    ".cpd-more:hover { background: var(--hover); }",
    ".cpd-more:disabled { opacity: 0.55; cursor: default; }",
    ".cpd-more:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }",
    ".cpd-all { margin-left: 6px; }",
    // A step smaller inside a nested component card, like its Wiktionary link.
    ".card.component .cpd-more { font-size: 11px; padding: 2px 8px; }",
    /* ---- used-in: one collapsed disclosure row, then a dedicated view ---- */
    // Design option C: word cards stay lean, so the count is a single line at
    // the end of the word body rather than an inline list.
    ".usedin-row {",
    "  margin: 5px -6px 0; padding: 2px 6px;",
    "  color: var(--muted); font-size: 12px;",
    "}",
    ".usedin-row b { font-weight: 600; color: var(--fg-soft); }",
    ".card.component .usedin-row { font-size: 11px; }",
    /* ---- native words: card marker, Same sound rows, the scope hint ---- */
    // The origin marker (NATIVE / LOAN / HYBRID) is a bordered sentence-height
    // pill like the level chips, but in the jade family: a statement of
    // register, not a warning.
    ".native-tag {",
    "  display: inline-block; padding: 0 5px; border-radius: 4px;",
    "  font-size: 9px; font-weight: 700; letter-spacing: 0.05em;",
    "  text-transform: uppercase; line-height: 1.7; white-space: nowrap;",
    "  color: var(--native-fg); background: var(--native-bg);",
    "  border: 1px solid var(--native-edge);",
    "}",
    // Inside a Same sound row the tag steps down to the rare-marker size and
    // sits between the hangul and the gloss.
    ".compound .native-tag { font-size: 8px; margin-left: 5px; vertical-align: 1px; }",
    // POS chip on the native card head: the neutral badge look, since part of
    // speech is classification, not register.
    ".pos-chip {",
    "  display: inline-block; padding: 0 5px; border-radius: 4px;",
    "  font-size: 10px; font-weight: 600; line-height: 1.7; white-space: nowrap;",
    "  color: var(--chip-fg); background: var(--chip-bg);",
    "  border: 1px solid var(--chip-edge);",
    "}",
    ".hangul > .pos-chip { margin-left: 8px; vertical-align: 2px; }",
    // The tags stay together on one line. On a head's second line they follow
    // the mixed spelling where there is room.
    ".card.native > .head .headmeta {",
    "  display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px;",
    "}",
    ".native-meta { display: flex; align-items: center; gap: 6px; }",
    // Hybrid parts ADDENDUM: the mixed-script spelling beside the hangul head
    // (加工되다), the 한자 병기 form. The hanja part is a nav chip (.rnav
    // carries the accent, as on every head: accent-coloured text navigates),
    // the hangul part is muted and inert. The chip is inline with no padding
    // of its own, so 加工되다 reads as one word.
    ".hybrid-spelling { font-size: 15px; font-weight: 600; max-width: 100%; }",
    ".hybrid-spelling .hybrid-hanja { padding: 0; }",
    ".hybrid-hangul { color: var(--muted); }",
    // The part rows reuse the component-word row. A hangul part the native
    // table lacks has nowhere to go: it recedes and loses the affordance.
    ".hybrid-parts .part-row.inert { cursor: default; }",
    ".hybrid-parts .part-row.inert:hover { background: transparent; }",
    ".hybrid-parts .part-row.inert::after { content: none; }",
    ".hybrid-parts .part-row.inert .p-hanja { color: var(--faint); }",
    // Hybrid card depth ADDENDUM: the rail carries full cards (the 加工 word
    // card under 가공되다, the 되다 native card) beside any bare row, so a
    // row and a card get the rule a pair of cards gets. A nested word card's
    // own COMPONENT HANJA is the third level: one step smaller again, so the
    // heads still rank at the popup's 280px width and in the side panel.
    ".hybrid-parts .part-row + .card.component,",
    ".hybrid-parts .card.component + .part-row { border-top: 1px solid var(--rule); }",
    ".hybrid-parts .part-row + .card.component { padding-top: 7px; }",
    ".card.component .card.component .surface { font-size: 20px; }",
    ".card.component .card.component .hangul,",
    ".card.component .card.component .eumhun { font-size: 13px; }",
    ".card.component .card.component .wiki { font-size: 10px; }",
    // One block per part of speech when a headword has several.
    ".native-pos { margin-top: 8px; }",
    ".native-pos .glosses { margin-top: 4px; }",
    // Same sound rows are ordinary entry rows; only the insets are declared,
    // matching the compounds box so text lines up with the label above.
    ".samesound { margin-top: 2px; margin-left: -6px; margin-right: -6px; }",
    // Cross-scope hint (embed only): a quiet jade nav row after the results.
    ".entry-row.native-hint {",
    "  margin: 8px 6px 2px; padding: 4px 8px; border-radius: 6px;",
    "  font-size: 12px; color: var(--native-fg); background: var(--native-bg);",
    "}",
    ".native-hint b { font-weight: 700; }",
    ".entry-row.native-hint::after { color: var(--native-fg); }",
    ".view > .card.usedin { padding: 0; }",
    ".usedin-list { padding: 3px 0 5px; }",
    ".usedin-item { padding: 4px 12px; border-radius: 0; }",
    /* ---- sibling Sino readings: the quiet line under a char card's head ---- */
    // Mockup variant A: one muted sub-line between the head and the glosses.
    // Markers are bare uppercase JP / CN (user-directed: on a card full of
    // han glyphs the 日 / 中 originals read as content; the ISO-cased codes
    // read unmistakably as labels), small-caps register like the RARE sup,
    // a shade fainter than the readings; the dots recede the same way.
    ".sino-line { margin: 1px 0 2px; font-size: 12px; color: var(--muted); }",
    ".sino-marker {",
    "  color: var(--faint); margin-right: 5px; font-size: 9px;",
    "  font-weight: 700; letter-spacing: 0.08em;",
    "}",
    ".sino-dot { color: var(--faint); margin: 0 4px; }",
    ".sino-sep { color: var(--faint); margin: 0 8px; }",
    // Word-level sibling readings ADDENDUM: the Sino reading after an
    // everyday Japanese one (あした (みょうにち)).
    ".sino-alt { color: var(--faint); margin-left: 4px; }",
    // Korean fonts set kana wide and thin. The text is marked as Japanese, for
    // which this is the browser's Japanese font.
    ".kana { font-family: sans-serif; }",
    // A step smaller inside a nested component card, the house pattern.
    ".card.component .sino-line { font-size: 11px; }",
    /* ---- decomposition: the collapsed "Made of" row and its part rows ---- */
    // Quiet like the used-in row, except the glyphs themselves, which carry
    // full text colour because they are the content.
    ".madeof { margin: 5px -6px 0; }",
    // user-select none: a quick second tap on this row is a double-click, and
    // the word-selection it would create trips makeNavRow's selection guard,
    // eating the collapse. The row toggles in place, so unlike navigating
    // rows it gets clicked twice in normal use.
    ".madeof-row { padding: 2px 6px; color: var(--muted); font-size: 12px; user-select: none; }",
    ".madeof-glyph { font-weight: 600; font-size: 14px; color: var(--fg); }",
    // Open state: the same chevron slot, turned down.
    // Three classes: must outweigh the generic .entry-row.nav::after chevron
    // rule, which is declared later in this sheet and would win a tie.
    ".entry-row.madeof-row.open::after { content: '\\2304'; }",
    ".madeof-list { padding: 2px 0 1px; }",
    ".madeof-part { padding: 3px 6px; }",
    // An inert part has no reading to show, so the whole row recedes.
    ".madeof-part.inert, .madeof-part.inert .r-glyph { color: var(--faint); }",
    // Phonetic components (mockup C1): the collapsed cue is a dotted
    // underline at TEXT colour; accent was mocked and rejected as link-like.
    ".madeof-glyph.phon { text-decoration: underline dotted; text-underline-offset: 3px; }",
    // The expanded cue, in the sino-marker register. Its own flex item after
    // the clampwrap, which absorbs the slack, so the marker right-aligns
    // without touching the one-line clamp.
    ".phon-marker {",
    "  flex: 0 0 auto; color: var(--faint); font-size: 9px;",
    "  font-weight: 700; letter-spacing: 0.08em;",
    "}",
    /* ---- Korean definitions: the 한국어 없음 marker over an English fallback ---- */
    // The same small-caps register as the markers above, on its own line
    // directly before the English text it qualifies.
    ".ko-marker {",
    "  color: var(--faint); font-size: 9px; font-weight: 700;",
    "  letter-spacing: 0.08em; margin-bottom: 2px;",
    "}",
    ".card.component .madeof-row { font-size: 11px; }",
    /* ---- recomposition: "Part of N characters" and its list view ---- */
    // Quiet like the used-in row it copies; the list view reuses the reading
    // browser's rows, so there is nothing else to style.
    ".foundin-row {",
    "  margin: 5px -6px 0; padding: 2px 6px;",
    "  color: var(--muted); font-size: 12px;",
    "}",
    ".madeof + .foundin-row { margin-top: 0; }",
    ".foundin-row b { font-weight: 600; color: var(--fg-soft); }",
    ".card.component .foundin-row { font-size: 11px; }",
    ".view > .card.foundin { padding: 0; }",
    /* ---- nested sections: component words + component hanja ---- */
    // Sections are built only when populated; an empty one must take no space.
    ".parts:empty, .components:empty, .hedge:empty, .top-chars:empty { display: none; }",
    ".parts, .components, .rows-label { margin-top: 11px; }",
    ".part-list, .component-list {",
    "  margin-top: 4px; padding-left: 11px;",
    "  border-left: 2px solid var(--rail); border-radius: 1px;",
    "}",
    ".card.component { padding: 7px 0; }",
    ".card.component:first-child { padding-top: 1px; }",
    ".card.component:last-child { padding-bottom: 0; }",
    ".card.component + .card.component { border-top: 1px solid var(--rule); }",
    // Slightly smaller glyph than a top-level card: same content, lower rank.
    ".card.component .surface { font-size: 22px; }",
    ".card.component .hangul, .card.component .eumhun { font-size: 14px; }",
    ".part-row {",
    "  display: flex; align-items: baseline; gap: 8px;",
    "  padding: 5px 6px 5px 7px; margin: 1px 0;",
    "  border-radius: 6px; cursor: pointer;",
    "}",
    ".p-hanja { flex: 0 0 auto; font-size: 16px; font-weight: 600; color: var(--fg); }",
    ".part-row > .clampwrap { flex: 1 1 auto; min-width: 0; }",
    ".p-hangul { font-weight: 600; color: var(--accent); }",
    ".p-gloss { color: var(--muted); }",
    /* ---- hedged card: a hangul span that only matches a rare spelling ---- */
    ".card.hedged { background: var(--hedge-bg); }",
    // Only the word's own content is muted; nested component cards are normal.
    ".card.hedged > .word-body .surface,",
    ".card.hedged > .word-body .hangul,",
    ".card.hedged > .word-body .gloss { color: var(--hedge-fg); }",
    ".hedge { margin-bottom: 8px; }",
    ".hedge .label { margin-top: 0; }",
    ".hedge-note { font-size: 11px; line-height: 1.4; color: var(--muted); }",
    /* ---- form note: a lemma card reached through a conjugated form ---- */
    // Both palettes through the variables: --fg, --muted, --faint and --rule
    // are redefined under the dark scheme above.
    ".formnote {",
    "  margin-bottom: 8px; padding-bottom: 6px;",
    "  border-bottom: 1px solid var(--rule);",
    "  font-size: 11px; line-height: 1.4; color: var(--muted);",
    "}",
    ".formnote b { font-weight: 600; color: var(--fg); }",
    ".formnote-arrow { color: var(--faint); }",
    /* ---- the full word a short form or another spelling stands for ---- */
    ".fullword { margin: 3px 0 7px; font-size: 12px; line-height: 1.4; color: var(--muted); }",
    /* ---- homograph spelling selector ---- */
    ".spellings { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 9px; }",
    ".spell-chip {",
    "  font: inherit; font-size: 14px; font-weight: 600; line-height: 1.3;",
    "  margin: 0; padding: 3px 9px; border-radius: 7px; cursor: pointer;",
    "  background: var(--chip-bg); border: 1px solid var(--chip-edge);",
    "  color: var(--muted); white-space: nowrap;",
    "}",
    // A rare spelling is an outline in the faint grey.
    ".spell-chip.rare { background: transparent; color: var(--hedge-fg); }",
    ".spell-chip:hover { background: var(--hover); color: var(--fg); }",
    ".spell-chip.sel {",
    "  background: var(--accent); border-color: var(--accent); color: #ffffff;",
    "}",
    "@media (prefers-color-scheme: dark) { .spell-chip.sel { color: #16161b; } }",
    ".spell-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }",
    // Curriculum badge: same quiet register as the rare marker. It rides at
    // the end of the eumhun line, so it can never crowd the Wiktionary link
    // (a separate flex item) or the variant note (the line below).
    ".edu-badge {",
    "  display: inline-block; margin-left: 6px; padding: 0 4px;",
    "  border-radius: 4px; vertical-align: 2px;",
    "  font-size: 9px; font-weight: 700; letter-spacing: 0.04em;",
    "  line-height: 1.6; white-space: nowrap;",
    "  color: var(--muted); background: var(--chip-bg);",
    "  border: 1px solid var(--chip-edge);",
    "}",
    ".card.component .edu-badge { font-size: 8px; margin-left: 5px; }",
    // Registry badges sit side by side when more than one applies.
    ".edu-badge + .edu-badge { margin-left: 4px; }",
    /* Level chips. The base .edu-badge look above stays the neutral default
       for any FUTURE non-level badge; these four only re-tint. */
    ".edu-badge--lvlM { color: var(--lvl-m-fg); background: var(--lvl-m-bg);",
    "  border-color: var(--lvl-m-edge); }",
    ".edu-badge--lvlH { color: var(--lvl-h-fg); background: var(--lvl-h-bg);",
    "  border-color: var(--lvl-h-edge); }",
    ".edu-badge--lvlA { color: var(--lvl-a-fg); background: var(--lvl-a-bg);",
    "  border-color: var(--lvl-a-edge); }",
    /* The char-level "Rare" chip must never be mistaken for the WORD-level
       rare-homograph marker (.chip-rare / .cpd-rare: a superscript, uppercase,
       borderless, no fill). Different style family entirely — a bordered,
       filled, sentence-case pill — so the two read as different kinds of
       statement even when they appear in the same popup. */
    ".edu-badge--lvlR { color: var(--lvl-r-fg); background: var(--lvl-r-bg);",
    "  border-color: var(--lvl-r-edge); }",
    ".chip-rare {",
    "  font-size: 8px; font-weight: 700; letter-spacing: 0.06em;",
    "  text-transform: uppercase; margin-left: 3px; vertical-align: super;",
    "}",
    /* ---- reading (homophone browse) list ---- */
    ".view > .card.reading { padding: 0; }",
    ".reading-title {",
    "  position: sticky; top: 0; z-index: 1;",
    "  padding: 9px 12px 7px; background: var(--bg);",
    "  border-bottom: 1px solid var(--rule);",
    "  font-size: 12px; font-weight: 600; color: var(--muted);",
    "}",
    ".reading-title b { font-size: 17px; font-weight: 600; color: var(--fg); }",
    ".reading-list { padding: 3px 0 5px; }",
    ".reading-row {",
    "  display: flex; align-items: baseline; gap: 9px;",
    "  padding: 5px 12px; cursor: pointer;",
    "}",
    ".r-glyph { flex: 0 0 auto; min-width: 1.3em; font-size: 19px; font-weight: 600; color: var(--fg); }",
    ".r-text { min-width: 0; flex: 1 1 auto; }",
    ".r-eumhun { font-weight: 600; color: var(--accent); }",
    ".r-gloss { color: var(--muted); }",
    /* ---- a word's characters in the popup, one row each ---- */
    ".char-rows {",
    "  margin: 9px -12px 0; padding: 3px 0; border-top: 1px solid var(--rule);",
    "}",
    ".reading-list .r-text, .char-rows .r-text {",
    "  display: -webkit-box; -webkit-box-orient: vertical;",
    "  -webkit-line-clamp: 2; overflow: hidden;",
    "}",
    ".char-rows + .usedin-row { margin-top: 0; }",
    ".card.component .char-rows { margin: 6px 0 0; padding: 0; border-top: 0; }",
    ".card.component .char-rows .reading-row { padding: 4px 6px 4px 0; border-radius: 6px; }",
    ".card.component .r-glyph { font-size: 17px; }",
    // The preview's escape hatch. An .entry-row.nav, so the hover, the focus
    // ring and the chevron are the same ones every other navigable row has;
    // only the insets change, to line up with the reading rows above it.
    ".reading-more {",
    "  padding: 6px 12px; border-radius: 0;",
    "  font-size: 12px; font-weight: 600; color: var(--accent);",
    "}",
    ".reading-more b { font-weight: 700; }",
    /* ---- shared affordance for navigable rows ---- */
    // The two faint greys are too weak on the hover color.
    ".reading-row:hover, .part-row:hover, .entry-row.nav:hover {",
    "  background: var(--hover); --faint: var(--muted); --hedge-fg: var(--muted);",
    "}",
    ".reading-row:focus-visible, .part-row:focus-visible,",
    ".entry-row.nav:focus-visible {",
    "  outline: 2px solid var(--accent); outline-offset: -2px;",
    "}",
    ".reading-row::after, .part-row::after, .entry-row.nav::after {",
    "  content: '\\203A'; margin-left: auto; padding-left: 8px;",
    "  align-self: center; color: var(--faint); font-size: 15px; line-height: 1;",
    "  flex: 0 0 auto;",
    "}",
    ".reading-row:hover::after, .part-row:hover::after,",
    ".entry-row.nav:hover::after { color: var(--accent); }",
    /* ---- breadcrumb trail (one nav bar for every drill-down) ---- */
    ".crumbs {",
    "  position: sticky; top: 0; z-index: 2;",
    "  display: flex; align-items: center; flex-wrap: nowrap; gap: 2px;",
    "  padding: 6px 10px; background: var(--bg);",
    "  border-bottom: 1px solid var(--rule);",
    "  font-size: 12px; overflow: hidden;",
    "}",
    // `flex: 0 0 auto` is load-bearing for the width-based truncation below:
    // a shrinkable crumb would squeeze instead of overflowing, so the row
    // could never report that it had run out of space.
    ".crumb {",
    "  flex: 0 0 auto;",
    "  font: inherit; font-size: 12px; font-weight: 600; line-height: 1.3;",
    "  margin: 0; padding: 2px 5px; border: 0; border-radius: 5px;",
    "  background: transparent; color: var(--accent); cursor: pointer;",
    "  white-space: nowrap; max-width: 120px; overflow: hidden;",
    "  text-overflow: ellipsis;",
    "}",
    ".crumb:hover { background: var(--hover); }",
    ".crumb:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }",
    ".crumb.current {",
    "  color: var(--fg); cursor: default; background: transparent;",
    "}",
    ".crumb-sep { color: var(--faint); flex: 0 0 auto; padding: 0 1px; }",
    // The elision is a control, not decoration: pressing it reveals every
    // level, so an intermediate view is never unreachable.
    ".crumb-gap {",
    "  font: inherit; font-size: 12px; line-height: 1.3; flex: 0 0 auto;",
    "  margin: 0; padding: 2px 4px; border: 0; border-radius: 5px;",
    "  background: transparent; color: var(--faint); cursor: pointer;",
    "}",
    ".crumb-gap:hover { background: var(--hover); color: var(--fg-soft); }",
    ".crumb-gap:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }",
    ".crumbs.expanded { flex-wrap: wrap; row-gap: 1px; }",
    /* ---- high contrast ---- */
    // The browser puts its own colors in place of all of these, so a chosen
    // chip asks for the system's color for a chosen thing. Focus is an outline
    // everywhere and shows by itself.
    "@media (forced-colors: active) {",
    "  .spell-chip.sel {",
    "    forced-color-adjust: none;",
    "    background: Highlight; border-color: Highlight; color: HighlightText;",
    "  }",
    "}",
    /* ---- scrollbar ---- */
    // The bar ends above the resize corner.
    ".panel::-webkit-scrollbar { width: 10px; }",
    ".panel::-webkit-scrollbar-track { margin-bottom: 14px; }",
    ".panel::-webkit-scrollbar-thumb {",
    "  background: var(--scroll); border-radius: 999px;",
    "  border: 3px solid transparent; background-clip: content-box;",
    "}",
    /* ---- resize grip ---- */
    // Two diagonal strokes in the panel's corner, over the content and beside
    // it in the tree, so they stay put while the cards scroll. They take no
    // clicks: a press there goes to the panel, which tells a drag from a click.
    // Only over the scrollbar, which would keep the press, they do.
    ".grip {",
    "  --grip: rgba(0, 0, 0, 0.3);",
    "  position: absolute; right: 1px; bottom: 1px;",
    "  width: " + RESIZE_ZONE + "px; height: " + RESIZE_ZONE + "px;",
    "  pointer-events: none; border-bottom-right-radius: 9px;",
    "  background: linear-gradient(135deg,",
    "    transparent 0 30%, var(--grip) 30% 42%,",
    "    transparent 42% 58%, var(--grip) 58% 70%, transparent 70% 100%)",
    "    right bottom / 15px 15px no-repeat;",
    "}",
    ".grip.over-bar { pointer-events: auto; cursor: nwse-resize; }",
    "@media (prefers-color-scheme: dark) { .grip { --grip: rgba(255, 255, 255, 0.34); } }",
    "@media (forced-colors: active) { .grip { --grip: CanvasText; } }",
    "@media print { .grip { display: none; } }",
    ".panel.corner, .panel.corner * { cursor: nwse-resize; }"
  ].join("\n");

  // Inline and !important, so a page rule on `div` or `*` loses. `all` goes
  // first: it resets every property the page may have set on the host
  // (letter-spacing, line-height, a transition), which `:host` in the
  // stylesheet cannot, since a page's own rules beat it.
  var HOST_STYLE = {
    all: "initial",
    position: "fixed",
    top: "0px",
    left: "0px",
    right: "auto",
    bottom: "auto",
    margin: "0",
    padding: "0",
    border: "0",
    width: "auto",
    height: "auto",
    "min-width": "0",
    "min-height": "0",
    "max-width": "none",
    "max-height": "none",
    background: "transparent",
    opacity: "1",
    transform: "none",
    float: "none",
    clip: "auto",
    "clip-path": "none",
    filter: "none",
    "pointer-events": "auto",
    "text-align": "left",
    direction: "ltr",
    "z-index": Z_INDEX,
    display: "none",
    visibility: "visible"
  };

  // Embed mode: the host is an in-flow block inside the page's own results
  // container, so it drops the fixed-position anchor, the coordinates and the
  // stacking context. `display` is still toggled by showAt/hide.
  var EMBED_HOST_STYLE = {
    all: "initial",
    position: "static",
    margin: "0",
    padding: "0",
    border: "0",
    width: "100%",
    height: "auto",
    "min-width": "0",
    "min-height": "0",
    "max-width": "none",
    "max-height": "none",
    background: "transparent",
    opacity: "1",
    transform: "none",
    float: "none",
    clip: "auto",
    "clip-path": "none",
    filter: "none",
    "pointer-events": "auto",
    "text-align": "left",
    direction: "ltr",
    display: "none",
    visibility: "visible"
  };

  /* ------------------------------------------------------------------ *
   * Popup host / shadow root (created once, reused)
   * ------------------------------------------------------------------ */

  var host = null;
  var shadow = null;
  var panel = null;
  var viewRoot = null;        // fresh element per view; the fade-in target
  var visible = false;
  var requestSeq = 0;
  var anchorRect = null;      // selection rect the popup is currently glued to
  var embedContainer = null;  // embed mode only: the page element the host lives in

  // --- embed native-scope state (all of it meaningless outside IS_EMBED) ---
  // `native` and `scope` are searchFor options; the scope is a RENDER-side
  // filter, so the request flag and the render gate are tracked separately.
  var embedNative = false;        // requests of the current session carry native:true
  var embedScope = "hanja";       // "hanja" renders exactly today's results
  // Sibling Sino readings: the languages the shell asked for, per searchFor
  // call (options.sino). Both false outside a sino-flagged embed session.
  var embedSino = { ja: false, zh: false };
  // Korean definitions: the shell's language flag, per searchFor call
  // (options.ko). False outside a ko-flagged embed session.
  var embedKo = false;
  var embedLast = null;           // {response, query}: the hint re-renders this
  var embedOnScopeChange = null;  // shell callback, from mount() options
  var embedHintCount = 0;         // consumed by the next showAt root view

  // --- resize state (survives the popup session; only a reload resets it) ---
  var userSized = false;      // the user has taken control of the dimensions
  var resizing = false;       // a handle drag is in progress
  var dragState = null;       // a press in the corner: {x, y, moved, w, h}
  var dragScrollTop = null;   // scroll offset pinned for the whole gesture
  var resizeTimer = null;
  var lastPanelW = 0;         // last size the observer acted on (loop guard)
  var lastPanelH = 0;
  var scrollSettleTimer = null; // smooth-scroll watchdog

  // --- per-popup session state (reset on every new selection) ---------
  var lookupCache = null;     // lookup text -> response, so nav never re-queries
  var compoundsCache = null;  // char -> full joined compound list (one request)
  var compoundsPending = null;// char -> in-flight promise, so two cards share it
  var usedInCache = null;     // word -> larger words containing it
  var usedInPending = null;   // word -> in-flight promise
  var foundInCache = null;    // char -> characters it is a part of
  var foundInPending = null;  // char -> in-flight promise
  var crumbsExpanded = false; // a pressed "…" shows the whole trail until nav
  var charDataIndex = null;   // char -> char match data (accumulates)
  var charCardIndex = null;   // char -> the card element showing it, this view
  // Hybrid card depth ADDENDUM: char cards nested under a hybrid's COMPONENT
  // WORDS (加 under the 加工 card of 가공되다). renderCharRegions rebuilds
  // charCardIndex from the word states and knows nothing of these, so an
  // eumhun chip on a nested card finds its card here. Reset per view.
  var hybridCharCards = null;
  var viewStack = [];         // the descent; last entry is the current view
  var currentSrcText = "";    // source text of the view being rendered (see noteApplies)
  var sessionKo = false;      // the ko flag this session's lookups carried
  var wordStates = [];        // one per word surface in the current view
  // One entry per interpretation group in the current view (exactly one for
  // an ordinary view): the chars that are nobody's component, the cards built
  // for them, and the box they live in.
  var charGroups = [];
  // Native entries of the current view, grouped by headword. A word card
  // claims its group while rendering; whatever stays unclaimed becomes a
  // standalone native card at the end of the view.
  var viewNativeGroups = [];
  // Chars swallowed by a native-led group: its hanja spellings' components
  // must not surface as top-level cards beside the native card.
  var nativeOwnedChars = null;
  // Helper verbs ADDENDUM: the forms whose one note this render has drawn.
  var helperNotesDrawn = Object.create(null);

  // The popup's own elements. createElement() makes HTML ones in an HTML page
  // only: in an SVG or XML document they would be unknown elements.
  function newElement(tag) {
    return document.createElementNS("http://www.w3.org/1999/xhtml", tag);
  }

  // Fonts of the reader's own system under names no page uses, so that a page's
  // web font cannot stand in for them (see the font-family of .panel). They
  // are for what the browser's own choice gets wrong on Windows: hangul and
  // hanja in the interface's Korean font, and the 1,500 rare hanja it lacks in
  // a sans-serif one, where the browser takes SimSun. Elsewhere the Korean
  // sans-serif font comes next in the list.
  function addFonts() {
    if (typeof FontFace !== "function" || !document.fonts) return;
    [
      ["okpyeon-ko", "100 500", "local('Malgun Gothic')"],
      ["okpyeon-ko", "600 900", "local('Malgun Gothic Bold')"],
      ["okpyeon-han", "100 500", "local('Microsoft YaHei')"],
      ["okpyeon-han", "600 900", "local('Microsoft YaHei Bold')"]
    ].forEach(function (font) {
      try {
        document.fonts.add(new FontFace(font[0], font[2], { weight: font[1] }));
      } catch (e) { /* the list goes on without it */ }
    });
  }

  // Firefox starts the new version's script in open tabs when it updates the
  // extension. The old one is dead by then, and its popup answers nothing.
  function removeOldHost() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-hanja-hover]"),
      function (node) { node.remove(); });
  }

  function ensureHost() {
    if (host && host.isConnected) return;
    if (!host) {
      host = newElement("div");
      host.setAttribute("data-hanja-hover", "");
      if (!IS_EMBED) host.setAttribute("popover", "manual");
      addFonts();
      hostTwin = newElement("div");
      dressHost();
      shadow = host.attachShadow({ mode: "closed" });
      var style = newElement("style");
      // Static stylesheet string only — never page or dictionary data.
      style.textContent = CSS;
      shadow.appendChild(style);
      panel = newElement("div");
      panel.className = "panel";
      // Flat, full-width, non-scrolling variant (see the .panel.embed rule).
      if (IS_EMBED) panel.classList.add("embed");
      shadow.appendChild(panel);
      // The resize gesture is deliberately NOT installed in embed, where the
      // page around the results sizes them.
      if (!IS_EMBED) {
        shadow.appendChild(el("div", "grip"));
        // Heard on the host only when the focus comes from outside.
        listen(host, "focusin", function (ev) { focusBefore = ev.relatedTarget; });
        // Out of the top layer the page could move it.
        listen(host, "beforetoggle", function (ev) {
          if (ev.newState === "closed" && !lowering) hide();
        });
        installResize();
      }
    }
    if (IS_EMBED) {
      // No container yet means mount() has not run; the host simply stays
      // detached until it does.
      if (embedContainer) embedContainer.appendChild(host);
      return;
    }
    (document.documentElement || document.body).appendChild(host);
  }

  /* ---- The host on someone else's page ---------------------------------- *
   * The page can reach the host element, though nothing in it. Moved and made
   * invisible, it would catch clicks the reader meant for the page, and the
   * star or a link would take them. So the host is dressed anew each time it
   * is shown, and a look that is not the one set here, a place it was not put
   * in, or the loss of the top layer takes the popup off the screen. What was
   * set here is kept on an element the page cannot reach: the host itself may
   * have been changed while it was being shown, since showPopover() tells the
   * page first. Custom properties are let be: dark mode extensions put them on
   * every element, and they change nothing here.
   * -------------------------------------------------------------------- */

  var hostTwin = null;    // styled as the host is, and never in the page
  var hostWatch = null;
  var lowering = false;   // true while this script takes the host down

  function styleHost(prop, value) {
    host.style.setProperty(prop, value, "important");
    hostTwin.style.setProperty(prop, value, "important");
  }

  function dressHost() {
    var look = IS_EMBED ? EMBED_HOST_STYLE : HOST_STYLE;
    hostTwin.style.cssText = host.style.cssText = Object.keys(look).map(function (prop) {
      return prop + ": " + look[prop] + " !important";
    }).join("; ");
  }

  /** True while the host is as this script left it, and in the top layer where there is one. */
  function hostIntact() {
    return host.parentNode === hostHome &&
      host.style.cssText.replace(/--[^:;]+:[^;]*;\s*/g, "").trim() === hostTwin.style.cssText.trim() &&
      (typeof host.showPopover !== "function" || host.matches(":popover-open"));
  }

  function watchHost() {
    if (IS_EMBED || typeof MutationObserver !== "function") return;
    if (!hostWatch) {
      hostWatch = new MutationObserver(function () {
        if (visible && !hostIntact()) hide();
      });
    }
    hostWatch.observe(host, { attributes: true });
    hostWatch.observe(hostHome, { childList: true });
  }

  // The popup is shown in the browser's top layer, above the page's dialogs,
  // full screen elements and popovers, and no transform, filter or zoom of
  // the page moves or clips it there. What it cannot do from outside is take
  // a click: an open modal dialog makes the rest of the page inert, and a
  // press outside the page's own popover closes that. So for a selection in
  // either, the host stands in it.
  var hostHome = null;

  // What had the focus when it came into the popup. Escape gives it back.
  var focusBefore = null;

  function placeHost() {
    if (IS_EMBED) return;
    var node = selectionNode();
    hostHome = (node && node.closest && node.closest(":is(:modal, :popover-open)")) ||
      document.documentElement || document.body;
    if (host.parentNode !== hostHome) hostHome.appendChild(host);
  }

  // Up again each time, since the last one raised is on top. A browser too
  // old for popovers leaves the host where its z-index puts it.
  function raiseHost() {
    if (IS_EMBED) return;
    lowerHost();
    try { host.showPopover(); } catch (e) { /* no top layer here */ }
    // The page's own zoom would scale the popup and its coordinates.
    var zoom = host.currentCSSZoom;
    if (zoom > 0 && zoom !== 1) styleHost("zoom", String(1 / zoom));
  }

  function lowerHost() {
    lowering = true;
    try { host.hidePopover(); } catch (e) { /* not up, or no top layer */ }
    lowering = false;
  }

  // The element an Alt+click looked up a word in, until the next lookup.
  var clickedNode = null;

  // The element the looked-up text is in: that one, or where the page's
  // selection starts, or null.
  function selectionNode() {
    if (clickedNode) return clickedNode;
    var sel = typeof window.getSelection === "function" ? window.getSelection() : null;
    var node = sel && sel.rangeCount ? sel.anchorNode : null;
    return node && node.nodeType !== 1 ? node.parentElement : node;
  }

  /* ------------------------------------------------------------------ *
   * Resizing (a size lasts for the page visit)
   *
   * The panel's bounds are applied inline at the start of the first drag
   * rather than in the stylesheet, because the stylesheet values do double
   * duty: `max-height: 360px` is the DEFAULT content cap (height is auto, so short cards stay short), and a
   * `min-height` in the base rule would inflate every small popup. Once the
   * user takes over, the panel is explicitly sized and the bounds become the
   * real min/max. The JS clamp below is authoritative — it also covers
   * viewport changes and programmatic sizing.
   * ------------------------------------------------------------------ */

  function viewportSize() {
    // On a page without a doctype it is the body whose client box is the
    // viewport; the root's is the whole document.
    var doc = document.compatMode === "BackCompat" && document.body
      ? document.body : document.documentElement;
    return {
      w: (doc && doc.clientWidth) || window.innerWidth || 0,
      h: (doc && doc.clientHeight) || window.innerHeight || 0
    };
  }

  // Freeze the current dimensions and hand the panel over to the user. Called
  // when a press in the corner has moved, not on the press: a plain click there
  // is for the row under it, and must not fix the popup's size for good.
  function beginUserResize() {
    if (userSized) return;
    var box = panel.getBoundingClientRect();
    userSized = true;
    panel.style.setProperty("min-width", MIN_PANEL_W + "px");
    panel.style.setProperty("min-height", MIN_PANEL_H + "px");
    panel.style.setProperty("max-width", (MAX_PANEL_VW * 100) + "vw");
    panel.style.setProperty("max-height", (MAX_PANEL_VH * 100) + "vh");
    // Height was auto; pin it so the drag continues from what is on screen.
    panel.style.setProperty("width", Math.round(box.width) + "px");
    panel.style.setProperty("height", Math.round(box.height) + "px");
  }

  function clampPanelSize() {
    if (!userSized) return;
    var vp = viewportSize();
    var maxW = Math.max(MIN_PANEL_W, Math.round(vp.w * MAX_PANEL_VW));
    var maxH = Math.max(MIN_PANEL_H, Math.round(vp.h * MAX_PANEL_VH));
    var box = panel.getBoundingClientRect();
    if (box.width > maxW + 0.5) panel.style.setProperty("width", maxW + "px");
    else if (box.width < MIN_PANEL_W - 0.5) panel.style.setProperty("width", MIN_PANEL_W + "px");
    if (box.height > maxH + 0.5) panel.style.setProperty("height", maxH + "px");
    else if (box.height < MIN_PANEL_H - 0.5) panel.style.setProperty("height", MIN_PANEL_H + "px");
  }

  // A resize has no end event, so this runs on a debounce from the observer.
  // Width changes alter how many lines a gloss takes, so the clamp/"more"
  // measurement has to run again before the popup is re-anchored.
  function settleResize() {
    resizeTimer = null;
    clampPanelSize();
    // A narrower row may no longer hold the whole trail, and a wider one may
    // hold more of it than it did a moment ago.
    fitCrumbs();
    syncClamps();
    // A tick that lands during (or right after) a drag must not let the
    // content shift under the user.
    holdDragScroll();
    if (visible && !dragState) reposition();
    // Absorb the adjustments we just made, so the observer does not treat
    // them as a fresh user resize and loop.
    var box = panel.getBoundingClientRect();
    lastPanelW = box.width;
    lastPanelH = box.height;
  }

  function inResizeCorner(ev) {
    var box = panel.getBoundingClientRect();
    return ev.clientX <= box.right && ev.clientY <= box.bottom &&
      (box.right - ev.clientX) <= RESIZE_ZONE &&
      (box.bottom - ev.clientY) <= RESIZE_ZONE;
  }

  // The panel's scroll offset must not move because the user resized it. The
  // browser clamps scrollTop whenever the visible area grows. Pin the offset
  // for the whole gesture and put it back on every tick.
  function holdDragScroll() {
    if (dragScrollTop === null) return;
    if (panel.scrollTop !== dragScrollTop) panel.scrollTop = dragScrollTop;
  }

  function installResize() {
    // We drive the resize ourselves rather than leaving it to `resize: both`:
    // the native hit area is a handful of pixels, it scrolls the content when
    // missed, and it takes a plain click away from the row under it. The grip
    // is a picture that lets everything through (see .grip).
    var grip = shadow.querySelector(".grip");
    [panel, grip].forEach(function (node) {
      node.addEventListener("mousedown", function (ev) {
        if (ev.button !== 0 || !inResizeCorner(ev)) return;
        if (saveBubble && saveBubble.node.contains(ev.target)) return;
        ev.preventDefault();   // no drag-select
        dragState = { x: ev.clientX, y: ev.clientY, moved: false, w: 0, h: 0 };
      }, true);

      // The cursor says what a drag from here does.
      node.addEventListener("mousemove", function (ev) {
        var corner = inResizeCorner(ev);
        var bar = panel.getBoundingClientRect().left + panel.clientLeft + panel.clientWidth;
        panel.classList.toggle("corner", !!dragState || corner);
        grip.classList.toggle("over-bar", corner && ev.clientX >= bar);
      });
    });

    listen(window, "mousemove", function (ev) {
      if (!dragState) return;
      if (!(ev.buttons & 1)) {   // the release was never heard here
        endDrag();
        return;
      }
      if (!dragState.moved) {
        if (Math.abs(ev.clientX - dragState.x) + Math.abs(ev.clientY - dragState.y) < DRAG_START) return;
        beginUserResize();
        var box = panel.getBoundingClientRect();
        dragState.moved = true;
        dragState.w = box.width;
        dragState.h = box.height;
        dragScrollTop = panel.scrollTop;
        resizing = true;
      }
      ev.preventDefault();
      var vp = viewportSize();
      var maxW = Math.max(MIN_PANEL_W, Math.round(vp.w * MAX_PANEL_VW));
      var maxH = Math.max(MIN_PANEL_H, Math.round(vp.h * MAX_PANEL_VH));
      var w = dragState.w + (ev.clientX - dragState.x);
      var h = dragState.h + (ev.clientY - dragState.y);
      w = Math.max(MIN_PANEL_W, Math.min(maxW, w));
      h = Math.max(MIN_PANEL_H, Math.min(maxH, h));
      panel.style.setProperty("width", Math.round(w) + "px");
      panel.style.setProperty("height", Math.round(h) + "px");
      // The top-left stays put during the gesture, so the drag feels direct;
      // re-anchoring happens once the drag ends.
      holdDragScroll();
    }, true);

    listen(window, "mouseup", endDrag, true);

    function endDrag() {
      var moved = dragState && dragState.moved;
      dragState = null;
      if (!moved) return;
      holdDragScroll();
      // A width change alters how many lines a gloss takes, which changes the
      // content height — measure, then hold the offset again.
      syncClamps();
      holdDragScroll();
      reposition();
      dragScrollTop = null;
      setTimeout(function () { resizing = false; }, 0);
    }

    // Capture phase: swallow the click that ends the drag before any row sees it.
    panel.addEventListener("click", function (ev) {
      if (!resizing) return;
      resizing = false;
      ev.preventDefault();
      ev.stopPropagation();
    }, true);

    if (typeof ResizeObserver !== "function") return;
    var observer = new ResizeObserver(function () {
      var box = panel.getBoundingClientRect();
      // Hidden popups report 0; ignore, and ignore sizes we produced ourselves.
      if (!box.width && !box.height) return;
      if (Math.abs(box.width - lastPanelW) < 0.5 &&
          Math.abs(box.height - lastPanelH) < 0.5) return;
      lastPanelW = box.width;
      lastPanelH = box.height;
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(settleResize, RESIZE_DEBOUNCE);
    });
    observer.observe(panel);
  }

  function isInsidePopup(node) {
    if (!host || !node) return false;
    // Events originating inside a closed shadow root are retargeted to the host.
    if (node === host) return true;
    return typeof node.nodeType === "number" && node.nodeType === 1 && host.contains(node);
  }

  function eventInsidePopup(e) {
    if (!host) return false;
    if (isInsidePopup(e.target)) return true;
    if (typeof e.composedPath === "function") {
      var path = e.composedPath();
      for (var i = 0; i < path.length; i++) {
        if (path[i] === host) return true;
      }
    }
    return false;
  }

  // A new selection is a new session: nav stack, caches and any retained
  // scroll offsets are all discarded.
  function resetSession() {
    lookupCache = Object.create(null);
    compoundsCache = Object.create(null);
    compoundsPending = Object.create(null);
    usedInCache = Object.create(null);
    usedInPending = Object.create(null);
    foundInCache = Object.create(null);
    foundInPending = Object.create(null);
    crumbsExpanded = false;
    charDataIndex = Object.create(null);
    charCardIndex = Object.create(null);
    hybridCharCards = Object.create(null);
    viewStack = [];
    wordStates = [];
    pendingScrollTop = null;
    sessionKo = koRequestOn();
  }

  function hide() {
    requestSeq++; // invalidate any in-flight response (incl. spelling swaps)
    closeSaveBubble();
    anchorRect = null;
    resetSession();
    if (!host || !visible) return;
    // Reset the scroll container while it still has layout, so the next
    // selection cannot inherit this popup's scroll position.
    if (panel) panel.scrollTop = 0;
    if (hostWatch) hostWatch.disconnect();
    if (!IS_EMBED) followStorage(false);
    if (!IS_EMBED) lowerHost();
    styleHost("display", "none");
    visible = false;
    focusBefore = null;
  }

  /* ------------------------------------------------------------------ *
   * Small helpers
   * ------------------------------------------------------------------ */

  function el(tag, className, text) {
    var node = newElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null && text !== "") setText(node, String(text));
    return node;
  }

  /* ---- The language of a text -------------------------------------------- *
   * Korean and English stand side by side on every card. Each text says which
   * it is, so a screen reader reads it in the right voice and a font with
   * Korean forms is chosen for the hanja. The letters decide: a text with
   * both is in the language of most of them, and hangul or hanja quoted in
   * English say so for themselves. Kana and pinyin are marked where they are
   * drawn. A text of neither has the interface's language, from the panel.
   * -------------------------------------------------------------------- */

  var KOREAN_RUNS = /[\p{Script=Hangul}\p{Script=Han}]+/gu;
  var LATIN_RUNS = /\p{Script=Latin}+/gu;

  function letterCount(text, runs) {
    return (text.match(runs) || []).join("").length;
  }

  function setText(node, text) {
    var korean = letterCount(text, KOREAN_RUNS);
    var latin = letterCount(text, LATIN_RUNS);
    if (korean || latin) node.lang = korean >= latin ? "ko" : "en";
    if (!korean || korean >= latin) {
      node.textContent = text;
      return;
    }
    var done = 0;
    for (var run of text.matchAll(KOREAN_RUNS)) {
      if (run.index > done) node.appendChild(document.createTextNode(text.slice(done, run.index)));
      var quoted = newElement("span");
      quoted.lang = "ko";
      quoted.textContent = run[0];
      node.appendChild(quoted);
      done = run.index + run[0].length;
    }
    if (done < text.length) node.appendChild(document.createTextNode(text.slice(done)));
  }

  function inLanguage(lang, node) {
    node.lang = lang;
    return node;
  }

  function asArray(v) {
    return Array.isArray(v) ? v : [];
  }

  function nonEmptyString(v) {
    return typeof v === "string" && v.trim() !== "" ? v.trim() : "";
  }

  function clearNode(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
  }

  function uniqStrings(values) {
    var seen = Object.create(null);
    var out = [];
    for (var i = 0; i < values.length; i++) {
      var v = nonEmptyString(values[i]);
      if (!v || seen[v]) continue;
      seen[v] = true;
      out.push(v);
    }
    return out;
  }

  function usableMatches(matches) {
    return asArray(matches).filter(function (m) {
      return m && typeof m === "object";
    });
  }

  function spellingKey(m) {
    return nonEmptyString(m.canonical) || nonEmptyString(m.surface);
  }

  // "나라 국" / "나라 국 · 서울 방" ; falls back to readings when no eumhun.
  function formatEumhun(eumhun) {
    var parts = [];
    var list = asArray(eumhun);
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (!entry || typeof entry !== "object") continue;
      var hun = nonEmptyString(entry.hun);
      var eum = nonEmptyString(entry.eum);
      if (hun && eum) parts.push(hun + " " + eum);
      else if (eum) parts.push(eum);
      else if (hun) parts.push(hun);
    }
    return parts.join(" · ");
  }

  /* ---- A character inside a word ------------------------------------------ *
   * 龜 is 거북 귀, 땅 이름 구 and 터질 균, and in 균열 (龜裂) it is the third.
   * Beside a word a character leads with the name whose reading the word uses.
   * Its definitions do not say which name each belongs to, but the first is
   * the first name's, so beside another name it is left out.
   * The character's own card shows everything in the usual order.
   * -------------------------------------------------------------------- */

  // The form a syllable takes at the start of a word (두음법칙): 녀 is 여, 렬
  // is 열, 로 is 노.
  function wordInitialForm(syllable) {
    var code = syllable.charCodeAt(0) - 0xAC00;
    if (syllable.length !== 1 || !(code >= 0 && code < 11172)) return syllable;
    var lead = Math.floor(code / 588);
    var rest = code % 588;
    var beforeY = [2, 3, 6, 7, 12, 17, 20].indexOf(Math.floor(rest / 28)) >= 0;  // ㅑㅒㅕㅖㅛㅠㅣ
    if (lead !== 5 && !(lead === 2 && beforeY)) return syllable;   // ㄹ, or ㄴ before ㅣ or y
    return String.fromCharCode(0xAC00 + (beforeY ? 11 : 2) * 588 + rest);
  }

  // `info` as it stands beside the word `m`: the names and readings the word
  // uses first, and the definition of that reading. A character whose names
  // differ by reading has `by`, {reading: definition}, beside its glosses and
  // beside its Korean definitions. A reading missing there shows none.
  function charInWord(info, ch, m) {
    var spelling = Array.from(spellingKey(m));
    var sounds = Array.from(nonEmptyString(m.hangul)).filter(function (syllable, i, all) {
      return all.length === spelling.length && spelling[i] === ch;
    });
    function used(reading) {
      return sounds.indexOf(reading) >= 0 || sounds.indexOf(wordInitialForm(reading)) >= 0;
    }
    function usedFirst(list, readingOf) {
      return list.filter(function (x) { return used(readingOf(x)); })
        .concat(list.filter(function (x) { return !used(readingOf(x)); }));
    }
    var names = asArray(info.eumhun).filter(function (x) { return x && typeof x === "object"; });
    var ordered = usedFirst(names, function (x) { return nonEmptyString(x.eum); });
    // The names with the word's sound, or the first when it has none of them
    // (菩提 is read 보리, and 提 is 제 or 시).
    var heard = ordered.filter(function (x) { return used(nonEmptyString(x.eum)); });
    if (!heard.length) heard = ordered.slice(0, 1);
    function defined(by, all) {
      if (!by || typeof by !== "object") return all;
      return heard.map(function (x) { return nonEmptyString(by[x.eum]); })
        .filter(Boolean).slice(0, 1);
    }
    var inWord = Object.assign({}, info, {
      eumhun: ordered,
      glosses: defined(info.by, info.glosses),
      readings: usedFirst(asArray(info.readings).map(nonEmptyString).filter(Boolean),
        function (reading) { return reading; })
    });
    if (info.ko) inWord.ko = Object.assign({}, info.ko, { d: defined(info.ko.by, info.ko.d) });
    return inWord;
  }

  // Display-time capitalization: uppercase the first letter character we meet,
  // so "(historical) a kind of hat" → "(Historical) a kind of hat". The
  // underlying data string is never modified.
  function capitalizeSense(text) {
    var s = String(text);
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      if (!/\p{L}/u.test(ch)) continue;
      // A suffix keeps its small letter: "-logy, -ics".
      if (i > 0 && s.charAt(i - 1) === "-") return s;
      var upper = ch.toUpperCase();
      // Caseless scripts (hanja, hangul) uppercase to themselves — leave alone.
      if (upper === ch) return s;
      return s.slice(0, i) + upper + s.slice(i + 1);
    }
    return s;
  }

  // Wraps a text node in a line-clamped box. syncClamps() adds the "more"
  // button afterwards, once the element has been laid out and can be measured.
  function clampWrap(node, lines) {
    var wrap = el("div", "clampwrap");
    node.classList.add("clamp", lines === 1 ? "clamp-1" : "clamp-2");
    wrap.appendChild(node);
    return wrap;
  }

  /* ---- Card sections ---------------------------------------------------- *
   * Settings reach every section's enabled-predicate through this one
   * accessor. It hands back the last okpSettings record seen (see "Stored
   * settings" near the end), or null when there is none. The always-on
   * predicates ignore it; nativeEnabled is the first that reads it, and it
   * reads null as OFF, per its SPEC default.
   * -------------------------------------------------------------------- */

  // The raw okpSettings record. The worker is the single writer and always
  // writes normalized records, so no re-normalization happens here.
  var settingsCache = null;

  function sectionSettings() {
    return settingsCache;
  }

  /* ---- Language (SPEC "Korean language mode") --------------------------- *
   * The language rides the settings record like every toggle. Switching to
   * Korean costs one worker round trip for the table, so the re-render waits
   * for the loader's own change event rather than the storage event.
   * -------------------------------------------------------------------- */

  var languageWanted = IS_EMBED || IS_STUB;

  function applyLanguage(record) {
    if (!I18N) return;
    if (!languageWanted) return;
    I18N.setLanguage(record && typeof record.language === "string" ? record.language : "en");
  }

  // In a page the message table is fetched with the first selection, ahead of
  // its lookup: Korean copy comes from the worker, and asking for it on every
  // page load would wake the worker for pages where nothing is ever selected.
  function wantLanguage() {
    if (languageWanted) return;
    languageWanted = true;
    applyLanguage(settingsCache);
  }

  if (I18N) {
    I18N.onChange(function () {
      if (!visible || !viewStack.length) return;
      saveCurrentViewState();
      renderCurrentView();
      refreshLayout();
      refreshViewForLanguage();
    });
  }

  /* ---- Korean definitions (SPEC "Korean definitions data", runtime) ---- *
   * Two gates, the native pattern. The REQUEST gate flags lookups and row
   * fetches with ko:true exactly when the language setting is 한국어 (in
   * embed the shell decides per searchFor call), so ko.json is fetched only
   * then. The RENDER gate is the loader's active language: under English
   * every path below is inert and the DOM is byte-identical to today.
   * -------------------------------------------------------------------- */

  function koRequestOn() {
    if (IS_EMBED) return embedKo === true;
    var settings = sectionSettings();
    return !!settings && settings.language === "ko";
  }

  function koRenderOn() {
    return !!I18N && I18N.language() === "ko";
  }

  // The usable Korean entry of a match or row: {d: [senses], s: code}, or
  // null. `s` is 0 when the entry names no sense code.
  function koEntryOf(m) {
    var entry = m && m.ko && typeof m.ko === "object" ? m.ko : null;
    if (!entry) return null;
    var senses = asArray(entry.d).map(nonEmptyString).filter(Boolean);
    if (!senses.length) return null;
    var code = (typeof entry.s === "number" && isFinite(entry.s) && entry.s > 0)
      ? Math.floor(entry.s) : 0;
    return { d: senses, s: code };
  }

  // A row's gloss: the FIRST Korean sense under 한국어 when the row carries
  // one, else the English gloss the row always showed. Rows never carry the
  // fallback marker.
  function rowGloss(row, english) {
    if (koRenderOn() || !english) {
      var entry = koEntryOf(row);
      if (entry) return entry.d[0];
    }
    return english;
  }

  // A CHAR row's gloss (a reading-list, part-of, or Made of row, whose hun
  // stands beside it): the char-card rule. Under 한국어 the first Korean
  // sense when the row carries one; else nothing when the row shows a hun
  // (the hun IS the Korean gloss); else the English gloss. Word rows have no
  // hun and keep rowGloss.
  function charRowGloss(row, hun, english) {
    if (koRenderOn()) {
      var entry = koEntryOf(row);
      if (entry) return entry.d[0];
      if (hun) return "";
    }
    return english;
  }

  // Whether the eumhun head shows a hun, which under 한국어 IS the char's
  // Korean gloss.
  function hasHun(m) {
    return asArray(m && m.eumhun).some(function (e) {
      return !!e && typeof e === "object" && !!nonEmptyString(e.hun);
    });
  }

  // The language switch: the current view was fetched under the other flag,
  // so its matches carry Korean entries for the wrong language. Re-request
  // the view's own text with the new flag and swap the matches in; the
  // caches go too, since everything in them was fetched the same way. Views
  // that are not a plain lookup (a used-in or part-of list, a native lead)
  // keep what they have until the next navigation. Popup only: in embed the
  // shell re-runs its query itself.
  function refreshViewForLanguage() {
    if (IS_EMBED || sessionKo === koRequestOn()) return;
    sessionKo = koRequestOn();
    lookupCache = Object.create(null);
    compoundsCache = Object.create(null);
    usedInCache = Object.create(null);
    foundInCache = Object.create(null);
    var view = viewStack[viewStack.length - 1];
    var text = nonEmptyString(view.query);
    if (!text || view.nativeLead === true) return;
    var plain = usableMatches(view.matches).every(function (m) {
      return m.kind === "word" || m.kind === "char" || m.kind === "reading";
    });
    if (!plain) return;
    var seq = requestSeq;
    fetchLookup(text).then(function (response) {
      if (seq !== requestSeq || viewStack[viewStack.length - 1] !== view) return;
      if (!response || response.ok !== true) return;
      var list = usableMatches(response.matches);
      if (!list.length) return;
      view.matches = list;
      view.native = nativeRenderOn() ? normalizeNativeMatches(response.nativeMatches) : [];
      if (view.groups) {
        view.groups = interpretationGroups(response.matches, response.interpretations);
      }
      charDataIndex = Object.create(null);
      saveCurrentViewState();
      renderCurrentView();
      refreshLayout();
      wordStates.forEach(fetchSpellingChars);
    });
  }

  /* ---- Popup off per site (SPEC ADDENDUM 2026-10-26) --------------------- *
   * The reader can turn the page popup off on a site from the popup's own
   * menu; Settings lists the sites to turn back on. On a covered
   * site, selecting text does nothing. The sidebar is never gated.
   * -------------------------------------------------------------------- */

  // The page's host name, lowercased; "" where there is none (a local file).
  // In a frame it is the site in the address bar, which is the one the reader
  // means by "this site". A browser that hides that from the frame (Firefox,
  // when the frame comes from another site) leaves the frame's own.
  function pageHost() {
    try {
      var host = typeof location !== "undefined" && location ? location.hostname : "";
      if (IN_FRAME) {
        var above = location.ancestorOrigins;
        try {
          host = above && above.length
            ? originHost(above[above.length - 1])
            : window.top.location.hostname;
        } catch (e) {
          host = host || originHost(self.origin);
        }
      }
      return typeof host === "string" ? host.toLowerCase() : "";
    } catch (e) {
      return "";
    }
  }

  function originHost(origin) {
    try {
      return new URL(origin).hostname;
    } catch (e) {
      return ""; // "null": a page with no site of its own
    }
  }

  // saved.js's siteIsOff, copied: a classic script cannot import it. A listed
  // site covers itself and its subdomains.
  function siteIsOff(sites, host) {
    if (!host) return false;
    return asArray(sites).some(function (site) {
      return typeof site === "string" && site !== "" &&
        (host === site || host.slice(-(site.length + 1)) === "." + site);
    });
  }

  function popupOffHere() {
    var settings = sectionSettings();
    return !!settings && siteIsOff(settings.offSites, pageHost());
  }

  function adoptSettings(record) {
    if (!record || typeof record !== "object") return;
    settingsCache = record;
    applyLanguage(record);
  }

  // Popup menu ADDENDUM: the "..." button at the popup's top right, holding
  // what a reader wants once and not on every card. A page with no host (a
  // local file) has no site to turn off.
  function buildMenu() {
    if (IS_EMBED) return null;
    var menu = el("div", "menu");
    if (viewStack.length > 1) menu.classList.add("trail");
    var button = el("button", "menu-button");
    button.type = "button";
    button.title = t("menu.more");
    button.setAttribute("aria-label", t("menu.more"));
    button.setAttribute("aria-expanded", "false");
    button.appendChild(svgIcon(14, 4, [2, 7, 12].map(function (x) {
      return ["circle", { cx: x, cy: 2, r: 1.6, fill: "currentColor" }];
    })));
    // Its own press would close the open menu, and the click reopen it.
    button.addEventListener("mousedown", function (ev) { ev.stopPropagation(); });
    button.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (saveBubble && saveBubble.star === button) {
        closeSaveBubble();
        return;
      }
      openMenu(menu, button);
    });
    menu.appendChild(button);
    return menu;
  }

  function openMenu(menu, button) {
    closeSaveBubble();
    var list = el("div", "menu-list");
    var host = pageHost();
    function item(fill, act) {
      var row = el("button", "menu-item");
      row.type = "button";
      fill(row);
      row.addEventListener("click", function () {
        closeSaveBubble();
        act();
      });
      list.appendChild(row);
    }
    if (host) {
      item(function (row) {
        row.classList.add("menu-site");
        tRender(row, "site.off", { HOST: host }, { HOST: bold });
      }, function () { turnSiteOff(host); });
    }
    item(function (row) {
      row.classList.add("menu-settings");
      row.textContent = t("tab.settings");
    }, function () { sendToWorker({ type: "openSettings" }); });
    openFloat(list, menu, button);
    button.setAttribute("aria-expanded", "true");
  }

  var SVG_NS = "http://www.w3.org/2000/svg";

  // A small drawing: `shapes` lists each shape's tag and attributes.
  function svgIcon(width, height, shapes) {
    var svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", width);
    svg.setAttribute("height", height);
    svg.setAttribute("viewBox", "0 0 " + width + " " + height);
    svg.setAttribute("aria-hidden", "true");
    shapes.forEach(function (shape) {
      var node = document.createElementNS(SVG_NS, shape[0]);
      for (var name in shape[1]) node.setAttribute(name, shape[1][name]);
      svg.appendChild(node);
    });
    return svg;
  }

  function turnSiteOff(host) {
    sendToWorker({ type: "siteSet", site: host, off: true }).then(function (res) {
      if (!res || res.ok !== true) return;
      adoptSettings(res.settings);
      showSiteOffNotice(host);
    });
  }

  // In place of the cards: what just happened, and Undo, which turns the
  // site back on and brings the cards back.
  function showSiteOffNotice(host) {
    if (!visible || !panel) return;
    closeSaveBubble();
    clearNode(panel);
    panel.scrollTop = 0;
    var box = el("div", "siteoff");
    box.setAttribute("role", "status");
    tRender(box.appendChild(el("p", "siteoff-main")), "site.offDone", { HOST: host }, { HOST: bold });
    box.appendChild(el("p", "siteoff-sub", t("site.offSub")));
    var undo = el("button", "siteoff-undo", t("site.undo"));
    undo.type = "button";
    undo.addEventListener("click", function () {
      sendToWorker({ type: "siteSet", site: host, off: false }).then(function (res) {
        if (!res || res.ok !== true) return;
        adoptSettings(res.settings);
        if (!visible) return;
        renderCurrentView();
        refreshLayout();
      });
    });
    box.appendChild(undo);
    panel.appendChild(box);
    refreshLayout();
  }

  /* ---- Recent lookups (SPEC ADDENDUM 2026-10-26) ------------------------- *
   * Every new root view, popup or sidebar, records ONE entry for its first
   * card, with the definition that card shows. The worker keeps the list
   * and skips the write while the setting is off.
   * -------------------------------------------------------------------- */

  function firstGloss(glosses) {
    var list = asArray(glosses).map(nonEmptyString).filter(Boolean);
    return list.length ? list[0] : "";
  }

  function nativeRecentEntry(entry) {
    if (!entry || !nonEmptyString(entry.word)) return null;
    return {
      kind: "native", q: entry.word, head: entry.word, sub: "",
      gloss: rowGloss(entry, firstGloss(entry.glosses))
    };
  }

  // Whether this page's window is private, as a promise of true, false, or
  // undefined when nothing here can say, which the worker takes for private.
  // In the sidebar inIncognitoContext is false even in a private window, so
  // the sidebar asks its window.
  function inPrivateWindow() {
    var api = typeof chrome !== "undefined" && chrome ? chrome : {};
    return new Promise(function (resolve) {
      if (!IS_EMBED) {
        resolve(api.extension ? api.extension.inIncognitoContext : undefined);
      } else if (!api.windows || typeof api.windows.getCurrent !== "function") {
        resolve(undefined);
      } else {
        api.windows.getCurrent(function (win) {
          // Reading lastError keeps the browser from logging it.
          var failed = api.runtime && api.runtime.lastError;
          resolve(!failed && win ? win.incognito : undefined);
        });
      }
    });
  }

  function recentEntryFor(view) {
    if (!view) return null;
    if (view.nativeLead === true) return nativeRecentEntry(asArray(view.native)[0]);
    var list = asArray(view.matches);
    if (list.length) {
      var m = list[0];
      var key = nonEmptyString(m.canonical);
      // The native card that leads (가다 for 가면, 서울 in 서울여행, 거리 before the
      // rarer 距離) is what was looked up.
      var hedged = m.kind === "word" && isHedged(list.filter(function (other) {
        return other.kind === "word" && other.surface === m.surface;
      }));
      var leading = nativeRenderOn() ? asArray(view.native).filter(function (entry) {
        return m.kind === "word" ? leadsWord(entry, nonEmptyString(m.surface)) ||
            (hedged && entry.word === m.hangul && !nonEmptyString(entry.form))
          : m.kind === "char" && !!nonEmptyString(entry.before);
      })[0] : null;
      if (leading) return nativeRecentEntry(leading);
      if (m.kind === "word" && key) {
        return {
          kind: "word", q: key, head: key, sub: nonEmptyString(m.hangul),
          gloss: rowGloss(m, firstGloss(m.glosses))
        };
      }
      if (m.kind === "char" && key) {
        return {
          kind: "char", q: key, head: key, sub: formatEumhun(m.eumhun),
          gloss: charRowGloss(m, hasHun(m), firstGloss(m.glosses))
        };
      }
      // A reading list leads: nothing to record, unless the syllable's native
      // card now leads above it (reading-and-word ADDENDUM: 말).
      if (!readingsOnly(list) || !nativeRenderOn()) return null;
      if (asArray(view.native).length > 0 && view.native[0].hanjaFirst === true) return null;
    }
    return nativeRecentEntry(asArray(view.native)[0]);
  }

  function recordRecent(view) {
    var settings = sectionSettings();
    if (settings && settings.recentLookups === false) return;
    var entry = recentEntryFor(view);
    // A private window leaves no trace. The worker decides, from this answer
    // and from the tab the message comes from.
    if (entry) {
      inPrivateWindow().then(function (isPrivate) {
        if (isPrivate !== true) sendToWorker({ type: "recentAdd", entry: entry, private: isPrivate });
      });
    }
  }

  /* ---- Native Korean words (SPEC ADDENDUM 2026-08-31) ------------------- *
   * One settings toggle gates everything. Off must be byte-identical to
   * today on both axes: requests carry no `native` field at all, and no
   * native data reaches the renderer, so no native DOM can exist.
   * -------------------------------------------------------------------- */

  // The section predicate, read from the stored record itself. An absent
  // record reads as off until the worker writes the first one. A record from
  // before settings v2 never reaches here as such: the worker rewrites it as
  // v2 (native words on) when the extension installs or updates.
  function nativeEnabled(settings) {
    return !!settings && settings.nativeWords === true;
  }

  // Request side: does a lookup carry native:true? In embed the shell decides
  // per searchFor call; in the popup the settings toggle decides.
  function nativeRequestOn() {
    if (IS_EMBED) return embedNative === true;
    return nativeEnabled(sectionSettings());
  }

  // Render side: does this surface draw native cards and sections? Embed's
  // "hanja" scope keeps the flag on the wire but renders exactly today's
  // results; the popup has no scopes, so both gates coincide there.
  function nativeRenderOn() {
    if (IS_EMBED) return embedNative === true && embedScope === "all";
    return nativeEnabled(sectionSettings());
  }

  // Ingestion: raw nativeMatches -> clean {word, pos, glosses} entries.
  // Everything downstream (views, cards, rows) sees only this shape.
  // Origin markers ADDENDUM: `origin` rides through only as one of the three
  // classes; anything else is unknown, and an unknown origin has no field.
  var NATIVE_ORIGINS = ["native", "loan", "hybrid"];
  function nativeOriginOf(entry) {
    var origin = entry && typeof entry === "object" ? entry.origin : undefined;
    return typeof origin === "string" && NATIVE_ORIGINS.indexOf(origin) >= 0 ? origin : null;
  }

  function normalizeNativeMatches(rawList) {
    var out = [];
    asArray(rawList).forEach(function (e) {
      if (!e || typeof e !== "object" || e.kind !== "native") return;
      var word = nonEmptyString(e.word);
      if (!word) return;
      var entry = {
        word: word,
        pos: nonEmptyString(e.pos),
        glosses: asArray(e.glosses).map(nonEmptyString).filter(Boolean)
      };
      var origin = nativeOriginOf(e);
      if (origin !== null) entry.origin = origin;
      // Hybrid parts ADDENDUM: the headword's segments, only when every one
      // validates; a malformed list means no parts (the card degrades to
      // the marker alone), never a half-rendered chip row.
      var parts = hybridPartsOf(e);
      if (parts !== null) entry.parts = parts;
      // Other spellings ADDENDUM: the full word a short form stands for.
      var alt = nonEmptyString(e.alt);
      if (alt) entry.alt = alt;
      // The Korean entry rides through as the worker attached it.
      if (e.ko && typeof e.ko === "object") entry.ko = e.ko;
      // Deconjugation ADDENDUM: the conjugated surface a lemma was reached
      // through (먹었어 on the 먹다 match). A direct match carries none.
      var form = nonEmptyString(e.form);
      if (form) entry.form = form;
      // Helper verbs ADDENDUM: the helper's lemma on a helper split's matches
      // (보여주고 is 보이다 + 주다); it means nothing without a form.
      var helper = nonEmptyString(e.helper);
      if (form && helper) entry.helper = helper;
      // Order of the text ADDENDUM: the hanja word this one stands ahead of.
      var before = nonEmptyString(e.before);
      if (before) entry.before = before;
      // Everyday words ADDENDUM: the hanja of the syllable come before it.
      if (e.hanjaFirst === true) entry.hanjaFirst = true;
      out.push(entry);
    });
    return out;
  }

  // Deconjugation ADDENDUM: the form a native group was reached through, read
  // off its first entry (the entries of one lemma agree), else null.
  function nativeFormOf(entries) {
    var first = asArray(entries)[0];
    return first ? nonEmptyString(first.form) || null : null;
  }

  // Helper verbs ADDENDUM: the helper a native group was reached through,
  // read off its first entry like the form, else null.
  function nativeHelperOf(entries) {
    var first = asArray(entries)[0];
    return first && nonEmptyString(first.form) ? nonEmptyString(first.helper) || null : null;
  }

  // One part is {hanja?, hangul, native?, glosses?, ko?}: `hanja` on a Sino
  // segment, and `native: true` on a hangul segment the worker resolved to a
  // native headword (the row that opens a native card; without it the row is
  // inert). Row glosses ADDENDUM: `glosses` (the part's own sense set) and
  // `ko` (its Korean entry) ride through as written, so the row renders them
  // exactly as a component-word row does; either may be absent (a part the
  // tables lack keeps its bare row). Hybrid card depth ADDENDUM: `lookup`,
  // the part's sub-response (the unflagged lookup of 加工 on a hanja part,
  // the native entries of 되다 on a hangul part), rides through when it is an
  // object holding an array `matches` or `nativeMatches`; anything else is
  // dropped and the part renders its bare row. Returns the cleaned list, or
  // null when absent or malformed.
  function hybridPartsOf(e) {
    var raw = e && e.parts;
    if (!Array.isArray(raw) || !raw.length) return null;
    var out = [];
    for (var i = 0; i < raw.length; i++) {
      var p = raw[i];
      if (!p || typeof p !== "object") return null;
      var hangul = nonEmptyString(p.hangul);
      if (!hangul) return null;
      var part = { hangul: hangul };
      if (p.hanja !== undefined) {
        var hanja = nonEmptyString(p.hanja);
        if (!hanja) return null;
        part.hanja = hanja;
      } else if (p.native === true) {
        part.native = true;
      }
      var glosses = asArray(p.glosses).map(nonEmptyString).filter(Boolean);
      if (glosses.length) part.glosses = glosses;
      if (p.ko && typeof p.ko === "object") part.ko = p.ko;
      var lookup = p.lookup;
      if (lookup && typeof lookup === "object" &&
          (Array.isArray(lookup.matches) || Array.isArray(lookup.nativeMatches))) {
        part.lookup = lookup;
      }
      out.push(part);
    }
    return out;
  }

  function nativeEntriesOf(response) {
    return normalizeNativeMatches(response && response.nativeMatches);
  }

  // The hanja a native entry shows: 支援, or "" for a native word.
  function hanjaOfParts(entry) {
    return asArray(entry && entry.parts).map(function (p) {
      return nonEmptyString(p && p.hanja);
    }).join("");
  }

  // Group a view's entries by headword, first-appearance order, deduped by
  // (word, pos, hanja) as the worker promises for interpreted unions. `claimed`
  // starts false; renderers flip it, so leftovers are exactly the unclaimed.
  function nativeGroupsFor(view) {
    if (!nativeRenderOn()) return [];
    var groups = [];
    var byWord = Object.create(null);
    var seen = Object.create(null);
    asArray(view && view.native).forEach(function (entry) {
      if (!entry || typeof entry !== "object") return;
      var word = nonEmptyString(entry.word);
      if (!word) return;
      // The hanja too: 심심하다 is a native adjective and also 甚深하다.
      var dupKey = word + "\u0000" + nonEmptyString(entry.pos) +
        "\u0000" + hanjaOfParts(entry);
      if (seen[dupKey]) return;
      seen[dupKey] = true;
      var group = byWord[word];
      if (!group) {
        group = { word: word, entries: [], claimed: false };
        byWord[word] = group;
        groups.push(group);
      }
      group.entries.push(entry);
    });
    return groups;
  }

  // A word card claims the native group sharing its hangul, exactly once.
  // Deconjugation ADDENDUM: a group reached through a form is never a word
  // card's Same sound entry. Its word is the lemma, which no hanja group of
  // the form spells (먹었어's group is 먹다), so the test below would already
  // miss; the guard states the rule so the lemma card can never be folded
  // into a word card that happens to share its hangul.
  function claimNativeGroup(word) {
    if (!word) return null;
    for (var i = 0; i < viewNativeGroups.length; i++) {
      var group = viewNativeGroups[i];
      if (group.word === word && !group.claimed && nativeFormOf(group.entries) === null) {
        group.claimed = true;
        return group;
      }
    }
    return null;
  }

  function glossesEnabled(settings) {
    return true;
  }

  // Numbered sense list with hanging indent; a lone sense needs no number.
  // `options.raw` keeps the text as the data has it (Korean senses are not
  // capitalized); `options.marker` puts the 한국어 없음 marker ahead of English
  // text standing in for a missing Korean definition. Callers under English
  // pass neither, and the DOM is exactly what it was.
  function appendGlosses(parent, glosses, options) {
    if (!glossesEnabled(sectionSettings())) return;
    var list = asArray(glosses).map(nonEmptyString).filter(Boolean);
    if (!list.length) return;
    var raw = !!(options && options.raw);
    var box = el("div", "glosses");
    if (list.length > 1) box.classList.add("numbered");
    if (options && options.marker) appendKoMarker(box);
    list.forEach(function (text, i) {
      var row = el("div", "gloss");
      if (list.length > 1) row.appendChild(el("span", "gloss-num", (i + 1) + "."));
      row.appendChild(clampWrap(el("span", "gloss-text", raw ? text : capitalizeSense(text)), 2));
      box.appendChild(row);
    });
    parent.appendChild(box);
    return box;
  }

  // The fallback marker, in the small-caps marker register, immediately
  // before the English text. Cards only, never rows. Under English the
  // message is empty and nothing renders.
  function appendKoMarker(box) {
    var text = t("marker.noKorean");
    if (!text) return;
    box.appendChild(el("div", "ko-marker", text));
  }

  // The gloss slot of a word or native card. Under 한국어 the Korean senses
  // REPLACE the English gloss, numbered when two; a match without them shows
  // its English under the marker. In English it is the other way round: a word
  // without an English definition shows its Korean one.
  function appendDefinitions(parent, m, glosses) {
    var entry = koEntryOf(m);
    if (!koRenderOn()) {
      if (koInstead(m)) inLanguage("ko", appendGlosses(parent, entry.d, { raw: true }));
      else appendGlosses(parent, glosses);
      return;
    }
    if (entry) {
      appendGlosses(parent, entry.d, { raw: true });
      return;
    }
    appendGlosses(parent, glosses, { marker: true });
  }

  function koInstead(m) {
    return !koRenderOn() && !!m && m.kind !== "char" && koEntryOf(m) !== null &&
      !asArray(m.glosses).some(nonEmptyString);
  }

  // The gloss slot of a char card (the char rule): the Korean single-hanja
  // gloss where one exists; else, when the head shows a hun, nothing at all
  // (the hun IS the Korean gloss); else the English under the marker.
  function appendCharDefinitions(card, m) {
    if (!koRenderOn()) {
      appendGlosses(card, m.glosses);
      return;
    }
    var entry = koEntryOf(m);
    if (entry) {
      appendGlosses(card, entry.d, { raw: true });
      return;
    }
    if (hasHun(m)) return;
    appendGlosses(card, m.glosses, { marker: true });
  }

  // Does this text still need clamping? The question is always asked of the
  // CLAMPED state, even for expanded elements: an expanded element is
  // `overflow: visible` and would always measure as fitting, which is how a
  // "less" button used to survive the panel being widened until the text fit.
  // The class is dropped and restored inside one synchronous task, so the two
  // forced layouts never reach the screen — nothing flickers.
  function clampOverflows(body) {
    var expanded = body.classList.contains("expanded");
    if (expanded) body.classList.remove("expanded");
    var overflowing = body.scrollHeight > body.clientHeight + 1;
    if (expanded) body.classList.add("expanded");
    return overflowing;
  }

  // Expander state is GEOMETRY-DERIVED: every re-measure (resize, width
  // change, content growth) re-decides whether a control belongs here at all.
  // Text that now fits loses its control AND its expanded state — it renders
  // identically either way, so there is nothing left to toggle. Text that
  // still overflows keeps its control and the reader's current choice.
  function syncClamps() {
    if (!viewRoot) return;
    var wraps = viewRoot.querySelectorAll(".clampwrap");
    for (var i = 0; i < wraps.length; i++) {
      var wrap = wraps[i];
      var body = wrap.firstChild;
      if (!body || !body.classList || !body.classList.contains("clamp")) continue;
      var overflowing = clampOverflows(body);
      var button = wrap.querySelector(".more");
      if (!overflowing) {
        if (button) wrap.removeChild(button);
        // Reset, so re-narrowing starts from a fresh, collapsed clamp rather
        // than silently restoring an expansion the reader can no longer see.
        body.classList.remove("expanded");
        continue;
      }
      if (!button) wrap.appendChild(makeMoreButton(body));
      else syncMoreButton(button, body);
    }
  }

  // The label always states what the button will do next, read off the body.
  function syncMoreButton(button, body) {
    var expanded = body.classList.contains("expanded");
    var label = t(expanded ? "button.less" : "button.more");
    if (button.textContent !== label) button.textContent = label;
    button.setAttribute("aria-expanded", expanded ? "true" : "false");
  }

  function makeMoreButton(body) {
    var button = el("button", "more", t("button.more"));
    button.type = "button";
    syncMoreButton(button, body);
    button.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();   // never triggers navigation on a clickable row
      body.classList.toggle("expanded");
      syncMoreButton(button, body);
      refreshLayout();
    });
    return button;
  }

  // Scroll offset owed to the view being rendered. Applied only once layout
  // exists — assigning scrollTop while the host is display:none is a no-op and
  // the browser would otherwise restore the previous offset.
  var pendingScrollTop = null;

  // The element that scrolls: the panel in the popup, the page's own results
  // container in the sidebar, where the panel is as tall as its content.
  function scroller() {
    return IS_EMBED && embedContainer ? embedContainer : panel;
  }

  function applyPendingScroll() {
    if (pendingScrollTop === null) return;
    scroller().scrollTop = pendingScrollTop;
    pendingScrollTop = null;
  }

  // Re-measure clamps, settle the scroll offset, then re-anchor.
  function refreshLayout() {
    fitCrumbs();
    syncClamps();
    applyPendingScroll();
    reposition();
  }

  // True when the user has an active text selection inside the popup, so a
  // click that merely ended a copy-drag doesn't navigate.
  function hasShadowSelection() {
    try {
      // A shadow root has no selection of its own in Firefox. The window's
      // has the nodes inside it.
      var own = typeof shadow.getSelection === "function";
      var sel = own ? shadow.getSelection() : window.getSelection();
      return !!sel && !sel.isCollapsed && (own || shadow.contains(sel.anchorNode));
    } catch (e) {
      return false;
    }
  }

  /* ---- Wiktionary links ------------------------------------------------ *
   * Derived at runtime from the match itself; no data change is involved.
   * Char cards point at the canonical hanja; word cards at the HANGUL
   * headword, because that is where Korean word entries live.
   * -------------------------------------------------------------------- */

  var WIKI_BASE = "https://en.wiktionary.org/wiki/";

  function wiktionaryUrl(title) {
    var t = nonEmptyString(title);
    return t ? WIKI_BASE + encodeURIComponent(t) + "#Korean" : "";
  }

  var WIKI_FLASH_MS = 1200;

  // Plain clicks never switch tabs, on ANY surface. Two reasons converge:
  // in an action popup, browser-level link activation dismisses the popup —
  // even middle-click-to-background-tab does — while an API-created background
  // tab does not (verified on real Chrome 2026-08-17); and a link that
  // silently stole focus was simply inconsistent between the two surfaces.
  //
  // The surfaces differ ONLY in transport. An extension page can call
  // chrome.tabs itself; a content script cannot, so it asks the worker, which
  // validates the url against the Wiktionary base before opening anything.
  // Decided once: IS_EMBED is fixed at load and chrome.tabs does not appear
  // later on a surface that lacks it.
  var WIKI_TABS_DIRECT =
    IS_EMBED &&
    typeof chrome !== "undefined" &&
    chrome.tabs &&
    typeof chrome.tabs.create === "function";

  // Appends the small top-right link to a card head. Clicks are isolated from
  // the popup's own click handling the same way the "more" expander does it.
  function appendWikiLink(acts, title) {
    var url = wiktionaryUrl(title);
    if (!url) return null;
    return appendSourceLink(acts, url, "link.wiktionary", "tooltip.wiktionary", title);
  }

  // Korean definitions (SPEC "SOURCE LINK"): a word or native card showing a
  // Korean definition links the Urimalsaem sense it came from, composed at
  // render time from the entry's `s` and the fixed pattern, exactly as the
  // Wiktionary link is composed from the headword. Same element, same
  // background-tab path; the worker validates this prefix too.
  var URIMALSAEM_BASE = "https://opendict.korean.go.kr/dictionary/view?sense_no=";

  function appendUrimalsaemLink(acts, senseCode, word) {
    if (!senseCode) return null;
    var link = appendSourceLink(acts, URIMALSAEM_BASE + senseCode,
      "link.urimalsaem", "tooltip.urimalsaem", word);
    if (link) link.classList.add("urimalsaem");
    return link;
  }

  // The card's one source link: where the definition on screen came from.
  // Urimalsaem under 한국어 when the match carries a Korean entry with a
  // sense code, Wiktionary otherwise. Char cards follow the same rule
  // (user-corrected): a hun-only or English-fallback char keeps Wiktionary.
  function appendSourceLinkFor(acts, m, wikiTitle, word) {
    if (koRenderOn() || koInstead(m)) {
      var entry = koEntryOf(m);
      if (entry && entry.s) return appendUrimalsaemLink(acts, entry.s, word);
    }
    // Neither dictionary has the presidents (pipeline/people.json).
    if (m.name === true) return;
    return appendWikiLink(acts, wikiTitle);
  }

  function appendSourceLink(acts, url, labelKey, tooltipKey, word) {
    var link = el("a", "wiki", t(labelKey));
    // The href/target/rel stay real: a MODIFIED click is still handled by the
    // browser, and the link must remain a link for middle-click-paste, "copy
    // link address", and assistive tech.
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.setAttribute("aria-label", t(tooltipKey, { WORD: word }));
    link.addEventListener("mousedown", function (ev) { ev.stopPropagation(); });

    // Restoring to a CAPTURED previous label would latch on the opened label
    // permanently if a second click landed inside the flash window; the idle
    // label is fixed copy, so restore to that and let a re-click just extend.
    var restoreTimer = null;
    function flashOpened() {
      link.textContent = t("link.opened");
      if (restoreTimer) clearTimeout(restoreTimer);
      restoreTimer = setTimeout(function () {
        restoreTimer = null;
        link.textContent = t(labelKey);
      }, WIKI_FLASH_MS);
    }

    function openInBackground() {
      if (WIKI_TABS_DIRECT) {
        chrome.tabs.create({ url: url, active: false });
        return;
      }
      sendToWorker({ type: "openTab", url: url }).then(function (response) {
        if (response && response.ok === true) return;
        // No handler (a worker from before this shipped) or the url failed
        // validation. The link must still work, so fall back to the ordinary
        // browser route. Note this runs after an await, so the user-gesture
        // token may have lapsed and a popup blocker could refuse it — an
        // acceptable risk on a path that only opens when the worker is broken.
        window.open(url, "_blank", "noopener");
      });
    }

    function intercept(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      openInBackground();
      flashOpened();
    }

    link.addEventListener("click", function (ev) {
      ev.stopPropagation();  // never reaches the popup's own click handling
      // Modified clicks keep native browser behavior, everywhere.
      if (ev.button === 0 && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey) {
        intercept(ev);
      }
    });
    // Middle-click fires auxclick, not click.
    link.addEventListener("auxclick", function (ev) {
      if (ev.button === 1) intercept(ev);
    });

    acts.appendChild(link);
    return link;
  }

  /* ---- Card actions ---------------------------------------------------- *
   * CARD_ACTIONS is the whole definition of what a card head offers beside
   * the Wiktionary link, in the same declarative spirit as BADGES: an entry
   * answers "do I apply to this match?" and "what element am I?", and the one
   * renderer below is the only action-drawing code. Adding an action is one
   * more entry here and nothing else. First (and so far only) entry: "save".
   * -------------------------------------------------------------------- */

  // The saved identity of a match: the canonical glyph for a char, the
  // canonical spelling for a word, the hangul for a native word (native star
  // ADDENDUM). Anything else is not a saveable thing.
  function savedIdentity(m) {
    if (!m || typeof m !== "object") return null;
    if (m.kind === "native") {
      var hangul = nonEmptyString(m.word);
      return hangul ? { kind: "native", key: hangul } : null;
    }
    if (m.kind !== "char" && m.kind !== "word") return null;
    var key = nonEmptyString(m.canonical) || nonEmptyString(m.surface);
    return key ? { kind: m.kind, key: key } : null;
  }

  // The savedCheck map key, "c:<glyph>", "w:<spelling>", "n:<hangul>". saved.js exports the
  // same function, but this file is a classic-script IIFE and cannot import it,
  // so the convention is pinned here too (it is SPEC, not an implementation
  // detail either side is free to change alone).
  function savedMapKey(kind, key) {
    return (kind === "char" ? "c" : kind === "native" ? "n" : "w") + ":" + key;
  }

  var CARD_ACTIONS = [
    {
      key: "save",
      when: function (m) { return !!savedIdentity(m); },
      build: function (m) { return buildSaveStar(m); }
    }
  ];

  // The one action renderer, in registry order. Every card head that carries
  // actions calls this immediately before appending its Wiktionary link.
  function appendCardActions(acts, m) {
    if (!acts || !m || typeof m !== "object") return 0;
    var count = 0;
    CARD_ACTIONS.forEach(function (spec) {
      var applies;
      try {
        applies = spec.when(m);
      } catch (e) {
        applies = false;
      }
      if (!applies) return;
      var node;
      try {
        node = spec.build(m);
      } catch (e) {
        node = null;
      }
      if (!node) return;
      acts.appendChild(node);
      count++;
    });
    return count;
  }

  /* ---- The save star --------------------------------------------------- *
   * Stars render HIDDEN and are revealed by ONE batched savedCheck per render
   * pass. A star that has not been answered for shows nothing at all: on an
   * older worker, or with no chrome.storage, or in a bare harness runtime, the
   * feature is simply absent rather than wrong.
   *
   * The page must not learn which words are saved, and a closed shadow root
   * does not hide text from it: window.find() searches in there, and a font
   * the page defined for one character is fetched when that character is
   * drawn. So the star is a drawing. Hollow and filled, it is the same
   * elements at the same size.
   * -------------------------------------------------------------------- */

  var pendingStars = [];          // stars awaiting the current pass's answer
  var liveStars = [];             // every star on screen, for cross-surface sync
  var savedCheckScheduled = false;

  // Detached stars belong to a view that has been replaced. Dropping them here
  // is the whole of the registry's housekeeping.
  function pruneStars() {
    liveStars = liveStars.filter(function (star) {
      return star.isConnected !== false;
    });
    return liveStars;
  }

  function applySavedState(star, on) {
    var saved = on === true;
    star.classList.remove("save--unknown");
    star.classList.toggle("save--on", saved);
    star.setAttribute("aria-pressed", saved ? "true" : "false");
    star.title = t(saved ? "star.title.saved" : "star.title.save");
  }

  // A render pass builds its cards synchronously, so a microtask is exactly
  // "once everything this pass created has registered".
  function scheduleSavedCheck() {
    if (savedCheckScheduled) return;
    savedCheckScheduled = true;
    Promise.resolve().then(function () {
      savedCheckScheduled = false;
      flushSavedCheck();
    });
  }

  function flushSavedCheck() {
    var stars = pendingStars;
    pendingStars = [];
    pruneStars();
    if (!stars.length) return;
    var keys = [];
    var seen = Object.create(null);
    stars.forEach(function (star) {
      var mapKey = savedMapKey(star.hhSaveKind, star.hhSaveKey);
      if (seen[mapKey]) return;
      seen[mapKey] = true;
      keys.push({ kind: star.hhSaveKind, key: star.hhSaveKey });
    });
    sendToWorker({ type: "savedCheck", keys: keys }).then(function (response) {
      // No answer, or {ok:false}: every star of this pass stays hidden.
      if (!response || response.ok !== true || !response.saved) return;
      stars.forEach(function (star) {
        if (star.isConnected === false) return;  // its view was replaced
        var saved =
          response.saved[savedMapKey(star.hhSaveKind, star.hhSaveKey)] === true;
        // An answer that DISAGREES with the star a bubble is hanging off means
        // the item changed under it — the bubble is describing something that
        // no longer exists, so it goes. An answer that agrees changes nothing,
        // which is the ordinary case: our own save is what fired the sync.
        if (saveBubble && saveBubble.star === star &&
            star.classList.contains("save--on") !== saved) {
          closeSaveBubble();
        }
        applySavedState(star, saved);
      });
    });
  }

  /* ---- Cross-surface sync ---------------------------------------------- *
   * A save made anywhere else — the sidebar's saved view, the popup on
   * another tab — reaches this one as a storage change. A stale star is not
   * merely wrong-looking: it INVERTS the next click, so a hollow star on an
   * already-saved word unsaves it, and re-saving drops it back in the default
   * folder, losing wherever the reader had filed it.
   *
   * The fix re-asks about exactly the stars on screen, through the same
   * batched savedCheck a render pass uses. Debounced, because one user action
   * elsewhere can write more than once.
   * -------------------------------------------------------------------- */

  var SAVED_SYNC_DEBOUNCE = 100;
  var savedSyncTimer = null;

  function resyncStars() {
    if (!pruneStars().length) return;
    liveStars.forEach(function (star) {
      if (pendingStars.indexOf(star) < 0) pendingStars.push(star);
    });
    scheduleSavedCheck();
  }

  // The storage-change handler itself. Exposed on the test hooks because a
  // bare harness page has no chrome.storage to fire it.
  function applySavedChange() {
    if (savedSyncTimer) clearTimeout(savedSyncTimer);
    savedSyncTimer = setTimeout(function () {
      savedSyncTimer = null;
      resyncStars();
    }, SAVED_SYNC_DEBOUNCE);
  }

  function buildSaveStar(m) {
    var identity = savedIdentity(m);
    if (!identity) return null;
    // Native <button>, so Enter and Space activate it for free — the same
    // idiom makeMoreButton uses. The listeners below are its own, and both
    // stop propagation so a star inside a clickable row never navigates.
    var star = el("button", "save save--unknown");
    star.type = "button";
    star.appendChild(svgIcon(24, 24, [["path", {
      d: "M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5-5.9-3.2-5.9 3.2 1.2-6.5L2.5 9.4l6.6-.9z"
    }]]));
    star.hhSaveKind = identity.kind;
    star.hhSaveKey = identity.key;
    // The name says what the button is for, and aria-pressed whether it is on.
    star.setAttribute("aria-pressed", "false");
    star.setAttribute("aria-label", t("star.save", { WORD: identity.key }));
    star.title = t("star.title.save");
    star.addEventListener("mousedown", function (ev) { ev.stopPropagation(); });
    star.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      toggleSave(star);
    });
    pendingStars.push(star);
    liveStars.push(star);
    scheduleSavedCheck();
    return star;
  }

  // Optimistic: the star flips now and the worker confirms. A refusal (or no
  // answer at all) puts it back, so the star never claims a save that failed.
  function toggleSave(star) {
    // Any fresh card interaction dismisses an open bubble, this one included.
    closeSaveBubble();
    if (star.hhSaveBusy) return;
    // Unknown state: nothing to toggle. Only reachable programmatically — an
    // unrevealed star is `visibility: hidden`, so it takes neither clicks nor
    // focus.
    if (star.classList.contains("save--unknown")) return;
    var was = star.classList.contains("save--on");
    star.hhSaveBusy = true;
    applySavedState(star, !was);
    sendToWorker({
      type: "savedToggle", kind: star.hhSaveKind, key: star.hhSaveKey
    }).then(function (response) {
      star.hhSaveBusy = false;
      if (!response || response.ok !== true) {
        applySavedState(star, was);
        return;
      }
      applySavedState(star, response.saved === true);
      // Only a SAVE bubbles. Unsaving is silent by design: the reader just
      // undid something, and a panel offering to undo it again is noise.
      if (response.saved === true) openSaveBubble(star, response);
    });
  }

  /* ---- The save bubble ------------------------------------------------- *
   * Chrome's bookmark star, transposed: the save already happened, so the
   * bubble is a confirmation carrying the only two follow-ups worth offering —
   * move it to another folder, or undo it. One at a time, by construction.
   * -------------------------------------------------------------------- */

  // One at a time: the save bubble, or the popup's menu (whose `star` is its
  // button). Everything that closes or guards the bubble covers both.
  var saveBubble = null;   // { node, star, stop: its window listeners }

  // Sentinel value of the select's trailing option. Real folder ids are
  // "f<n>", so this can never collide with one.
  var NEW_FOLDER_OPTION = "okp:new-folder";

  function saveBubbleIsOpen() { return saveBubble !== null; }

  function closeSaveBubble() {
    if (!saveBubble) return;
    var node = saveBubble.node;
    var stop = saveBubble.stop;
    if (saveBubble.star.classList.contains("menu-button")) {
      saveBubble.star.setAttribute("aria-expanded", "false");
    }
    saveBubble = null;
    panel.classList.remove("spill");
    stop.forEach(function (off) { off(); });
    if (node && node.parentNode) node.parentNode.removeChild(node);
  }

  // The bubble stops its own mousedowns, so anything that reaches window is
  // outside it — another card, the page, the popup's own chrome.
  function onBubbleOutsideMouseDown() {
    closeSaveBubble();
  }

  // Escape belongs to the bubble while one is open. In normal mode the
  // popup-hide handler checks saveBubbleIsOpen() FIRST and consumes the key,
  // so the popup behind the bubble survives; this listener is what covers
  // embed mode, where that handler is never installed.
  function onBubbleKeyDown(ev) {
    if (ev.key !== "Escape" && ev.key !== "Esc") return;
    if (!saveBubble) return;
    ev.preventDefault();
    ev.stopPropagation();
    closeSaveBubble();
  }

  function openSaveBubble(star, response) {
    closeSaveBubble();
    var acts = star.parentNode;
    if (!acts) return;
    var item = response.item && typeof response.item === "object" ? response.item : null;
    var folders = asArray(response.folders).filter(function (folder) {
      return folder && typeof folder === "object" && nonEmptyString(folder.id);
    });
    var currentId = nonEmptyString(response.folderId) ||
      (item ? nonEmptyString(item.folderId) : "");

    var node = el("div", "savebubble");
    node.setAttribute("role", "dialog");
    node.setAttribute("aria-label", t("bubble.saved"));
    node.appendChild(el("span", "savebubble-title", t("bubble.savedTo")));

    // The folder row swaps between two states in place: the select, and the
    // name input that creates a folder the reader does not have yet. Both are
    // rebuilt from `folders` and `currentId`, so the two renderers below stay
    // the only description of either state.
    var folderRow = el("div", "savebubble-row");
    node.appendChild(folderRow);

    function moveToCurrent() {
      if (!item) return;
      sendToWorker({ type: "savedMove", ids: [item.id], folderId: currentId });
    }

    function renderFolderSelect() {
      clearNode(folderRow);
      var select = el("select", "savebubble-folder");
      select.setAttribute("aria-label", t("bubble.folder"));
      folders.forEach(function (folder) {
        var option = el("option", "", nonEmptyString(folder.name) || folder.id);
        option.value = folder.id;
        if (folder.id === currentId) option.selected = true;
        select.appendChild(option);
      });
      // Always last: the folder that does not exist yet.
      var creator = el("option", "", t("bubble.newFolder"));
      creator.value = NEW_FOLDER_OPTION;
      select.appendChild(creator);
      if (!item) select.disabled = true;
      // Chrome-bookmarks behaviour: the move happens on the change itself,
      // with no confirm step — the bubble is already the confirmation.
      select.addEventListener("change", function () {
        if (select.value === NEW_FOLDER_OPTION) {
          renderNewFolder();
          return;
        }
        currentId = select.value;
        moveToCurrent();
      });
      folderRow.appendChild(select);
    }

    function renderNewFolder() {
      clearNode(folderRow);
      var input = el("input", "savebubble-name");
      input.type = "text";
      input.placeholder = t("saved.folderName");
      input.setAttribute("aria-label", t("saved.newFolderName"));
      var error = el("div", "savebubble-error");
      var busy = false;

      function create() {
        if (busy) return;
        if (!input.value.trim()) {
          error.textContent = t("saved.nameNeeded");
          input.focus({ preventScroll: true });
          return;
        }
        busy = true;
        error.textContent = "";
        sendToWorker({ type: "folderCreate", name: input.value }).then(function (result) {
          busy = false;
          if (!result || result.ok !== true || !result.folder) {
            // The worker's own complaint is English for the console.
            error.textContent = t("bubble.createFailed");
            input.focus({ preventScroll: true });
            return;
          }
          folders.push({
            id: result.folder.id,
            name: nonEmptyString(result.folder.name) || result.folder.id
          });
          currentId = result.folder.id;
          moveToCurrent();
          renderFolderSelect();
        });
      }

      var confirm = el("button", "savebubble-create", t("bubble.create"));
      confirm.type = "button";
      confirm.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        create();
      });
      var cancel = el("button", "savebubble-cancel", t("bubble.cancel"));
      cancel.type = "button";
      cancel.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        renderFolderSelect();   // currentId never moved, so this restores it
      });
      // Typing here must not set off the page's single-letter shortcuts, which
      // listen on the way up, to any of the three key events. This does not
      // hide the keys from the page: a listener on the way down (capture) sees
      // each of them before it gets here, and no script added after the page's
      // own can prevent that. Escape is unaffected: the window listener that
      // closes the bubble runs in the CAPTURE phase, so it has already fired
      // by the time this one is reached. An Enter that ends a Korean
      // composition commits the syllable and is not the reader's Enter.
      input.addEventListener("keydown", function (ev) {
        ev.stopPropagation();
        if (ev.key !== "Enter" || ev.isComposing) return;
        ev.preventDefault();
        create();
      });
      ["keypress", "keyup"].forEach(function (type) {
        input.addEventListener(type, function (ev) { ev.stopPropagation(); });
      });

      var controls = el("div", "savebubble-controls");
      controls.appendChild(confirm);
      controls.appendChild(cancel);
      folderRow.appendChild(input);
      folderRow.appendChild(controls);
      folderRow.appendChild(error);
      input.focus({ preventScroll: true });
    }

    renderFolderSelect();

    var remove = el("button", "savebubble-remove", t("bubble.remove"));
    remove.type = "button";
    remove.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      applySavedState(star, false);
      closeSaveBubble();
      sendToWorker({
        type: "savedToggle", kind: star.hhSaveKind, key: star.hhSaveKey
      }).then(function (result) {
        if (!result || result.ok !== true) {
          applySavedState(star, true);   // the removal did not happen
          return;
        }
        applySavedState(star, result.saved === true);
      });
    });
    node.appendChild(remove);

    openFloat(node, acts, star);
  }

  // Puts a bubble or menu under its control. On a popup short enough not to
  // scroll it may hang out over the page; near the window's bottom edge it
  // moves up to stay in sight.
  function openFloat(node, parent, control) {
    // Everything inside the bubble is its own business; every other mousedown
    // in the document dismisses it.
    node.addEventListener("mousedown", function (ev) { ev.stopPropagation(); });
    node.addEventListener("click", function (ev) { ev.stopPropagation(); });

    var short = !IS_EMBED && panel.scrollHeight <= panel.clientHeight + 1;
    parent.appendChild(node);
    if (short) panel.classList.add("spill");
    if (!IS_EMBED) {
      var bottom = (inView ? inView.bottom : viewportSize().h) - 4;
      var over = node.getBoundingClientRect().bottom - bottom;
      if (short && over > 0) node.style.transform = "translateY(" + -Math.ceil(over) + "px)";
    }
    saveBubble = {
      node: node, star: control,
      stop: [
        listen(window, "mousedown", onBubbleOutsideMouseDown),
        listen(window, "keydown", onBubbleKeyDown, true)
      ]
    };
  }

  // Wires a div as a keyboard-accessible navigation row. `target` is either the
  // text of a follow-up lookup or a function that performs the navigation
  // itself (the used-in disclosure needs its own request).
  function makeNavRow(row, target) {
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    function activate(ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (hasShadowSelection()) return;
      if (typeof target === "function") target();
      else navigateTo(target);
    }
    row.addEventListener("click", function (ev) {
      // The "more" expander stops propagation itself; this is belt and braces.
      if (ev.target && ev.target.closest && ev.target.closest(".more")) return;
      activate(ev);
    });
    row.addEventListener("keydown", function (ev) {
      // Enter/Space on the nested "more" button must toggle, not navigate.
      if (ev.target !== row) return;
      if (ev.key === "Enter" || ev.key === " " || ev.key === "Spacebar") activate(ev);
    });
  }

  /* ---- Navigating readings --------------------------------------------- *
   * The accent-coloured text on a card head names another view: an eum
   * syllable names its homophone list, a word's hangul names its own lookup.
   * Both are ordinary drill-downs — the cache, the breadcrumb, the cycle
   * handling and the scroll restore all come along unchanged, and no new
   * worker traffic exists.
   *
   * makeNavRow already IS the "this element navigates" primitive (role,
   * tabindex, the text-selection guard, Enter/Space); an inline chip is the
   * same wiring on a <span>.
   * -------------------------------------------------------------------- */

  function navChip(text, hint, target) {
    // The hint is in the interface's language, the text on the chip in its own.
    var chip = el("span", "rnav");
    chip.appendChild(el("span", null, text));
    if (hint) {
      chip.title = hint;
      chip.setAttribute("aria-label", hint);
    }
    makeNavRow(chip, target === undefined ? text : target);
    return chip;
  }

  function syllableChip(syllable) {
    return navChip(syllable, t("tooltip.reading", { SYLLABLE: syllable }));
  }

  // The eumhun line as ELEMENTS instead of one string: the eum of each entry
  // navigates and the hun does not, and each half is named so the one colour
  // rule on a head ("clickable carries the link colour") can reach it. The
  // visible text is character-for-character what formatEumhun produces for the
  // same data — that function still serves every other site, and is the
  // emptiness test here.
  function appendEumhunLine(line, eumhun) {
    var list = asArray(eumhun);
    var written = 0;
    for (var i = 0; i < list.length; i++) {
      var entry = list[i];
      if (!entry || typeof entry !== "object") continue;
      var hun = nonEmptyString(entry.hun);
      var eum = nonEmptyString(entry.eum);
      if (!hun && !eum) continue;
      if (written) line.appendChild(document.createTextNode(" · "));
      if (hun && eum) {
        line.appendChild(el("span", "hun", hun + " "));
        line.appendChild(syllableChip(eum));
      } else if (eum) {
        line.appendChild(syllableChip(eum));
      } else {
        line.appendChild(el("span", "hun", hun));
      }
      written++;
    }
    return written;
  }

  // The fallback line for a char with no eumhun: every syllable navigates,
  // since there is no hun to separate them from.
  function appendReadingsLine(line, readings) {
    readings.forEach(function (reading, i) {
      if (i) line.appendChild(document.createTextNode(", "));
      line.appendChild(syllableChip(reading));
    });
    return readings.length;
  }

  /* ------------------------------------------------------------------ *
   * Card builders
   * ------------------------------------------------------------------ */

  // An empty card head and its two parts: `word` takes the big spelling and
  // what stands beside it, `acts` the star and the link.
  function newHead(big) {
    var head = el("div", "head");
    var word = el("div", "headword");
    var acts = el("div", "headacts");
    word.appendChild(el("div", "surface", big));
    head.appendChild(word);
    head.appendChild(acts);
    return { node: head, word: word, acts: acts };
  }

  function wordHeadEnabled(settings) {
    return true;
  }

  // The head of a word card: big spelling, hangul chip, variant note, actions,
  // link. Rebuilt with the body, so a spelling swap re-points all of it.
  function appendWordHead(body, m) {
    if (!wordHeadEnabled(sectionSettings())) return;
    // The hanja spelling is always the big text; `surface` may be either script
    // depending on what the user highlighted.
    var surface = nonEmptyString(m.surface);
    var canonical = nonEmptyString(m.canonical);
    var hangul = nonEmptyString(m.hangul);
    var big = canonical || surface;
    var head = newHead(big);

    var meta = el("div", "headmeta");
    // The hangul names this word's own lookup — the spelling selector when
    // homographs exist. Rebuilt with the rest of the body, so a spelling swap
    // re-points the chip at the swapped-in spelling's hangul.
    if (hangul) {
      var hangulLine = el("div", "hangul");
      hangulLine.appendChild(navChip(hangul, t("tooltip.lookup", { WORD: hangul }), function () {
        navigateToHangul(hangul);
      }));
      if (m.name === true) hangulLine.appendChild(el("span", "pos-chip", posLabel("proper")));
      meta.appendChild(hangulLine);
    }
    // Note the highlighted form only when it is neither the big text nor the
    // hangul already shown (e.g. a simplified/variant spelling was selected),
    // and only in a view whose own source text actually contains it.
    if (surface && surface !== big && surface !== hangul && noteApplies(surface)) {
      meta.appendChild(el("div", "canonical", surface + " → " + big));
    }
    if (meta.firstChild) head.word.appendChild(meta);
    // Card actions come first so the star lands beside the link rather than
    // after it. The identity saved is the ACTIVE spelling's, which is exactly
    // the `m` this body was filled from.
    appendCardActions(head.acts, m);
    // Korean word entries usually live at the hangul title; hp-flagged
    // matches were harvested from the hanja-spelling page (大韓民國), which
    // also hosts the Chinese/Japanese entries, so link there instead.
    // Rebuilt with the rest of the body, so a chip swap re-points it too.
    appendSourceLinkFor(head.acts, m, m.hp === true ? (big || hangul) : (hangul || big), hangul || big);
    body.appendChild(head.node);
  }

  function charChipsEnabled(settings) {
    return true;
  }

  // Shorter word card ADDENDUM: in the page popup a word lists its characters
  // one row each, and a row opens the character's card. The sidebar has the
  // room for chips and whole nested cards, and keeps them.
  var wordLayout = "";   // test only: "full" or "rows" on either surface
  function charsAsRows() {
    return wordLayout ? wordLayout === "rows" : !IS_EMBED;
  }

  function appendCharRows(body, m) {
    var rows = el("div", "char-rows");
    uniqStrings(asArray(m.chars)).forEach(function (ch) {
      if (!charDataIndex[ch]) return;
      var info = charInWord(charDataIndex[ch], ch, m);
      var row = el("div", "reading-row");
      row.appendChild(el("span", "r-glyph", ch));
      var text = el("span", "r-text");
      var label = formatEumhun(info.eumhun) ||
        asArray(info.readings).map(nonEmptyString).filter(Boolean).join(", ");
      if (label) text.appendChild(el("span", "r-eumhun", label));
      appendBadges(text, info);
      var gloss = charRowGloss(info, hasHun(info),
        asArray(info.glosses).map(nonEmptyString).filter(Boolean)[0] || "");
      if (gloss) text.appendChild(el("span", "r-gloss", (label ? "  " : "") + gloss));
      row.appendChild(text);
      makeNavRow(row, ch);
      rows.appendChild(row);
    });
    if (rows.firstChild) body.appendChild(rows);
  }

  // Per-character eumhun chips — only for chars whose data we actually have.
  function appendCharChips(body, m) {
    if (!charChipsEnabled(sectionSettings())) return;
    var chars = uniqStrings(asArray(m.chars));
    var chips = el("div", "chips");
    var chipCount = 0;
    for (var i = 0; i < chars.length; i++) {
      if (!charDataIndex[chars[i]]) continue;
      var info = charInWord(charDataIndex[chars[i]], chars[i], m);
      var line = formatEumhun(info.eumhun) ||
        asArray(info.readings).map(nonEmptyString).filter(Boolean).join(", ");
      if (!line) continue;
      var chip = el("span", "chip nav");
      chip.appendChild(el("span", "chip-glyph", chars[i]));
      chip.appendChild(el("span", "chip-text", line));
      chip.setAttribute("aria-label", chars[i] + " " + line);
      makeNavRow(chip, (function (ch) {
        return function () { revealCharCard(ch); };
      })(chars[i]));
      chips.appendChild(chip);
      chipCount++;
    }
    if (chipCount) body.appendChild(chips);
  }

  // Fills (or refills) the swappable body of a word card for one spelling.
  // `natives` is the native group this word's hangul claimed, if any; the
  // group is per-hangul, so a spelling swap re-renders the same rows.
  function fillWordBody(body, m, natives) {
    clearNode(body);

    appendWordHead(body, m);

    appendWordSinoLine(body, m);

    appendDefinitions(body, m, m.glosses);

    if (charsAsRows()) appendCharRows(body, m);
    else appendCharChips(body, m);

    appendUsedInRow(body, m);

    appendSameSoundNatives(body, natives);
  }

  /* ---- Same sound: native rows on a hanja-led card ----------------------- *
   * One collapsed nav row per native entry, at the end of the word body
   * right after the used-in row. Self-contained per the section convention:
   * this predicate check, this function, and the single call above.
   * -------------------------------------------------------------------- */

  function appendSameSoundNatives(body, natives) {
    if (!nativeRenderOn()) return;
    var list = asArray(natives);
    if (!list.length) return;

    var box = el("div", "samesound");
    list.forEach(function (entry) {
      var word = nonEmptyString(entry && entry.word);
      if (!word) return;
      var row = el("div", "entry-row samesound-row nav");
      var text = el("span", "compound");
      text.appendChild(el("span", "cpd-hangul", word));
      appendOriginTag(text, entry);
      var gloss = rowGloss(entry, asArray(entry.glosses).map(nonEmptyString).filter(Boolean)[0] || "");
      if (gloss) text.appendChild(el("span", "cpd-gloss", ": " + gloss));
      row.appendChild(clampWrap(text, 1));
      // The origin the entry has: 간장 is a hybrid, 버스 a loanword.
      var origin = nativeOriginOf(entry);
      row.setAttribute("aria-label", word +
        (origin ? ", " + t(ORIGIN_MARKER_KEYS[origin]) : "") + (gloss ? ": " + gloss : ""));
      // A push, never an in-place swap: the native card is its own view.
      makeNavRow(row, function () { pushNativeView(word); });
      box.appendChild(row);
    });
    if (!box.firstChild) return;
    body.appendChild(el("div", "label", t("section.sameSound")));
    body.appendChild(box);
  }

  function prefersReducedMotion() {
    try {
      return !!(window.matchMedia &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches);
    } catch (e) {
      return false;
    }
  }

  // Re-triggerable tint fade, so clicking the same chip twice flashes twice.
  function flashCard(card) {
    card.classList.remove("flash");
    void card.offsetWidth;              // force a reflow to restart the animation
    card.classList.add("flash");
    if (card.hhFlashTimer) clearTimeout(card.hhFlashTimer);
    card.hhFlashTimer = setTimeout(function () {
      card.classList.remove("flash");
      card.hhFlashTimer = null;
    }, FLASH_MS);
  }

  // Clicking an eumhun chip. The character's full card is already on screen in
  // COMPONENT HANJA, so pushing a view would just duplicate it: scroll to the
  // card and flash it instead. Only when that card is genuinely absent do we
  // fall back to an ordinary drill-down lookup. A card nested under a hybrid's
  // COMPONENT WORDS (加 under 加工 under 가공되다) is found the same way.
  function revealCharCard(ch) {
    var card = charCardIndex && charCardIndex[ch];
    if (!card || !card.isConnected) card = hybridCharCards && hybridCharCards[ch];
    if (!card || !card.isConnected) {
      navigateTo(ch);
      return false;
    }
    var box = scroller();
    scrollPanelTo(box.scrollTop + (card.getBoundingClientRect().top -
      box.getBoundingClientRect().top) - 8);
    if (!prefersReducedMotion()) flashCard(card);
    return true;
  }

  // Smooth where it is wanted, instant under reduced motion.
  function scrollPanelTo(top) {
    var box = scroller();
    var limit = Math.max(0, box.scrollHeight - box.clientHeight);
    var target = Math.max(0, Math.min(limit, top));
    if (prefersReducedMotion() || typeof box.scrollTo !== "function") {
      box.scrollTop = target;
      return;
    }
    var startTop = box.scrollTop;
    box.scrollTo({ top: target, behavior: "smooth" });
    // Smooth scrolling is driven by animation frames. A host that is not
    // compositing (background tab, hidden pane) never ticks them and the
    // request silently does nothing, which would strand the user. If the
    // offset has not budged at all by the time a normal animation would have
    // finished, land on the target outright. Any movement means the animation
    // ran — or the user took over — so leave it alone.
    if (scrollSettleTimer) clearTimeout(scrollSettleTimer);
    scrollSettleTimer = setTimeout(function () {
      scrollSettleTimer = null;
      if (box.scrollTop === startTop && startTop !== target) {
        box.scrollTop = target;
      }
    }, SCROLL_SETTLE_MS);
  }

  function usedInEnabled(settings) {
    return true;
  }

  // Used-in disclosure (design option C): ONE collapsed line at the end of the
  // word body, never an inline list — the card stays about this word and its
  // components. Rebuilt with the body, so a homograph chip swap re-points it at
  // the newly selected spelling (and drops it when that spelling has no count).
  function appendUsedInRow(body, m) {
    if (!usedInEnabled(sectionSettings())) return;
    var count = (typeof m.usedInCount === "number" && isFinite(m.usedInCount) &&
      m.usedInCount > 0) ? Math.floor(m.usedInCount) : 0;
    var word = nonEmptyString(m.canonical) || nonEmptyString(m.surface);
    if (!count || !word) return;

    var row = el("div", "entry-row usedin-row nav");
    var text = el("span", "usedin-text");
    tRender(text, "row.usedIn", { COUNT: count }, { COUNT: bold });
    row.appendChild(text);

    var busy = false;
    makeNavRow(row, function () {
      if (busy) return;
      busy = true;
      row.setAttribute("aria-busy", "true");
      var current = navTicket();
      fetchUsedIn(word).then(function (words) {
        busy = false;
        row.removeAttribute("aria-busy");
        if (!current()) return;
        // Failure (or an empty list): stay on the card, keep the row pressable.
        if (!words || !words.length) return;
        pushView({
          key: "usedin:" + word,
          label: t("crumb.usedIn"),
          matches: [{ kind: "usedin", word: word, rows: words }]
        });
      });
    });
    body.appendChild(row);
  }

  // The used-in list: same shape as the homophone browser, one nav row per
  // larger word.
  function buildUsedInCard(m) {
    var rows = asArray(m.rows).filter(function (w) {
      return w && typeof w === "object" && (nonEmptyString(w.hanja) || nonEmptyString(w.hangul));
    });
    if (!rows.length) return null;

    var card = el("div", "card usedin");
    var title = el("div", "reading-title");
    tRender(title, "title.usedIn", { COUNT: rows.length, WORD: nonEmptyString(m.word) },
      { WORD: bold });
    card.appendChild(title);

    var list = el("div", "usedin-list");
    rows.forEach(function (w) {
      var row = buildEntryRow(w, "usedin-item");
      if (row) list.appendChild(row);
    });
    card.appendChild(list);
    return card;
  }

  // COMPONENT WORDS: the word's interior re-segmented into sub-words. Each row
  // navigates into that sub-word's own card (which may itself have parts).
  // The section is built only when it has rows, so an inapplicable card
  // carries no phantom label text.
  function renderParts(state) {
    clearNode(state.partsBox);
    state.partsList = el("div", "part-list");
    asArray(state.items[state.index].parts).forEach(function (p) {
      if (!p || typeof p !== "object") return;
      if (p.type !== "word") return;         // char parts live in COMPONENT HANJA
      var hanja = nonEmptyString(p.hanja);
      if (!hanja) return;
      var row = el("div", "part-row");
      row.appendChild(el("span", "p-hanja", hanja));
      var text = el("span", "p-text");
      var hangul = nonEmptyString(p.hangul);
      if (hangul) text.appendChild(el("span", "p-hangul", hangul));
      var gloss = rowGloss(p, asArray(p.glosses).map(nonEmptyString).filter(Boolean)[0] || "");
      if (gloss) text.appendChild(el("span", "p-gloss", (hangul ? "  " : "") + gloss));
      row.appendChild(clampWrap(text, 1));
      makeNavRow(row, hanja);
      state.partsList.appendChild(row);
    });
    if (state.partsList.firstChild) {
      state.partsBox.appendChild(el("div", "label", t("section.componentWords")));
      state.partsBox.appendChild(state.partsList);
    }
  }

  // The words inside a long word explain it better than its characters do, so
  // in the popup they come first (고속도로: 高速 + 道路).
  var LONG_WORD = 4;
  function placeParts(state, m) {
    var rows = state.body.querySelector(".char-rows");
    if (rows && state.partsBox.firstChild && Array.from(spellingKey(m)).length >= LONG_WORD) {
      state.body.insertBefore(state.partsBox, rows);
      state.body.insertBefore(el("div", "label rows-label", t("section.componentHanja")), rows);
    } else {
      state.card.insertBefore(state.partsBox, state.body.nextSibling);
    }
  }

  function syncChips(state) {
    state.chips.forEach(function (chip, i) {
      var on = i === state.index;
      chip.classList.toggle("sel", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  // Hedging is a GROUP verdict, not a spelling verdict: the banner claims the
  // word is usually native Korean, which is only defensible when EVERY hanja
  // spelling of the group is flagged (rare or lessCommon). In a mixed group
  // (가장: 家長 + 假裝) the word is demonstrably Sino-Korean, so selecting a
  // flagged chip must not hedge; a rare chip's own RARE marker carries the
  // rarity. And only when the user highlighted HANGUL: if they highlighted
  // the hanja itself, the flags are ignored.
  function isFlagged(m) {
    return !!m && (m.rare === true || m.lessCommon === true);
  }

  function isHedged(items) {
    if (!items || !items.length) return false;
    for (var i = 0; i < items.length; i++) {
      if (!isFlagged(items[i])) return false;
    }
    var surface = nonEmptyString(items[0].surface);
    return !!surface && !HAN_RE.test(surface);
  }

  // Which copy a hedged group gets: "rare" when every spelling is rare,
  // "lessCommon" when any spelling is lessCommon (the milder claim is the
  // true one for a group that mixes the two).
  function hedgeKind(items) {
    for (var i = 0; i < items.length; i++) {
      if (items[i] && items[i].lessCommon === true) return "lessCommon";
    }
    return "rare";
  }

  // Everything on a word card that depends on the selected spelling.
  function syncWordCard(state) {
    closeSaveBubble();   // the body carrying it is about to be refilled
    syncChips(state);
    var m = state.items[state.index];
    var hedged = isHedged(state.items);
    state.card.classList.toggle("hedged", hedged);
    clearNode(state.hedgeBox);
    if (hedged) {
      var prefix = hedgeKind(state.items) === "lessCommon" ? "hedge.lessCommon." : "hedge.";
      state.hedgeBox.appendChild(el("div", "label", t(prefix + "label")));
      state.hedgeBox.appendChild(el("div", "hedge-note", t(prefix + "note")));
    }
    fillWordBody(state.body, m, state.natives);
    renderParts(state);
    placeParts(state, m);
  }

  function spellingsEnabled(settings) {
    return true;
  }

  // The homograph selector. Its slice of the match is the whole group, since
  // the row exists only to choose between them; the chips are handed to the
  // state so a swap can restyle them without rebuilding the card.
  function appendSpellings(card, state) {
    if (!spellingsEnabled(sectionSettings())) return;
    if (state.items.length < 2) return;
    var selector = el("div", "spellings");
    state.items.forEach(function (m, i) {
      var chip = el("button", "spell-chip", spellingKey(m));
      chip.type = "button";
      chip.setAttribute("aria-pressed", i === 0 ? "true" : "false");
      if (i === 0) chip.classList.add("sel");
      if (m.rare === true) {
        chip.classList.add("rare");
        chip.appendChild(el("sup", "chip-rare", t("marker.rare")));
      } else if (m.lessCommon === true) {
        // No marker and no grey: the tooltip is the only sign.
        chip.title = t("tooltip.lessCommon", { HANGUL: nonEmptyString(m.hangul) });
      }
      chip.addEventListener("click", function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        selectSpelling(state, i);
      });
      state.chips.push(chip);
      selector.appendChild(chip);
    });
    card.appendChild(selector);
  }

  // One card per word surface. Homographs (사기 → 詐欺 / 士氣 / 沙器) get a
  // spelling selector; every word card gets nested regions for its component
  // words and component hanja, so the hierarchy is legible at a glance.
  function buildWordGroupCard(state) {
    var card = el("div", "card");
    var body = el("div", "word-body");

    state.card = card;
    state.body = body;
    state.chips = [];

    // Hedge banner: filled only when every spelling is a flagged hangul match.
    var hedgeBox = el("div", "hedge");
    card.appendChild(hedgeBox);
    state.hedgeBox = hedgeBox;

    appendSpellings(card, state);

    card.appendChild(body);

    var partsBox = el("div", "parts");
    card.appendChild(partsBox);
    state.partsBox = partsBox;

    var componentsBox = el("div", "components");
    card.appendChild(componentsBox);
    state.componentsBox = componentsBox;
    state.componentList = el("div", "component-list");

    syncWordCard(state);
    return card;
  }

  /* ---- The native word card --------------------------------------------- *
   * Headword, POS chip, origin marker, glosses, Same sound, Wiktionary link.
   * NO save star in v1: saved words have no native key namespace yet, so
   * appendCardActions is simply not called and the action is absent rather
   * than disabled. Sections that would be empty do not render.
   * -------------------------------------------------------------------- */

  // A single POS rides in the head beside the origin marker. Several POS
  // entries for one headword render as one POS-chipped gloss block each, so
  // the noun senses and the verb senses never share a numbering.
  // native.json's POS codes render through the message table (the ko
  // sweep missed them: capitalized codes are not table values); an unknown
  // code falls back to the capitalized code, as before. "name" (place names
  // ADDENDUM) is a place: the chip reads Place / 지명. "proper" is any other
  // name (크리스마스, 하느님).
  var POS_CODES = ["noun", "verb", "adj", "adv", "intj", "pron", "num", "det", "name", "proper"];
  function posLabel(code) {
    return POS_CODES.indexOf(code) >= 0 ? t("pos." + code) : capitalizeSense(code);
  }

  // Origin markers ADDENDUM: the one marker a native entry carries, named by
  // its origin class from data (NATIVE / LOAN / HYBRID), in the jade pill
  // that used to say NATIVE for the whole lane. No origin, no element: a
  // marker is never guessed. Every native marker site goes through here.
  var ORIGIN_MARKER_KEYS = {
    native: "marker.native",
    loan: "marker.loan",
    hybrid: "marker.hybrid"
  };
  function appendOriginTag(parent, entry) {
    var origin = nativeOriginOf(entry);
    if (origin === null) return;
    parent.appendChild(el("span", "native-tag", t(ORIGIN_MARKER_KEYS[origin])));
  }

  // `nested` (Hybrid card depth ADDENDUM) marks the card as a hybrid's
  // COMPONENT WORDS entry (되다 under 가공되다): its head and definitions
  // render as when it leads, but it never nests parts of its own (the wire
  // omits them, so a nested hybrid draws no mixed spelling either). Hybrid,
  // then word, then character is the depth bound.
  function buildNativeCard(word, entries, spellings, nested) {
    var card = el("div", "card native");

    appendFormNote(card, word, entries);

    var head = newHead(word);
    var meta = el("div", "headmeta");
    // Hybrid parts ADDENDUM: the parts belong to the headword, so the first
    // entry carrying them names the card's mixed spelling and its chips.
    var partsEntry = entries.filter(hybridPartsOf)[0];
    // 고소하다 is a native word (tasty) and also 告訴하다 (to sue), and 지원하다
    // is 支援 (to support) and 志願 (to apply). Those are two words, so each
    // entry names its own spelling and origin, not the head. An entry without
    // hanja is a word of its own when it is native or borrowed, or when it has
    // the part of speech of the entry with hanja.
    var ownWords = !!partsEntry && entries.some(function (entry) {
      var origin = nativeOriginOf(entry);
      return hanjaOfParts(entry) ? hanjaOfParts(entry) !== hanjaOfParts(partsEntry)
        : origin === "native" || origin === "loan" || entry.pos === partsEntry.pos;
    });
    if (!ownWords) appendHybridSpelling(meta, partsEntry);
    var line = el("div", "native-meta");
    if (entries.length === 1 && entries[0].pos) {
      line.appendChild(el("span", "pos-chip", posLabel(entries[0].pos)));
    }
    // One marker per card: the first entry that declares an origin names it
    // (the class belongs to the headword, so the entries agree when set).
    if (!ownWords) appendOriginTag(line, entries.filter(nativeOriginOf)[0]);
    if (line.firstChild) meta.appendChild(line);
    if (meta.firstChild) head.word.appendChild(meta);
    // Korean native entries live at the hangul title, which is exactly what
    // appendWikiLink builds: /wiki/<hangul>#Korean. One link per card: with
    // several POS entries, the first one carrying a Korean entry names the
    // Urimalsaem sense.
    var linkEntry = entries.filter(koEntryOf)[0] || entries[0];
    appendCardActions(head.acts, { kind: "native", word: word });
    appendSourceLinkFor(head.acts, linkEntry, word, word);
    card.appendChild(head.node);
    appendFullWord(card, entries);

    if (entries.length === 1) {
      appendDefinitions(card, entries[0], entries[0].glosses);
    } else {
      entries.forEach(function (entry) {
        var block = el("div", "native-pos");
        var about = ownWords ? el("div", "native-meta") : block;
        if (entry.pos) about.appendChild(el("span", "pos-chip", posLabel(entry.pos)));
        if (ownWords) {
          appendHybridSpelling(about, entry);
          appendOriginTag(about, entry);
          block.appendChild(about);
        }
        appendDefinitions(block, entry, entry.glosses);
        if (block.firstChild) card.appendChild(block);
      });
    }

    if (nested !== true) appendHybridParts(card, entries);
    appendSameSoundSpellings(card, spellings);
    return card;
  }

  // Other spellings ADDENDUM: "Same as 가지다" under the head of 갖다. The
  // full word is a chip that opens its own card.
  function appendFullWord(card, entries) {
    var full = uniqStrings(entries.map(function (entry) { return entry.alt || ""; })
      .filter(Boolean));
    if (!full.length) return;
    var line = el("div", "fullword");
    tRender(line, "native.sameAs", { WORD: full.join(", ") }, {
      WORD: function () {
        var chips = el("span", null);
        full.forEach(function (word, i) {
          if (i) chips.appendChild(document.createTextNode(", "));
          chips.appendChild(navChip(word));
        });
        return chips;
      }
    });
    card.appendChild(line);
  }

  /* ---- Deconjugation: the form note (SPEC ADDENDUM 2026-09-05) ----------- *
   * A lemma card reached through a conjugated form (먹었어 is 먹 + 었 + 어,
   * and the card is 먹다's) gets one muted line before its head, where the
   * hedge box sits on a hedged word card: the form in bold, an arrow, then
   * "form of 먹다" (한국어: "먹다의 활용형"). No grammar labels. The card
   * itself is the lemma's ordinary card under the note: a hybrid keeps its
   * mixed spelling and chips, and a direct match (no `form`) renders no
   * element at all. Self-contained: this function, its one call site in
   * buildNativeCard, and the .formnote rules in the stylesheet.
   *
   * Helper verbs ADDENDUM (2026-11-03): a helper split (`helper` on the
   * entries) draws one note for the whole split, on the first card of the
   * form: "보여주고 → 보이다 + 주다". The cards after it, the helper's among
   * them, draw none.
   * -------------------------------------------------------------------- */

  function appendFormNote(card, word, entries) {
    var form = nativeFormOf(entries);
    if (form === null) return;
    var helper = nativeHelperOf(entries);
    if (helper !== null) {
      if (helperNotesDrawn[form]) return;
      helperNotesDrawn[form] = true;
    }
    var note = el("div", "formnote");
    note.appendChild(bold(form));
    note.appendChild(document.createTextNode(" "));
    note.appendChild(el("span", "formnote-arrow", "→"));
    note.appendChild(document.createTextNode(" "));
    // 안 and 못 stand in front of their verb: 안했어 → 안 + 하다.
    var negated = helper === "안" || helper === "못";
    var parts = helper === null ? t("form.note", { LEMMA: word })
      : t("form.helper", negated ? { LEMMA: helper, HELPER: word } : { LEMMA: word, HELPER: helper });
    note.appendChild(document.createTextNode(parts));
    card.appendChild(note);
    card.setAttribute("aria-label", helper === null
      ? t("aria.formOf", { FORM: form, LEMMA: word })
      : negated ? form + ", " + parts
        : t("aria.helperOf", { FORM: form, LEMMA: word, HELPER: helper }));
  }

  /* ---- Hybrid parts: the mixed spelling and COMPONENT WORDS -------------- *
   * A hybrid entry (가공되다) may carry its segments from data: a hanja part
   * ({hanja: 加工, hangul: 가공, glosses, lookup}) and hangul parts ({hangul:
   * 되다, glosses, pos, lookup}). The head shows the 한자 병기 spelling built
   * from them (加工되다): the hanja part is a nav chip that opens the hanja
   * word's card with the tooltip the head hangul uses, the hangul part is
   * muted and inert.
   *
   * Hybrid card depth ADDENDUM: after the gloss block, a COMPONENT WORDS
   * section on the nested rail, one nested card per part in the parts'
   * order, exactly as a word card nests its characters:
   * - a hanja part whose `lookup.matches` holds the word (加工): that word's
   *   full card by the builder a lead word card uses (head with the hangul
   *   chip, star and source link; gloss; character chips; Used-in row; its
   *   COMPONENT HANJA cards with full bodies). One spelling, so no selector
   *   and no hedge box;
   * - a hanja part whose `lookup.matches` holds only characters (工夫 where
   *   words.json lacks the word): those character cards on the rail;
   * - a hanja part without `lookup`: the bare row (hanja, hangul, gloss),
   *   navigating as a component-word row does;
   * - a hangul part whose `lookup.nativeMatches` holds its entries (되다):
   *   its native card, marked nested so it never nests parts of its own
   *   (no star: natives have no save namespace);
   * - a hangul part without `lookup`: the bare inert row.
   * No parts, no element of either. Self-contained per the section
   * convention: the two predicates here, these functions, one call site
   * each in buildNativeCard.
   * -------------------------------------------------------------------- */

  function appendHybridSpelling(meta, entry) {
    var parts = entry ? hybridPartsOf(entry) : null;
    if (!parts) return;
    var spelling = el("div", "hybrid-spelling");
    parts.forEach(function (p) {
      if (p.hanja) {
        var chip = navChip(p.hanja, t("tooltip.lookup", { WORD: p.hanja }), p.hanja);
        chip.classList.add("hybrid-hanja");
        spelling.appendChild(chip);
      } else {
        spelling.appendChild(el("span", "hybrid-hangul", p.hangul));
      }
    });
    meta.appendChild(spelling);
  }

  // The parts of every word on the card, each once, with the endings last:
  // 支援 and 志願 of 지원하다, then the 하다 they share.
  function appendHybridParts(card, entries) {
    var parts = [];
    var endings = [];
    entries.forEach(function (entry) {
      asArray(hybridPartsOf(entry)).forEach(function (p, i, all) {
        (i === all.length - 1 && !p.hanja ? endings : parts).push(p);
      });
    });
    var texts = [];
    parts = parts.concat(endings).filter(function (p) {
      var text = p.hanja || p.hangul;
      return texts.indexOf(text) < 0 && texts.push(text);
    });
    var box = el("div", "parts hybrid-parts");
    var list = el("div", "part-list");
    parts.forEach(function (p) {
      var nodes = p.hanja ? buildHybridHanjaPart(p) : buildHybridNativePart(p);
      nodes.forEach(function (node) { list.appendChild(node); });
    });
    if (!list.firstChild) return;
    box.appendChild(el("div", "label", t("section.componentWords")));
    box.appendChild(list);
    card.appendChild(box);
  }

  // A hanja part (加工 of 가공되다): the nested word card when the
  // sub-lookup found the word, else its character cards, else the bare row.
  // Returns the nodes for the rail, in order.
  function buildHybridHanjaPart(p) {
    var sub = p.lookup ? usableMatches(p.lookup.matches) : [];
    var word = null;
    var chars = [];
    sub.forEach(function (m) {
      if (m.kind === "word") {
        if (!word || (spellingKey(word) !== p.hanja && spellingKey(m) === p.hanja)) word = m;
      } else if (m.kind === "char" && spellingKey(m)) {
        chars.push(m);
      }
    });
    // The sub-lookup's characters feed the chips and the nested cards the
    // way a lead response's do: through the session's char index.
    adoptCharData(chars);
    if (word) return [buildNestedWordCard(word)];
    if (chars.length) {
      return uniqStrings(chars.map(spellingKey)).map(function (ch) {
        return buildNestedCharCard(charDataIndex[ch] || chars.filter(function (m) {
          return spellingKey(m) === ch;
        })[0]);
      });
    }
    return [buildHybridPartRow(p)];
  }

  // A hangul part (되다 of 가공되다): its native card when the sub-lookup
  // carries the entries, else the bare row (navigating when the worker
  // resolved the headword, inert otherwise).
  function buildHybridNativePart(p) {
    var entries = p.lookup
      ? normalizeNativeMatches(p.lookup.nativeMatches).filter(function (entry) {
          return entry.word === p.hangul;
        })
      : [];
    if (!entries.length) return [buildHybridPartRow(p)];
    var cardEl = buildNativeCard(p.hangul, entries, [], true);
    cardEl.classList.add("component");
    return [cardEl];
  }

  // The hanja word's full card, built by the lead word card's builder over a
  // state of its own (one item, so no spelling selector; nothing for the
  // view's word states to claim). Its COMPONENT HANJA are the characters the
  // sub-lookup returned, nested with their full bodies, as renderCharRegions
  // nests a lead word's.
  function buildNestedWordCard(m) {
    var state = {
      items: [m], index: 0, card: null, body: null, chips: [],
      natives: [],
      partsBox: null, partsList: null,
      componentsBox: null, componentList: null
    };
    var cardEl = buildWordGroupCard(state);
    cardEl.classList.add("component", "hybrid-word");
    if (charsAsRows()) return cardEl;
    uniqStrings(asArray(m.chars)).forEach(function (ch) {
      var info = charDataIndex[ch];
      if (!info) return;
      state.componentList.appendChild(buildNestedCharCard(info));
    });
    if (state.componentList.firstChild) {
      state.componentsBox.appendChild(el("div", "label", t("section.componentHanja")));
      state.componentsBox.appendChild(state.componentList);
    }
    return cardEl;
  }

  // One character card on a hybrid's rail, registered so the eumhun chips
  // above it scroll to it rather than opening a duplicate view. The first
  // card built for a glyph keeps the registration, as charCardIndex does.
  function buildNestedCharCard(m) {
    var cardEl = buildCharCard(m);
    cardEl.classList.add("component");
    var ch = spellingKey(m);
    if (ch && hybridCharCards && !hybridCharCards[ch]) hybridCharCards[ch] = cardEl;
    return cardEl;
  }

  // The bare row for a part the tables lack, in the component-word row idiom:
  // hanja, hangul, first gloss (or the Korean definition under 한국어 through
  // the row's `ko`). A hanja row navigates exactly as a component-word row
  // does (navigateTo with the hanja); a hangul row opens its native card when
  // the worker resolved it (`native: true`), else renders inert.
  function buildHybridPartRow(p) {
    var row = el("div", "part-row hybrid-part");
    var gloss = rowGloss(p, asArray(p.glosses).map(nonEmptyString).filter(Boolean)[0] || "");
    if (p.hanja) {
      row.appendChild(el("span", "p-hanja", p.hanja));
      var text = el("span", "p-text");
      text.appendChild(el("span", "p-hangul", p.hangul));
      if (gloss) text.appendChild(el("span", "p-gloss", "  " + gloss));
      row.appendChild(clampWrap(text, 1));
      row.setAttribute("aria-label", p.hanja + " " + p.hangul + (gloss ? " " + gloss : ""));
      makeNavRow(row, p.hanja);
    } else {
      row.appendChild(el("span", "p-hanja", p.hangul));
      if (gloss) {
        var native = el("span", "p-text");
        native.appendChild(el("span", "p-gloss", gloss));
        row.appendChild(clampWrap(native, 1));
      }
      row.setAttribute("aria-label", p.hangul + (gloss ? " " + gloss : ""));
      if (p.native === true) {
        // A push, never an in-place swap: the native card is its own view.
        makeNavRow(row, (function (hangul) {
          return function () { pushNativeView(hangul); };
        })(p.hangul));
      } else {
        row.classList.add("inert");
      }
    }
    return row;
  }

  /* ---- Same sound: hanja rows on a native-led card ----------------------- *
   * One collapsed nav row per hanja spelling, in the shared entry-row
   * treatment (hangul, spelling in parens, first gloss, rare rows muted with
   * the superscript marker). Self-contained: this predicate check, this
   * function, and the single call in buildNativeCard.
   * -------------------------------------------------------------------- */

  function appendSameSoundSpellings(card, spellings) {
    if (!nativeRenderOn()) return;
    var box = el("div", "samesound");
    usableMatches(spellings).forEach(function (m) {
      if (m.kind !== "word") return;
      var hanja = spellingKey(m);
      if (!hanja) return;
      var row = buildEntryRow({
        hangul: nonEmptyString(m.hangul),
        hanja: hanja,
        gloss: asArray(m.glosses).map(nonEmptyString).filter(Boolean)[0] || "",
        rare: m.rare === true,
        lessCommon: m.lessCommon === true,
        ko: m.ko
      }, "samesound-row");
      if (row) box.appendChild(row);
    });
    if (!box.firstChild) return;
    card.appendChild(el("div", "label", t("section.sameSound")));
    card.appendChild(box);
  }

  // Push the native card as its own view. Data comes from a literal flagged
  // lookup of the hangul (usually already in the session cache): its
  // nativeMatches are the entries, its word matches the Same sound spellings.
  function pushNativeView(word) {
    var target = nonEmptyString(word);
    if (!target) return;
    if (reenterCurrentView("native:" + target)) return;
    var current = navTicket();
    fetchLookup(target).then(function (response) {
      if (!current()) return;
      if (!response || response.ok !== true) return;
      var entries = nativeEntriesOf(response).filter(function (entry) {
        return entry.word === target;
      });
      if (!entries.length) return;
      var spellings = usableMatches(response.matches).filter(function (m) {
        return m.kind === "word" && nonEmptyString(m.hangul) === target;
      });
      pushView({
        key: "native:" + target,
        label: target,               // the crumb is the hangul itself
        matches: spellings,
        native: entries,
        nativeLead: true,
        srcText: target
      });
    });
  }

  /* ---- Lead rule for whole lookup views ---------------------------------- *
   * When EVERYTHING a lookup returned is one hedged homograph group (plus its
   * own component chars) and a native entry exists, the native card is not a
   * section of the view: it IS the view, keyed and crumbed by the hangul.
   * Anything mixed returns null and the ordinary render applies the lead
   * rule per word group instead.
   * -------------------------------------------------------------------- */

  function nativeLeadView(list, natives, target) {
    if (!natives.length || !nativeRenderOn()) return null;
    var words = [];
    var chars = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].kind === "word") words.push(list[i]);
      else if (list[i].kind === "char") chars.push(list[i]);
      else return null;   // readings and lists: a mixed view, no single lead
    }

    var word;
    if (words.length) {
      var surfaces = uniqStrings(words.map(function (m) {
        return nonEmptyString(m.surface) || nonEmptyString(m.canonical);
      }));
      if (surfaces.length !== 1) return null;
      if (!isHedged(words)) return null;
      // Every char match must be a component of some spelling; a genuinely
      // independent char means the view shows more than this word.
      var component = Object.create(null);
      words.forEach(function (m) {
        uniqStrings(asArray(m.chars)).forEach(function (ch) { component[ch] = true; });
      });
      for (var c = 0; c < chars.length; c++) {
        if (!component[spellingKey(chars[c])]) return null;
      }
      word = nonEmptyString(words[0].hangul);
    } else {
      if (chars.length) return null;
      var headwords = uniqStrings(natives.map(function (entry) { return entry.word; }));
      if (headwords.length !== 1) return null;
      word = headwords[0];
    }

    // A native headword OUTSIDE the lead word means the view holds more than
    // this word (하늘 beside a hedged 사랑): the whole-view shortcut would
    // silently drop it, so the ordinary per-group render must compose instead.
    for (var n = 0; n < natives.length; n++) {
      if (natives[n].word !== word) return null;
    }
    var entries = natives.filter(function (entry) { return entry.word === word; });
    if (!entries.length) return null;
    return {
      key: "native:" + word,
      label: word,
      matches: words,
      native: entries,
      nativeLead: true,
      srcText: nonEmptyString(target)
    };
  }

  /* ---- Cross-scope hint (embed only) ------------------------------------- *
   * In "hanja" scope a query with native matches gets one quiet nav row after
   * the results (or alone, under the shell's empty-state seal). Tapping it
   * re-renders the SAME response in "all" scope; there is no new lookup.
   * -------------------------------------------------------------------- */

  function buildScopeHint(count) {
    var row = el("div", "entry-row native-hint nav");
    var text = el("span", "native-hint-text");
    tRender(text, "hint.nativeInAll", { COUNT: count }, { COUNT: bold });
    row.appendChild(text);
    row.setAttribute("aria-label", t("hint.nativeInAll", { COUNT: count }));
    makeNavRow(row, switchEmbedScope);
    return row;
  }

  function switchEmbedScope() {
    if (!IS_EMBED || !embedLast) return;
    embedScope = "all";
    // Supersede any in-flight drill fetch: the stack it targeted is going away.
    requestSeq++;
    var response = embedLast.response;
    showAt(EMBED_RECT, response.matches,
      searchContext(response, embedLast.query),
      response.interpretations, response.nativeMatches);
    if (lookupCache) lookupCache[embedLast.query] = response;
    if (typeof embedOnScopeChange === "function") {
      try {
        embedOnScopeChange("all");
      } catch (e) { /* the shell's listener, the shell's problem */ }
    }
  }

  // Homophone browse: "국 — 12 hanja" over a scrollable list of candidates.
  /**
   * The homophone list for one syllable.
   *
   * `preview` is set only when this card is one of SEVERAL interpretation
   * groups sharing a view: 수 has 102 readings, and at full length it buries
   * whatever group follows it. Capped, the group shows its first few and
   * offers the rest as an ordinary drill-down. A view showing ONE list — a
   * selection, an eum chip, the Show-all push itself — is never capped: the
   * homophone browser's contract is that it shows you every character.
   */
  function buildReadingCard(m, preview) {
    var candidates = asArray(m.candidates).filter(function (c) {
      return c && typeof c === "object" && nonEmptyString(c.char);
    });
    if (!candidates.length) return null;

    var card = el("div", "card reading");
    var syllable = nonEmptyString(m.surface) || nonEmptyString(m.eum);
    // The heading counts the SYLLABLE's characters, not the rows below it, so
    // a capped group still says how many there are.
    var title = el("div", "reading-title");
    tRender(title, "title.reading", { COUNT: candidates.length, SYLLABLE: syllable },
      { SYLLABLE: bold });
    card.appendChild(title);

    var shown = (preview === true && candidates.length > READING_PREVIEW)
      ? candidates.slice(0, READING_PREVIEW)
      : candidates;

    var list = el("div", "reading-list");
    shown.forEach(function (c) {
      var glyph = nonEmptyString(c.char);
      var row = el("div", "reading-row");
      row.appendChild(el("span", "r-glyph", glyph));

      var text = el("span", "r-text");
      var hun = nonEmptyString(c.hun);
      var eum = nonEmptyString(c.eum) || syllable;
      var label = hun && eum ? hun + " " + eum : (eum || hun);
      if (label) text.appendChild(el("span", "r-eumhun", label));
      appendBadges(text, c);
      var gloss = charRowGloss(c, hun, nonEmptyString(c.gloss));
      if (gloss) text.appendChild(el("span", "r-gloss", (label ? "  " : "") + gloss));
      row.appendChild(text);

      makeNavRow(row, glyph);
      list.appendChild(row);
    });
    card.appendChild(list);

    if (shown.length < candidates.length) {
      // Plain navigateTo: a single syllable resolves to its reading view by
      // rule 3c, which means the cache, the crumb label and the cycle guard
      // are the ordinary ones, and the view it lands on is uncapped.
      var more = el("div", "entry-row reading-more nav");
      var text = el("span", "reading-more-text");
      tRender(text, "reading.showAll", { COUNT: candidates.length }, { COUNT: bold });
      more.appendChild(text);
      more.setAttribute("aria-label",
        t("reading.showAll.aria", { COUNT: candidates.length, SYLLABLE: syllable }));
      makeNavRow(more, syllable);
      card.appendChild(more);
    }
    return card;
  }

  // Classification badges are DECLARATIVE: this array is the whole definition.
  // Each entry answers, for one match or reading candidate, "do I apply, and
  // with what wording?" — `when` returns false or { label, title }. Adding a
  // badge is one more entry here and nothing else: the renderer below is the
  // only badge-drawing code and every site calls it. (Inline semantic markers
  // like RARE are a different animal and stay where they are.)
  // One entry per level zone. Exclusivity lives HERE, in the when() conditions
  // — each tests one exact `lvl` value, so at most one can ever match — and
  // NOT as a global cap on how many badges may render. The registry stays
  // multi-badge by design: a future non-level badge co-renders beside
  // whichever level chip applies, with no change to this code.
  function levelEntry(zone) {
    return {
      key: "lvl" + zone.toUpperCase(),
      when: function (m) {
        // An absent or unrecognised lvl renders NO chip. Guessing a zone would
        // be worse than silence, and it keeps the UI honest against an
        // old corpus during the edu/eduT → lvl migration: pre-migration data
        // simply shows no chips rather than wrong ones.
        return m.lvl === zone &&
          { label: t("level." + zone), title: t("level." + zone + ".title") };
      }
    };
  }

  var BADGES = LVL_ORDER.map(levelEntry);

  // The one badge renderer, in registry order. `m` is a char match or a
  // reading-list candidate — anything carrying the classification flags.
  function appendBadges(container, m) {
    if (!container || !m || typeof m !== "object") return 0;
    var count = 0;
    BADGES.forEach(function (spec) {
      var info;
      try {
        info = spec.when(m);
      } catch (e) {
        info = false;
      }
      if (!info || !nonEmptyString(info.label)) return;
      // Shared styling, plus a per-key modifier so one badge can be tuned
      // later without touching this code.
      var badge = el("span", "edu-badge edu-badge--" + spec.key, info.label);
      var title = nonEmptyString(info.title) || info.label;
      badge.title = title;
      badge.setAttribute("aria-label", title);
      container.appendChild(badge);
      count++;
    });
    return count;
  }

  function charHeadEnabled(settings) {
    return true;
  }

  // The head of a char card: big glyph, reading line, badges, actions, link.
  // Returns the meta box, because the variant note below renders inside it.
  function appendCharHead(card, m) {
    if (!charHeadEnabled(sectionSettings())) return null;
    // The canonical hanja is always the big glyph, mirroring word cards: the
    // entry IS the canonical character, and a simplified/shinjitai surface
    // (highlighting 国) belongs in the variant note, not the headline.
    var surface = nonEmptyString(m.surface);
    var canonical = nonEmptyString(m.canonical);
    var big = canonical || surface;
    var head = newHead(big);

    var meta = el("div", "headmeta");
    var readingLine = null;
    if (formatEumhun(m.eumhun)) {
      readingLine = el("div", "eumhun");
      appendEumhunLine(readingLine, m.eumhun);
      meta.appendChild(readingLine);
    } else {
      var readings = asArray(m.readings).map(nonEmptyString).filter(Boolean);
      if (readings.length) {
        readingLine = el("div", "readings");
        appendReadingsLine(readingLine, readings);
        meta.appendChild(readingLine);
      }
    }
    // Classification badges, tucked onto the end of the reading line.
    appendBadges(readingLine || meta, m);
    head.word.appendChild(meta);
    appendCardActions(head.acts, m);
    // The entry IS the canonical character, so that is the Wiktionary page;
    // under 한국어 a char with a Korean gloss links its Urimalsaem sense.
    appendSourceLinkFor(head.acts, m, big, big);
    card.appendChild(head.node);
    return meta;
  }

  function variantNoteEnabled(settings) {
    return true;
  }

  // The variant note belongs to the view, not to the cached match: it says
  // "you highlighted 学, this entry is 學", which is only true where 学 was
  // actually in the looked-up text (see noteApplies).
  function appendVariantNote(meta, m) {
    if (!variantNoteEnabled(sectionSettings())) return;
    if (!meta) return;
    var surface = nonEmptyString(m.surface);
    var big = nonEmptyString(m.canonical) || surface;
    if (surface && surface !== big && noteApplies(surface)) {
      meta.appendChild(el("div", "canonical", surface + " → " + big));
    }
    // 医 has a card of its own, and on a Chinese or Japanese page it nearly
    // always stands for 醫. The lookup says so when it is met on its own.
    var others = asArray(m.also).map(nonEmptyString).filter(Boolean);
    if (others.length && noteApplies(surface || big)) {
      var note = el("div", "canonical");
      var around = t("note.usedFor", { CHARS: "|" }).split("|");
      note.appendChild(document.createTextNode(around[0]));
      others.forEach(function (ch, i) {
        if (i) note.appendChild(document.createTextNode(" · "));
        note.appendChild(inLanguage("ko", navChip(ch, t("tooltip.lookup", { WORD: ch }), ch)));
      });
      note.appendChild(document.createTextNode(around[1] || ""));
      meta.appendChild(note);
    }
  }

  /* ---- Sibling Sino readings (SPEC ADDENDUM 2026-08-31) ------------------ *
   * One self-contained section: these predicates, appendSinoLine, and the
   * single call in buildCharCard below, so the line appears wherever char
   * cards render (top-level, nested component cards, drill-downs). Both
   * toggles off must be byte-identical to today on both axes: requests carry
   * no `sino` field at all, and no readings line can exist in the DOM.
   * -------------------------------------------------------------------- */

  // The per-language predicates, nativeEnabled style. Default OFF: an absent
  // record, an old record and an explicit false all read the same way.
  function sinoJaEnabled(settings) {
    return !!settings && settings.jaReadings === true;
  }

  function sinoZhEnabled(settings) {
    return !!settings && settings.zhReadings === true;
  }

  // The embed option, searchFor's `options.sino`: true means both languages,
  // {ja, zh} picks them individually, anything else is off. The shell owns
  // the toggles here, exactly the way it owns `options.native`.
  function normalizeSinoOption(raw) {
    if (raw === true) return { ja: true, zh: true };
    if (raw && typeof raw === "object") {
      return { ja: raw.ja === true, zh: raw.zh === true };
    }
    return { ja: false, zh: false };
  }

  // Which languages this surface shows. In embed the shell decides per
  // searchFor call; in the popup the settings toggles decide.
  function sinoLangs() {
    if (IS_EMBED) return embedSino;
    var settings = sectionSettings();
    return { ja: sinoJaEnabled(settings), zh: sinoZhEnabled(settings) };
  }

  // Request side: a lookup carries sino:true when EITHER language is on. The
  // worker fetches sino.json only for flagged requests and hangs per-char
  // entries on char matches; which languages render stays a client decision.
  function sinoRequestOn() {
    var langs = sinoLangs();
    return langs.ja === true || langs.zh === true;
  }

  // Ingestion: raw [reading, eum] pairs -> clean {reading, eum} rows. The
  // display order is baked at build time; nothing here may sort.
  function sinoPairs(rawList) {
    var out = [];
    asArray(rawList).forEach(function (pair) {
      if (!Array.isArray(pair)) return;
      var reading = nonEmptyString(pair[0]);
      if (!reading) return;
      out.push({ reading: reading, eum: typeof pair[1] === "string" ? pair[1] : "" });
    });
    return out;
  }

  function kanaText(className, text) {
    return inLanguage("ja", el("span", className + " kana", text));
  }

  function pinyinText(text) {
    return inLanguage("zh-Latn", el("span", "sino-reading", text));
  }

  // The readings line (mockup variant A): a muted sub-line directly under the
  // card head, before the glosses: marker JP then the ja readings, a
  // separator, marker CN then the zh readings, fixed order. Only enabled
  // languages render, and the line exists only when at least one of them has
  // data (half-width, naturally, when only one does). A reading whose eum tag
  // is non-empty (exactly those) carries a title naming its correspondence
  // ("악 ↔ ガク ↔ yuè"): the pair itself plus the other language's same-eum
  // reading when the entry has one, toggles notwithstanding, because the
  // correspondence is a fact of the character, not of the display.
  function appendSinoLine(card, m) {
    var langs = sinoLangs();
    if (!langs.ja && !langs.zh) return;
    var entry = m && m.sino && typeof m.sino === "object" ? m.sino : null;
    if (!entry) return;
    var ja = sinoPairs(entry.ja);
    var zh = sinoPairs(entry.zh);
    var showJa = langs.ja ? ja : [];
    var showZh = langs.zh ? zh : [];
    if (!showJa.length && !showZh.length) return;

    // The other language's reading for this eum, or "" when unaligned there.
    function eumMatch(pairs, eum) {
      for (var i = 0; i < pairs.length; i++) {
        if (pairs[i].eum === eum) return pairs[i].reading;
      }
      return "";
    }

    // One message per shape, since a missing half is a missing separator too.
    function sinoTitle(eum, jaReading, zhReading) {
      if (jaReading && zhReading) {
        return t("tooltip.sino.both", { EUM: eum, JA: jaReading, ZH: zhReading });
      }
      if (jaReading) return t("tooltip.sino.ja", { EUM: eum, JA: jaReading });
      return t("tooltip.sino.zh", { EUM: eum, ZH: zhReading });
    }

    var line = el("div", "sino-line");
    function appendSegment(marker, pairs, isJa) {
      line.appendChild(el("span", "sino-marker", marker));
      pairs.forEach(function (pair, i) {
        if (i) line.appendChild(el("span", "sino-dot", "·"));
        var span = isJa ? kanaText("sino-reading", pair.reading) : pinyinText(pair.reading);
        if (pair.eum) {
          var other = eumMatch(isJa ? zh : ja, pair.eum);
          var jaReading = isJa ? pair.reading : other;
          var zhReading = isJa ? other : pair.reading;
          span.title = sinoTitle(pair.eum, jaReading, zhReading);
        }
        line.appendChild(span);
      });
    }
    if (showJa.length) appendSegment(t("marker.ja"), showJa, true);
    if (showJa.length && showZh.length) {
      line.appendChild(el("span", "sino-sep", "·"));
    }
    if (showZh.length) appendSegment(t("marker.zh"), showZh, false);
    card.appendChild(line);
  }

  // Word-level sibling readings ADDENDUM: the character line's idiom on a
  // word card, fed by the `sinoWord` entry the worker hangs on flagged
  // requests. Japanese shows the everyday reading, with the Sino one in
  // parentheses when the two differ (明日: あした (みょうにち)), or whichever
  // one exists; Mandarin the attested pinyin. Same toggles and markers as
  // the character line, no tooltips. A word with no entry gets no line.
  function appendWordSinoLine(body, m) {
    var langs = sinoLangs();
    if (!langs.ja && !langs.zh) return;
    var entry = m && m.sinoWord && typeof m.sinoWord === "object" ? m.sinoWord : null;
    if (!entry) return;
    var ja = nonEmptyString(entry.ja);
    var jn = nonEmptyString(entry.jn);
    var zh = nonEmptyString(entry.zh);
    var showJa = langs.ja && !!(ja || jn);
    var showZh = langs.zh && !!zh;
    if (!showJa && !showZh) return;
    var line = el("div", "sino-line word-sino");
    if (showJa) {
      line.appendChild(el("span", "sino-marker", t("marker.ja")));
      line.appendChild(kanaText("sino-reading", jn || ja));
      if (jn && ja) line.appendChild(kanaText("sino-alt", "(" + ja + ")"));
    }
    if (showJa && showZh) line.appendChild(el("span", "sino-sep", "·"));
    if (showZh) {
      line.appendChild(el("span", "sino-marker", t("marker.zh")));
      line.appendChild(pinyinText(zh));
    }
    body.appendChild(line);
  }

  function buildCharCard(m) {
    var card = el("div", "card");

    var meta = appendCharHead(card, m);
    appendVariantNote(meta, m);

    appendSinoLine(card, m);

    appendCharDefinitions(card, m);

    appendMadeOf(card, m);

    appendFoundIn(card, m);

    appendCompounds(card, m);

    return card;
  }

  /* ---- Decomposition ---------------------------------------------------- *
   * One self-contained section: this predicate, this function, and the single
   * call above. Nothing else in the renderer knows the feature exists, so
   * moving the section is moving that call and removing it is deleting it.
   * -------------------------------------------------------------------- */

  // The section's one enabled-predicate. The renderer has no settings channel
  // in this release, so it is a constant; a later toggle is one SETTINGS_SCHEMA
  // entry read here, and no other change.
  function decompEnabled(settings) {
    return true;
  }

  // "Made of 亻 + 衣 ›", expanding in place into one row per part. Reads only
  // `m.parts`, whose rows the worker has already joined: `g` is the display
  // glyph, `t` the character the row opens (absent on reading-less parts),
  // `hun`/`eum`/`gloss` the target's, `name` the English name of a
  // reading-less shape when Unihan has one.
  function appendMadeOf(card, m) {
    if (!decompEnabled(sectionSettings())) return;
    var parts = asArray(m.parts).filter(function (p) {
      return p && typeof p === "object" && nonEmptyString(p.g);
    });
    if (!parts.length) return;

    var box = el("div", "madeof");
    var row = el("div", "entry-row madeof-row nav");
    var text = el("span", "madeof-text");
    // The glyph run is the message's $PARTS$ slot, so the label can precede
    // or follow it per language.
    tRender(text, "row.madeOf", { PARTS: "" }, {
      PARTS: function () {
        var run = document.createDocumentFragment();
        parts.forEach(function (p, i) {
          if (i) run.appendChild(document.createTextNode(" + "));
          var glyph = el("span", "madeof-glyph", nonEmptyString(p.g));
          // Phonetic components: the flag rides exactly one joined row, so the
          // loop marks one span even when the pinned glyph repeats. Unflagged
          // rows get no new markup of any kind.
          if (p.phon === true) {
            glyph.classList.add("phon");
            glyph.title = t("tooltip.phonetic", { GLYPH: nonEmptyString(p.g) });
          }
          run.appendChild(glyph);
        });
        return run;
      }
    });
    row.appendChild(clampWrap(text, 1));
    row.setAttribute("aria-expanded", "false");
    box.appendChild(row);

    var list = el("div", "madeof-list");
    list.hidden = true;
    parts.forEach(function (p) {
      var part = el("div", "entry-row madeof-part");
      part.appendChild(el("span", "r-glyph", nonEmptyString(p.g)));
      var body = el("span", "r-text");
      var target = nonEmptyString(p.t);
      if (target) {
        var hun = nonEmptyString(p.hun);
        var eum = nonEmptyString(p.eum);
        var label = hun && eum ? hun + " " + eum : (eum || hun);
        if (label) body.appendChild(el("span", "r-eumhun", label));
        var gloss = charRowGloss(p, hun, nonEmptyString(p.gloss));
        if (gloss) body.appendChild(el("span", "r-gloss", (label ? "  " : "") + gloss));
      } else {
        part.classList.add("inert");
        // The shape name is Unihan's English (steam, hair, radical 87), data
        // with no Korean twin: under 한국어 the glyph stands alone, the
        // char-row rule.
        var name = koRenderOn() ? "" : nonEmptyString(p.name);
        if (name) body.appendChild(el("span", "madeof-name", name));
      }
      part.appendChild(clampWrap(body, 1));
      // Phonetic components: the marker sits OUTSIDE the clampwrap, its own
      // flex item at the row's end, so the clamped body never wraps under
      // it. Only a flagged row renders it; a worker flag lands only on rows
      // that resolved, so an inert row can never carry one.
      if (p.phon === true) {
        var marker = el("span", "phon-marker", t("marker.phonetic"));
        marker.title = t("tooltip.phonetic", { GLYPH: nonEmptyString(p.g) });
        part.appendChild(marker);
      }
      // Literal navigation, like every other row: a part is a character, never
      // something to interpret.
      if (target) {
        part.classList.add("nav");
        makeNavRow(part, target);
      }
      list.appendChild(part);
    });
    box.appendChild(list);

    // Collapsed on every build, by construction: nothing here is persisted.
    makeNavRow(row, function () {
      var open = list.hidden;
      list.hidden = !open;
      row.classList.toggle("open", open);
      row.setAttribute("aria-expanded", open ? "true" : "false");
      if (open) keepInView(list);
    });
    card.appendChild(box);
  }

  /* ---- Recomposition ---------------------------------------------------- *
   * The upward mirror of the section above, and self-contained in the same
   * way: this predicate, this function, and the single call in the char-card
   * build. The list itself is a view, not an in-place expansion, because a
   * common radical is found in hundreds of characters.
   * -------------------------------------------------------------------- */

  function recompEnabled(settings) {
    return true;
  }

  // "Part of N characters ›", opening the list as its own view. Reads only
  // `m.foundInCount`; the list is fetched on tap, like the used-in row.
  function appendFoundIn(card, m) {
    if (!recompEnabled(sectionSettings())) return;
    var count = (typeof m.foundInCount === "number" && isFinite(m.foundInCount) &&
      m.foundInCount > 0) ? Math.floor(m.foundInCount) : 0;
    var char = nonEmptyString(m.canonical) || nonEmptyString(m.surface);
    if (!count || !char) return;

    var row = el("div", "entry-row foundin-row nav");
    var text = el("span", "foundin-text");
    tRender(text, "row.partOf", { COUNT: count }, { COUNT: bold });
    row.appendChild(text);

    var busy = false;
    makeNavRow(row, function () {
      if (busy) return;
      busy = true;
      row.setAttribute("aria-busy", "true");
      var current = navTicket();
      fetchFoundIn(char).then(function (chars) {
        busy = false;
        row.removeAttribute("aria-busy");
        if (!current()) return;
        // Failure (or an empty list): stay on the card, keep the row pressable.
        if (!chars || !chars.length) return;
        pushView({
          key: "foundin:" + char,
          label: t("crumb.partOf"),
          matches: [{ kind: "foundin", char: char, rows: chars }]
        });
      });
    });
    card.appendChild(row);
  }

  // The found-in list: the homophone browser's rows, one per character this
  // one is a part of. Never capped: a view showing ONE list shows all of it,
  // which is the reading card's own contract.
  function buildFoundInCard(m) {
    var rows = asArray(m.rows).filter(function (c) {
      return c && typeof c === "object" && nonEmptyString(c.char);
    });
    if (!rows.length) return null;

    var card = el("div", "card foundin");
    var title = el("div", "reading-title");
    tRender(title, "title.partOf", { COUNT: rows.length, GLYPH: nonEmptyString(m.char) },
      { GLYPH: bold });
    card.appendChild(title);

    var list = el("div", "reading-list");
    rows.forEach(function (c) {
      var glyph = nonEmptyString(c.char);
      var row = el("div", "reading-row foundin-item");
      row.appendChild(el("span", "r-glyph", glyph));

      var text = el("span", "r-text");
      var hun = nonEmptyString(c.hun);
      var eum = nonEmptyString(c.eum);
      var label = hun && eum ? hun + " " + eum : (eum || hun);
      if (label) text.appendChild(el("span", "r-eumhun", label));
      appendBadges(text, c);
      var gloss = charRowGloss(c, hun, nonEmptyString(c.gloss));
      if (gloss) text.appendChild(el("span", "r-gloss", (label ? "  " : "") + gloss));
      row.appendChild(text);

      makeNavRow(row, glyph);
      list.appendChild(row);
    });
    card.appendChild(list);
    return card;
  }

  // One dictionary line: "국민 (國民): the people of a nation". Shared by the
  // compound rows on char cards and the used-in list view. A row with a hanja
  // spelling is a nav row exactly like a component-word row; entries with no
  // spelling to look up (hangul-only compounds exist in the data) get no
  // chevron and no click target.
  function buildEntryRow(c, className) {
    if (!c || typeof c !== "object") return null;
    var hangul = nonEmptyString(c.hangul);
    var hanja = nonEmptyString(c.hanja);
    if (!hangul && !hanja) return null;

    var row = el("div", "entry-row " + className);
    var text = el("span", "compound");
    text.appendChild(el("span", "cpd-hangul", hangul || hanja));
    if (hanja && hangul) text.appendChild(el("span", "cpd-hanja", " (" + hanja + ")"));
    // The rare marker sits BEFORE the gloss: the row is clamped to one line,
    // and a long gloss (every Korean definition) pushed a trailing marker
    // out of view, leaving the muted row with nothing to explain it.
    if (c.rare === true) {
      row.classList.add("rare");
      text.appendChild(el("sup", "cpd-rare", t("marker.rare")));
    } else if (c.lessCommon === true) {
      // A lessCommon row renders as an ordinary one; the tooltip alone says
      // the hangul usually means something else.
      row.title = t("tooltip.lessCommon", { HANGUL: hangul || hanja });
    }
    var gloss = rowGloss(c, nonEmptyString(c.gloss));
    if (gloss) text.appendChild(el("span", "cpd-gloss", ": " + gloss));
    row.appendChild(clampWrap(text, 1));

    if (hanja) {
      row.classList.add("nav");
      makeNavRow(row, hanja);
    }
    return row;
  }

  function buildCompoundRow(c) {
    return buildEntryRow(c, "compound-row");
  }

  // Scrolls `node` back into the panel's visible band after the card grew,
  // so pressing "show more" never leaves the control off-screen.
  function keepInView(node) {
    if (!node || !node.isConnected || !panel) return;
    var box = scroller().getBoundingClientRect();
    var target = node.getBoundingClientRect();
    if (target.bottom > box.bottom - 2) {
      scroller().scrollTop += target.bottom - box.bottom + 6;
    } else if (target.top < box.top + 2) {
      scroller().scrollTop -= box.top - target.top + 6;
    }
  }

  function compoundsEnabled(settings) {
    return true;
  }

  // COMPOUNDS: the inline five, plus a "Show 5 more (N)" control when the
  // char's full index (cwCount) holds more. The first press fetches that index
  // once; later presses reveal five more from the cached list. When everything
  // fits in a single page the index is fetched up front and rendered whole:
  // a button whose one press would reveal all it ever could is only a delay,
  // and a card whose curated inline list is empty would otherwise show a
  // Compounds header with nothing under it.
  function appendCompounds(card, m) {
    if (!compoundsEnabled(sectionSettings())) return;
    var box = el("div", "compounds");
    var shown = Object.create(null);   // hanja spellings already on screen
    var shownCount = 0;
    var rowCount = 0;

    asArray(m.compounds).slice(0, MAX_COMPOUNDS).forEach(function (c) {
      var hanja = c && typeof c === "object" ? nonEmptyString(c.hanja) : "";
      if (hanja && shown[hanja]) return;
      var row = buildCompoundRow(c);
      if (!row) return;
      if (hanja) {
        shown[hanja] = true;
        shownCount++;
      }
      box.appendChild(row);
      rowCount++;
    });

    var char = nonEmptyString(m.canonical) || nonEmptyString(m.surface);
    var total = (typeof m.cwCount === "number" && isFinite(m.cwCount) && m.cwCount > 0)
      ? Math.floor(m.cwCount) : 0;
    // Before the index is fetched the remaining count comes from cwCount minus
    // the spellings already displayed (hangul-only rows are not in the index).
    // Afterwards `pending` is authoritative.
    var remaining = char ? Math.max(0, total - shownCount) : 0;

    if (!rowCount && !remaining) return;
    card.appendChild(el("div", "label", t("section.compounds")));
    card.appendChild(box);
    if (!remaining) return;

    var pending = null;   // full index minus everything already displayed
    var indexTotal = total;   // cwCount estimate until the fetched index corrects it
    var button = el("button", "cpd-more");
    button.type = "button";
    // "Show all (T)": the complete index as its own view (the used-in view,
    // since a char's compound index is the set of words that contain it).
    // Lives and dies with the show-more control: both exist only while a
    // genuine second page does.
    var allButton = el("button", "cpd-more cpd-all");
    allButton.type = "button";

    function syncButton() {
      if (remaining <= 0) {
        if (button.parentNode) button.parentNode.removeChild(button);
        if (allButton.parentNode) allButton.parentNode.removeChild(allButton);
        return;
      }
      button.textContent = t("button.showMore",
        { PAGE: Math.min(COMPOUND_PAGE, remaining), COUNT: remaining });
      allButton.textContent = t("button.showAll", { COUNT: indexTotal });
      // If the index turned out to hold more than the single-page estimate,
      // the auto-reveal path must surface the controls again.
      button.hidden = false;
      allButton.hidden = false;
    }

    // `pressed`: the reader asked for more rows, so the control must stay in
    // view. A card that loads its short index on its own leaves the scroll be.
    function revealNext(pressed) {
      while (pending.length) {
        var c = pending[0];
        var hanja = nonEmptyString(c.hanja);
        if (!hanja || shown[hanja]) { pending.shift(); continue; }
        break;
      }
      var added = 0;
      while (added < COMPOUND_PAGE && pending.length) {
        var next = pending.shift();
        var spelling = nonEmptyString(next.hanja);
        if (spelling && shown[spelling]) continue;
        var row = buildCompoundRow(next);
        if (!row) continue;
        if (spelling) shown[spelling] = true;
        box.appendChild(row);
        added++;
      }
      remaining = pending.length;
      syncButton();
      // The control follows the rows down; re-measure clamps, re-anchor the
      // popup for its new height, then make sure it is still reachable.
      var anchorEl = button.isConnected ? button : box.lastChild;
      refreshLayout();
      if (pressed) keepInView(anchorEl);
    }

    function loadIndex(pressed, onFail) {
      var seq = requestSeq;     // dismissal or a new selection cancels this
      button.disabled = true;
      fetchCompounds(char).then(function (list) {
        if (seq !== requestSeq) return;
        button.disabled = false;
        // Failure: leave the rows alone and stay pressable for a retry.
        if (!list) { if (onFail) onFail(); return; }
        pending = list.filter(function (c) {
          var hanja = nonEmptyString(c.hanja);
          return !!hanja && !shown[hanja];
        });
        indexTotal = list.length;
        remaining = pending.length;
        revealNext(pressed);
      });
    }

    button.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();     // never read as a click on a compound row
      if (button.disabled) return;
      if (pending) { revealNext(true); return; }
      loadIndex(true);
    });

    allButton.addEventListener("click", function (ev) {
      ev.preventDefault();
      ev.stopPropagation();     // never read as a click on a compound row
      if (allButton.disabled) return;
      var current = navTicket();
      allButton.disabled = true;
      fetchCompounds(char).then(function (list) {
        allButton.disabled = false;
        if (!current()) return;
        // Failure (or an empty index): stay on the card, keep the control
        // pressable as the retry path, like the used-in row.
        if (!list || !list.length) return;
        indexTotal = list.length;
        syncButton();
        pushView({
          key: "cpds:" + char,
          label: t("crumb.usedIn"),
          matches: [{ kind: "usedin", word: char, rows: list }]
        });
      });
    });

    syncButton();
    card.appendChild(button);
    card.appendChild(allButton);

    if (rowCount + remaining <= MAX_COMPOUNDS) {
      // The whole index fits in what a card normally displays inline: render
      // it whole. MAX_COMPOUNDS deliberately, not COMPOUND_PAGE — the rule is
      // "no smaller than a normal card", and it must follow the inline cap if
      // that cap ever changes. The buttons stay in the DOM but hidden, so a
      // failed fetch can fall back to the press-to-retry path.
      button.hidden = true;
      allButton.hidden = true;
      loadIndex(false, function () { button.hidden = false; allButton.hidden = false; });
    }
  }

  /* ------------------------------------------------------------------ *
   * View rendering
   * ------------------------------------------------------------------ */

  // The text a view was looked up FROM. Every view has one: the root view's is
  // the selection, a drill-down's is the row's target spelling. When no text is
  // threaded (test hooks, synthetic views) the view's own matches supply it —
  // a fresh response's surfaces are by definition parts of the text it answered,
  // and unlike charDataIndex entries they are never borrowed from another view.
  function viewSourceText(matches, text) {
    var parts = [];
    var explicit = nonEmptyString(text);
    if (explicit) parts.push(explicit);
    asArray(matches).forEach(function (m) {
      if (!m || typeof m !== "object") return;
      var s = nonEmptyString(m.surface);
      if (s) parts.push(s);
    });
    return parts.join("\n");
  }

  /* ---- Interpreted queries --------------------------------------------- *
   * A typed Latin query is read by two interpreters, the Dubeolsik keyboard
   * mapping and RR romanization. The response describes what survived:
   * `interpretations: [{kind, from, to, start}]`, preferred first, `start`
   * indexing into `matches` where that group begins.
   *
   * ONE interpretation reads as an ordinary search FOR THE HANGUL: the view
   * is about 생일, not about "toddlf". TWO means the query was genuinely
   * ambiguous, and no view may assert one reading over the other — the view
   * is about what was TYPED, and each group says for itself what it mapped to.
   * -------------------------------------------------------------------- */

  function interpretationsOf(response) {
    return asArray(response && response.interpretations).filter(function (entry) {
      return entry && typeof entry === "object" && nonEmptyString(entry.to);
    });
  }

  // The search context (srcText) the renderer works in. What the user typed is
  // NEVER rewritten; this is what everything downstream of srcText — the
  // variant notes, a label falling back to the query — reads instead.
  function searchContext(response, typed) {
    var interpretations = interpretationsOf(response);
    // Exactly one: the search really is about the hangul it converted to.
    if (interpretations.length === 1) {
      return nonEmptyString(interpretations[0].to) || typed;
    }
    // None (an ordinary lookup) or two (ambiguous): the typed text stands.
    return typed;
  }

  /**
   * Split a response's matches into its interpretation groups.
   *
   * Indices come from the RAW matches array, so the slicing happens before
   * anything filters it. Fewer than two interpretations is one anonymous
   * group, which is every ordinary view.
   */
  function interpretationGroups(matches, interpretations) {
    var all = asArray(matches);
    var entries = asArray(interpretations).filter(function (entry) {
      return entry && typeof entry === "object";
    });
    if (entries.length < 2) {
      return [{ interpretation: null, matches: usableMatches(all) }];
    }
    var groups = [];
    entries.forEach(function (entry, i) {
      var start = Math.max(0, Math.min(all.length, Math.floor(entry.start) || 0));
      var next = entries[i + 1];
      var end = next
        ? Math.max(start, Math.min(all.length, Math.floor(next.start) || 0))
        : all.length;
      var slice = usableMatches(all.slice(start, end));
      if (slice.length) groups.push({ interpretation: entry, matches: slice });
    });
    // A group that turned up nothing renderable stops being a group, and one
    // survivor stops being ambiguous — so its divider goes too.
    if (groups.length < 2) {
      return [{ interpretation: null, matches: usableMatches(all) }];
    }
    return groups;
  }

  // The slim header that introduces a group, naming the mapping it came from.
  // Only ever rendered in the ambiguous case, which is why "(keyboard)" can
  // live here rather than being conditional on anything else.
  function buildGroupDivider(interpretation) {
    var from = nonEmptyString(interpretation.from);
    var to = nonEmptyString(interpretation.to);
    if (!from || !to) return null;
    // The separators are real text, so the row READS as the SPEC writes it
    // ("su → 수") rather than depending on flex gaps to look spaced.
    var row = el("div", "interp");
    row.appendChild(el("span", "interp-from", from));
    row.appendChild(document.createTextNode(" → "));
    row.appendChild(el("span", "interp-to", to));
    if (interpretation.kind === "dubeolsik") {
      row.appendChild(document.createTextNode(" " + t("interp.keyboard")));
    }
    return row;
  }

  // "surface → canonical" is a statement about the CURRENT view: it explains a
  // glyph the reader actually highlighted here. char matches are cached per
  // popup session and reused in later views (charDataIndex), so the surface on
  // a cached match may belong to some earlier lookup — selecting 学生 and then
  // drilling into 文學 must not caption that view's 學 card with "学 → 學".
  // Rendering-time check, so nothing is mutated and going back restores the note.
  function noteApplies(surface) {
    if (!surface) return false;
    if (!currentSrcText) return true;   // unknown provenance: keep the note
    return currentSrcText.indexOf(surface) !== -1;
  }

  function adoptCharData(matches) {
    asArray(matches).forEach(function (m) {
      if (!m || m.kind !== "char") return;
      var surface = nonEmptyString(m.surface);
      var canonical = nonEmptyString(m.canonical);
      if (canonical && !charDataIndex[canonical]) charDataIndex[canonical] = m;
      if (surface && !charDataIndex[surface]) charDataIndex[surface] = m;
    });
  }

  // Single source of truth for where every char card lives. Each char match is
  // rendered exactly once: nested under the first word card whose SELECTED
  // spelling contains it, otherwise top-level. Re-running this after a chip
  // swap moves cards in and out of the group automatically — including giving
  // an independently-selected char its top-level card back.
  function renderCharRegions() {
    closeSaveBubble();   // char cards move between regions here and get rebuilt
    var claim = Object.create(null);
    wordStates.forEach(function (state) {
      uniqStrings(asArray(state.items[state.index].chars)).forEach(function (ch) {
        if (!claim[ch]) claim[ch] = state;
      });
    });

    wordStates.forEach(function (state) {
      clearNode(state.componentsBox);
      state.componentList = el("div", "component-list");
    });
    charGroups.forEach(function (group) {
      if (group.box) clearNode(group.box);
    });

    var rendered = Object.create(null);
    var count = 0;
    // Rebuilt from scratch every time cards move (including chip swaps), so an
    // eumhun chip always points at the card currently on screen.
    charCardIndex = Object.create(null);

    // As rows, a word's characters are in its body already.
    if (!charsAsRows()) wordStates.forEach(function (state) {
      uniqStrings(asArray(state.items[state.index].chars)).forEach(function (ch) {
        if (claim[ch] !== state || rendered[ch]) return;
        var m = charDataIndex[ch];
        if (!m) return; // not fetched (yet) — simply no card for it
        var cardEl = buildCharCard(m);
        cardEl.classList.add("component");
        state.componentList.appendChild(cardEl);
        rendered[ch] = true;
        charCardIndex[ch] = cardEl;
        count++;
      });
      if (state.componentList.firstChild) {
        state.componentsBox.appendChild(el("div", "label", t("section.componentHanja")));
        state.componentsBox.appendChild(state.componentList);
      }
    });

    // Independent characters keep their top-level card, in the box belonging
    // to their own interpretation group. The element is reused across swaps,
    // so an unrelated card is genuinely untouched (same node, same text
    // selection) rather than rebuilt. `rendered` is view-global on purpose: a
    // glyph both groups turned up is one card, under whichever claimed it.
    charGroups.forEach(function (group) {
      if (!group.box) return;
      group.chars.forEach(function (ch) {
        if (rendered[ch] || claim[ch]) return;
        var m = charDataIndex[ch];
        if (!m) return;
        var cardEl = group.cardEls[ch];
        if (!cardEl) {
          cardEl = buildCharCard(m);
          group.cardEls[ch] = cardEl;
        }
        group.box.appendChild(cardEl);
        rendered[ch] = true;
        charCardIndex[ch] = cardEl;
        count++;
      });
    });

    return count;
  }

  // True when a native entry's card goes above the hanja word `surface`: the
  // word is also a form of this verb (가다 for 가면), or the text has this one
  // first (서울 in 서울여행).
  function leadsWord(entry, surface) {
    return !!surface && !!entry && (entry.form === surface || entry.before === surface);
  }

  // Order WITHIN one interpretation group: reading list, then word cards
  // (same-surface homographs collapsed), then the independent chars. Returns
  // the number of cards rendered.
  //
  // Called once per group, so it ACCUMULATES: wordStates and charGroups are
  // reset by renderCurrentView, not here, and the char regions are laid out
  // once at the end over every group. Each group gets its own top-chars box,
  // which is what keeps a dual view's cards from interleaving.
  // `preview` says this group is sharing the view with another, which is the
  // only thing that caps a reading list. Passed in rather than read back off
  // global state, so the rule stays a property of the CALL.
  function appendMatchCards(list, preview) {
    adoptCharData(list);

    var readings = [];
    var usedIns = [];
    var foundIns = [];
    var words = [];
    var responseChars = [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].kind === "reading") readings.push(list[i]);
      else if (list[i].kind === "usedin") usedIns.push(list[i]);
      else if (list[i].kind === "foundin") foundIns.push(list[i]);
      else if (list[i].kind === "word") words.push(list[i]);
      else if (list[i].kind === "char") {
        var ck = spellingKey(list[i]);
        if (ck) responseChars.push(ck);
      }
    }
    responseChars = uniqStrings(responseChars);

    // Group word matches by surface, preserving first-appearance order.
    var groups = [];
    var bySurface = Object.create(null);
    for (var w = 0; w < words.length; w++) {
      var key = nonEmptyString(words[w].surface) || nonEmptyString(words[w].canonical);
      if (!bySurface[key]) {
        bySurface[key] = [];
        groups.push(bySurface[key]);
      }
      bySurface[key].push(words[w]);
    }

    var count = 0;
    for (var u = 0; u < usedIns.length; u++) {
      var usedInCard = buildUsedInCard(usedIns[u]);
      if (usedInCard) {
        viewRoot.appendChild(usedInCard);
        count++;
      }
    }
    for (var f = 0; f < foundIns.length; f++) {
      var foundInCard = buildFoundInCard(foundIns[f]);
      if (foundInCard) {
        viewRoot.appendChild(foundInCard);
        count++;
      }
    }
    for (var r = 0; r < readings.length; r++) {
      var readingCard = buildReadingCard(readings[r], preview);
      if (readingCard) {
        viewRoot.appendChild(readingCard);
        count++;
      }
    }

    groups.forEach(function (group) {
      var surface = nonEmptyString(group[0].surface);
      var nativeGroup = claimNativeGroup(nonEmptyString(group[0].hangul));
      var nativeLeads = !!nativeGroup && isHedged(group);
      var leads = function (native) { return leadsWord(native.entries[0], surface); };
      // The lookup's order stands between a noun and the verbs it is a form
      // of: 가지 "kind" before 가다, but 죽다 before 죽지 "shoulder blade".
      var nounFirst = nativeLeads && viewNativeGroups.indexOf(nativeGroup) <
        viewNativeGroups.indexOf(viewNativeGroups.filter(leads)[0]);
      if (!nounFirst) count += appendNativeCards(leads);
      // LEAD RULE per word group: the best unflagged hanja spelling leads
      // exactly as today; a hedge-worthy group (every spelling rare or
      // lessCommon, hangul surface) with a native entry hands the lead to
      // the native card instead; without one the group's own order (the
      // worker sorts unflagged, lessCommon, rare) puts the best lessCommon
      // spelling ahead of the rare ones. HEDGE RETIREMENT falls out of the
      // native lead: the hedged word card is never built, so its banner
      // cannot render, and the Same sound row states what the banner used
      // to guess.
      if (nativeLeads) {
        group.forEach(function (m) {
          uniqStrings(asArray(m.chars)).forEach(function (ch) {
            nativeOwnedChars[ch] = true;
          });
        });
        viewRoot.appendChild(buildNativeCard(nativeGroup.word, nativeGroup.entries, group));
        count++;
        if (nounFirst) count += appendNativeCards(leads);
        return;
      }
      var state = {
        items: group, index: 0, card: null, body: null, chips: [],
        natives: nativeGroup ? nativeGroup.entries : [],
        partsBox: null, partsList: null,
        componentsBox: null, componentList: null
      };
      wordStates.push(state);
      viewRoot.appendChild(buildWordGroupCard(state));
      count++;
    });

    // What the text has ahead of a character on its own (하늘 山). With two
    // readings of one query there is no telling whose it is: it goes last.
    if (!preview) {
      count += appendNativeCards(function (native) { return !!native.entries[0].before; });
    }

    // Char matches the response returned for a reason OTHER than being a
    // component of some word's first spelling (rules 3/3b) — i.e. unmatched
    // characters. Only these keep a top-level card when a spelling is swapped
    // away. A char that is both a component and independently selected is
    // deduped by the service worker; the component group wins (see notes).
    var isComponent = Object.create(null);
    wordStates.forEach(function (state) {
      uniqStrings(asArray(state.items[0].chars)).forEach(function (ch) {
        isComponent[ch] = true;
      });
    });

    var box = el("div", "top-chars");
    viewRoot.appendChild(box);
    charGroups.push({
      chars: responseChars.filter(function (ch) {
        return !isComponent[ch] && !nativeOwnedChars[ch];
      }),
      cardEls: Object.create(null),
      box: box
    });

    return count;
  }

  /* ------------------------------------------------------------------ *
   * Navigation: a stack of views presented as a breadcrumb trail
   * ------------------------------------------------------------------ */

  /* ---- view identity -------------------------------------------------- *
   * A view's key is what it is ABOUT: one word, one character, one syllable
   * list, one used-in list. Navigation compares keys so that arriving at a
   * level already in the trail re-enters it instead of stacking a duplicate
   * (the 學生 › 學生 › 學生 report). A view showing several independent things
   * — a mixed sentence, a word plus unrelated characters — has no identity at
   * all: pushing a genuinely new view is much cheaper than wrongly collapsing
   * two different ones, so anything ambiguous returns null.
   * --------------------------------------------------------------------- */
  function viewKey(matches) {
    var list = usableMatches(matches);
    if (!list.length) return null;

    var usedIns = [], foundIns = [], readings = [], words = [], chars = [];
    list.forEach(function (m) {
      if (m.kind === "usedin") usedIns.push(m);
      else if (m.kind === "foundin") foundIns.push(m);
      else if (m.kind === "reading") readings.push(m);
      else if (m.kind === "word") words.push(m);
      else if (m.kind === "char") chars.push(m);
    });

    if (list.length === 1 && usedIns.length === 1) {
      var listWord = nonEmptyString(usedIns[0].word);
      return listWord ? "usedin:" + listWord : null;
    }
    if (list.length === 1 && readings.length === 1) {
      var syllable = nonEmptyString(readings[0].surface) ||
        nonEmptyString(readings[0].eum);
      return syllable ? "reading:" + syllable : null;
    }
    if (usedIns.length || readings.length) return null;   // mixed: no identity

    if (words.length) {
      // Homographs share one surface and render as ONE card, so they are still
      // a single target; two different surfaces are two cards and are not.
      var surfaces = uniqStrings(words.map(function (m) {
        return nonEmptyString(m.surface) || nonEmptyString(m.canonical);
      }));
      if (surfaces.length !== 1) return null;
      // Only the first spelling contributes component char cards (rule 3b);
      // any char card beyond those is an independent card on screen.
      var isComponent = Object.create(null);
      uniqStrings(asArray(words[0].chars)).forEach(function (ch) {
        isComponent[ch] = true;
      });
      var independent = chars.filter(function (m) {
        return !isComponent[spellingKey(m)];
      });
      if (independent.length) return null;
      // The canonical, never the surface: a hangul-sourced 학생 view and a
      // hanja 學生 navigation are the same view.
      var canonical = nonEmptyString(words[0].canonical) || surfaces[0];
      return canonical ? "word:" + canonical : null;
    }

    if (chars.length === 1) {
      var glyph = spellingKey(chars[0]);
      return glyph ? "char:" + glyph : null;
    }
    return null;
  }

  // Only the CURRENT view is protected from duplication. Arriving at a place
  // that is further back in the trail is still forward travel — 學生 › 學校 ›
  // 學生 is a legitimate descent, the same way browser history records a
  // revisit — so an ancestor match pushes normally rather than collapsing.
  function isCurrentView(key) {
    if (!key) return false;
    var top = viewStack[viewStack.length - 1];
    return !!top && top.key === key;
  }

  // Already-on-screen target: no push. Scroll back to the top and flash the
  // card head, the same orientation cue the eumhun chips use.
  function orientCurrentView() {
    if (!viewRoot) return;
    scrollPanelTo(0);
    if (prefersReducedMotion()) return;
    var card = viewRoot.querySelector(".card");
    if (!card) return;
    flashCard(card.querySelector(".head") ||
      card.querySelector(".reading-title") || card);
  }

  // Already here: orient instead of stacking a copy of this very view.
  function reenterCurrentView(key) {
    if (!isCurrentView(key)) return false;
    orientCurrentView();
    return true;
  }

  // A crumb names what the view IS, not the gesture that opened it: selecting
  // 学生 roots the trail as 學生 (the card's "学生 → 學生" note already records
  // what was highlighted). That is exactly the view's identity, so the label
  // falls straight out of the key. Reading lists keep their syllable — the 국
  // view is the homophone list, not a variant spelling of 國. Only a view with
  // no single canonical (a mixed selection) falls back to its surface text.
  function viewLabel(matches, fallback) {
    var key = viewKey(matches);
    if (key) {
      var cut = key.indexOf(":");
      var kind = key.slice(0, cut);
      if (kind === "word" || kind === "char" || kind === "reading") {
        return key.slice(cut + 1);
      }
    }
    var order = ["reading", "word", "char"];
    for (var k = 0; k < order.length; k++) {
      for (var i = 0; i < matches.length; i++) {
        var m = matches[i];
        if (m.kind !== order[k]) continue;
        var label = nonEmptyString(m.surface) || nonEmptyString(m.canonical) ||
          nonEmptyString(m.eum);
        if (label) return label;
      }
    }
    return nonEmptyString(fallback);
  }

  function saveCurrentViewState() {
    var view = viewStack[viewStack.length - 1];
    if (!view) return;
    view.scrollTop = scroller().scrollTop;
    view.selection = wordStates.map(function (state) { return state.index; });
    // The crumb names the spelling the reader chose, not the first one.
    wordStates.forEach(function (state) {
      var named = state.items.some(function (m) { return m.canonical === view.label; });
      if (named) view.label = state.items[state.index].canonical;
    });
  }

  /* ---- Breadcrumbs ------------------------------------------------------ *
   * Every level except the last jumps straight to that cached view.
   *
   * The trail renders in FULL and elides only when the row genuinely runs out
   * of width (a fixed depth cap used to hide levels while most of the row sat
   * empty). What survives is the root, as many trailing levels as fit, and
   * never fewer than the last two; the middle collapses behind one "…", which
   * is a button that expands the trail in place, so no level is ever
   * unreachable. The expansion lasts until the next navigation.
   *
   * The elided crumbs stay in the DOM, hidden. Re-fitting is then a matter of
   * unhiding and re-measuring, which is what makes widening the panel restore
   * the trail without a rebuild.
   * -------------------------------------------------------------------- */

  function buildCrumbs() {
    var bar = el("div", "crumbs");
    var last = viewStack.length - 1;
    if (crumbsExpanded) bar.classList.add("expanded");

    // Kept for fitCrumbs: it needs the pieces, not a DOM query per re-fit.
    var parts = { crumbs: [], seps: [], gap: null, gapSep: null };
    bar.hhCrumbs = parts;

    viewStack.forEach(function (view, idx) {
      if (idx > 0) {
        // The separator that PRECEDES this crumb, hidden whenever it is.
        var sep = el("span", "crumb-sep", "›");
        parts.seps.push(sep);
        bar.appendChild(sep);
      }
      var label = view.label || "?";
      var crumb;
      if (idx === last) {
        crumb = el("span", "crumb current", label);
        crumb.setAttribute("aria-current", "true");
      } else {
        crumb = el("button", "crumb", label);
        crumb.type = "button";
        crumb.addEventListener("click", function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          goToDepth(idx);
        });
      }
      parts.crumbs.push(crumb);
      bar.appendChild(crumb);

      // The "…" and its own separator live right after the root, so eliding
      // is only ever a matter of hiding, never of re-ordering.
      if (idx === 0 && last > 0) {
        var gap = el("button", "crumb-gap", "…");
        gap.type = "button";
        gap.setAttribute("aria-label", t("crumb.showAll", { COUNT: viewStack.length }));
        gap.addEventListener("click", function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          crumbsExpanded = true;
          refreshCrumbs();
          refreshLayout();
        });
        var gapSep = el("span", "crumb-sep", "›");
        parts.gap = gap;
        parts.gapSep = gapSep;
        bar.appendChild(gap);
        bar.appendChild(gapSep);
      }
    });
    return bar;
  }

  function showCrumb(node, on) {
    if (!node) return;
    if (on) node.removeAttribute("hidden");
    else node.setAttribute("hidden", "");
  }

  /**
   * Decide how much of the trail fits, and hide the rest.
   *
   * Deliberately arithmetic rather than iterative: every width is read in ONE
   * pass with the whole trail visible, and the answer is then computed, so a
   * deep trail costs one reflow instead of one per crumb dropped.
   */
  function fitCrumbs() {
    if (!viewRoot) return;
    var bar = viewRoot.querySelector(".crumbs");
    if (!bar || !bar.hhCrumbs) return;
    var parts = bar.hhCrumbs;
    var crumbs = parts.crumbs;
    var count = crumbs.length;

    // Expanded: the row wraps and shows everything, so there is nothing to fit.
    if (crumbsExpanded) {
      crumbs.forEach(function (c) { showCrumb(c, true); });
      parts.seps.forEach(function (s) { showCrumb(s, true); });
      showCrumb(parts.gap, false);
      showCrumb(parts.gapSep, false);
      return;
    }

    // WRITE: everything visible, so the widths read below are the natural ones
    // rather than whatever the last fit left behind.
    crumbs.forEach(function (c) { showCrumb(c, true); });
    parts.seps.forEach(function (s) { showCrumb(s, true); });
    showCrumb(parts.gap, true);
    showCrumb(parts.gapSep, true);

    // READ: one measurement pass, no writes in between.
    var style = getComputedStyle(bar);
    var available = bar.clientWidth -
      (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
    // No layout yet (the panel is still display:none): leave the full trail
    // rendered and let the next call, which has geometry, decide.
    if (!(available > 0)) {
      showCrumb(parts.gap, false);
      showCrumb(parts.gapSep, false);
      return;
    }
    var widths = crumbs.map(function (c) { return c.offsetWidth; });
    var sepW = parts.seps.length ? parts.seps[0].offsetWidth : 0;
    var gapW = parts.gap ? parts.gap.offsetWidth : 0;
    var cssGap = parseFloat(style.columnGap) || 0;

    // Width of the row for a given first-shown suffix index. `start` 0 means
    // the whole trail with no "…" at all.
    function widthFor(start) {
      var sum = 0;
      var items;
      var i;
      if (start === 0) {
        for (i = 0; i < count; i++) sum += widths[i];
        items = count;
      } else {
        sum = widths[0] + gapW;
        for (i = start; i < count; i++) sum += widths[i];
        items = 2 + (count - start);   // root, the "…", and the suffix
      }
      var seps = items - 1;
      // One css gap between every pair of adjacent elements, separators too.
      return sum + seps * sepW + (items + seps - 1) * cssGap;
    }

    var start = 0;
    if (widthFor(0) > available) {
      // Elide as little as possible: the smallest suffix start that fits.
      // `count - 2` keeps the last two, which is the floor whatever happens —
      // with fewer than four levels there is no middle to hide at all.
      for (start = 2; start <= count - 2; start++) {
        if (widthFor(start) <= available) break;
      }
      if (start > count - 2) start = count - 2;
      if (start < 2) start = 0;
    }

    // WRITE: apply the decision.
    var eliding = start > 0;
    showCrumb(parts.gap, eliding);
    showCrumb(parts.gapSep, eliding);
    for (var idx = 1; idx < count; idx++) {
      var on = !eliding || idx >= start;
      showCrumb(crumbs[idx], on);
      // seps[i] is the separator PRECEDING crumbs[i + 1].
      showCrumb(parts.seps[idx - 1], on);
    }
  }

  // Swaps just the nav bar, so expanding the trail keeps the cards below
  // (and their revealed compounds) exactly as they are.
  function refreshCrumbs() {
    if (!viewRoot) return;
    var current = viewRoot.querySelector(".crumbs");
    if (!current) return;
    viewRoot.replaceChild(buildCrumbs(), current);
  }

  // Renders whatever is at the top of the stack.
  function renderCurrentView() {
    ensureHost();
    var view = viewStack[viewStack.length - 1];
    if (!view) return 0;

    // The cards this bubble was anchored to are about to be thrown away.
    closeSaveBubble();

    // Any navigation re-collapses an expanded trail.
    crumbsExpanded = false;
    // Scope for the variant notes drawn while this view renders.
    currentSrcText = view.srcText || "";
    clearNode(panel);
    panel.lang = I18N ? I18N.language() : "en";
    panel.scrollTop = 0;
    viewRoot = el("div", "view");
    // Popup menu ADDENDUM: before the view, whose first row makes room for it.
    var menu = buildMenu();
    if (menu) panel.appendChild(menu);
    panel.appendChild(viewRoot);

    if (viewStack.length > 1) viewRoot.appendChild(buildCrumbs());

    // One group for an ordinary view, two when the query was ambiguous. The
    // per-group state the card builders accumulate into is reset here, once,
    // so appendMatchCards can simply be called per group.
    wordStates = [];
    charGroups = [];
    hybridCharCards = Object.create(null);
    viewNativeGroups = nativeGroupsFor(view);
    nativeOwnedChars = Object.create(null);
    helperNotesDrawn = Object.create(null);
    var count = 0;

    // A pushed native view (Same sound drill, or a whole-lookup native lead)
    // is exactly one card: the native entry, with its hanja spellings as its
    // own Same sound rows. Nothing else the response held renders here.
    if (view.nativeLead === true) {
      if (viewNativeGroups.length) {
        var lead = viewNativeGroups[0];
        lead.claimed = true;
        viewRoot.appendChild(buildNativeCard(lead.word, lead.entries, view.matches));
        count++;
      }
      pendingScrollTop = view.scrollTop || 0;
      return count;
    }

    var groups = (view.groups && view.groups.length)
      ? view.groups
      : [{ interpretation: null, matches: view.matches }];
    // Reading-and-word ADDENDUM (2026-11-03): a view that is reading lists and
    // nothing else (말 selected) shows the syllable's native cards above them,
    // but those the worker says are seldom meant (방 "dragnet") stay below.
    if (groups.length === 1 && readingsOnly(groups[0].matches)) {
      count += appendNativeCards(function (group) { return group.entries[0].hanjaFirst !== true; });
    }
    groups.forEach(function (group) {
      if (groups.length > 1 && group.interpretation) {
        var divider = buildGroupDivider(group.interpretation);
        if (divider) viewRoot.appendChild(divider);
      }
      count += appendMatchCards(group.matches, groups.length > 1);
    });
    // Char regions are laid out ONCE across every group, so a glyph both
    // interpretations turned up renders a single card.
    count += renderCharRegions();

    // Native entries no word group claimed: standalone native cards, which is
    // how 하늘 renders where today nothing renders at all.
    count += appendNativeCards();

    // Embed, hanja scope: the cross-scope hint rides at the end of the root
    // view (alone under the shell's empty seal when nothing else rendered).
    // Counted as content so an otherwise empty view stays on screen for it.
    if (view.scopeHint > 0) {
      viewRoot.appendChild(buildScopeHint(view.scopeHint));
      count++;
    }

    // Restore the spelling that was selected when we left this view.
    if (view.selection && view.selection.length) {
      var changed = false;
      wordStates.forEach(function (state, i) {
        var idx = view.selection[i];
        if (typeof idx === "number" && idx > 0 && idx < state.items.length) {
          state.index = idx;
          changed = true;
        }
      });
      if (changed) {
        wordStates.forEach(syncWordCard);
        renderCharRegions();
      }
    }

    // Deferred: the panel may not have layout yet (see applyPendingScroll).
    pendingScrollTop = view.scrollTop || 0;
    return count;
  }

  // The native groups nothing has claimed, as standalone cards in group order:
  // those `wanted` picks, or all of them.
  function appendNativeCards(wanted) {
    var count = 0;
    viewNativeGroups.forEach(function (group) {
      if (group.claimed || (wanted && !wanted(group))) return;
      group.claimed = true;
      viewRoot.appendChild(buildNativeCard(group.word, group.entries, []));
      count++;
    });
    return count;
  }

  // True when a match list holds reading lists and nothing else.
  function readingsOnly(matches) {
    var list = usableMatches(matches);
    return list.length > 0 && list.every(function (m) { return m.kind === "reading"; });
  }

  // One ticket per drill-down. An answer may land only while its ticket is
  // the newest and the popup session is the one it was asked in: tapping a
  // crumb or a second row cancels the first row's still-unanswered request.
  var navSeq = 0;

  function navTicket() {
    var session = requestSeq;
    var mine = ++navSeq;
    return function () { return session === requestSeq && mine === navSeq; };
  }

  function goToDepth(index) {
    if (index < 0 || index >= viewStack.length - 1) return; // last = current
    navSeq++;
    saveCurrentViewState();
    viewStack.length = index + 1;
    renderCurrentView();
    refreshLayout();
  }

  // Cached lookups: every drill-down and spelling swap goes through here, so
  // revisiting anything in this popup session never hits the service worker.
  function fetchLookup(text) {
    if (Object.prototype.hasOwnProperty.call(lookupCache, text)) {
      return Promise.resolve(lookupCache[text]);
    }
    return sendLookup(text).then(function (response) {
      // Only successful responses are cached, so a transient failure can retry.
      if (response && response.ok === true) lookupCache[text] = response;
      return response;
    });
  }

  // Descend one level. Every drill-down goes through here, so the breadcrumb,
  // the saved scroll offset and the fade-in stay consistent.
  function pushView(view) {
    if (reenterCurrentView(view.key)) return;
    saveCurrentViewState();
    viewStack.push({
      key: view.key || null, label: view.label, matches: view.matches,
      native: asArray(view.native),
      nativeLead: view.nativeLead === true,
      srcText: viewSourceText(view.matches, view.srcText),
      // A drill-down was looked up with the row's target; a list view (used-in,
      // part-of) with nothing, and is never re-requested.
      query: nonEmptyString(view.srcText),
      scrollTop: 0, selection: null
    });
    renderCurrentView();
    refreshLayout();
  }

  // Every nav row — compounds, component words, used-in entries, reading rows,
  // chip fallbacks — lands here, so the cycle guard covers all of them at once.
  function navigateTo(text) {
    var target = nonEmptyString(text);
    if (!target) return;

    // Rows navigate by canonical spelling, so "am I already here?" is usually
    // answerable before asking the worker anything.
    if (reenterCurrentView("word:" + target) ||
        reenterCurrentView("char:" + target)) return;

    var current = navTicket();
    fetchLookup(target).then(function (response) {
      if (!current()) return;                 // dismissed or superseded
      if (!response || response.ok !== true) return;  // keep the current view
      var list = usableMatches(response.matches);
      var natives = nativeRenderOn() ? nativeEntriesOf(response) : [];
      if (!list.length && !natives.length) return;
      // Whole-view lead rule first: a hedged group with a native entry, or a
      // native-only hit, opens as the native card under its hangul key.
      var nativeView = nativeLeadView(list, natives, target);
      if (nativeView) {
        if (reenterCurrentView(nativeView.key)) return;
        pushView(nativeView);
        return;
      }
      // Authoritative check: a variant surface (学生) only resolves to its
      // canonical key once the worker has answered.
      var key = viewKey(list);
      if (reenterCurrentView(key)) return;
      pushView({
        key: key, label: viewLabel(list, target), matches: list,
        native: natives,
        srcText: target                 // this view was looked up from the row
      });
    });
  }

  /* ---- The word head's hangul ------------------------------------------ *
   * A hangul with more than one hanja spelling is its OWN view: the selector
   * IS the point of the click, so it gets an identity of its own —
   * "hangul:사과" — instead of collapsing onto whichever spelling happens to
   * sort first. Two things would otherwise swallow it: viewKey resolves a
   * multi-spelling lookup to the first spelling's word view, and the
   * orient-in-place rule then recognises the card you are already standing on.
   * Between them, the other spellings were unreachable from a drill-down.
   * -------------------------------------------------------------------- */

  // The distinct hanja spellings a lookup turned up for exactly this hangul.
  function hangulSpellings(matches, hangul) {
    return uniqStrings(usableMatches(matches).filter(function (m) {
      return m.kind === "word" && nonEmptyString(m.surface) === hangul;
    }).map(spellingKey));
  }

  // Asked of what the current view SHOWS, not of what it is called: a root
  // hangul search renders this very selector but is keyed by its first
  // spelling, so comparing keys alone would miss it and push a copy.
  function showingSpellingsOf(hangul) {
    var top = viewStack[viewStack.length - 1];
    if (!top) return false;
    if (top.key === "hangul:" + hangul) return true;
    return hangulSpellings(top.matches, hangul).length > 1;
  }

  function navigateToHangul(text) {
    var target = nonEmptyString(text);
    if (!target) return;
    // Re-clicking the selector orients, exactly as any other re-click does.
    if (showingSpellingsOf(target)) {
      orientCurrentView();
      return;
    }

    var current = navTicket();
    fetchLookup(target).then(function (response) {
      if (!current()) return;
      if (!response || response.ok !== true) return;
      var list = usableMatches(response.matches);
      var natives = nativeRenderOn() ? nativeEntriesOf(response) : [];
      if (!list.length && !natives.length) return;
      if (hangulSpellings(list, target).length > 1) {
        // The hangul itself is the identity, and the crumb names it.
        pushView({
          key: "hangul:" + target, label: target, matches: list,
          native: natives, srcText: target
        });
        return;
      }
      // Whole-view lead rule, exactly as navigateTo applies it.
      var nativeView = nativeLeadView(list, natives, target);
      if (nativeView) {
        if (reenterCurrentView(nativeView.key)) return;
        pushView(nativeView);
        return;
      }
      // One spelling: an ordinary word view, under the ordinary orient rule.
      var key = viewKey(list);
      if (reenterCurrentView(key)) return;
      pushView({
        key: key, label: viewLabel(list, target), matches: list,
        native: natives, srcText: target
      });
    });
  }

  // Swap the visible spelling. The body and parts update instantly; char cards
  // follow as soon as their data is known (usually already cached).
  function selectSpelling(state, index) {
    if (index === state.index || index < 0 || index >= state.items.length) return;
    state.index = index;
    syncWordCard(state);
    renderCharRegions();
    refreshLayout();
    fetchSpellingChars(state);
  }

  // The answer to a hangul has the characters of its first spelling only.
  function fetchSpellingChars(state) {
    var index = state.index;
    var needed = uniqStrings(asArray(state.items[index].chars)).filter(function (ch) {
      return !charDataIndex[ch];
    });
    if (!needed.length) return;

    // Snapshot the view token: dismissing the popup or making a new selection
    // bumps it and cancels this swap.
    var seq = requestSeq;
    Promise.all(needed.map(fetchLookup)).then(function (responses) {
      if (seq !== requestSeq) return;
      var before = Object.keys(charDataIndex).length;
      responses.forEach(function (response) {
        if (!response || response.ok !== true) return;
        adoptCharData(response.matches);
      });
      if (Object.keys(charDataIndex).length === before) return; // nothing new
      if (state.index !== index) return;                        // another chip won
      syncWordCard(state);
      renderCharRegions();
      refreshLayout();
    });
  }

  /* ------------------------------------------------------------------ *
   * Positioning
   * ------------------------------------------------------------------ */

  // Frames ADDENDUM: a frame can be taller than the window (a Naver cafe post
  // is one long frame that the page around it scrolls), so its own viewport
  // does not say what the reader can see. The browser does, through an
  // IntersectionObserver, a frame of animation later: measureInView stores
  // the visible box and resolves. Null means the whole viewport.
  var IN_VIEW_WAIT = 150;
  var inView = null;

  function measureInView() {
    if (!IN_FRAME || typeof IntersectionObserver !== "function") return Promise.resolve();
    return new Promise(function (resolve) {
      var observer = new IntersectionObserver(function (entries) {
        finish(entries[entries.length - 1]);
      });
      var timer = setTimeout(finish, IN_VIEW_WAIT);
      function finish(entry) {
        clearTimeout(timer);
        observer.disconnect();
        inView = entry && entry.isIntersecting ? visibleBox(entry) : null;
        resolve();
      }
      observer.observe(document.documentElement);
    });
  }

  // The visible part of the page is also cut off where the page itself ends,
  // which hides nothing: only a cut inside the page is the window's edge.
  function visibleBox(entry) {
    var seen = entry.intersectionRect;
    var page = entry.boundingClientRect;
    var viewport = viewportSize();
    return {
      left: seen.left > Math.max(page.left, 0) + 1 ? seen.left : 0,
      top: seen.top > Math.max(page.top, 0) + 1 ? seen.top : 0,
      right: seen.right < Math.min(page.right, viewport.w) - 1 ? seen.right : viewport.w,
      bottom: seen.bottom < Math.min(page.bottom, viewport.h) - 1 ? seen.bottom : viewport.h
    };
  }

  // rect is in viewport coordinates (position: fixed uses the same frame).
  // The height the panel would take if nothing were in its way. Read from the
  // content, so a cap from an earlier placement does not count as the answer.
  function wantedHeight(viewport) {
    if (userSized) return panel.getBoundingClientRect().height || 0;
    return Math.min(panel.scrollHeight + panel.offsetHeight - panel.clientHeight,
      DEFAULT_MAX_H, viewport.h - 2 * VIEWPORT_MARGIN);
  }

  function positionAt(rect) {
    var viewport = viewportSize();
    var box = inView || { left: 0, top: 0, right: viewport.w, bottom: viewport.h };
    var minLeft = box.left + VIEWPORT_MARGIN;
    var minTop = box.top + VIEWPORT_MARGIN;
    var maxRight = box.right - VIEWPORT_MARGIN;
    var maxBottom = box.bottom - VIEWPORT_MARGIN;

    // Vertical: below by default, above when only that side has the room, and
    // on the roomier side, made shorter, when neither has. The selected word
    // stays in sight. A size the user dragged is left alone.
    var h = wantedHeight(viewport);
    var below = maxBottom - (rect.bottom + GAP);
    var above = rect.top - GAP - minTop;
    var goAbove = h > below && (h <= above || above > below);
    var room = Math.floor(goAbove ? above : below);
    var shorten = !userSized && h > room && room >= MIN_BESIDE_H;
    if (!userSized) {
      if (shorten) panel.style.setProperty("max-height", room + "px");
      else panel.style.removeProperty("max-height");
    }

    var size = panel.getBoundingClientRect();
    var w = size.width || 340;
    h = size.height || 0;

    var top = goAbove ? rect.top - GAP - h : rect.bottom + GAP;
    if (h > room) top = maxBottom - h;
    // Final clamp: the anchor rect can itself sit outside the viewport (e.g. a
    // selection left over from before a programmatic scroll), so never let the
    // popup escape. When it is taller than the viewport, pin to the top.
    if (top + h > maxBottom) top = maxBottom - h;
    if (top < minTop) top = minTop;

    // Horizontal: left-align to the selection, clamped to the viewport.
    var left = rect.left;
    if (left + w > maxRight) left = maxRight - w;
    if (left < minLeft) left = minLeft;

    styleHost("left", Math.round(left) + "px");
    styleHost("top", Math.round(top) + "px");
  }

  // Re-anchor after the content (and therefore the height) changed in place —
  // spelling swap, drill-down, crumb jump. Keeps the popup glued to the
  // original selection throughout the whole descent.
  function reposition() {
    // Single choke point for every in-place re-anchor (spelling swap,
    // drill-down, crumb jump, resize settle): in embed there is nothing to
    // anchor to, so they all become no-ops here rather than at each call site.
    if (IS_EMBED) return;
    if (!visible || !anchorRect) return;
    if (!IN_FRAME) {
      positionAt(anchorRect);
      return;
    }
    // The page around the frame may have scrolled since the last measure.
    measureInView().then(function () {
      if (visible && anchorRect) positionAt(anchorRect);
    });
  }

  function showAt(rect, matches, srcText, interpretations, nativeMatches) {
    ensureHost();
    var list = usableMatches(matches);
    // Native entries render only where the render gate is open; elsewhere the
    // array is empty and every native code path below is inert.
    var natives = nativeRenderOn() ? normalizeNativeMatches(nativeMatches) : [];
    // Split before anything filters the array: `start` indexes the raw one.
    var groups = interpretationGroups(matches, interpretations);
    var ambiguous = groups.length > 1;
    // An ambiguous query has no single canonical to name itself by, so the
    // view IS the typed text — the trail reads "su › 女" whichever group the
    // reader descended from, and neither reading is asserted over the other.
    var typed = nonEmptyString(srcText);
    // Embed hanja scope only: searchFor parks the hint count here right
    // before calling in, and the root view carries it from then on, so a
    // crumb-back to the root re-renders the hint too.
    var scopeHint = embedHintCount;
    embedHintCount = 0;
    resetSession();
    // Whole-view lead rule: a selection that IS a hedged homograph group with
    // a native entry (사랑), or a native-only hit (하늘), roots the trail as
    // the native card under its own hangul key and label.
    var nativeView = ambiguous ? null : nativeLeadView(list, natives, typed);
    viewStack = [nativeView ? {
      key: nativeView.key,
      label: nativeView.label,
      matches: nativeView.matches,
      native: nativeView.native,
      nativeLead: true,
      srcText: viewSourceText(list, srcText),
      query: typed,
      scrollTop: 0, selection: null
    } : {
      key: (ambiguous && typed) ? "typed:" + typed : viewKey(list),
      // Deconjugation ADDENDUM: a view with nothing but native cards (사는
      // resolving to 살다 and 사다) has no match to name itself by, so the
      // crumb is the surface itself. Every other root view names itself
      // from its matches exactly as before.
      label: (ambiguous && typed) ? typed : viewLabel(list, typed),
      matches: list,
      native: natives,
      groups: groups,
      scopeHint: scopeHint,
      // The selection itself: the root view is the one place a highlighted
      // variant glyph is guaranteed to belong.
      srcText: viewSourceText(list, srcText),
      // The text this view was looked up with, for a re-request.
      query: typed,
      scrollTop: 0, selection: null
    }];
    var count = renderCurrentView();
    if (!count) {
      hide();
      return false;
    }
    anchorRect = rect;
    placeHost();
    // Make it measurable but not visible, measure, place, then reveal.
    dressHost();
    styleHost("visibility", "hidden");
    styleHost("display", "block");
    raiseHost();
    // Trail width, clamp overflow and scrollTop all need the popup to have
    // layout, which is what the measurable-but-invisible step above buys.
    fitCrumbs();
    syncClamps();
    applyPendingScroll();
    if (!IS_EMBED) positionAt(rect);
    styleHost("visibility", "visible");
    visible = true;
    if (!IS_EMBED && !hostIntact()) {
      hide();
      return false;
    }
    watchHost();
    followStorage(true);
    // Recent lookups ADDENDUM: the root view's first card.
    recordRecent(viewStack[0]);
    return true;
  }

  /* ------------------------------------------------------------------ *
   * Selection handling
   * ------------------------------------------------------------------ */

  var lastPointer = null; // fallback anchor when the range has no usable rect

  function selectionRect(range) {
    var rect = range.getBoundingClientRect();
    if (rect && (rect.width > 0 || rect.height > 0)) return rect;
    var rects = range.getClientRects();
    if (rects && rects.length) {
      for (var i = 0; i < rects.length; i++) {
        if (rects[i].width > 0 || rects[i].height > 0) return rects[i];
      }
    }
    if (lastPointer) {
      return {
        left: lastPointer.x, right: lastPointer.x,
        top: lastPointer.y, bottom: lastPointer.y,
        width: 0, height: 0
      };
    }
    return null;
  }

  // Text taken from the page, in composed form, the one the dictionary has.
  // Every text the popup looks up comes through here.
  function pageText(raw) {
    return String(raw).normalize("NFC");
  }

  function readSelection() {
    var sel;
    try {
      sel = window.getSelection();
    } catch (e) {
      return null;
    }
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    var text = pageText(sel.toString()).trim();
    if (!text) return null;
    if (text.length > MAX_SELECTION_CHARS) return null;
    if (!HAN_RE.test(text) && !HANGUL_RE.test(text)) return null;
    var range;
    try {
      range = sel.getRangeAt(0);
    } catch (e2) {
      return null;
    }
    var rect = selectionRect(range);
    if (!rect) return null;
    return { text: text, next: wordAfter(range.endContainer, range.endOffset), rect: rect };
  }

  // Everyday words ADDENDUM: the word of hangul that follows a place in the
  // page's text with only a space between, or "". It tells 수도 있다 from 수도
  // "capital". On Windows a double click selects the space too, so the place
  // is moved back to the end of the word.
  function wordAfter(node, offset) {
    if (!node || node.nodeType !== 3) return "";
    var end = node.data.slice(0, offset).trimEnd().length;
    var found = NEXT_WORD_RE.exec(node.data.slice(end, end + MAX_SELECTION_CHARS));
    return found ? pageText(found[1]) : "";
  }

  function sendToWorker(payload) {
    return new Promise(function (resolve) {
      var settled = false;
      function done(value) {
        if (settled) return;
        settled = true;
        resolve(value);
      }
      var maybePromise;
      try {
        // Callback form works in both MV3 and the test stub; when a callback is
        // supplied Chrome returns undefined rather than a promise.
        maybePromise = RUNTIME.sendMessage(payload, function (response) {
          // Reading lastError clears the "Unchecked runtime.lastError" warning
          // that appears when no receiver is registered yet.
          if (HAS_CHROME_RUNTIME && globalThis.chrome.runtime.lastError) {
            done(null);
            return;
          }
          done(response || null);
        });
      } catch (e) {
        // "Extension context invalidated" (reload/update) and friends.
        done(null);
        return;
      }
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(function (response) { done(response || null); }, function () { done(null); });
      }
    });
  }

  // `interpret` rides along ONLY when a typed entry point asked for it. Every
  // other caller here — navigateTo, fetchLookup, the spelling swap, the
  // compound and used-in fetches — leaves it off, which is the input-channel
  // rule: internal navigation is always a literal lookup.
  // `at` comes from an Alt+click on hanja: which character of `text` it hit.
  // `next` is the word after it on the page (wordAfter), absent when there is none.
  function sendLookup(text, interpret, at, next) {
    var message = { type: "lookup", text: text };
    if (interpret === true) message.interpret = true;
    if (typeof at === "number") message.at = at;
    if (next && nativeRequestOn()) message.next = next;
    // Toggle off, the field is ABSENT, not false: unflagged requests must be
    // byte-identical to today's, and only flagged ones may touch native.json.
    if (nativeRequestOn()) message.native = true;
    // The readings toggles ride the same rule: off means absent, and only a
    // flagged request may touch sino.json.
    if (sinoRequestOn()) message.sino = true;
    return sendToWorker(koRequest(message));
  }

  // The language rides every dictionary request the same way: under 한국어
  // the message carries ko:true, under English the field is absent, so the
  // request is byte-identical to today's and only a flagged one may touch
  // ko.json. Row fetches join here so their rows carry Korean senses too.
  function koRequest(message) {
    if (koRequestOn()) message.ko = true;
    return message;
  }

  // The char's COMPLETE compound index, joined by the service worker. Fetched
  // at most once per character per popup session; a failure resolves to null
  // and is NOT cached, so the control can simply be pressed again.
  function fetchCompounds(char) {
    if (compoundsCache && Object.prototype.hasOwnProperty.call(compoundsCache, char)) {
      return Promise.resolve(compoundsCache[char]);
    }
    if (compoundsPending && compoundsPending[char]) return compoundsPending[char];
    var promise = sendToWorker(koRequest({ type: "compounds", char: char })).then(function (response) {
      if (compoundsPending) delete compoundsPending[char];
      if (!response || response.ok !== true || !Array.isArray(response.compounds)) return null;
      var list = response.compounds.filter(function (c) {
        return c && typeof c === "object";
      });
      if (compoundsCache) compoundsCache[char] = list;
      return list;
    });
    if (compoundsPending) compoundsPending[char] = promise;
    return promise;
  }

  // The larger words containing this one. Same caching contract as the
  // compound index: one request per word per popup session, failures resolve
  // to null and are not cached so the disclosure row can simply be re-pressed.
  function fetchUsedIn(word) {
    if (usedInCache && Object.prototype.hasOwnProperty.call(usedInCache, word)) {
      return Promise.resolve(usedInCache[word]);
    }
    if (usedInPending && usedInPending[word]) return usedInPending[word];
    var promise = sendToWorker(koRequest({ type: "usedIn", word: word })).then(function (response) {
      if (usedInPending) delete usedInPending[word];
      if (!response || response.ok !== true || !Array.isArray(response.words)) return null;
      var list = response.words.filter(function (w) {
        return w && typeof w === "object";
      });
      if (usedInCache) usedInCache[word] = list;
      return list;
    });
    if (usedInPending) usedInPending[word] = promise;
    return promise;
  }

  // The characters this one is a part of. Same caching contract as the used-in
  // list: one request per char per popup session, failures resolve to null and
  // are not cached, so the row can simply be pressed again.
  function fetchFoundIn(char) {
    if (foundInCache && Object.prototype.hasOwnProperty.call(foundInCache, char)) {
      return Promise.resolve(foundInCache[char]);
    }
    if (foundInPending && foundInPending[char]) return foundInPending[char];
    var promise = sendToWorker(koRequest({ type: "foundIn", char: char })).then(function (response) {
      if (foundInPending) delete foundInPending[char];
      if (!response || response.ok !== true || !Array.isArray(response.chars)) return null;
      var list = response.chars.filter(function (c) {
        return c && typeof c === "object";
      });
      if (foundInCache) foundInCache[char] = list;
      return list;
    });
    if (foundInPending) foundInPending[char] = promise;
    return promise;
  }

  // The selection the popup last answered, as its range ends and text. A key
  // or click that leaves it as it was is not a new selection: after Escape,
  // Down scrolls the page and must not bring the popup back. The page's
  // selectionchange clears it, so selecting the same word again looks it up.
  var answeredSelection = null;

  function selectionMark(sel) {
    var live = window.getSelection();
    return live ? [live.anchorNode, live.anchorOffset, live.focusNode, live.focusOffset, sel.text] : null;
  }

  function sameMark(a, b) {
    return !!a && !!b && a.every(function (part, i) { return part === b[i]; });
  }

  // Frames ADDENDUM: no room for a card in a button or a banner.
  function roomForPopup() {
    if (!IN_FRAME) return true;
    var room = viewportSize();
    return room.w >= MIN_FRAME_W && room.h >= MIN_FRAME_H;
  }

  // Alt+click ADDENDUM: the run of hanja or of hangul at a point of the
  // window, or null. It is read from the page's text rather than from a
  // selection, so it works on pages that block selecting.
  function runAtPoint(x, y) {
    var el = document.elementFromPoint(x, y);
    var range = document.createRange();
    // The line box of node.data[from..to) under the point, if there is one.
    function boxOf(node, from, to) {
      range.setStart(node, from);
      range.setEnd(node, to);
      return Array.prototype.find.call(range.getClientRects(), function (r) {
        return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
      });
    }
    var node = el && el.firstChild;
    while (node && !(node.nodeType === 3 && boxOf(node, 0, node.length))) node = node.nextSibling;
    if (!node) return null;
    // Halve the text until one character is left under the point.
    var from = 0;
    var to = node.length;
    while (to - from > 1) {
      var mid = (from + to) >> 1;
      if (boxOf(node, from, mid)) to = mid;
      else from = mid;
    }
    var start = Math.max(0, from - MAX_SELECTION_CHARS);
    var runs = node.data.slice(start, from + MAX_SELECTION_CHARS).matchAll(RUN_RE);
    for (var run of runs) {
      var into = from - start - run.index;
      if (into < 0 || into >= run[0].length) continue;
      return {
        text: pageText(run[0]),
        at: HAN_RE.test(run[0]) ? Array.from(run[0].slice(0, into + 1)).length - 1 : null,
        next: wordAfter(node, start + run.index + run[0].length),
        rect: boxOf(node, start + run.index, start + run.index + run[0].length),
        node: el
      };
    }
    return null;
  }

  function handleSelection() {
    if (!roomForPopup()) return;
    var sel = readSelection();
    if (!sel) {
      hide();
      return;
    }
    var mark = selectionMark(sel);
    if (sameMark(mark, answeredSelection)) return;
    answeredSelection = mark;
    lookUp(sel);
  }

  // Look a text of the page up and show the popup beside it. `found` is what
  // readSelection or runAtPoint returned.
  function lookUp(found) {
    clickedNode = found.node || null;
    var seq = ++requestSeq;
    withSettings(function () {
      // Popup off per site ADDENDUM: on a site the reader turned off,
      // selecting text does nothing at all, not even a lookup.
      if (seq !== requestSeq || popupOffHere()) return;
      wantLanguage();
      requestCards(found, seq);
    });
  }

  function requestCards(found, seq) {
    Promise.all([sendLookup(found.text, false, found.at, found.next), measureInView()]).then(function (answers) {
      var response = answers[0];
      if (seq !== requestSeq) return; // superseded by a newer selection
      if (!response || response.ok !== true) {
        hide();
        return;
      }
      // A native-only hit (하늘) has no Sino matches yet still renders a
      // card; with the toggle off the native side is always empty, so this
      // condition reads exactly as it did before.
      if (!asArray(response.matches).length &&
          !(nativeRenderOn() && nativeEntriesOf(response).length)) {
        hide();
        return;
      }
      // Re-read the rect: layout may have shifted while awaiting the response.
      var fresh = found.node ? null : readSelection();
      var text = nonEmptyString(response.word) || found.text;
      // A selection is never interpreted (readSelection requires Han or
      // Hangul, and this path sets no interpret flag), so there is nothing to
      // describe here in practice. Passing it through costs one argument and
      // beats depending on that.
      showAt(fresh && fresh.text === text ? fresh.rect : found.rect,
        response.matches, searchContext(response, text),
        response.interpretations, response.nativeMatches);
      // Seed the cache so drilling back into the original text is free. What
      // the next word had a say in is no answer for the text alone.
      if (lookupCache && !found.next) lookupCache[text] = response;
    });
  }

  /* ------------------------------------------------------------------ *
   * Events (all capture-phase so page handlers can't suppress them, and all
   * through listen(), so a page cannot make them)
   * ------------------------------------------------------------------ */

  var SELECTION_KEYS = {
    ArrowLeft: 1, ArrowRight: 1, ArrowUp: 1, ArrowDown: 1,
    Home: 1, End: 1, PageUp: 1, PageDown: 1
  };

  // Embed mode installs NONE of these: the popup page owns its own lifecycle,
  // so scrolling the results, clicking the input or pressing Escape must never
  // tear the panel down. Selection lookups are likewise the host page's call
  // (it drives searchFor instead).
  if (!IS_EMBED) {
    removeOldHost();

    // A press that began inside the popup (copying a gloss, dragging the
    // resize corner) belongs to the popup wherever the button comes up.
    var pressedInside = false;
    // Alt+click ADDENDUM: what the press is on, and whether the click that
    // follows is ours. That click must not follow or download a link.
    var altPress = null;
    var altClicked = false;

    listen(document, "selectionchange", function () {
      answeredSelection = null;
    }, true);

    // An Alt+click is decided on the spot, so the settings are read ahead of
    // it, each time the pointer comes in from outside: they are changed in the
    // sidebar or on another page.
    var settingsAsked = false;
    listen(window, "mouseover", function (e) {
      if (settingsAsked && e.relatedTarget) return;
      settingsAsked = true;
      readStoredSettings();
    }, true);

    listen(window, "mousedown", function (e) {
      pressedInside = eventInsidePopup(e);
      altPress = null;
      altClicked = false;
      if (pressedInside) return; // clicks inside must not dismiss
      if (visible) hide();
      // The page keeps the click where the popup is off, and while nobody
      // knows yet whether it is.
      if (e.altKey && e.button === 0 && roomForPopup() && settingsKnown && !popupOffHere()) {
        altPress = runAtPoint(e.clientX, e.clientY);
        lastPointer = { x: e.clientX, y: e.clientY };
      }
    }, true);

    listen(window, "mouseup", function (e) {
      var fromInside = pressedInside;
      pressedInside = false;
      if (fromInside || eventInsidePopup(e)) return;
      if (e.button !== 0) return; // a right click opens the page's menu
      // A press that moved is a drag, which selects.
      if (altPress && Math.abs(e.clientX - lastPointer.x) + Math.abs(e.clientY - lastPointer.y) < 5) {
        altClicked = true;
        lookUp(altPress);
        return;
      }
      lastPointer = { x: e.clientX, y: e.clientY };
      // Let the browser finish updating the selection first.
      setTimeout(handleSelection, 0);
    }, true);

    listen(window, "click", function (e) {
      if (!altClicked) return;
      altClicked = false;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, true);

    listen(window, "keyup", function (e) {
      if (eventInsidePopup(e)) return;
      var isSelectAll = (e.key === "a" || e.key === "A") && (e.ctrlKey || e.metaKey);
      // Escape is handled on keydown; ignoring it here stops the popup from
      // immediately reopening on the matching keyup.
      if (!SELECTION_KEYS[e.key] && !isSelectAll) return;
      setTimeout(handleSelection, 0);
    }, true);

    listen(window, "keydown", function (e) {
      if (e.key !== "Escape" && e.key !== "Esc") return;
      // A save bubble owns Escape while it is open: the key closes the bubble
      // and NOTHING else, so the popup behind it survives. A second Escape,
      // with no bubble left, dismisses the popup as it always did.
      if (saveBubbleIsOpen()) {
        e.stopPropagation();
        closeSaveBubble();
        return;
      }
      if (!visible) return;
      // The key closed the popup; a page's own lightbox or dialog stays open.
      e.preventDefault();
      e.stopPropagation();
      var before = focusBefore;
      var active = document.activeElement;
      var back = !active || active === host || active === document.body;
      hide();
      if (before && back && before.isConnected) before.focus({ preventScroll: true });
    }, true);

    // Capture phase catches scrolls in any scroller, not just the document.
    // Only one that moves the selected text dismisses: a chat log or a
    // carousel scrolling by itself elsewhere on the page does not.
    listen(window, "scroll", function (e) {
      if (!visible) return;
      if (eventInsidePopup(e)) return; // scrolling the popup's own list is fine
      var node = selectionNode();
      if (node && e.target && e.target.nodeType === 1 && !e.target.contains(node)) return;
      hide();
    }, true);

    listen(window, "resize", function () {
      if (visible) hide();
    }, true);

    listen(window, "pagehide", hide, true);

    // Frames ADDENDUM: a click in another frame of the page dismisses the
    // popup, as a click anywhere else on the page does, but its mousedown
    // stays in that frame. Here it shows as the window losing focus. Leaving
    // for another window or the sidebar keeps the popup.
    listen(window, "blur", function (e) {
      if (!visible || e.target !== window) return;
      setTimeout(function () {
        if (visible && focusWentToAnotherFrame()) hide();
      }, 0);
    }, true);
  }

  function focusWentToAnotherFrame() {
    var active = document.activeElement;
    if (active && (active.tagName === "IFRAME" || active.tagName === "FRAME")) return true;
    if (!IN_FRAME || document.hasFocus()) return false;
    try {
      return window.top.document.hasFocus();
    } catch (e) {
      return true; // a page from another site: no way to ask
    }
  }

  /* ------------------------------------------------------------------ *
   * Stored settings, and changes to what is stored
   *
   * This script is in every frame of every page, and the browser hands each
   * storage listener the whole record that changed: with a long list of saved
   * words and 40 frames, one press of a star froze the page for 0.2 s. So a
   * page frame reads the settings when the reader selects something, which is
   * always the current record, and listens only while its popup is up. The
   * sidebar is one page and listens from the start.
   *
   * Guarded all the way down: a bare harness page, or any host without the
   * extension's storage permission, has nothing to read or listen to.
   * ------------------------------------------------------------------ */

  var STORAGE = typeof chrome !== "undefined" && chrome && chrome.storage &&
    chrome.storage.local && typeof chrome.storage.local.get === "function" &&
    chrome.storage.onChanged &&
    typeof chrome.storage.onChanged.addListener === "function" ? chrome.storage : null;
  var settingsKnown = !STORAGE;   // false until the first read has answered

  function onStorageChange(changes, area) {
    // Only the records we consume, only the area the worker writes to.
    if (area !== "local" || !changes) return;
    // The worker is the single writer and writes whole normalized records, so
    // the change itself is the record and no re-read is needed.
    if (changes.okpSettings) adoptSettings(changes.okpSettings.newValue);
    // The saved record is a star's business; settings are not.
    if (changes.okpSaved) applySavedChange();
  }

  function followStorage(on) {
    if (!STORAGE) return;
    try {
      // Adding a listener twice adds it once.
      if (on) STORAGE.onChanged.addListener(onStorageChange);
      else STORAGE.onChanged.removeListener(onStorageChange);
    } catch (e) { /* the extension was reloaded under this page */ }
  }

  // Takes in the stored record and resolves to it, or to null: there is none,
  // or no answer. Local storage only, so it never wakes the worker.
  function readStoredSettings() {
    return new Promise(function (resolve) {
      if (!STORAGE) return resolve(null);
      try {
        STORAGE.local.get("okpSettings", function (got) {
          var failed = chrome.runtime && chrome.runtime.lastError;
          var record = !failed && got ? got.okpSettings : null;
          settingsKnown = true;
          adoptSettings(record);
          resolve(record || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  // Runs `then` with the current settings in place, at once where nothing is
  // stored. No record yet: the worker derives the first-run language from the
  // browser and persists it (SPEC), so ask it once.
  function withSettings(then) {
    if (!STORAGE) return then();
    readStoredSettings().then(function (record) {
      if (record) return null;
      return sendToWorker({ type: "settingsGet" }).then(function (response) {
        if (response && response.ok === true) adoptSettings(response.settings);
      });
    }).then(then);
  }

  if (IS_EMBED) {
    followStorage(true);
    withSettings(function () {});
  }

  /* ------------------------------------------------------------------ *
   * Embed API — the popup page's handle on the renderer.
   *
   * Gated on IS_EMBED alone, independently of the IS_STUB test hooks below:
   * the real popup page has a chrome.runtime and needs this, the embed test
   * harness has neither and needs both.
   * ------------------------------------------------------------------ */

  if (IS_EMBED) {
    // Inert stand-in for the selection rect. Nothing reads it (positionAt is
    // skipped in embed) — it exists so anchorRect keeps its shape.
    var EMBED_RECT = {
      left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0
    };

    // The one window listener embed installs. In the in-page popup a resize
    // dismisses the popup outright, so there is nothing to re-measure; here
    // the panel simply gets narrower or wider under a sidebar edge drag, and
    // the trail has to be re-fitted to it. Debounced: a drag is a stream of
    // these.
    var embedResizeTimer = null;
    window.addEventListener("resize", function () {
      if (embedResizeTimer) clearTimeout(embedResizeTimer);
      embedResizeTimer = setTimeout(function () {
        embedResizeTimer = null;
        if (visible) refreshLayout();
      }, RESIZE_DEBOUNCE);
    });

    globalThis.__okpyeonEmbedApi = {
      // The container must already be in the document: ensureHost appends into
      // it immediately and the first render measures inside it.
      // `options.onScopeChange(scope)` is the shell's notifier: invoked
      // exactly when a cross-scope hint tap switches the render scope, never
      // for a scope the shell itself passed to searchFor.
      mount: function (container, options) {
        if (!container || container.nodeType !== 1) {
          throw new TypeError("okpyeon embed: mount() needs an element");
        }
        if (!container.isConnected) {
          throw new Error("okpyeon embed: mount() container is not in the document");
        }
        if (embedContainer) return false; // single mount; later calls are no-ops
        embedContainer = container;
        if (options && typeof options.onScopeChange === "function") {
          embedOnScopeChange = options.onScopeChange;
        }
        ensureHost();
        return true;
      },

      // Structurally a twin of handleSelection: bump the request sequence,
      // ask the worker, drop stale answers, render. Deliberately NOT built on
      // fetchLookup — that is the per-session drill-down cache, which is reset
      // by the very render this path performs.
      // `options.interpret` opts this search into the two interpreters. It is
      // the CALLER's to set, per the input-channel rule: only free-typed input
      // (the shell's typed path, the omnibox, ?q=, the pending query) may
      // interpret. Absent means literal, so every programmatic search — a
      // saved row, the wordmark, anything internal — stays literal by default.
      // `options.native` flags the underlying request; `options.scope`
      // ("hanja" | "all", default "hanja", meaningful only when native is
      // true) is a RENDER-side filter. Hanja scope renders exactly today's
      // results and appends the cross-scope hint when native matches exist;
      // tapping the hint re-renders this same response in All scope with no
      // new lookup and fires onScopeChange("all").
      searchFor: function (text, options) {
        var query = typeof text === "string" ? text.trim() : "";
        var interpret = !!(options && options.interpret);
        embedNative = !!(options && options.native);
        // `options.sino` picks the readings languages for this session's
        // requests and cards: true for both, {ja, zh} individually.
        embedSino = normalizeSinoOption(options && options.sino);
        // `options.ko` flags this session's requests with the language.
        embedKo = !!(options && options.ko);
        embedScope = (embedNative && options && options.scope === "all")
          ? "all" : "hanja";
        embedLast = null;   // a failed search must not leave the hint armed
        ensureHost();
        if (!query) {
          hide();
          return Promise.resolve({ ok: true, count: 0 });
        }
        var seq = ++requestSeq;
        return sendLookup(query, interpret).then(function (response) {
          // A newer search (or clear()) won; leave the DOM to the winner.
          if (seq !== requestSeq) return { ok: true, count: 0, stale: true };
          if (!response || response.ok !== true) {
            hide();
            return { ok: false, count: 0 };
          }
          embedLast = { response: response, query: query };
          var list = usableMatches(response.matches);
          // Distinct native headwords in the response; always 0 without the
          // native option, so every branch below reads exactly as it did.
          var nativeWordCount = embedNative
            ? uniqStrings(nativeEntriesOf(response).map(function (entry) {
                return entry.word;
              })).length
            : 0;
          // Nothing at all: hide without rendering, exactly as before.
          if (!list.length && !nativeWordCount) {
            hide();
            return { ok: true, count: 0 };
          }
          // Hanja scope: the hint count rides into showAt's root view.
          // Counted here, NOT via nativeGroupsFor, whose render gate is
          // closed in this scope by design.
          embedHintCount = (embedScope === "hanja") ? nativeWordCount : 0;
          if (!showAt(EMBED_RECT, response.matches,
                searchContext(response, query), response.interpretations,
                embedScope === "all" ? response.nativeMatches : null)) {
            // showAt already hid the panel when it rendered nothing. (A bare
            // hint row counts as content, so it survives to sit under the
            // shell's empty-state seal.)
            return { ok: true, count: 0 };
          }
          // Seed the session cache so drilling back to the query is free.
          if (lookupCache) lookupCache[query] = response;
          // In All scope the rendered native cards count as results, so a
          // native-only query does not read as empty to the shell. Hanja
          // scope reports exactly today's count; the hint is not a result.
          return {
            ok: true,
            count: list.length +
              (embedScope === "all" ? nativeWordCount : 0)
          };
        });
      },

      clear: function () {
        embedNative = false;
        embedSino = { ja: false, zh: false };
        embedKo = false;
        embedScope = "hanja";
        embedLast = null;
        hide();
      }
    };
  }

  /* ------------------------------------------------------------------ *
   * Test hooks — only exposed when running outside the extension.
   * ------------------------------------------------------------------ */

  if (IS_STUB) {
    var testDragOrigin = { x: 0, y: 0 };
    globalThis.__hanjaHover = {
      showAt: function (rect, matches, srcText, interpretations, nativeMatches) {
        ensureHost();
        return showAt(rect, matches, srcText, interpretations, nativeMatches);
      },
      // A bare harness page has no chrome.storage to seed the settings cache
      // from, so it hands a record in directly (e.g. { nativeWords: true }).
      setSettings: function (record) {
        settingsCache = record && typeof record === "object" ? record : null;
        applyLanguage(settingsCache);
      },
      // Turns off the exemption made events have on a test page, so a check
      // can prove that a page cannot drive the popup.
      setRealInputOnly: function (on) { realInputOnly = on === true; },
      // The stylesheet, so a check can draw a card in either color scheme.
      stylesheet: CSS,
      // The badge registry itself, so a check can prove a NEW badge needs
      // nothing but an entry (the harness registers a dummy and removes it).
      badgeRegistry: BADGES,
      // Same contract for card actions: the registry IS the definition, so a
      // check can add or drop an entry and watch every card head follow.
      cardActionRegistry: CARD_ACTIONS,
      saveBubble: function () {
        ensureHost();
        return panel.querySelector(".savebubble");
      },
      // The storage-change handler, for pages that have no chrome.storage to
      // fire it. Debounced exactly as the real listener is, so a check drives
      // the same path the browser does.
      applySavedChange: applySavedChange,
      savedSyncDelay: SAVED_SYNC_DEBOUNCE,
      hide: hide,
      handleSelection: handleSelection,
      readSelection: readSelection,
      formatEumhun: formatEumhun,
      isVisible: function () { return visible; },
      hostRect: function () { ensureHost(); return host.getBoundingClientRect(); },
      // The cards' text: the menu is chrome and is left out, so a check
      // about card content reads the same on every page.
      panelText: function () {
        ensureHost();
        var text = "";
        for (var i = 0; i < panel.childNodes.length; i++) {
          var node = panel.childNodes[i];
          if (node.nodeType === 1 && node.classList.contains("menu")) continue;
          text += node.textContent;
        }
        return text;
      },
      menu: function () { ensureHost(); return panel.querySelector(".menu"); },
      // "full" shows a word's characters as the sidebar does, "rows" as the
      // popup does; "" is each surface's own.
      setWordLayout: function (layout) { wordLayout = layout; },
      recentEntryFor: recentEntryFor,
      currentRootView: function () { return viewStack[0] || null; },
      panelStyle: function (prop) {
        ensureHost();
        return getComputedStyle(panel).getPropertyValue(prop);
      },
      cardCount: function () { ensureHost(); return panel.querySelectorAll(".card").length; },
      // Reach into the closed shadow root so tests can click rows and chips.
      query: function (sel) { ensureHost(); return panel.querySelector(sel); },
      queryAll: function (sel) {
        ensureHost();
        return Array.prototype.slice.call(panel.querySelectorAll(sel));
      },
      viewDepth: function () { return viewStack.length; },
      viewKeys: function () {
        return viewStack.map(function (v) { return v.key; });
      },
      // The crumb text each level would show, root included (the root's
      // crumb only renders once a drill-down exists).
      viewLabels: function () {
        return viewStack.map(function (v) { return v.label; });
      },
      // The current view's search context (see viewSourceText). A
      // QWERTY-converted query must leave the HANGUL here and never the Latin
      // the user typed, which is the whole of what `converted` is for.
      viewSrcText: function () {
        var view = viewStack[viewStack.length - 1];
        return view ? view.srcText : "";
      },
      crumbLabels: function () {
        ensureHost();
        // Visible crumbs only: width-based elision hides rather than removes,
        // and the harness asserts what the user sees.
        return Array.prototype.slice.call(panel.querySelectorAll(".crumb, .crumb-gap"))
          .filter(function (c) { return !c.hasAttribute("hidden"); })
          .map(function (c) { return c.textContent; });
      },
      scrollTop: function (v) {
        ensureHost();
        if (typeof v === "number") panel.scrollTop = v;
        return panel.scrollTop;
      },
      // --- resize ---
      panelSize: function () {
        ensureHost();
        var box = panel.getBoundingClientRect();
        return { width: box.width, height: box.height };
      },
      isUserSized: function () { return userSized; },
      // Readable while the popup is hidden, unlike getBoundingClientRect.
      panelInlineSize: function () {
        ensureHost();
        return { width: panel.style.width, height: panel.style.height };
      },
      // Simulates a drag: take the panel over, set a size, then run the same
      // settle path the debounced ResizeObserver uses.
      resizePanel: function (w, h) {
        ensureHost();
        beginUserResize();
        panel.style.setProperty("width", w + "px");
        panel.style.setProperty("height", h + "px");
        settleResize();
        var box = panel.getBoundingClientRect();
        return { width: box.width, height: box.height };
      },
      // Test-only: hands the panel back to the stylesheet. There is no
      // in-product reset in stage 1 (a page reload is the reset), but the
      // self-check suite has to start every run from the default size.
      resetPanelSize: function () {
        ensureHost();
        userSized = false;
        ["width", "height", "min-width", "min-height", "max-width", "max-height"]
          .forEach(function (prop) { panel.style.removeProperty(prop); });
        lastPanelW = 0;
        lastPanelH = 0;
        return { width: panel.style.width, height: panel.style.height };
      },
      // Drives the real handlers with real events: press in the corner, then
      // move to each [dx, dy] offset FROM THE PRESS POINT. Pass continue=true
      // to keep the current gesture going instead of starting a new one.
      dragResize: function (x, y, steps, keepGoing) {
        ensureHost();
        if (!keepGoing) {
          testDragOrigin = { x: x, y: y };
          panel.dispatchEvent(new MouseEvent("mousedown", {
            bubbles: true, composed: true, cancelable: true,
            button: 0, clientX: x, clientY: y
          }));
        }
        (steps || []).forEach(function (step) {
          window.dispatchEvent(new MouseEvent("mousemove", {
            bubbles: true, composed: true, cancelable: true, buttons: 1,
            clientX: testDragOrigin.x + step[0], clientY: testDragOrigin.y + step[1]
          }));
        });
        var box = panel.getBoundingClientRect();
        return { width: box.width, height: box.height };
      },
      endDragResize: function () {
        window.dispatchEvent(new MouseEvent("mouseup", {
          bubbles: true, composed: true, cancelable: true
        }));
      },
      resizeCorner: function () {
        ensureHost();
        var box = panel.getBoundingClientRect();
        return { x: box.right - 4, y: box.bottom - 4 };
      },
      isResizing: function () { return resizing; }
    };
  }
})();

