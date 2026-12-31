/*
 * Okpyeon — search shell.
 *
 * The reusable half of every typed-search surface. It owns ALL of the
 * behavior: mounting the renderer, debounced search-as-you-type, IME
 * handling, deep-link auto-search, and the empty / no-result / error states.
 * It owns NONE of the page: no ids, no layout, no window-close behavior. Each
 * surface (the sidePanel page today, any other extension page later) supplies
 * its own markup and hands the elements in.
 *
 * Contract:
 *   globalThis.__okpyeonSearchShell.init({
 *     input,          // required: the <input> to wire
 *     results,        // required: the document-connected scroll container
 *     status,         // optional: element to receive state text
 *     scopeBox,       // optional: container for the scope pill row (native
 *                     //   words ADDENDUM); without it no pills ever render
 *     nativeEnabled,  // optional: the Korean-word-search toggle as read at
 *                     //   boot; false renders and requests exactly as before
 *     initialScope,   // optional: "all", an omnibox/deep-link handed scope.
 *                     //   The open-time reset to Hanja is init's default, so
 *                     //   this governs handed queries only, never fresh opens
 *     onState,        // optional: fn(state, detail) — for custom chrome
 *     messages,       // optional: partial override of the default strings
 *     autofocus,      // optional: focus the input, caret at the end
 *     initialQuery    // optional: ?q= deep link — searched immediately
 *     koEnabled,      // optional: the language is 한국어; lookups carry ko:true
 *   }) -> controller { search, searchSoon, state, query, scope,
 *                      findsNative, syncScope, setNativeEnabled,
 *                      setSinoEnabled, setKoEnabled, destroy }
 *
 * Loaded as a CLASSIC script, after boot.js and content.js: it needs
 * globalThis.__okpyeonEmbedApi, which content.js only exposes when the boot
 * flag was set before it evaluated.
 */
(function () {
  "use strict";

  // Copy comes through the message-table loader (i18n.js), which loads
  // before this script on every surface; keys stand in on a page without it.
  var I18N = globalThis.__okpyeonI18n || null;

  function t(key, subs) {
    return I18N ? I18N.t(key, subs) : String(key);
  }

  // Long enough that a burst of keystrokes collapses into one lookup, short
  // enough that the result feels like it arrived with the last character.
  var DEBOUNCE_MS = 200;

  // Every state is ONE short line: the popup is sized to its content, so a
  // multi-line hint would make an empty search look like a reserved panel.
  // Read at call time, so the line follows the language setting.
  var DEFAULT_MESSAGES = {
    // Shown before anything has been typed.
    empty: function () { return t("search.empty"); },
    // The search ran and the dictionary had nothing. Receives the query; Latin
    // letters that found nothing are most likely an English word.
    none: function (query) {
      return t(/[a-z]/i.test(query) ? "search.noneLatin" : "search.none", { QUERY: query });
    },
    // For screen readers only: the cards say it to everybody else.
    results: function (query, count) { return t("search.count", { COUNT: count }); },
    // The service worker failed or went away. Quiet and retryable: the next
    // keystroke (or Enter) simply tries again.
    error: function () { return t("search.error"); }
  };

  var current = null; // one shell per page; see init()

  // Scope pills (native words ADDENDUM). Copy is SPEC-fixed, including the
  // tooltips; the pill row renders only while the toggle is on.
  var SCOPES = [
    { value: "all", labelKey: "scope.all", titleKey: "scope.all.title" },
    { value: "hanja", labelKey: "scope.hanja", titleKey: "scope.hanja.title" }
  ];

  function textFor(messages, state, detail, count) {
    var entry = messages[state];
    if (typeof entry === "function") return entry(detail, count);
    if (typeof entry === "string") return entry;
    return ""; // "loading" is deliberately silent
  }

  function init(options) {
    var opts = options || {};
    var input = opts.input;
    var results = opts.results;
    var status = opts.status || null;
    var onState = typeof opts.onState === "function" ? opts.onState : null;

    if (!input || input.nodeType !== 1) {
      throw new TypeError("search shell: init() needs an input element");
    }
    if (!results || results.nodeType !== 1) {
      throw new TypeError("search shell: init() needs a results element");
    }
    if (current) {
      throw new Error("search shell: already initialized on this page");
    }

    var api = globalThis.__okpyeonEmbedApi;
    if (!api) {
      throw new Error(
        "search shell: __okpyeonEmbedApi missing — is __okpyeonEmbed set " +
        "before content.js loads?"
      );
    }

    var messages = {};
    var key;
    for (key in DEFAULT_MESSAGES) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_MESSAGES, key)) {
        messages[key] = DEFAULT_MESSAGES[key];
      }
    }
    if (opts.messages) {
      for (key in opts.messages) {
        if (Object.prototype.hasOwnProperty.call(opts.messages, key)) {
          messages[key] = opts.messages[key];
        }
      }
    }

    var timer = null;
    var state = "empty";
    var lastQuery = "";
    var destroyed = false;

    /* -------------------------------------------------------------- *
     * Scope state: the shell is the ONE owner (native words ADDENDUM).
     *
     * The panel page is built fresh on every open, so initializing here IS
     * the SPEC's reset-to-All-words-on-open (user-directed: with the toggle
     * on, the wide scope is the default and "Hanja only" is the narrowing
     * act); `initialScope` rides only on a handed query (omnibox pending
     * query, &scope=all deep link) and never changes that default. Within
     * the session the scope is sticky: pill taps and the embed's
     * cross-scope hint both move it, nothing else.
     * -------------------------------------------------------------- */

    var scopeBox = opts.scopeBox && opts.scopeBox.nodeType === 1
      ? opts.scopeBox
      : null;
    var nativeEnabled = opts.nativeEnabled === true;
    var scope = opts.initialScope === "hanja" ? "hanja" : "all";
    var pillButtons = [];

    function renderPills() {
      if (!scopeBox) return;
      if (!nativeEnabled) {
        scopeBox.setAttribute("hidden", "");
        return;
      }
      if (pillButtons.length === 0) {
        for (var i = 0; i < SCOPES.length; i++) {
          var button = document.createElement("button");
          button.type = "button";
          button.className = "scope-pill scope-pill--" + SCOPES[i].value;
          button.setAttribute("data-scope", SCOPES[i].value);
          button.addEventListener("click", (function (value) {
            return function () { pickScope(value); };
          })(SCOPES[i].value));
          scopeBox.appendChild(button);
          pillButtons.push(button);
        }
      }
      // Text on every pass, not only at build: a language change re-runs this.
      for (var j = 0; j < pillButtons.length; j++) {
        pillButtons[j].textContent = t(SCOPES[j].labelKey);
        pillButtons[j].title = t(SCOPES[j].titleKey);
        var active = pillButtons[j].getAttribute("data-scope") === scope;
        pillButtons[j].classList.toggle("scope-pill--active", active);
        pillButtons[j].setAttribute("aria-pressed", active ? "true" : "false");
      }
      scopeBox.removeAttribute("hidden");
    }

    // A pill tap: set the scope and re-run the current query under it.
    function pickScope(next) {
      if (next !== "hanja" && next !== "all") return;
      if (next === scope) return;
      scope = next;
      renderPills();
      if (lastQuery) search(lastQuery);
    }

    // Adopt a scope without re-running anything. Two callers: the embed's
    // cross-scope hint row (it switched and re-rendered itself, so the pill
    // row only has to agree), and the page handing over a mid-session omnibox
    // query whose scope rides with it (the search follows separately).
    function syncScope(next) {
      if (next !== "hanja" && next !== "all") return;
      scope = next;
      renderPills();
    }

    // Live settings (the storage.onChanged path the page owns): off hides the
    // pills and returns every search to the unflagged shape; the scope also
    // resets, so a later re-enable starts at All words like a fresh open.
    // The current results re-run so what is on screen matches the toggle.
    function setNativeEnabled(next) {
      var on = next === true;
      if (on === nativeEnabled) return;
      nativeEnabled = on;
      if (!on) scope = "all";
      renderPills();
      if (lastQuery) search(lastQuery);
    }

    // Sibling readings (sino ADDENDUM): the shell only ferries the two
    // toggles to the embed; the embed renders. Same live rule as native:
    // a change re-runs the current query so the screen matches.
    var sinoEnabled = {
      ja: opts.sinoEnabled && opts.sinoEnabled.ja === true,
      zh: opts.sinoEnabled && opts.sinoEnabled.zh === true
    };
    function setSinoEnabled(next) {
      var ja = !!(next && next.ja === true);
      var zh = !!(next && next.zh === true);
      if (ja === sinoEnabled.ja && zh === sinoEnabled.zh) return;
      sinoEnabled = { ja: ja, zh: zh };
      if (lastQuery) search(lastQuery);
    }

    // Korean definitions (Korean language mode ADDENDUM): the shell ferries
    // the language as one flag, set exactly when it is 한국어; the embed
    // renders. Same live rule as the toggles above: a change re-runs the
    // current query, so the definitions on screen follow the language.
    var koEnabled = opts.koEnabled === true;
    function setKoEnabled(next) {
      var on = next === true;
      if (on === koEnabled) return;
      koEnabled = on;
      if (lastQuery) search(lastQuery);
    }

    api.mount(results, { onScopeChange: syncScope });
    renderPills();

    // What the state line was last given, so a language change can restate
    // the same state in the new language.
    var lastDetail;
    var lastCount;

    function setState(next, detail, count) {
      state = next;
      lastDetail = detail;
      lastCount = count;
      var text = textFor(messages, next, detail, count);
      if (status) {
        status.textContent = text;
        // The page's style leaves no line for "loading" and "results". The
        // element stays rendered: screen readers skip a text that arrives
        // together with its element.
        status.setAttribute("data-state", next);
      }
      if (onState) onState(next, detail);
    }

    function cancelPending() {
      if (timer === null) return;
      clearTimeout(timer);
      timer = null;
    }

    // Runs a search NOW. Every path (debounce, Enter, deep link) ends here.
    function search(text) {
      if (destroyed) return Promise.resolve({ ok: true, count: 0 });
      cancelPending();
      var query = String(text === undefined || text === null ? input.value : text).trim();
      lastQuery = query;
      if (!query) {
        api.clear();
        setState("empty");
        return Promise.resolve({ ok: true, count: 0 });
      }
      // The shell IS a typed channel (romanized search ADDENDUM): everything
      // that reaches it was typed or deep-linked by the user, so it opts into
      // interpretation. Non-typed shell rides (wordmark, saved-row opens)
      // pass hanja/hangul, which the interpreters' Latin gate ignores.
      var searchOpts = { interpret: true };
      // Toggles off omit EVERY new field, so the request is byte-identical
      // to today's (native words ADDENDUM: off is identical on every surface).
      if (nativeEnabled) {
        searchOpts.native = true;
        searchOpts.scope = scope;
      }
      if (sinoEnabled.ja || sinoEnabled.zh) {
        searchOpts.sino = { ja: sinoEnabled.ja, zh: sinoEnabled.zh };
      }
      if (koEnabled) searchOpts.ko = true;
      return api.searchFor(query, searchOpts).then(function (res) {
        // A newer search already owns the panel; its own .then will set state.
        if (destroyed || (res && res.stale)) return res;
        // A fresh query always starts at the top of the results.
        results.scrollTop = 0;
        if (!res || res.ok !== true) setState("error", query);
        else if (!res.count) setState("none", query);
        else setState("results", query, res.count);
        return res;
      });
    }

    // Coalesces a burst of keystrokes into a single lookup.
    function searchSoon() {
      if (destroyed) return;
      cancelPending();
      timer = setTimeout(function () {
        timer = null;
        search();
      }, DEBOUNCE_MS);
    }

    function onInput(e) {
      // Mid-composition input events carry the half-built syllable; searching
      // on them both wastes lookups and flashes nonsense results.
      if (e && e.isComposing) return;
      searchSoon();
    }

    // Chromium does not reliably fire a final non-composing `input` after
    // composition ends, so this is the trailing trigger — into the SAME
    // debounce, so a commit immediately followed by typing still collapses.
    function onCompositionEnd() {
      searchSoon();
    }

    function onKeyDown(e) {
      if (!e || e.key !== "Enter") return;
      // Enter belongs to the IME while it is converting: `isComposing` where
      // it is exposed, keyCode 229 as the older, wider-support signal.
      if (e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      search();
    }

    input.addEventListener("input", onInput);
    input.addEventListener("compositionend", onCompositionEnd);
    input.addEventListener("keydown", onKeyDown);

    var initial = typeof opts.initialQuery === "string" ? opts.initialQuery.trim() : "";
    if (initial) {
      input.value = initial;
      // "loading" is a silent state: a deep link must not flash the
      // type-something hint on its way to results.
      setState("loading", initial);
    } else {
      setState("empty");
    }

    if (opts.autofocus) {
      try {
        input.focus();
        var end = input.value.length;
        if (typeof input.setSelectionRange === "function") {
          input.setSelectionRange(end, end);
        }
      } catch (e) { /* focus is a nicety, never a failure */ }
    }

    var ready = initial ? search(initial) : Promise.resolve({ ok: true, count: 0 });

    // Language change: the pills and the state line are the shell's only
    // copy; the cards below re-render through the embed's own listener.
    function relabel() {
      renderPills();
      setState(state, lastDetail, lastCount);
    }
    var unsubscribeLanguage = I18N ? I18N.onChange(relabel) : null;

    var controller = {
      search: search,
      searchSoon: searchSoon,
      ready: ready,
      state: function () { return state; },
      query: function () { return lastQuery; },
      scope: function () { return scope; },
      findsNative: function () { return nativeEnabled && scope === "all"; },
      syncScope: syncScope,
      setNativeEnabled: setNativeEnabled,
      setSinoEnabled: setSinoEnabled,
      setKoEnabled: setKoEnabled,
      destroy: function () {
        if (destroyed) return;
        destroyed = true;
        cancelPending();
        if (unsubscribeLanguage) unsubscribeLanguage();
        input.removeEventListener("input", onInput);
        input.removeEventListener("compositionend", onCompositionEnd);
        input.removeEventListener("keydown", onKeyDown);
        api.clear();
        current = null;
      }
    };
    current = controller;
    return controller;
  }

  globalThis.__okpyeonSearchShell = {
    init: init,
    DEBOUNCE_MS: DEBOUNCE_MS,
    // Exposed so a surface can query the live shell without threading the
    // controller through its own module scope.
    controller: function () { return current; }
  };
})();
