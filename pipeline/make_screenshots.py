"""Regenerate the Chrome Web Store screenshot sets.

    python pipeline/make_screenshots.py

Writes two sets from the same scene definitions: the English UI to
screenshots/, and the Korean UI (the 한국어 language setting: Korean menus,
Korean definitions, 우리말샘 source links) to screenshots/ko/. The files are
numbered in the order of the store page (ORDER), which takes the first five;
the README uses some of the rest. Every file is 1280x800 24-bit RGB with no
alpha channel, which is what the store accepts.
The promotional tiles are a separate script (make_promo.py); this one only
touches the numbered shots.

How it works
------------
Chrome 151 headless ignores --load-extension, so there is no way to capture the
real extension running on a real page. Instead two staging pages in
pipeline/screenshots/ load the REAL extension code (lookup.js, saved.js,
content.js, the sidepanel scripts, the shipped CSS, the shipped data files)
behind the __hanjaHoverTestRuntime stub those scripts already accept in place of
chrome.runtime. Everything in the resulting pixels is the product's own
rendering; only the message transport is local. See pipeline/README.md.

This script then:

  1. serves the repo root over http on a free port (the staging pages use ES
     modules and fetch, neither of which works from file://),
  2. drives ONE headless Chrome over CDP -- a small websocket client and a
     synchronous JSON-RPC loop live in cdp.py, shared with run_selfchecks.py,
     so the whole tool is Python 3.12 stdlib plus PIL and there is no Node
     dependency,
  3. captures each scene in its own tab, with the viewport size set BEFORE
     navigation (content.js hides the popup on resize, so a late resize would
     empty the shot),
  4. docks the sidebar beside a page, or mounts it alone on a quiet backdrop
     when it is the whole subject, and puts the shot's caption above it
     (shots-caption.html, in Noto Serif KR, which must be installed),
  5. asserts, per shot, both what the DOM says (the popup is up, the variant
     note rendered) and what the picture is (exact size, RGB, no alpha),
  6. and only then moves the files into screenshots/ (or screenshots/ko/).
     Any failed assertion leaves the committed sets untouched.

The Korean set is the same SHOTS list run with lang=ko appended to every
staging URL: the staging pages install the ko message table, set the language
setting to 한국어 and pass the flag through every lookup, exactly as the
worker does. A check's expected text is written once as an {en, ko} pair
and resolved per run; checks that only make sense under 한국어 (a Korean
definition on screen, the 우리말샘 link) are marked ko-only and pass
vacuously under English.

Flags
-----
    --lang en|ko|both   which set(s) to regenerate (default both)
    --only parts,character  regenerate just these shots (still writes atomically)
    --keep-temp         leave the working directory in place for inspection
"""

import argparse
import shutil
import sys
import tempfile
import time
import urllib.parse
from pathlib import Path

from PIL import Image

from cdp import Chrome, Tab, serve_root

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "screenshots"
# The Korean set sits beside the English one, same names, so the two can be
# diffed shot for shot.
OUT_DIRS = {"en": OUT_DIR, "ko": OUT_DIR / "ko"}
STAGE_DIR = "pipeline/screenshots"

SHOT_W, SHOT_H = 1280, 800
# The store shows a shot at half its size, where 13px text is a smudge. So a
# shot is an 800x500 window at 1.6, which keeps every size whole. A shot may
# set "dark": True to capture under prefers-color-scheme: dark (both staging
# pages and all the product surfaces restyle themselves).
ZOOM = 1.6
# The strip over every shot, with one line saying what the picture is about.
# What is left under it is 440 of the page's pixels.
CAPTION_H = 96
VIEW_H = SHOT_H - CAPTION_H
# Chrome opens its side panel 360 wide.
PANEL_W = 360
SEPARATOR = (218, 220, 224)
SEPARATOR_DARK = (60, 64, 67)

# A "solo" shot is the sidebar alone, 400x410 unless the shot sets a "height"
# (one for each language), centered on a flat backdrop.
# The backdrop must sit far enough under the panel's white that the panel
# reads as a card; the border is rgba(0,0,0,0.12) flattened onto it, and the
# halo a band of fainter grey standing in for a shadow.
SOLO_W, SOLO_H = 400, 410
SOLO_BACKDROP = (233, 235, 239)
SOLO_BORDER = (205, 207, 210)
SOLO_HALO = (224, 226, 230)
SOLO_RING = 4


# --------------------------------------------------------------------------
# The scenes.
#
# Every shot is a whole-viewport page capture ("page"), a side-panel capture
# mounted alone on the neutral backdrop ("solo"), or a page capture docked
# beside a side-panel capture ("composite"). `caption` is the line above it. `page` and
# `panel` are query strings for the staging pages; a "set" key in either turns
# the named settings toggles on for the scene (the committed seeding path; no
# defaults are ever hand-edited for a capture). `checks` are JS expressions
# that must all evaluate true after the page signals ready, before anything is
# captured. The Korean run appends lang=ko to the same query string.
# --------------------------------------------------------------------------

# Shorthands for the checks, which all run against the content script's own
# test hook rather than poking at the DOM blind. Expected text is a plain
# string when both languages render it, or an {en, ko} pair (L) resolved for
# the run in hand; the pair's Korean side is the ko message table's string.
# An expression may be a string or a function of the language code.


def L(en, ko):
    return {"en": en, "ko": ko}


def word(text, lang):
    return text[lang] if isinstance(text, dict) else text


def resolve(expression, lang):
    return expression(lang) if callable(expression) else expression


POPUP_UP = ("popup is visible", "globalThis.__hanjaHover.isVisible()")


def head_is(text):
    return (
        f"card headline is {text}",
        f'globalThis.__hanjaHover.query(".card .surface").textContent === "{text}"',
    )


def text_is(label, expression, text):
    """`expression` names a JS string; it must equal the language's text."""
    return (label, lambda lang: f'{expression} === "{word(text, lang)}"')


def has_text(label, selector, text):
    return (
        label,
        lambda lang: f'[...globalThis.__hanjaHover.queryAll("{selector}")]'
                     f'.some((n) => n.textContent.includes("{word(text, lang)}"))',
    )


def panel_has(label, selector, text=None):
    if text is None:
        return (label, f'!!document.querySelector("{selector}")')
    return (
        label,
        lambda lang: f'[...document.querySelectorAll("{selector}")]'
                     f'.some((n) => n.textContent.includes("{word(text, lang)}"))',
    )


def ko_only(check):
    """A check that only the Korean run can satisfy; the English run passes
    it without evaluating anything."""
    label, expression = check
    return (f"{label} (ko)",
            lambda lang: resolve(expression, lang) if lang == "ko" else "true")


# What makes a Korean shot Korean, as the checks see it: a Korean definition
# in a card's gloss slot (under 한국어 the Korean senses replace the English;
# hangul in a .gloss-text can only come from ko.json) and the 우리말샘 source
# link on the card whose entry carries a sense code.
KO_DEFINITION = ko_only((
    "a Korean definition is on screen",
    '[...globalThis.__hanjaHover.queryAll(".card .glosses .gloss-text")]'
    ".some((n) => /[가-힣]/.test(n.textContent))",
))
KO_SOURCE_LINK = ko_only(has_text(
    "우리말샘 link on a card", ".card a.urimalsaem",
    "우리말샘 ↗"))

# Text the two language tables render differently, pinned once each.
ALL_WORDS = L("All words", "전체 단어")
MADE_OF = L("Made of", "짜임")
COMPOUNDS = L("Compounds", "단어")
LEVEL_MIDDLE = L("Middle school", "중학")
MARKER_JA = L("JP", "일")
EXPORT = L("Export", "내보내기")


# The Japanese and Chinese readings are off by default, so most shots go without.
NO_READINGS = ("no Japanese or Chinese readings",
               '!globalThis.__hanjaHover.query(".sino-line")')


SHOTS = [
    {
        "slug": "korean-word",
        "caption": L("Highlight a Korean word to see its hanja",
                     "한글 단어를 드래그하면 한자가 나옵니다"),
        "kind": "page",
        # 국민 highlighted: a Korean word and the hanja behind it. First in both
        # sets: two of the three users who reviewed the listing would have
        # installed at this one, and one took 天 alone for a children's tool.
        "page": {"scene": "2", "scroll": 294},
        "checks": [POPUP_UP, head_is("國民"),
                   has_text("hangul headline", ".card .hangul", "국민"),
                   has_text("a row for 國", ".char-rows .reading-row", "나라 국"),
                   has_text("a row for 民", ".char-rows .reading-row", "백성 민"),
                   NO_READINGS, KO_DEFINITION, KO_SOURCE_LINK],
    },
    {
        "slug": "character",
        "caption": L("Highlight hanja to see meanings and common words",
                     "한자를 드래그하면 음훈과 뜻, 단어가 나옵니다"),
        "kind": "page",
        # 天: one character, its eumhun, its meanings and the words it builds.
        "page": {"scene": "1", "scroll": 304},
        "checks": [POPUP_UP, head_is("天"),
                   has_text("compounds listed", ".compounds .cpd-hangul", "천사"),
                   has_text("compounds label", ".label", COMPOUNDS),
                   NO_READINGS, KO_DEFINITION, KO_SOURCE_LINK],
    },
    {
        "slug": "long-word",
        "caption": L("Long words split into parts",
                     "긴 단어는 나누어 보여 줍니다"),
        "kind": "page",
        # 자본주의: a long word split into the words and characters in it.
        "page": {"scene": "3", "scroll": 536, "w": 430},
        "checks": [POPUP_UP, head_is("資本主義"),
                   has_text("the words it is made of", ".part-row", "資本"),
                   NO_READINGS, KO_DEFINITION, KO_SOURCE_LINK],
    },
    {
        "slug": "sidebar-search",
        "caption": L("Search in the sidebar",
                     "사이드바에서 검색할 수 있습니다"),
        "kind": "composite",
        # The sidebar beside a page, the way it is used. 사기 is a word an
        # adult hesitates over: fraud, morale and porcelain sound the same.
        "page": {"scene": "0", "scroll": 0},
        "panel": {"view": "search", "q": "사기"},
        "checks": [
            has_text("詐欺 listed", ".spell-chip", "詐欺"),
            has_text("士氣 listed", ".spell-chip", "士氣"),
            text_is("All words is the active pill",
                    'document.querySelector(".scope-pill--active").textContent',
                    ALL_WORDS),
            KO_DEFINITION],
    },
    {
        "slug": "saved-words",
        "caption": L("Save words and export them to Anki",
                     "단어를 저장해 Anki로 내보낼 수 있습니다"),
        "kind": "solo",
        # One folder open and two closed, with the row that has Export in frame.
        "panel": {"view": "saved", "collapse": "f0,f1"},
        "checks": [
            panel_has("saved view mounted", ".view--saved"),
            panel_has("expanded folder rows", ".saved-row", "經濟"),
            panel_has("export button", ".saved-export", EXPORT),
            ("the export row is in frame",
             'document.querySelector(".saved-export")'
             ".getBoundingClientRect().bottom < innerHeight"),
        ],
    },
    {
        "slug": "japanese-page",
        "caption": L("Works on Japanese pages too",
                     "일본어 페이지에서도 쓸 수 있습니다"),
        "kind": "page",
        # 学生 on a Japanese page opens 學生, and the note under it says so. The
        # one shot with the Japanese and Chinese readings, which are off by
        # default.
        "page": {"scene": "5", "scroll": 284, "set": "jaReadings,zhReadings"},
        "checks": [
            POPUP_UP,
            head_is("學生"),
            has_text("variant note", ".canonical", "学生 → 學生"),
            has_text("a row for 學", ".char-rows .reading-row", "배울 학"),
            has_text("a row for 生", ".char-rows .reading-row", "날 생"),
            has_text("reading line", ".card .sino-line", "がくせい"),
            has_text("reading marker in the UI language",
                     ".card .sino-marker", MARKER_JA),
            ("both rows are in frame",
             '[...globalThis.__hanjaHover.queryAll(".char-rows .reading-row")]'
             ".every((n) => n.getBoundingClientRect().bottom < innerHeight)"),
            KO_DEFINITION, KO_SOURCE_LINK,
        ],
    },
    {
        "slug": "parts",
        "caption": L("Characters split into parts",
                     "한자가 무엇으로 이루어졌는지 보여 줍니다"),
        "kind": "solo",
        # 樂 with its "Made of" row open: four parts with their names, and the
        # row underneath that leads to the 9 characters 樂 is inside.
        "panel": {"view": "search", "q": "樂", "expand": "madeof"},
        "height": L(420, 398),
        "checks": [
            head_is("樂"),
            NO_READINGS,
            has_text("made-of row label", ".madeof-text", MADE_OF),
            ("made-of row is open",
             'globalThis.__hanjaHover.query(".madeof-row")'
             '.getAttribute("aria-expanded") === "true"'),
            ("part list is showing",
             '!globalThis.__hanjaHover.query(".madeof-list").hidden'),
            ("four part rows",
             'globalThis.__hanjaHover.queryAll(".madeof-part").length === 4'),
            # Every row must carry a name: a bare sound would look like an error.
            has_text("작을 요 among the parts", ".madeof-part", "작을 요"),
            has_text("나무 목 among the parts", ".madeof-part", "나무 목"),
            ("the whole section is in frame",
             'globalThis.__hanjaHover.query(".foundin-row")'
             ".getBoundingClientRect().bottom < innerHeight"),
            KO_DEFINITION, KO_SOURCE_LINK,
        ],
    },
    {
        "slug": "same-sound",
        "caption": L("Highlight one syllable to list its hanja",
                     "음이 같은 한자를 모두 보여 줍니다"),
        "kind": "page",
        # A single syllable, 국: every hanja read that way.
        "page": {"scene": "4", "scroll": 640, "bottom": 34},
        "checks": [POPUP_UP,
                   ("several hanja share the reading",
                    'globalThis.__hanjaHover.queryAll(".reading-row").length >= 3'),
                   has_text("國 among them", ".reading-row", "國"),
                   has_text("a level chip reads in the UI language",
                            ".reading-row .edu-badge", LEVEL_MIDDLE)],
    },
    {
        "slug": "dark-mode",
        "caption": L("Dark mode",
                     "다크 모드"),
        "kind": "page",
        "dark": True,
        "page": {"scene": "2", "scroll": 294},
        "checks": [POPUP_UP, head_is("國民"), KO_DEFINITION, KO_SOURCE_LINK],
    },
]

# The order of each set; the store takes the first five. English readers get
# the Anki export, Korean readers the Japanese page.
ORDER = {
    "en": ("korean-word", "character", "long-word", "sidebar-search", "saved-words",
           "japanese-page", "parts", "same-sound", "dark-mode"),
    "ko": ("korean-word", "character", "long-word", "sidebar-search", "japanese-page",
           "saved-words", "parts", "same-sound", "dark-mode"),
}


def file_name(shot, lang):
    return f"{ORDER[lang].index(shot['slug']) + 1}-{shot['slug']}.png"


# The popup's menu names the site ("Disable on <host>"), so the staged
# pages are served under made-up names on the reserved .example domain,
# mapped to the local server, one per masthead (scene 5 is the Japanese
# paper). The sidebar shots carry no menu and keep the plain address.
PAGE_HOST = "saebyeok.example"
SCENE_HOSTS = {"5": "choyo.example"}
HOST_RULES = "--host-resolver-rules=" + ", ".join(
    f"MAP {host} 127.0.0.1" for host in sorted({PAGE_HOST, *SCENE_HOSTS.values()}))


def stage_url(port, page, params, lang):
    # The staging pages take lang=ko and default to English; the English
    # run's URL is exactly what it always was.
    if lang == "ko":
        params = {**params, "lang": "ko"}
    query = urllib.parse.urlencode(params)
    host = "127.0.0.1"
    if page == "shots-page.html":
        host = SCENE_HOSTS.get(str(params.get("scene")), PAGE_HOST)
    return f"http://{host}:{port}/{STAGE_DIR}/{page}?{query}"


def run_checks(tab, checks, shot_name, lang):
    for label, expression in checks:
        try:
            ok = tab.evaluate(resolve(expression, lang))
        except RuntimeError as exc:
            raise AssertionError(f"{shot_name}: check {label!r} threw: {exc}") from None
        if ok is not True:
            raise AssertionError(f"{shot_name}: check failed -- {label}")


def capture(chrome, port, page, params, width, checks=(), dark=False,
            height=SHOT_H, lang="en", scale=1):
    tab = Tab(chrome, width, height, dark, scale)
    try:
        tab.navigate(stage_url(port, page, params, lang))
        tab.wait_ready()
        run_checks(tab, checks, page, lang)
        image = tab.screenshot()
    finally:
        tab.close()
    wanted = (round(width * scale), round(height * scale))
    if image.size != wanted:
        raise AssertionError(f"{page}: captured {image.size}, wanted {wanted}")
    return image


def capture_caption(chrome, port, text, dark, lang):
    checks = [
        ("the caption's font is installed", 'document.fonts.check(\'600 40px "Noto Serif KR"\')'),
        ("the caption fits on its line",
         'document.getElementById("text").getBoundingClientRect().width < innerWidth - 80')]
    return capture(chrome, port, "shots-caption.html", {"text": text}, SHOT_W,
                   checks, dark, height=CAPTION_H, lang=lang)


def compose(page_image, panel_image, dark=False):
    """Dock the panel to the right edge of the page, with the line Chrome
    draws between them over the page's last pixels."""
    out = Image.new("RGB", (SHOT_W, VIEW_H))
    out.paste(page_image, (0, 0))
    out.paste(panel_image, (page_image.width, 0))
    out.paste(SEPARATOR_DARK if dark else SEPARATOR,
              (page_image.width - 2, 0, page_image.width, VIEW_H))
    return out


def compose_solo(panel_image):
    """Center the panel on the neutral backdrop, framed as a card: a 1px
    border under a 3px halo, both pasted as solid rectangles so the whole
    mount stays plain PIL."""
    out = Image.new("RGB", (SHOT_W, VIEW_H), SOLO_BACKDROP)
    x = (SHOT_W - panel_image.width) // 2
    y = (VIEW_H - panel_image.height) // 2
    for inset, color in ((SOLO_RING, SOLO_HALO), (1, SOLO_BORDER)):
        ring = Image.new("RGB", (panel_image.width + 2 * inset,
                                 panel_image.height + 2 * inset), color)
        out.paste(ring, (x - inset, y - inset))
    out.paste(panel_image, (x, y))
    return out


def assert_image(image, name):
    if image.size != (SHOT_W, SHOT_H):
        raise AssertionError(f"{name}: {image.size}, wanted {(SHOT_W, SHOT_H)}")
    if image.mode != "RGB":
        raise AssertionError(f"{name}: mode {image.mode}, wanted RGB")
    if "transparency" in image.info:
        raise AssertionError(f"{name}: carries a transparency key")


def build(shot, chrome, port, work_dir, lang):
    dark = shot.get("dark", False)
    name = file_name(shot, lang)
    height = round(VIEW_H / ZOOM)
    if shot["kind"] == "solo":
        view = compose_solo(capture(
            chrome, port, "shots-panel.html", shot["panel"], SOLO_W,
            shot["checks"], dark, height=shot["height"][lang] if "height" in shot else SOLO_H,
            lang=lang, scale=ZOOM))
    elif shot["kind"] == "page":
        view = capture(chrome, port, "shots-page.html", shot["page"],
                       round(SHOT_W / ZOOM), shot["checks"], dark,
                       height=height, lang=lang, scale=ZOOM)
    else:
        view = compose(
            capture(chrome, port, "shots-page.html", shot["page"],
                    round(SHOT_W / ZOOM) - PANEL_W, (), dark,
                    height=height, lang=lang, scale=ZOOM),
            capture(chrome, port, "shots-panel.html", shot["panel"], PANEL_W,
                    shot["checks"], dark, height=height, lang=lang, scale=ZOOM),
            dark)
    image = Image.new("RGB", (SHOT_W, SHOT_H))
    image.paste(capture_caption(chrome, port, word(shot["caption"], lang), dark, lang), (0, 0))
    image.paste(view, (0, CAPTION_H))

    assert_image(image, name)
    out = work_dir / lang / name
    out.parent.mkdir(exist_ok=True)
    image.save(out, "PNG", optimize=True)
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--lang", choices=("en", "ko", "both"), default="both",
                        help="which UI language set(s) to regenerate")
    parser.add_argument("--only", help="comma-separated names, e.g. parts,dark-mode")
    parser.add_argument("--keep-temp", action="store_true")
    args = parser.parse_args()

    wanted = SHOTS
    if args.only:
        keep = set(args.only.split(","))
        wanted = [s for s in SHOTS if s["slug"] in keep]
        if not wanted:
            raise SystemExit(f"--only {args.only} matched no shots")
    langs = ("en", "ko") if args.lang == "both" else (args.lang,)

    server, port = serve_root()
    work_dir = Path(tempfile.mkdtemp(prefix="okp-screenshots-"))
    chrome = Chrome(extra_args=[HOST_RULES])
    written = []
    try:
        for lang in langs:
            for shot in wanted:
                started = time.time()
                path = build(shot, chrome, port, work_dir, lang)
                written.append((shot, lang, path))
                print(f"  ok  {path.relative_to(work_dir).as_posix()}  ({time.time() - started:.1f}s)")
    except BaseException:
        # A failed run must leave the committed sets exactly as they were.
        if not args.keep_temp:
            shutil.rmtree(work_dir, ignore_errors=True)
        raise
    finally:
        chrome.close()
        server.shutdown()

    # Nothing lands until every shot passed every check.
    for shot, lang, path in written:
        OUT_DIRS[lang].mkdir(parents=True, exist_ok=True)
        shutil.move(str(path), str(OUT_DIRS[lang] / path.name))
    if not args.keep_temp:
        shutil.rmtree(work_dir, ignore_errors=True)
    print(f"wrote {len(written)} screenshot(s) to {OUT_DIR}")


if __name__ == "__main__":
    sys.exit(main())
