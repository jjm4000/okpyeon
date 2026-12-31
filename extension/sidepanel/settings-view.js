/*
 * Okpyeon — the side panel's SETTINGS view.
 *
 * A classic script loaded after sidepanel.js, self-registering the same way
 * saved-view.js does.
 *
 * The page is EXPECTED TO GROW, so it is a declarative schema plus one generic
 * renderer, in the same spirit as content.js's badge registry: a new setting is
 * ONE entry in SETTINGS_SCHEMA and nothing else. Groups are emitted in schema
 * order, so a new entry either slots into a section that already exists or
 * opens a new one, with no renderer change. A new setting TYPE is one more case
 * in the single control-builder switch — and that switch is the ONLY place in
 * this file allowed to branch. Nothing here may name an individual setting.
 *
 * Every control writes through `settingsSet` the moment it changes: there is no
 * save button, and no local copy of the settings that could drift.
 *
 * The page is built when it is shown and when the language changes. A setting
 * that changes while it shows, by a control here or on another surface, is
 * painted into the control that is already there (sync), so nothing scrolls
 * and the keyboard stays where it was.
 *
 * Exposed for the test harness as globalThis.__okpyeonSettingsView:
 *
 *   schema        the live SETTINGS_SCHEMA array
 *   render()      re-read settings + folders and rebuild the controls
 *   sync()        paint the settings as last read into the controls
 *   settings()    the settings object as last read
 *   folders()     the folders as last read
 *   lastBackup()  the file Save backup last made, {filename, body}
 *   controlId(k)  the DOM id the renderer gives an entry's control
 */
(function () {
  "use strict";

  var sidebar = globalThis.__okpyeonSidebar;
  if (!sidebar || typeof sidebar.registerView !== "function") return;

  // Copy comes through the message-table loader (i18n.js), which loads
  // before this script on every surface; keys stand in on a page without it.
  var I18N = globalThis.__okpyeonI18n || null;

  function t(key, subs) {
    return I18N ? I18N.t(key, subs) : String(key);
  }

  /* ------------------------------------------------------------------ *
   * The schema
   *
   * Entry: {
   *   key,            // dot-path into the settings object; also the control's id
   *   groupKey,       // message key of the heading it renders under; groups
   *                   //   appear in schema order
   *   type,           // "select" | "checkset" | "folder-select" | "toggle" | "segmented"
   *                   //   | "site-list" | "backup" (two buttons, no value)
   *   labelKey,       // message key of the visible label
   *   descriptionKey, // optional: message key of the muted second line
   *   options,        // [{value, labelKey}] — omitted by folder-select, which
   *                   //   resolves its options from the worker's folders at
   *                   //   render time, and by toggle, which has none
   *   default,        // what a settings object without the key reads as
   *   action          // optional: {labelKey, doneKey, message}, a one-shot
   *                   //   button beside the control that sends `message` to
   *                   //   the worker and then reads doneKey
   * }
   *
   * Copy is a KEY, never text (SPEC "Korean language mode"). withText()
   * gives each entry the matching plain property (group, label, description,
   * an option's label) as a getter over the loader, so the renderer and the
   * harness read finished text in the active language. An entry with a
   * literal group or label and no key (the harness's probe) still works: a
   * getter is installed only where a key is given.
   * ------------------------------------------------------------------ */

  function withText(spec) {
    [["group", "groupKey"], ["label", "labelKey"], ["description", "descriptionKey"]]
      .forEach(function (pair) {
        if (typeof spec[pair[1]] !== "string") return;
        Object.defineProperty(spec, pair[0], {
          enumerable: true,
          get: function () { return t(spec[pair[1]]); }
        });
      });
    if (Array.isArray(spec.options)) spec.options = spec.options.map(withText);
    return spec;
  }

  var SETTINGS_SCHEMA = [
    // Language (SPEC): one control, first group, drives chrome and
    // definitions together. The two option labels are each language's own
    // name and are the same in both tables. A segmented control (mockup B,
    // user-picked 2026-09-01): both options visible, one tap. If a third
    // language is ever added, switch this row's type to "select".
    {
      key: "language",
      groupKey: "group.language",
      type: "segmented",
      labelKey: "language.label",
      descriptionKey: "language.sub",
      options: [
        { value: "en", labelKey: "language.en" },
        { value: "ko", labelKey: "language.ko" }
      ],
      default: "en"
    },
    {
      key: "nativeWords",
      groupKey: "group.search",
      type: "toggle",
      labelKey: "nativeWords.label",
      descriptionKey: "nativeWords.sub",
      // On by default since settings v2 (2026-10-25).
      default: true
    },
    // Recent lookups ADDENDUM (2026-10-26): on by default, with Clear list.
    {
      key: "recentLookups",
      groupKey: "group.search",
      type: "toggle",
      labelKey: "recentLookups.label",
      descriptionKey: "recentLookups.sub",
      default: true,
      action: { labelKey: "recent.clearNow", doneKey: "recent.cleared", message: { type: "recentClear" } }
    },
    {
      key: "jaReadings",
      groupKey: "group.readings",
      type: "toggle",
      labelKey: "jaReadings.label",
      descriptionKey: "jaReadings.sub",
      default: false
    },
    {
      key: "zhReadings",
      groupKey: "group.readings",
      type: "toggle",
      labelKey: "zhReadings.label",
      descriptionKey: "zhReadings.sub",
      default: false
    },
    {
      key: "defaultFolderId",
      groupKey: "group.saving",
      type: "folder-select",
      labelKey: "defaultFolder.label",
      default: "f0"
    },
    // Backup of saved words ADDENDUM: not a setting, two buttons.
    {
      key: "backup",
      groupKey: "group.saving",
      type: "backup",
      labelKey: "backup.label",
      descriptionKey: "backup.sub"
    },
    {
      key: "anki.wordFront",
      groupKey: "group.anki",
      type: "segmented",
      labelKey: "anki.wordFront",
      options: [
        { value: "hanja", labelKey: "anki.field.hanja" },
        { value: "hangul", labelKey: "anki.field.hangul" }
      ],
      default: "hanja"
    },
    {
      key: "anki.wordBack",
      groupKey: "group.anki",
      type: "checkset",
      labelKey: "anki.wordBack",
      options: [
        { value: "hanja", labelKey: "anki.field.hanja" },
        { value: "hangul", labelKey: "anki.field.hangul" },
        { value: "defs", labelKey: "anki.field.defs" }
      ],
      default: ["hangul", "defs"]
    },
    {
      key: "anki.charFront",
      groupKey: "group.anki",
      type: "segmented",
      labelKey: "anki.charFront",
      options: [
        { value: "char", labelKey: "anki.field.char" },
        { value: "eumhun", labelKey: "anki.field.eumhun" }
      ],
      default: "char"
    },
    {
      key: "anki.charBack",
      groupKey: "group.anki",
      type: "checkset",
      labelKey: "anki.charBack",
      options: [
        { value: "char", labelKey: "anki.field.char" },
        { value: "eumhun", labelKey: "anki.field.eumhun" },
        { value: "readings", labelKey: "anki.field.readings" },
        { value: "defs", labelKey: "anki.field.defs" },
        { value: "lvl", labelKey: "anki.field.lvl" },
        // Sibling Sino readings: always offered, default unchecked, and
        // independent of the jaReadings/zhReadings display toggles. The
        // checkset is its own per-field choice.
        { value: "ja", labelKey: "anki.field.ja" },
        { value: "zh", labelKey: "anki.field.zh" }
      ],
      default: ["eumhun", "defs"]
    },
    // Popup off per site ADDENDUM (2026-10-26): the last group, since most
    // readers never touch it.
    {
      key: "offSites",
      groupKey: "group.sites",
      type: "site-list",
      labelKey: "sites.label",
      descriptionKey: "sites.sub",
      default: []
    }
  ].map(withText);

  /* ------------------------------------------------------------------ *
   * Worker access — the same probe sidepanel.js uses.
   * ------------------------------------------------------------------ */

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
          if (globalThis.chrome && globalThis.chrome.runtime &&
              globalThis.chrome.runtime.lastError) {
            done(null);
            return;
          }
          done(response || null);
        });
      } catch (e) {
        done(null);
        return;
      }
      if (maybePromise && typeof maybePromise.then === "function") {
        maybePromise.then(function (response) { done(response || null); },
                          function () { done(null); });
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * Dot-paths
   *
   * The schema addresses settings by path, so reading and patching are two
   * tiny generic functions rather than a switch over field names.
   * ------------------------------------------------------------------ */

  function readPath(source, path) {
    var parts = String(path).split(".");
    var value = source;
    for (var i = 0; i < parts.length; i++) {
      if (value == null || typeof value !== "object") return undefined;
      value = value[parts[i]];
    }
    return value;
  }

  // "anki.wordBack" + value -> {anki: {wordBack: value}}. The worker
  // shallow-merges the patch, so the nesting has to be built here.
  function buildPatch(path, value) {
    var parts = String(path).split(".");
    var patch = {};
    var node = patch;
    for (var i = 0; i < parts.length - 1; i++) {
      node[parts[i]] = {};
      node = node[parts[i]];
    }
    node[parts[parts.length - 1]] = value;
    return patch;
  }

  function currentValue(entry) {
    var value = readPath(settings, entry.key);
    if (value !== undefined) return value;
    return Array.isArray(entry.default) ? entry.default.slice() : entry.default;
  }

  function controlId(key) {
    return "okp-set-" + String(key).split(".").join("-");
  }

  function labelId(key) {
    return controlId(key) + "-label";
  }

  /* ------------------------------------------------------------------ *
   * State
   * ------------------------------------------------------------------ */

  var root = null;
  var body = null;
  var settings = {};
  var folders = [];
  var available = true;

  // One per control on the page: {key, paint}. paint() shows the current value.
  var controls = [];
  // One per action button: makes it ready again.
  var actions = [];
  // key -> writes under way. The control already shows what the reader chose,
  // and an older value that arrives meanwhile must not undo it.
  var writing = Object.create(null);

  function sync() {
    controls.forEach(function (control) {
      if (!writing[control.key]) control.paint();
    });
    updateSealRoom();
  }

  // Sends a change of one entry. The answer holds the settings as stored, and
  // painting them puts a control back when its write failed.
  function send(entry, message) {
    writing[entry.key] = (writing[entry.key] || 0) + 1;
    return sendToWorker(message).then(function (res) {
      writing[entry.key]--;
      if (res && res.ok === true && res.settings) {
        settings = res.settings;
        // The language takes effect from the answer itself, ahead of the
        // storage event every other surface waits for.
        if (I18N) I18N.setLanguage(settings.language);
      }
      sync();
      return res;
    });
  }

  function write(entry, value) {
    return send(entry, { type: "settingsSet", patch: buildPatch(entry.key, value) });
  }

  /* ------------------------------------------------------------------ *
   * The control builder — the one switch in this file.
   *
   * Adding a TYPE means one more case here. Adding a SETTING means no change
   * at all: the schema entry is the whole of it.
   * ------------------------------------------------------------------ */

  function optionsFor(entry) {
    if (entry.type === "folder-select") {
      return folders.map(function (folder) {
        return { value: folder.id, label: folder.name };
      });
    }
    return entry.options || [];
  }

  function buildSelect(entry) {
    var select = document.createElement("select");
    select.id = controlId(entry.key);
    select.className = "settings-select";
    var drawn = "";
    controls.push({ key: entry.key, paint: function () {
      var options = optionsFor(entry);
      // The list may be open: it is only made again when it differs.
      if (JSON.stringify(options) !== drawn) {
        drawn = JSON.stringify(options);
        while (select.firstChild) select.removeChild(select.firstChild);
        options.forEach(function (spec) {
          var option = document.createElement("option");
          option.value = String(spec.value);
          option.textContent = String(spec.label);
          select.appendChild(option);
        });
      }
      select.value = String(currentValue(entry));
    } });
    select.addEventListener("change", function () { write(entry, select.value); });
    return select;
  }

  // A segmented control: every option visible as a button, exactly one
  // pressed. Reads back through `.value` like a select. To a screen reader it
  // is a group of radio buttons, so it has their keys: Tab goes to the pressed
  // one and the arrows move the choice.
  function buildSegmented(entry) {
    var box = document.createElement("div");
    box.id = controlId(entry.key);
    box.className = "settings-segmented";
    box.setAttribute("role", "radiogroup");
    box.setAttribute("aria-labelledby", labelId(entry.key));
    function press(value) {
      buttons.forEach(function (button) {
        var on = button.getAttribute("data-value") === value;
        button.setAttribute("aria-checked", on ? "true" : "false");
        button.tabIndex = on ? 0 : -1;
      });
    }
    function choose(value) {
      if (value === box.value) return;
      press(value);
      write(entry, value);
    }
    var buttons = optionsFor(entry).map(function (option) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "settings-segment";
      button.setAttribute("role", "radio");
      button.setAttribute("data-value", String(option.value));
      button.textContent = String(option.label);
      button.addEventListener("click", function () { choose(String(option.value)); });
      box.appendChild(button);
      return button;
    });
    box.addEventListener("keydown", function (e) {
      var step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      var at = buttons.indexOf(e.target);
      if (!step || at < 0) return;
      e.preventDefault();
      var next = buttons[(at + step + buttons.length) % buttons.length];
      next.focus();
      choose(next.getAttribute("data-value"));
    });
    controls.push({ key: entry.key, paint: function () { press(String(currentValue(entry))); } });
    Object.defineProperty(box, "value", {
      get: function () {
        var pressed = box.querySelector('.settings-segment[aria-checked="true"]');
        return pressed ? pressed.getAttribute("data-value") : "";
      }
    });
    return box;
  }

  function buildCheckset(entry) {
    var box = document.createElement("div");
    box.id = controlId(entry.key);
    box.className = "settings-checkset";
    box.setAttribute("role", "group");
    box.setAttribute("aria-labelledby", labelId(entry.key));
    var options = optionsFor(entry);
    var boxes = [];
    for (var i = 0; i < options.length; i++) {
      var label = document.createElement("label");
      label.className = "settings-checkbox";
      var input = document.createElement("input");
      input.type = "checkbox";
      input.className = "settings-check";
      input.value = String(options[i].value);
      input.setAttribute("data-value", String(options[i].value));
      var text = document.createElement("span");
      text.textContent = String(options[i].label);
      label.appendChild(input);
      label.appendChild(text);
      box.appendChild(label);
      boxes.push(input);
    }
    controls.push({ key: entry.key, paint: function () {
      var chosen = currentValue(entry);
      boxes.forEach(function (input) {
        input.checked = Array.isArray(chosen) && chosen.indexOf(input.value) >= 0;
      });
    } });
    // The written value keeps the schema's option order, not the click order,
    // so the exported card fields come out in a stable arrangement.
    box.addEventListener("change", function () {
      var picked = boxes.filter(function (input) { return input.checked; })
        .map(function (input) { return input.value; });
      write(entry, picked);
    });
    return box;
  }

  // A boolean setting is a switch on the title's own line; the title is its
  // label. The write is the raw boolean.
  function buildToggle(entry) {
    var input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.className = "settings-switch";
    input.id = controlId(entry.key);
    controls.push({ key: entry.key, paint: function () {
      input.checked = currentValue(entry) === true;
    } });
    input.addEventListener("change", function () { write(entry, input.checked); });
    return input;
  }

  // Popup off per site ADDENDUM: the sites the page popup is off on, each
  // with "Enable", and a box to add one by name. Both write through
  // siteSet, the worker's one read-change-write of the list.
  function buildSiteList(entry) {
    function setSite(site, off) {
      return send(entry, { type: "siteSet", site: site, off: off });
    }

    var box = document.createElement("div");
    box.className = "settings-sites";
    var list = document.createElement("div");
    list.className = "settings-site-list";
    box.appendChild(list);

    function siteRow(site, i) {
      var row = document.createElement("div");
      row.className = "settings-site";
      row.setAttribute("data-site", site);
      var name = document.createElement("span");
      name.className = "settings-site-name";
      name.id = controlId(entry.key) + "-" + i;
      name.textContent = site;
      var on = document.createElement("button");
      on.type = "button";
      on.className = "settings-site-on";
      on.id = name.id + "-on";
      on.textContent = t("sites.on");
      // "Enable news.example.com": the button alone does not say which.
      on.setAttribute("aria-labelledby", on.id + " " + name.id);
      on.addEventListener("click", function () { setSite(site, false); });
      row.appendChild(name);
      row.appendChild(on);
      return row;
    }

    controls.push({ key: entry.key, paint: function () {
      var value = currentValue(entry);
      var sites = Array.isArray(value) ? value : [];
      // The keyboard may be on a button that is about to go: it moves to the
      // one that takes its place, or to the box below.
      var held = [].indexOf.call(list.querySelectorAll("button"), document.activeElement);
      while (list.firstChild) list.removeChild(list.firstChild);
      if (!sites.length) {
        var empty = document.createElement("p");
        empty.className = "settings-site-empty";
        empty.textContent = t("sites.empty");
        list.appendChild(empty);
      }
      sites.forEach(function (site, i) { list.appendChild(siteRow(site, i)); });
      if (held >= 0) {
        var buttons = list.querySelectorAll("button");
        (buttons[Math.min(held, buttons.length - 1)] || input).focus({ preventScroll: true });
      }
    } });

    var add = document.createElement("div");
    add.className = "settings-site-add";
    var input = document.createElement("input");
    input.type = "text";
    input.id = controlId(entry.key);
    input.className = "settings-site-input";
    input.placeholder = t("sites.add.placeholder");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    var button = document.createElement("button");
    button.type = "button";
    button.className = "settings-site-addbtn";
    button.textContent = t("sites.add");
    var error = document.createElement("p");
    error.className = "settings-site-error";
    error.setAttribute("role", "alert");
    error.hidden = true;
    function submit() {
      var typed = input.value.trim();
      if (!typed) return;
      setSite(typed, true).then(function (res) {
        if (res && res.ok === true) {
          input.value = "";
          input.focus();
          return;
        }
        error.textContent = t("sites.invalid");
        error.hidden = false;
      });
    }
    button.addEventListener("click", submit);
    input.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.isComposing) submit();
    });
    input.addEventListener("input", function () { error.hidden = true; });
    add.appendChild(input);
    add.appendChild(button);
    box.appendChild(add);
    box.appendChild(error);
    return box;
  }

  // Backup of saved words ADDENDUM: the file is made and read in this page;
  // the worker supplies the text and does the merge.
  var REVOKE_MS = 60000; // as in saved-view.js: a Save dialog may be open
  var lastBackup = null;
  // The result line, as {text: () => string, failed}. A language change
  // builds the page again, so the line is drawn from here, in the language of
  // the moment, until the view is next opened.
  var backupResult = null;

  function sayBackup(text, failed) {
    backupResult = { text: text, failed: failed === true };
    drawBackupResult();
  }

  function drawBackupResult() {
    var status = body.querySelector(".settings-backup-status");
    if (!status) return;
    status.textContent = backupResult ? backupResult.text() : "";
    status.classList.toggle("is-error", !!backupResult && backupResult.failed);
  }

  function said(key, subs) {
    return function () { return t(key, subs); };
  }

  function buildBackup(entry) {
    var box = document.createElement("div");
    box.id = controlId(entry.key);
    box.className = "settings-backup";
    var save = document.createElement("button");
    save.type = "button";
    save.className = "settings-backup-save";
    save.textContent = t("backup.save");
    var load = document.createElement("button");
    load.type = "button";
    load.className = "settings-backup-load";
    load.textContent = t("backup.load");
    var file = document.createElement("input");
    file.type = "file";
    file.accept = ".json,application/json";
    file.className = "settings-backup-file";
    file.hidden = true;
    var status = document.createElement("p");
    status.className = "settings-backup-status";
    status.setAttribute("role", "status");

    save.addEventListener("click", function () {
      sendToWorker({ type: "backupGet" }).then(function (res) {
        if (!res || res.ok !== true) {
          sayBackup(said("backup.failed"), true);
          return;
        }
        var url = URL.createObjectURL(new Blob([res.body], { type: "application/json" }));
        var anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = res.filename;
        lastBackup = { filename: res.filename, body: res.body };
        anchor.click();
        setTimeout(function () { URL.revokeObjectURL(url); }, REVOKE_MS);
        sayBackup(said("backup.saved", { COUNT: res.count }));
      });
    });

    load.addEventListener("click", function () { file.click(); });
    file.addEventListener("change", function () {
      var chosen = file.files && file.files[0];
      file.value = ""; // so the same file can be chosen again
      if (chosen) loadBackup(chosen);
    });

    [save, load, file, status].forEach(function (node) { box.appendChild(node); });
    return box;
  }

  // Every word the dictionary has makes a file of under 10 MB, so a larger one
  // is something else, and is not read.
  var BACKUP_BYTES_MAX = 20 * 1024 * 1024;

  function loadBackup(chosen) {
    if (chosen.size > BACKUP_BYTES_MAX) {
      sayBackup(said("backup.invalid"), true);
      return Promise.resolve();
    }
    return chosen.text().then(function (text) {
      return sendToWorker({ type: "backupLoad", text: text });
    }).then(function (res) {
      if (res && res.ok === true) {
        sayBackup(function () {
          return t("backup.added", { COUNT: res.added }) +
            (res.already ? " " + t("backup.already", { COUNT: res.already }) : "") +
            (res.unknown ? " " + t("backup.unknown", { COUNT: res.unknown }) : "") +
            (res.shortened ? " " + t("backup.shortened", { COUNT: res.shortened }) : "");
        });
        return;
      }
      var error = res && res.error;
      sayBackup(said(error === "invalid" ? "backup.invalid"
        : error === "newer" ? "backup.newer" : "backup.failed"), true);
    }, function () {
      sayBackup(said("backup.failed"), true);
    });
  }

  // A schema entry's optional one-shot action (Clear list): sends its
  // message, then reads its done label until something is added again. It stays
  // enabled, since a disabled button drops the keyboard, but does nothing more.
  function buildAction(action) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "settings-action";
    var done = false;
    function paint() {
      button.textContent = t(done ? action.doneKey : action.labelKey);
      button.setAttribute("aria-disabled", done ? "true" : "false");
    }
    button.addEventListener("click", function () {
      if (done) return;
      sendToWorker(action.message).then(function (res) {
        done = !!res && res.ok === true;
        paint();
      });
    });
    actions.push(function () { done = false; paint(); });
    paint();
    return button;
  }

  function buildControl(entry) {
    switch (entry.type) {
      case "select":
      case "folder-select":
        return buildSelect(entry);
      case "segmented":
        return buildSegmented(entry);
      case "checkset":
        return buildCheckset(entry);
      case "site-list":
        return buildSiteList(entry);
      case "backup":
        return buildBackup(entry);
      default:
        // An unknown type is a schema mistake, not a user-facing state: say so
        // quietly rather than dropping the row and hiding the bug.
        var unknown = document.createElement("span");
        unknown.className = "settings-unknown";
        unknown.textContent = "unsupported setting type: " + String(entry.type);
        return unknown;
    }
  }

  /* ------------------------------------------------------------------ *
   * The generic renderer
   * ------------------------------------------------------------------ */

  // Builds the page. The reader keeps their place: the scroll offset, and the
  // control in use, found again as the same one of its row's controls.
  function renderSchema() {
    var top = body.scrollTop;
    var used = body.contains(document.activeElement) ? document.activeElement : null;
    var usedRow = used && used.closest("[data-key]");
    var at = usedRow ? [].indexOf.call(usedRow.querySelectorAll(CONTROLS), used) : -1;
    var rendered = buildSchema();
    sync();
    body.scrollTop = top;
    if (at >= 0) {
      var row = body.querySelector('[data-key="' + usedRow.getAttribute("data-key") + '"]');
      var again = row && row.querySelectorAll(CONTROLS)[at];
      if (again) again.focus({ preventScroll: true });
    }
    return rendered;
  }

  var CONTROLS = "button, input, select";

  function buildSchema() {
    while (body.firstChild) body.removeChild(body.firstChild);
    controls = [];
    actions = [];

    if (!available) {
      var note = document.createElement("p");
      note.className = "settings-unavailable";
      note.textContent = t("settings.unavailable");
      body.appendChild(note);
      return 0;
    }

    var groups = Object.create(null);
    var rendered = 0;
    for (var i = 0; i < SETTINGS_SCHEMA.length; i++) {
      var entry = SETTINGS_SCHEMA[i];
      if (!entry || !entry.key) continue;
      var name = entry.group == null ? "" : String(entry.group);
      var group = groups[name];
      if (!group) {
        group = document.createElement("section");
        group.className = "settings-group";
        group.setAttribute("data-group", name);
        var heading = document.createElement("h2");
        heading.className = "settings-heading";
        heading.textContent = name;
        group.appendChild(heading);
        groups[name] = group;
        body.appendChild(group);      // schema order, by first appearance
      }
      var row = document.createElement("div");
      row.className = "settings-row settings-row--" + entry.type;
      row.setAttribute("data-key", entry.key);
      var label = document.createElement("label");
      label.className = "settings-label";
      label.textContent = entry.label == null ? entry.key : String(entry.label);
      label.id = labelId(entry.key);
      label.setAttribute("for", controlId(entry.key));
      var control = document.createElement("div");
      control.className = "settings-control";
      if (entry.type === "toggle") {
        var head = document.createElement("div");
        head.className = "settings-head";
        head.appendChild(label);
        head.appendChild(buildToggle(entry));
        row.appendChild(head);
      } else {
        row.appendChild(label);
        control.appendChild(buildControl(entry));
      }
      if (entry.description != null && entry.description !== "") {
        var note = document.createElement("p");
        note.className = "settings-note";
        note.textContent = String(entry.description);
        row.appendChild(note);
      }
      if (entry.action && typeof entry.action === "object") {
        control.appendChild(buildAction(entry.action));
      }
      if (control.firstChild) row.appendChild(control);
      group.appendChild(row);
      rendered++;
    }
    body.appendChild(buildAbout());
    drawBackupResult();
    return rendered;
  }

  // The manifest version, reachable only inside the real extension page. The
  // harness and the staging replica have no chrome.*, and the about block
  // must render there too, just without a number.
  function extensionVersion() {
    try {
      if (typeof chrome !== "undefined" && chrome.runtime &&
          typeof chrome.runtime.getManifest === "function") {
        var v = chrome.runtime.getManifest().version;
        if (typeof v === "string" && v !== "") return v;
      }
    } catch (e) { /* fall through: no version line */ }
    return "";
  }

  // The one static block the schema-driven page allows: a single sentence in
  // Etymikon's about-line format (name, version, data note, Source link), so
  // the two sibling apps read the same. Rendered after the groups so it rides
  // the same seal-room measurement as everything else. The message carries
  // the sentence; the wordmark and the link are its two built slots, and a
  // page with no version (the harness, the staging replica) uses the
  // message without that slot.
  function buildAbout() {
    var about = document.createElement("footer");
    about.className = "settings-about";
    var line = document.createElement("p");
    line.className = "about-line";
    var version = extensionVersion();
    var build = {
      WORDMARK: function (text) {
        var wordmark = document.createElement("b");
        wordmark.textContent = text;
        return wordmark;
      },
      GITHUB: function (text) {
        var repo = document.createElement("a");
        repo.className = "about-link";
        repo.href = "https://github.com/jjm4000/okpyeon";
        repo.target = "_blank";
        repo.rel = "noreferrer";
        repo.textContent = text;
        return repo;
      }
    };
    var subs = { WORDMARK: t("wordmark"), VERSION: version, GITHUB: t("link.github") };
    if (I18N) {
      I18N.render(line, version ? "about" : "about.noVersion", subs, build);
    } else {
      line.textContent = t("about");
    }
    about.appendChild(line);
    var review = document.createElement("p");
    review.className = "about-line";
    var link = document.createElement("a");
    link.className = "about-link";
    link.href = location.protocol === "moz-extension:"
      ? "https://addons.mozilla.org/firefox/addon/okpyeon/reviews/"
      : "https://chromewebstore.google.com/detail/enmjfjcemaiabocebnfokcmglfmnfjhl/reviews";
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = t("link.review");
    review.appendChild(link);
    about.appendChild(review);
    return about;
  }

  // One read of each, then one render: folder-select needs the folders, and
  // every control needs the current settings, so neither can be rendered from
  // a stale copy.
  function render() {
    return Promise.all([
      sendToWorker({ type: "settingsGet" }),
      sendToWorker({ type: "savedGet" })
    ]).then(function (answers) {
      var settingsRes = answers[0];
      var savedRes = answers[1];
      if (!settingsRes || settingsRes.ok !== true || !settingsRes.settings) {
        available = false;
        settings = {};
        folders = [];
        renderSchema();
        return false;
      }
      available = true;
      settings = settingsRes.settings;
      folders = (savedRes && savedRes.ok === true && Array.isArray(savedRes.folders))
        ? savedRes.folders
        : [];
      renderSchema();
      return true;
    });
  }

  // Same rule as the other views (SPEC "Corner seal"): the seal shows only
  // when the space under the content fits it, re-measured after render and
  // on resize. Measured against the BODY'S CHILDREN, not the body: the
  // settings-body is a stretched flex scroller whose own box always reaches
  // the view bottom, which would report zero room forever.
  var SEAL_ROOM = 230;
  function updateSealRoom() {
    if (!root || !body || !root.getBoundingClientRect) return;
    var edge = 0;
    for (var i = 0; i < body.children.length; i++) {
      var r = body.children[i].getBoundingClientRect();
      if (r.height > 0 && r.bottom > edge) edge = r.bottom;
    }
    var room = root.getBoundingClientRect().bottom -
      (edge || body.getBoundingClientRect().top);
    root.classList.toggle("view--roomy", room >= SEAL_ROOM);
  }

  if (typeof window !== "undefined" && window.addEventListener) {
    var sealTimer = null;
    window.addEventListener("resize", function () {
      clearTimeout(sealTimer);
      sealTimer = setTimeout(updateSealRoom, 100);
    });
  }

  /* ------------------------------------------------------------------ *
   * Registration
   * ------------------------------------------------------------------ */

  // A language change rebuilds the page: every label is a getter over the
  // loader, so one render is the whole of it.
  if (I18N) {
    I18N.onChange(function () {
      if (body) render();
    });
  }

  // A write by this page or by another surface: a second window, or a page
  // popup turning a site off. A control here holds the value it was painted
  // with, and a checkset writes all of its boxes, so a stale page would undo
  // the other write. The worker is the only writer and the events come in its
  // order, so the last one is what is stored.
  function handleStorageChanged(changes, area) {
    if (area !== "local" || !changes || !body || !shown || !available) return false;
    if (!changes.okpSettings && !changes.okpSaved && !changes.okpRecent) return false;
    var saved = changes.okpSaved && changes.okpSaved.newValue;
    if (saved && Array.isArray(saved.folders)) folders = saved.folders;
    var stored = changes.okpSettings && changes.okpSettings.newValue;
    if (stored) settings = stored;
    var recent = changes.okpRecent && changes.okpRecent.newValue;
    if (recent && Array.isArray(recent.items) && recent.items.length) {
      actions.forEach(function (reset) { reset(); });
    }
    sync();
    return true;
  }

  var shown = false;

  (function () {
    var chromeObj = globalThis.chrome;
    var runtime = chromeObj && chromeObj.runtime;
    var storage = chromeObj && chromeObj.storage;
    if (!runtime || !runtime.id || !storage || !storage.onChanged ||
        typeof storage.onChanged.addListener !== "function") {
      return;
    }
    storage.onChanged.addListener(handleStorageChanged);
  })();

  sidebar.registerView({
    key: "settings",
    labelKey: "tab.settings",
    titleKey: "title.settings",
    mount: function (container) {
      root = container;
      // The jade seal is a permanent fixture of this view (user-directed),
      // not an empty-state mark — see sidepanel.css .view--sealed.
      container.classList.add("view--sealed");
      body = document.createElement("div");
      body.id = "okp-settings";
      body.className = "settings-body";
      container.appendChild(body);
    },
    onHide: function () {
      shown = false;
    },
    onShow: function () {
      shown = true;
      backupResult = null;
      // Folders and the default folder can both have changed in the saved
      // view since the last visit, so every show re-reads.
      render();
    }
  });

  globalThis.__okpyeonSettingsView = {
    schema: SETTINGS_SCHEMA,
    render: render,
    sync: sync,
    handleStorageChanged: handleStorageChanged,
    settings: function () { return settings; },
    folders: function () { return folders.slice(); },
    lastBackup: function () { return lastBackup; },
    controlId: controlId
  };
})();
