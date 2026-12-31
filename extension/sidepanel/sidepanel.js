/*
 * Okpyeon — side panel bootstrapper.
 *
 * Deliberately thin. Everything about how search BEHAVES lives in
 * search-shell.js, which knows nothing about this page; this file only finds
 * this page's elements, renders the page's own chrome, works out the initial
 * query, and starts the shell. Any future extension page reuses boot.js +
 * content.js + search-shell.js verbatim and writes its own equivalent of this
 * file.
 *
 * Runs as a CLASSIC script placed after the markup, so the container it hands
 * to the shell is already in the document and laid out.
 *
 * Two declarative registries live here, both built the way content.js builds
 * its badges — a generic renderer plus an array — so that shipping a new view
 * or a new header action is ONE entry and nothing else:
 *
 *   SIDEBAR_VIEWS   {key, label, title, enabled, mount(container, ctx),
 *                    onShow(), onHide()} — the panel's views. Ships with
 *                   exactly one entry, `search`.
 *   HEADER_ACTIONS  {key, label, title, enabled, onClick} — the buttons at
 *                   the right of the header row. Ships empty.
 *
 * Exposed for the test harness as globalThis.__okpyeonSidebar:
 *
 *   viewRegistry            the live SIDEBAR_VIEWS array
 *   actionRegistry          the live HEADER_ACTIONS array
 *   registerView(view)      push + re-render the nav; returns the view
 *   renderNav()             -> number of tabs rendered (0 with one view)
 *   renderActions()         -> number of actions rendered
 *   showView(key)           -> boolean; mounts on first show, then toggles
 *   activeView()            -> the key currently shown, or null
 *   handleWorkerMessage(m)  the worker-message handler (the panel half of the
 *                           pending-query push), driveable without a real
 *                           chrome.runtime; -> Promise<{applied, ...}>
 *   handleStorageChanged(c, a)  the storage-change handler (toggles and the
 *                           language), driveable without chrome.storage;
 *                           -> Promise resolved once the language is applied
 *   renderChrome()          re-label the page chrome from the message table
 *   ready                   Promise resolved once the boot sequence is done
 *                           (the initial query has been resolved, the chrome
 *                           rendered and the search view mounted)
 */
(function () {
  "use strict";

  // Copy comes through the message-table loader (i18n.js), which loads
  // before this script on every surface; keys stand in on a page without it.
  var I18N = globalThis.__okpyeonI18n || null;

  function t(key, subs) {
    return I18N ? I18N.t(key, subs) : String(key);
  }

  // Resolves once the language is active; "en" is built in and never waits.
  function applyLanguage(lang) {
    if (!I18N) return Promise.resolve(false);
    return I18N.setLanguage(typeof lang === "string" ? lang : "en");
  }

  /* ------------------------------------------------------------------ *
   * Header actions registry
   *
   * renderHeaderActions below is entirely generic, so a new header action is
   * one entry in this array: no new markup, no new CSS (the per-key modifier
   * class is generated), no new wiring.
   *
   * Entry: {
   *   key,      // required, unique — becomes the .action--<key> modifier
   *   label,    // the visible glyph or short word
   *   title,    // tooltip / accessible name; on a disabled entry, say WHY
   *   enabled,  // boolean or () => boolean; default true. false = dimmed+inert
   *   onClick   // (event) => void, ignored when disabled
   * }
   *
   * It ships EMPTY on purpose. Search needs no icon (its input is always
   * visible directly below), and a placeholder that does nothing is worse
   * than an empty header. Example of the first real entry, for when the
   * saved-words surface exists — on this surface it is a VIEW, so the action
   * registers one and switches to it rather than navigating the page away:
   *
   *   HEADER_ACTIONS.push({
   *     key: "saved",
   *     label: "★",
   *     title: "Saved words",
   *     enabled: true,
   *     onClick: function () {
   *       registerView({
   *         key: "saved",
   *         label: "Saved",
   *         title: "Saved words",
   *         mount: function (container, ctx) { ... }
   *       });
   *       showView("saved");
   *     }
   *   });
   * ------------------------------------------------------------------ */

  var HEADER_ACTIONS = [];

  function isEnabled(action) {
    if (typeof action.enabled === "function") return action.enabled() !== false;
    return action.enabled !== false; // default: enabled
  }

  // Rebuilt wholesale rather than patched: the registry is small, and a full
  // rebuild means `enabled` can be a live predicate without any invalidation
  // protocol. Returns the number of actions rendered.
  function renderHeaderActions(container, registry) {
    if (!container) return 0;
    while (container.firstChild) container.removeChild(container.firstChild);
    var list = registry || [];
    for (var i = 0; i < list.length; i++) {
      var action = list[i];
      if (!action || !action.key) continue;
      var button = document.createElement("button");
      button.type = "button";
      button.className = "action action--" + action.key;
      // Dictionary/registry text only ever reaches the DOM as text.
      button.textContent = action.label == null ? "" : String(action.label);
      var title = action.title == null ? "" : String(action.title);
      if (title) button.title = title;
      // The label is usually a bare glyph, so the title carries the name.
      button.setAttribute("aria-label", title || button.textContent || action.key);
      if (isEnabled(action)) {
        if (typeof action.onClick === "function") {
          button.addEventListener("click", (function (fn) {
            return function (ev) { fn(ev); };
          })(action.onClick));
        }
      } else {
        button.disabled = true;
        button.classList.add("action--disabled");
      }
      container.appendChild(button);
    }
    return container.childElementCount;
  }

  /* ------------------------------------------------------------------ *
   * View registry
   *
   * Entry: {
   *   key,      // required, unique — becomes the .view--<key> modifier and
   *             //   the id of the view's container
   *   labelKey, // message key of the tab's visible text; shipped views use
   *             //   this so the nav follows the language setting
   *   titleKey, // message key of the tab's tooltip
   *   label,    // literal tab text, for a view without a key (falls back to
   *             //   the view key)
   *   title,    // literal tooltip; on a disabled entry, say WHY
   *   enabled,  // boolean or () => boolean; default true. false = dimmed+inert
   *   mount,    // required: (container, ctx) => void, called ONCE
   *   onShow,   // optional: () => void, on every switch TO this view
   *   onHide    // optional: () => void, on every switch AWAY from it
   * }
   *
   * A view is mounted once and then only shown and hidden, so its input,
   * results, breadcrumb trail and scroll position all survive a trip to
   * another view. `ctx` is {embedApi, shell}: the live embed API content.js
   * exposed, and the search-shell MODULE (not a controller instance) — the
   * module is defined before any view can mount, and its .controller() hands
   * back the live controller whenever a view actually wants it.
   *
   * It ships with exactly ONE entry. The nav renders tabs only from the
   * second entry on, so adding "saved" or "settings" later is one push and
   * the tab row appears by itself.
   * ------------------------------------------------------------------ */

  var SIDEBAR_VIEWS = [];

  var navBox = document.getElementById("okp-nav");
  var actionsBox = document.getElementById("okp-actions");
  var viewsBox = document.getElementById("okp-views");

  // key -> container element, so mount() runs exactly once per view.
  var mountedViews = Object.create(null);
  var activeKey = null;
  // The query the search view should start with. Resolved before the view is
  // mounted (see the boot sequence), because the shell takes it at init time.
  var bootQuery = "";
  // Native words ADDENDUM: the scope riding with that query ("all" from an
  // omnibox handoff or an &scope=all deep link, null otherwise) and the
  // Korean-word-search toggle as stored. Resolved alongside bootQuery for
  // the same reason: the shell takes both at init time.
  var bootScope = null;
  var bootNative = false;
  var bootSino = { ja: false, zh: false };
  // Korean language mode ADDENDUM: the language as the shell's one flag.
  var bootKo = false;

  function findView(key) {
    for (var i = 0; i < SIDEBAR_VIEWS.length; i++) {
      if (SIDEBAR_VIEWS[i] && SIDEBAR_VIEWS[i].key === key) return SIDEBAR_VIEWS[i];
    }
    return null;
  }

  // A view names itself by message key, or (a harness probe) by literal text.
  function viewLabel(view) {
    if (typeof view.labelKey === "string") return t(view.labelKey);
    return view.label == null ? String(view.key) : String(view.label);
  }

  function viewTitle(view) {
    if (typeof view.titleKey === "string") return t(view.titleKey);
    return view.title == null ? "" : String(view.title);
  }

  function viewContext() {
    return {
      embedApi: globalThis.__okpyeonEmbedApi,
      shell: globalThis.__okpyeonSearchShell
    };
  }

  // The search view's container is authored in the markup (it is the one view
  // that always exists, and the shell wants a laid-out container); every other
  // view gets one built here on first show.
  function containerFor(view) {
    if (mountedViews[view.key]) return mountedViews[view.key];
    var container = viewsBox
      ? viewsBox.querySelector('[data-view="' + view.key + '"]')
      : null;
    if (!container) {
      container = document.createElement("div");
      container.id = "okp-view-" + view.key;
      container.className = "view view--" + view.key;
      container.setAttribute("data-view", view.key);
      container.classList.add("view--hidden");
      if (viewsBox) viewsBox.appendChild(container);
    }
    return container;
  }

  // Shows one view and hides the rest. Mounts on the first show only — views
  // are never destroyed or rebuilt, which is what keeps search state alive
  // across a switch. Fires onHide on the outgoing view, then onShow on the
  // incoming one. Returns false for an unknown key.
  function showView(key) {
    var view = findView(key);
    if (!view) return false;
    if (activeKey === key && mountedViews[key]) return true;

    var container = containerFor(view);
    var firstShow = !mountedViews[view.key];
    if (firstShow) {
      mountedViews[view.key] = container;
      if (typeof view.mount === "function") view.mount(container, viewContext());
    }

    var outgoing = activeKey ? findView(activeKey) : null;
    if (outgoing && outgoing.key !== key && typeof outgoing.onHide === "function") {
      outgoing.onHide();
    }

    for (var i = 0; i < SIDEBAR_VIEWS.length; i++) {
      var other = SIDEBAR_VIEWS[i];
      var box = other && mountedViews[other.key];
      if (!box) continue;
      if (other.key === key) box.classList.remove("view--hidden");
      else box.classList.add("view--hidden");
    }

    activeKey = key;
    renderNav();
    if (typeof view.onShow === "function") view.onShow();
    return true;
  }

  // Tabs exist to choose BETWEEN views, so one view means no nav at all — not
  // a lone tab that does nothing. A tab that is there is kept and only painted
  // again: it is what the reader has just pressed, and a new one would not
  // have the keyboard. Returns the number of tabs rendered.
  function renderNav() {
    if (!navBox) return 0;
    var views = SIDEBAR_VIEWS.filter(function (view) { return view && view.key; });
    if (views.length < 2) views = [];
    navBox.classList.toggle("nav--hidden", views.length === 0);
    [].slice.call(navBox.children).forEach(function (button) {
      var known = views.some(function (view) { return view.key === button.getAttribute("data-key"); });
      if (!known) navBox.removeChild(button);
    });
    views.forEach(function (view) {
      var button = navBox.querySelector('[data-key="' + view.key + '"]');
      if (!button) {
        button = document.createElement("button");
        button.type = "button";
        button.className = "tab tab--" + view.key;
        button.setAttribute("data-key", view.key);
        button.addEventListener("click", function () { showView(view.key); });
        navBox.appendChild(button);
      }
      button.textContent = viewLabel(view);
      var title = viewTitle(view);
      button.title = title;
      button.setAttribute("aria-label", title || button.textContent || view.key);
      var active = view.key === activeKey;
      button.classList.toggle("tab--active", active);
      if (active) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
      // Same convention as the header actions: a not-yet-usable entry is
      // present, dimmed, inert, and explained by its title.
      button.disabled = !isEnabled(view);
      button.classList.toggle("tab--disabled", button.disabled);
    });
    return navBox.childElementCount;
  }

  function registerView(view) {
    if (!view || !view.key) throw new TypeError("sidebar: a view needs a key");
    if (findView(view.key)) throw new Error("sidebar: duplicate view key " + view.key);
    if (typeof view.mount !== "function") {
      throw new TypeError("sidebar: view " + view.key + " needs a mount()");
    }
    SIDEBAR_VIEWS.push(view);
    renderNav(); // a second entry is what makes the tab row appear
    return view;
  }

  /* ------------------------------------------------------------------ *
   * The search view — the only entry today.
   *
   * Its container is the one in the markup, so mount() just hands the shell
   * the elements inside it. The shell is a per-page singleton: mount runs
   * once, so init() is never called twice, and switching away and back is a
   * display toggle that leaves the input, the results and the breadcrumb
   * trail exactly as they were.
   * ------------------------------------------------------------------ */

  /* ------------------------------------------------------------------ *
   * Recent lookups (SPEC ADDENDUM 2026-10-26)
   *
   * In the empty search state, under the hint line: a "Recent" heading with
   * Clear, then the newest entries as rows in the Saved view's row style.
   * Clicking one searches it, the way a saved row opens. Hidden while
   * anything else shows, and while the setting is off. With nothing looked
   * up yet, four examples stand in for the list (First open ADDENDUM).
   * ------------------------------------------------------------------ */

  var RECENT_SHOWN = 8;

  var recent = (function () {
    var box = null;
    var showing = false;
    var seq = 0;

    function attach(after) {
      if (!after || !after.parentNode) return;
      box = document.createElement("div");
      box.id = "okp-recent";
      box.className = "recent";
      box.hidden = true;
      after.parentNode.insertBefore(box, after.nextSibling);
    }

    function open(q) {
      var input = document.getElementById("okp-input");
      if (input) {
        input.value = q;
        // The list hides, and the keyboard goes to the search it started.
        input.focus();
      }
      var shell = globalThis.__okpyeonSearchShell;
      var controller = shell && typeof shell.controller === "function" ? shell.controller() : null;
      if (controller) {
        try { controller.search(q); } catch (e) { /* the shell reports its own errors */ }
      }
    }

    // The word example is a native word where the search would find one. The
    // last one shows a search by sound: romanized for a reader of English, who
    // may have no Korean keyboard, and in hangul for a reader of Korean.
    function renderExamples() {
      var shell = globalThis.__okpyeonSearchShell;
      var controller = shell && shell.controller ? shell.controller() : null;
      var native = !!controller && controller.findsNative();
      var korean = !!I18N && I18N.language() === "ko";
      [["國民", "hanja"], [native ? "하늘" : "학교", "word"], ["국", "sound"],
        korean ? ["사과", "homonym"] : ["gungmin", "roman"]]
        .forEach(function (example) {
          var row = document.createElement("button");
          row.type = "button";
          row.className = "example-row";
          [["example-q", example[0]], ["example-what", t("example." + example[1])]]
            .forEach(function (part) {
              var span = document.createElement("span");
              span.className = part[0];
              span.textContent = part[1];
              row.appendChild(span);
            });
          row.addEventListener("click", function () { open(example[0]); });
          box.appendChild(row);
        });
      var page = document.createElement("p");
      page.className = "example-page";
      page.textContent = t("example.page", { KEY: /Mac/.test(navigator.platform) ? "Option" : "Alt" });
      box.appendChild(page);
      // Chrome puts the popup only into pages loaded after the install;
      // Firefox (no chrome.sidePanel) also reaches the tabs already open.
      if (typeof chrome === "undefined" || !chrome.runtime || chrome.sidePanel) {
        var reload = document.createElement("p");
        reload.className = "example-page";
        reload.textContent = t("example.reload");
        box.appendChild(reload);
      }
      box.hidden = false;
    }

    function render(items, off) {
      while (box.firstChild) box.removeChild(box.firstChild);
      var list = items.slice(0, RECENT_SHOWN);
      if (!showing || !list.length) {
        box.hidden = true;
        if (showing && !off) renderExamples();
        return 0;
      }
      var head = document.createElement("div");
      head.className = "recent-head";
      var heading = document.createElement("h2");
      heading.className = "recent-heading";
      heading.textContent = t("recent.heading");
      var clear = document.createElement("button");
      clear.type = "button";
      clear.className = "recent-clear";
      clear.textContent = t("recent.clear");
      clear.addEventListener("click", function () {
        sendToWorker({ type: "recentClear" }).then(refresh);
        // This button goes with the list.
        var input = document.getElementById("okp-input");
        if (input) input.focus();
      });
      head.appendChild(heading);
      head.appendChild(clear);
      box.appendChild(head);
      list.forEach(function (item) {
        var row = document.createElement("div");
        row.className = "saved-row recent-row";
        row.setAttribute("role", "button");
        row.tabIndex = 0;
        row.setAttribute("data-q", item.q);
        row.setAttribute("data-kind", item.kind);
        var text = document.createElement("div");
        text.className = "saved-text";
        [["saved-primary", item.head || item.q], ["saved-secondary", item.sub],
          ["saved-gloss", item.gloss]].forEach(function (part) {
          if (typeof part[1] !== "string" || part[1] === "") return;
          var span = document.createElement("span");
          span.className = part[0];
          span.textContent = part[1];
          text.appendChild(span);
        });
        row.appendChild(text);
        row.addEventListener("click", function () { open(item.q); });
        row.addEventListener("keydown", function (e) {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open(item.q);
          }
        });
        box.appendChild(row);
      });
      box.hidden = false;
      return list.length;
    }

    function refresh() {
      if (!box) return Promise.resolve(0);
      var mine = ++seq;
      if (!showing) {
        box.hidden = true;
        return Promise.resolve(0);
      }
      return sendToWorker({ type: "recentGet" }).then(function (res) {
        if (mine !== seq) return 0;
        var ok = !!res && res.ok === true && Array.isArray(res.items);
        return render(ok ? res.items : [], !ok || res.off === true);
      });
    }

    function onState(state) {
      showing = state === "empty";
      return refresh();
    }

    return {
      attach: attach,
      onState: onState,
      refresh: refresh,
      showing: function () { return showing; },
      box: function () { return box; }
    };
  })();

  SIDEBAR_VIEWS.push({
    key: "search",
    labelKey: "tab.search",
    titleKey: "title.search",
    mount: function (container, ctx) {
      // Corner seal (SPEC "Corner seal"): sealed like the other views, shown
      // only while it fits under the content. The content is the renderer's
      // shadow host inside #okp-results, so its SIZE is the render signal:
      // a ResizeObserver on the results container's children (the childList
      // observer enrolls the host once mount creates it) covers searches,
      // drill-downs and show-more without any renderer hook; the shell's
      // onState nudges too.
      container.classList.add("view--sealed");
      var resultsBox = container.querySelector("#okp-results");
      var SEAL_ROOM = 230;
      function updateSealRoom() {
        var edge = 0;
        for (var i = 0; i < resultsBox.children.length; i++) {
          var r = resultsBox.children[i].getBoundingClientRect();
          if (r.height > 0 && r.bottom > edge) edge = r.bottom;
        }
        var room = container.getBoundingClientRect().bottom -
          (edge || resultsBox.getBoundingClientRect().top);
        container.classList.toggle("view--roomy", room >= SEAL_ROOM);
      }
      var sealTimer = null;
      function scheduleSeal() {
        clearTimeout(sealTimer);
        sealTimer = setTimeout(updateSealRoom, 60);
      }
      if (typeof ResizeObserver === "function" &&
          typeof MutationObserver === "function") {
        var sealRo = new ResizeObserver(scheduleSeal);
        var sealWatched = [];
        var watchResultsChildren = function () {
          for (var i = 0; i < resultsBox.children.length; i++) {
            var kid = resultsBox.children[i];
            if (sealWatched.indexOf(kid) < 0) {
              sealWatched.push(kid);
              sealRo.observe(kid);
            }
          }
        };
        watchResultsChildren();
        new MutationObserver(watchResultsChildren)
          .observe(resultsBox, { childList: true });
      }
      if (typeof window !== "undefined" && window.addEventListener) {
        window.addEventListener("resize", scheduleSeal);
      }
      scheduleSeal();
      recent.attach(container.querySelector("#okp-status"));
      ctx.shell.init({
        input: document.getElementById("okp-input"),
        results: container.querySelector("#okp-results"),
        status: container.querySelector("#okp-status"),
        scopeBox: document.getElementById("okp-scope"),
        nativeEnabled: bootNative,
        sinoEnabled: bootSino,
        koEnabled: bootKo,
        initialScope: bootScope,
        onState: function (state) {
          scheduleSeal();
          recent.onState(state);
        },
        // Focus rules: the input is focused ONLY on an empty boot — the
        // icon-click open, where typing into the panel is the next thing the
        // user does. A boot that already has a query came from somewhere the
        // user was just typing (the omnibox, or a ?q= link they followed), and
        // grabbing focus there steals the keystrokes meant for that place.
        autofocus: !bootQuery,
        initialQuery: bootQuery
      });
    }
  });

  /* ------------------------------------------------------------------ *
   * The searchbar is global chrome above the views, so typing in it while
   * another view is up means "search" — the results have to be where the user
   * can see them. Attached at load, before the shell's own input handler
   * exists, so the view is already showing by the time the shell reacts.
   * ------------------------------------------------------------------ */

  (function () {
    var inputEl = document.getElementById("okp-input");
    if (!inputEl) return;
    inputEl.addEventListener("input", function () {
      if (activeKey && activeKey !== "search") showView("search");
    });
  })();

  /* ------------------------------------------------------------------ *
   * The wordmark looks up itself (SPEC "Reading navigation"): 玉篇 is a
   * real entry — the dictionary this one is named after — so clicking the
   * brand fills the search input and searches for it. Clicks that land
   * before boot finishes queue on `ready` rather than being dropped.
   * ------------------------------------------------------------------ */

  (function () {
    var brand = document.getElementById("okp-brand");
    if (!brand) return;
    brand.addEventListener("click", function () {
      ready.then(function () {
        var shell = globalThis.__okpyeonSearchShell;
        var controller = shell && shell.controller && shell.controller();
        if (!controller) return;
        var inputEl = document.getElementById("okp-input");
        if (inputEl) inputEl.value = "玉篇";
        showView("search");
        controller.search("玉篇");
      });
    });
  })();

  /* ------------------------------------------------------------------ *
   * Initial query
   *
   * Two sources, and `?q=` wins: it is an explicit deep link (the omnibox
   * tab fallback, or a hand-typed URL), while the pending query is whatever
   * the worker happened to be holding. When `?q=` is present the worker is
   * not asked at all — the omnibox clears the pending query before it takes
   * the tab path, so there is nothing to collect.
   * ------------------------------------------------------------------ */

  function deepLinkQuery() {
    try {
      return new URLSearchParams(location.search).get("q") || "";
    } catch (e) {
      return "";
    }
  }

  // The tab path's equivalent of the pending query's scope: &scope=all rides
  // on the URL when the omnibox flow was native-flagged. Anything else is
  // no scope at all; the shell then applies its own fresh-open default.
  function deepLinkScope() {
    try {
      return new URLSearchParams(location.search).get("scope") === "all"
        ? "all"
        : null;
    } catch (e) {
      return null;
    }
  }

  // content.js's HAS_CHROME_RUNTIME probe with one addition: `id`. A plain
  // web page (the test harness) can also see a chrome.runtime, but only an
  // extension page's has an id and a receiver for a one-argument
  // sendMessage. Anything else falls back to the harness's fake worker, and
  // failing that there is no worker to ask.
  function workerRuntime() {
    var chromeObj = globalThis.chrome;
    var runtime = chromeObj && chromeObj.runtime;
    if (runtime && runtime.id && typeof runtime.sendMessage === "function") {
      return runtime;
    }
    var fake = globalThis.__hanjaHoverTestRuntime;
    if (fake && typeof fake.sendMessage === "function") return fake;
    return null;
  }

  // Same shape as content.js's sendToWorker: callback form (which both MV3
  // and the fake runtime support), promise form if one comes back, and every
  // failure resolves null rather than rejecting.
  function sendToWorker(payload) {
    var runtime = workerRuntime();
    if (!runtime) return Promise.resolve(null);
    return new Promise(function (resolve) {
      var settled = false;
      function done(value) {
        if (settled) return;
        settled = true;
        resolve(value);
      }
      var maybePromise;
      try {
        maybePromise = runtime.sendMessage(payload, function (response) {
          // Reading lastError clears the "Unchecked runtime.lastError"
          // warning an unanswered message would otherwise log.
          if (globalThis.chrome && globalThis.chrome.runtime &&
              globalThis.chrome.runtime.lastError) {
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
        maybePromise.then(function (response) { done(response || null); },
                          function () { done(null); });
      }
    });
  }

  // The panel must boot normally when there is no pending query, no worker,
  // or a worker too old to know the message type, all of which read as a
  // blank query. The response's `scope` ("all") rides along when the worker
  // stored one; the read is once, so query and scope arrive together.
  function pendingQuery() {
    return sendToWorker({ type: "getPendingQuery" }).then(function (res) {
      if (res && res.ok === true && typeof res.query === "string") {
        return { query: res.query, scope: res.scope === "all" ? "all" : null };
      }
      return { query: "", scope: null, view: knownView(res && res.view) };
    }, function () {
      return { query: "", scope: null };
    });
  }

  // Popup menu ADDENDUM: the one view a caller may ask for by name.
  function knownView(view) {
    return view === "settings" ? view : null;
  }

  function resolveInitialQuery() {
    var deep = deepLinkQuery();
    if (deep) return Promise.resolve({ query: deep, scope: deepLinkScope() });
    var view = null;
    try {
      view = knownView(new URLSearchParams(location.search).get("view"));
    } catch (e) { /* no view asked for */ }
    if (view) return Promise.resolve({ query: "", scope: null, view: view });
    return pendingQuery();
  }

  // The search-affecting toggles, read once at boot: Korean word search and
  // the two sibling-reading languages (sino ADDENDUM), plus the language
  // (Korean language mode ADDENDUM). Every failure reads as off, which is
  // each setting's own default; the language's default is English.
  function searchToggles() {
    return sendToWorker({ type: "settingsGet" }).then(function (res) {
      var s = (res && res.ok === true && res.settings) || {};
      return {
        native: s.nativeWords === true,
        sino: { ja: s.jaReadings === true, zh: s.zhReadings === true },
        language: typeof s.language === "string" ? s.language : "en"
      };
    }, function () {
      return { native: false, sino: { ja: false, zh: false }, language: "en" };
    });
  }

  /* ------------------------------------------------------------------ *
   * Page chrome
   *
   * The header, searchbar and scope row are authored in sidepanel.html with
   * English defaults; this labels them from the message table, at boot and
   * on every language change. The tab title and the document language are
   * set only on the real extension page: a harness page has a title of its
   * own.
   * ------------------------------------------------------------------ */

  function renderChrome() {
    var brand = document.getElementById("okp-brand");
    if (brand) {
      brand.title = t("brand.title");
      brand.setAttribute("aria-label", t("brand.aria"));
    }
    if (navBox) navBox.setAttribute("aria-label", t("nav.aria"));
    var inputEl = document.getElementById("okp-input");
    if (inputEl) {
      inputEl.placeholder = t("input.placeholder");
      inputEl.setAttribute("aria-label", t("input.aria"));
    }
    var scopeBox = document.getElementById("okp-scope");
    if (scopeBox) scopeBox.setAttribute("aria-label", t("scope.aria"));
    var chromeObj = globalThis.chrome;
    var runtime = chromeObj && chromeObj.runtime;
    if (runtime && runtime.id) {
      document.title = t("page.title");
      document.documentElement.lang = I18N ? I18N.language() : "en";
    }
  }

  /* ------------------------------------------------------------------ *
   * Boot
   * ------------------------------------------------------------------ */

  function renderActions() {
    return renderHeaderActions(actionsBox, HEADER_ACTIONS);
  }

  var ready = Promise.all([resolveInitialQuery(), searchToggles()])
    .then(function (resolved) {
      bootQuery = resolved[0].query;
      bootScope = resolved[0].scope;
      bootNative = resolved[1].native;
      bootSino = resolved[1].sino;
      bootKo = resolved[1].language === "ko";
      // The language settles before the first view renders: a Korean boot
      // waits one round trip for its table instead of flashing English.
      return applyLanguage(resolved[1].language).then(function () {
        renderActions();
        renderChrome();
        showView(SIDEBAR_VIEWS[0].key); // mounts the search view and wires the shell
        if (resolved[0].view) showView(resolved[0].view);
        return bootQuery;
      });
    });

  // Never rejects, so a poke that arrives while boot is in flight (or after a
  // boot that went wrong) still gets a decision instead of hanging.
  var bootSettled = ready.then(null, function () { return null; });

  /* ------------------------------------------------------------------ *
   * Repeat omnibox searches (the push half of the handshake)
   *
   * The boot pull above only covers a COLD panel. When the panel is already
   * open, the worker pokes it after sidePanel.open() resolves and the panel
   * pulls again — otherwise a second `hj` query would sit unread until the
   * next panel open, and then re-run as a stale search.
   *
   * The poke carries the window it was meant for. A panel that knows its own
   * window id and sees a different one ignores it, so a second Chrome window's
   * panel does not steal the query. "Unknown" (no chrome.windows, e.g. the
   * harness or the page opened as a plain tab) is not a mismatch: with nothing
   * to compare, applying is the behavior that keeps the single-window case —
   * the one that actually happens — working.
   * ------------------------------------------------------------------ */

  var ownWindowId = null;

  // Always resolves; "we never found out" reads the same as "no chrome.windows".
  var ownWindowReady = (function () {
    var chromeObj = globalThis.chrome;
    var windows = chromeObj && chromeObj.windows;
    if (!windows || typeof windows.getCurrent !== "function") {
      return Promise.resolve();
    }
    return new Promise(function (resolve) {
      function take(win) {
        if (win && typeof win.id === "number") ownWindowId = win.id;
        resolve();
      }
      var maybePromise;
      try {
        maybePromise = windows.getCurrent(function (win) {
          // Read lastError so Chrome doesn't log an unchecked-error warning.
          if (globalThis.chrome && globalThis.chrome.runtime &&
              globalThis.chrome.runtime.lastError) {
            resolve();
            return;
          }
          take(win);
        });
      } catch (e) {
        resolve();
        return;
      }
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(take, function () { resolve(); });
      }
    });
  })();

  // Writes a pulled query into the page and searches it. The shell's search()
  // deliberately does not touch input.value, so the input is set here — the
  // same programmatic set the boot path does, and like it, it is not a typing
  // event, so nothing about IME composition is being interrupted.
  //
  // Value only: no focus, no selection. The user typed this in the omnibox and
  // is still there, so a panel that grabbed focus (or moved a caret in an input
  // that happens to be focused) would take the keystrokes meant for it.
  function applyPendingQuery(query, scope) {
    // The search has to be VISIBLE: an omnibox query that landed behind the
    // saved or settings view would look like nothing happened.
    showView("search");
    var shellModule = globalThis.__okpyeonSearchShell;
    var controller = shellModule && typeof shellModule.controller === "function"
      ? shellModule.controller()
      : null;
    if (!controller) return Promise.resolve({ applied: false, reason: "no-shell" });
    var inputEl = document.getElementById("okp-input");
    if (inputEl) inputEl.value = query;
    // An omnibox-handed query carries its scope explicitly (native words
    // ADDENDUM); no scope means the toggle was off, and the session scope
    // stands. The shell owns the state; this only hands the switch over.
    if (scope === "all" && typeof controller.syncScope === "function") {
      controller.syncScope("all");
    }
    return Promise.resolve(controller.search(query)).then(function () {
      return { applied: true, query: query };
    }, function () {
      // The search reporting an error is the shell's business, not the poke's.
      return { applied: true, query: query };
    });
  }

  // Exposed on __okpyeonSidebar so the harness can drive it with no runtime.
  function handleWorkerMessage(message) {
    if (!message || message.type !== "pendingQueryChanged") {
      return Promise.resolve({ applied: false, reason: "ignored" });
    }
    return bootSettled.then(function () {
      return ownWindowReady;
    }).then(function () {
      if (typeof message.windowId === "number" &&
          typeof ownWindowId === "number" &&
          message.windowId !== ownWindowId) {
        return { applied: false, reason: "other-window" };
      }
      return pendingQuery().then(function (pending) {
        if (pending.view) {
          showView(pending.view);
          return { applied: true, view: pending.view };
        }
        // Empty means another panel won the read-once race, or the poke was
        // stale. Either way there is nothing to show and nothing to clear.
        if (!pending.query) return { applied: false, reason: "nothing-pending" };
        return applyPendingQuery(pending.query, pending.scope);
      });
    });
  }

  // Real runtime only: the harness has no onMessage, and drives the handler
  // directly instead. Returns nothing — the reply channel is not used.
  (function () {
    var chromeObj = globalThis.chrome;
    var runtime = chromeObj && chromeObj.runtime;
    if (!runtime || !runtime.id || !runtime.onMessage ||
        typeof runtime.onMessage.addListener !== "function") {
      return;
    }
    runtime.onMessage.addListener(function (message) {
      handleWorkerMessage(message);
    });
  })();

  /* ------------------------------------------------------------------ *
   * Live settings (native words ADDENDUM)
   *
   * The settings view writes through the worker, the worker writes storage,
   * and storage.onChanged is how every open surface hears about it, the
   * same channel saved-view.js and the renderer already listen on. The
   * Korean-word-search toggle, the readings toggles and the language matter
   * to this page's chrome; the record in `newValue` is the worker's own
   * normalized write, read with the same `=== true` strictness the worker
   * applies. Exposed for the harness, which has no chrome.storage to fire
   * it; the promise resolves once the language (the one asynchronous part)
   * is applied.
   * ------------------------------------------------------------------ */

  function handleStorageChanged(changes, area) {
    // Recent lookups ADDENDUM: a lookup on a page, Clear, or the setting
    // changing all show at once while the list is up.
    if (area === "local" && changes && (changes.okpRecent || changes.okpSettings)) {
      recent.refresh();
    }
    if (area !== "local" || !changes || !changes.okpSettings) {
      return Promise.resolve(false);
    }
    var next = changes.okpSettings.newValue;
    var record = next !== null && typeof next === "object" ? next : {};
    var shell = globalThis.__okpyeonSearchShell;
    var controller = shell && typeof shell.controller === "function"
      ? shell.controller()
      : null;
    if (controller) {
      if (typeof controller.setNativeEnabled === "function") {
        controller.setNativeEnabled(record.nativeWords === true);
      }
      if (typeof controller.setSinoEnabled === "function") {
        controller.setSinoEnabled({
          ja: record.jaReadings === true,
          zh: record.zhReadings === true
        });
      }
      // The language flag flips with the record, so the shell's re-run
      // lookup carries ko exactly when the new language is 한국어.
      if (typeof controller.setKoEnabled === "function") {
        controller.setKoEnabled(record.language === "ko");
      }
    }
    return applyLanguage(record.language);
  }

  (function () {
    var chromeObj = globalThis.chrome;
    var runtime = chromeObj && chromeObj.runtime;
    var storage = chromeObj && chromeObj.storage;
    if (!runtime || !runtime.id || !storage || !storage.onChanged ||
        typeof storage.onChanged.addListener !== "function") {
      return;
    }
    storage.onChanged.addListener(function (changes, area) {
      handleStorageChanged(changes, area);
    });
  })();

  // The loader's own change event is what re-labels: it fires once the new
  // table is installed, after the round trip a Korean switch costs.
  if (I18N) {
    I18N.onChange(function () {
      renderNav();
      renderChrome();
      recent.refresh();
    });
  }

  // The registries themselves, so a check can prove that a NEW view or a new
  // action needs nothing but an entry — the same hook content.js exposes for
  // its badge registry.
  globalThis.__okpyeonSidebar = {
    viewRegistry: SIDEBAR_VIEWS,
    actionRegistry: HEADER_ACTIONS,
    registerView: registerView,
    renderNav: renderNav,
    renderActions: renderActions,
    showView: showView,
    activeView: function () { return activeKey; },
    handleWorkerMessage: handleWorkerMessage,
    handleStorageChanged: handleStorageChanged,
    renderChrome: renderChrome,
    recent: recent,
    ready: ready
  };
})();
