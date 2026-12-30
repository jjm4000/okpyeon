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
 * Exposed for the test harness as globalThis.__okpyeonSettingsView:
 *
 *   schema        the live SETTINGS_SCHEMA array
 *   render()      re-read settings + folders and rebuild the controls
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
    // Recent lookups ADDENDUM (2026-10-26): on by default, with Clear now.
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
      groupKey: "group.charCards",
      type: "toggle",
      labelKey: "jaReadings.label",
      descriptionKey: "jaReadings.sub",
      default: false
    },
    {
      key: "zhReadings",
      groupKey: "group.charCards",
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
      type: "select",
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
      type: "select",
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

  /* ------------------------------------------------------------------ *
   * State
   * ------------------------------------------------------------------ */

  var root = null;
  var body = null;
  var settings = {};
  var folders = [];
  var available = true;

  function write(entry, value) {
    return sendToWorker({ type: "settingsSet", patch: buildPatch(entry.key, value) })
      .then(function (res) {
        if (res && res.ok === true && res.settings) {
          settings = res.settings;
          // The language takes effect from the answer itself, ahead of the
          // storage event every other surface waits for.
          if (I18N) I18N.setLanguage(settings.language);
        }
        return res;
      });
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
    var options = optionsFor(entry);
    for (var i = 0; i < options.length; i++) {
      var option = document.createElement("option");
      option.value = String(options[i].value);
      option.textContent = String(options[i].label);
      select.appendChild(option);
    }
    select.value = String(currentValue(entry));
    select.addEventListener("change", function () { write(entry, select.value); });
    return select;
  }

  // A segmented control: every option visible as a button, exactly one
  // pressed. Reads back through `.value` like a select, so the harness and
  // the storage.onChanged re-render treat the two alike; a click writes the
  // option and the re-render paints the pressed state.
  function buildSegmented(entry) {
    var box = document.createElement("div");
    box.id = controlId(entry.key);
    box.className = "settings-segmented";
    box.setAttribute("role", "radiogroup");
    var options = optionsFor(entry);
    var current = String(currentValue(entry));
    for (var i = 0; i < options.length; i++) {
      var button = document.createElement("button");
      button.type = "button";
      button.className = "settings-segment";
      button.setAttribute("role", "radio");
      button.setAttribute("data-value", String(options[i].value));
      button.setAttribute("aria-checked", String(options[i].value) === current ? "true" : "false");
      button.textContent = String(options[i].label);
      button.addEventListener("click", (function (value) {
        return function () {
          if (value === box.value) return;
          write(entry, value);
        };
      })(String(options[i].value)));
      box.appendChild(button);
    }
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
    var options = optionsFor(entry);
    var value = currentValue(entry);
    var chosen = Array.isArray(value) ? value : [];
    var boxes = [];
    for (var i = 0; i < options.length; i++) {
      var label = document.createElement("label");
      label.className = "settings-checkbox";
      var input = document.createElement("input");
      input.type = "checkbox";
      input.className = "settings-check";
      input.value = String(options[i].value);
      input.setAttribute("data-value", String(options[i].value));
      input.checked = chosen.indexOf(options[i].value) >= 0;
      var text = document.createElement("span");
      text.textContent = String(options[i].label);
      label.appendChild(input);
      label.appendChild(text);
      box.appendChild(label);
      boxes.push(input);
    }
    // The written value keeps the schema's option order, not the click order,
    // so the exported card fields come out in a stable arrangement.
    box.addEventListener("change", function () {
      var picked = boxes.filter(function (input) { return input.checked; })
        .map(function (input) { return input.value; });
      write(entry, picked);
    });
    return box;
  }

  // A boolean setting is one checkbox in the checkset's clothes: same label
  // wrapper, same accent, no option list. The write is the raw boolean.
  function buildToggle(entry) {
    var label = document.createElement("label");
    label.className = "settings-checkbox settings-toggle";
    var input = document.createElement("input");
    input.type = "checkbox";
    input.className = "settings-check";
    input.id = controlId(entry.key);
    input.checked = currentValue(entry) === true;
    var text = document.createElement("span");
    text.textContent = t("toggle.enabled");
    label.appendChild(input);
    label.appendChild(text);
    input.addEventListener("change", function () { write(entry, input.checked); });
    return label;
  }

  // Popup off per site ADDENDUM: the sites the page popup is off on, each
  // with "Turn back on", and a box to add one by name. Both write through
  // siteSet, the worker's one read-change-write of the list, and the page
  // re-renders from its answer.
  function setSite(entry, site, off) {
    return sendToWorker({ type: "siteSet", site: site, off: off }).then(function (res) {
      if (res && res.ok === true && res.settings) {
        settings = res.settings;
        renderSchema();
        updateSealRoom();
      }
      return res;
    });
  }

  function buildSiteList(entry) {
    var box = document.createElement("div");
    box.className = "settings-sites";
    var value = currentValue(entry);
    var sites = Array.isArray(value) ? value : [];
    var list = document.createElement("div");
    list.className = "settings-site-list";
    if (!sites.length) {
      var empty = document.createElement("p");
      empty.className = "settings-site-empty";
      empty.textContent = t("sites.empty");
      list.appendChild(empty);
    }
    sites.forEach(function (site) {
      var row = document.createElement("div");
      row.className = "settings-site";
      row.setAttribute("data-site", site);
      var name = document.createElement("span");
      name.className = "settings-site-name";
      name.textContent = site;
      var on = document.createElement("button");
      on.type = "button";
      on.className = "settings-site-on";
      on.textContent = t("sites.on");
      on.addEventListener("click", function () { setSite(entry, site, false); });
      row.appendChild(name);
      row.appendChild(on);
      list.appendChild(row);
    });
    box.appendChild(list);

    var add = document.createElement("div");
    add.className = "settings-site-add";
    var input = document.createElement("input");
    input.type = "text";
    input.id = controlId(entry.key);
    input.className = "settings-site-input";
    input.placeholder = t("sites.add.placeholder");
    input.setAttribute("aria-label", t("sites.add.placeholder"));
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");
    var button = document.createElement("button");
    button.type = "button";
    button.className = "settings-site-addbtn";
    button.textContent = t("sites.add");
    var error = document.createElement("p");
    error.className = "settings-site-error";
    error.textContent = t("sites.invalid");
    error.hidden = true;
    function submit() {
      var typed = input.value.trim();
      if (!typed) return;
      setSite(entry, typed, true).then(function (res) {
        if (res && res.ok === true) {
          var again = document.getElementById(controlId(entry.key));
          if (again) again.focus();
          return;
        }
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
  // The result line, as {text: () => string, failed}. A load that adds a
  // folder re-renders this page, so the line is drawn from here, in the
  // language of the moment, until the view is next opened.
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

  function loadBackup(chosen) {
    return chosen.text().then(function (text) {
      return sendToWorker({ type: "backupLoad", text: text });
    }).then(function (res) {
      if (res && res.ok === true) {
        sayBackup(function () {
          return t("backup.added", { COUNT: res.added }) +
            (res.already ? " " + t("backup.already", { COUNT: res.already }) : "");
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

  // A schema entry's optional one-shot action (Clear now): sends its
  // message, then reads its done label until the next render.
  function buildAction(action) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "settings-action";
    button.textContent = t(action.labelKey);
    button.addEventListener("click", function () {
      button.disabled = true;
      sendToWorker(action.message).then(function (res) {
        if (res && res.ok === true && action.doneKey) {
          button.textContent = t(action.doneKey);
        } else {
          button.disabled = false;
        }
      });
    });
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
      case "toggle":
        return buildToggle(entry);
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

  function renderSchema() {
    while (body.firstChild) body.removeChild(body.firstChild);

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
      label.setAttribute("for", controlId(entry.key));
      row.appendChild(label);
      if (entry.description != null && entry.description !== "") {
        var note = document.createElement("p");
        note.className = "settings-note";
        note.textContent = String(entry.description);
        row.appendChild(note);
      }
      var control = document.createElement("div");
      control.className = "settings-control";
      control.appendChild(buildControl(entry));
      if (entry.action && typeof entry.action === "object") {
        control.appendChild(buildAction(entry.action));
      }
      row.appendChild(control);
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
        updateSealRoom();
        return false;
      }
      available = true;
      settings = settingsRes.settings;
      folders = (savedRes && savedRes.ok === true && Array.isArray(savedRes.folders))
        ? savedRes.folders
        : [];
      renderSchema();
      updateSealRoom();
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

  // Another surface can write while this page shows: a second window, or a
  // page popup turning a site off. A control here holds the value it was
  // rendered with, and a checkset writes all of its boxes, so a stale page
  // would undo the other write. Re-read, except while a site is being typed.
  function handleStorageChanged(changes, area) {
    if (area !== "local" || !changes) return false;
    if (!changes.okpSettings && !changes.okpSaved && !changes.okpRecent) return false;
    if (!body || !shown || sameSettings(changes)) return false;
    var focused = document.activeElement;
    if (focused && body.contains(focused) && focused.type === "text") return false;
    render();
    return true;
  }

  // The event of a write this page made itself, already on screen.
  function sameSettings(changes) {
    return !!changes.okpSettings && !changes.okpSaved && !changes.okpRecent &&
      JSON.stringify(changes.okpSettings.newValue) === JSON.stringify(settings);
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
      render();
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
    handleStorageChanged: handleStorageChanged,
    settings: function () { return settings; },
    folders: function () { return folders.slice(); },
    lastBackup: function () { return lastBackup; },
    controlId: controlId
  };
})();
