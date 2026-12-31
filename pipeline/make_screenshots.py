"""Regenerate the Chrome Web Store screenshot sets.

    python pipeline/make_screenshots.py

Writes two sets: the English UI to screenshots/, and the Korean UI (the 한국어
language setting: Korean menus, Korean definitions, 우리말샘 source links) to
screenshots/ko/. Each set has its own words, articles and captions (SHOTS). The
files are numbered in the order of the store page, which takes the first five;
the README uses the rest. Every file is 1280x800 24-bit RGB with no alpha
channel, which is what the store accepts.
The promotional tiles are a separate script (make_promo.py); this one only
touches the numbered shots.

How it works
------------
Chrome 151 headless ignores --load-extension, so there is no way to capture the
real extension running on a real page. Instead two staging pages in
pipeline/screenshots/ load the REAL extension code (lookup.js, saved.js,
content.js, the sidepanel scripts, the shipped CSS, the shipped data files)
behind the __hanjaHoverTestRuntime stub those scripts already accept in place of
chrome.runtime. Everything inside the cards of the resulting pictures is the
product's own rendering; only the message transport is local. See
pipeline/README.md.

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
  4. puts the captures on the green frame under the shot's caption
     (shots-frame.html),
  5. asserts, per shot, both what the DOM says (the popup is up and in the
     middle, the variant note rendered) and what the picture is (exact size,
     RGB, no alpha),
  6. and only then moves the files into screenshots/ (or screenshots/ko/).
     Any failed assertion leaves the committed sets untouched.

The articles and the captions are set in Noto Serif KR and Noto Serif JP, which
must be installed.

Flags
-----
    --lang en|ko|both   which set(s) to regenerate (default both)
    --only parts,character  regenerate just these shots (still writes atomically)
    --out DIR           write the sets here instead of screenshots/
    --keep-temp         leave the working directory in place for inspection
"""

import argparse
import base64
import io
import json
import math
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
STAGE_DIR = "pipeline/screenshots"

SHOT_W, SHOT_H = 1280, 800
# Where the page or the sidebar lies on the green: under the caption, 64 in from
# both sides and down to the bottom edge.
CARD_X, CARD_Y = 64, 112
CARD_W, CARD_H = SHOT_W - 2 * CARD_X, SHOT_H - CARD_Y
RADIUS = 12
# The popup opens up to 360 high, so its page needs this much height even where
# the picture shows less.
PAGE_MIN_H = 470
SEPARATOR = (218, 220, 224)


# --------------------------------------------------------------------------
# The scenes.
#
# SHOTS has one list for each language, in the order of the store page. `kind` is
# "page" for the popup on an article, "docked" for an article beside the sidebar
# and "solo" for the sidebar alone. `caption` is the line above it. The store
# shows a shot at about half its size, so `zoom` is how much larger than in a
# browser everything is drawn. `page` and `panel` are query strings for the
# staging pages, and `size` is the sidebar's width and, alone, its height, in the
# page's own pixels. `checks` are JS expressions that must all evaluate true
# after the page signals ready, before anything is captured. The Korean run
# appends lang=ko to the query strings.
# --------------------------------------------------------------------------

# Shorthands for the checks, which all run against the content script's own
# test hook rather than poking at the DOM blind.


POPUP_UP = ("popup is visible", "globalThis.__hanjaHover.isVisible()")


def head_is(text):
    return (
        f"card headline is {text}",
        f'globalThis.__hanjaHover.query(".card .surface").textContent === "{text}"',
    )


def has_text(label, selector, text):
    return (
        label,
        f'[...globalThis.__hanjaHover.queryAll("{selector}")]'
        f'.some((n) => n.textContent.includes("{text}"))',
    )


def panel_has(label, selector, text=""):
    return (
        label,
        f'[...document.querySelectorAll("{selector}")]'
        f'.some((n) => n.textContent.includes("{text}"))',
    )


# What makes a Korean shot Korean: a Korean definition in a card's gloss slot
# (under 한국어 the Korean senses replace the English; hangul in a .gloss-text
# can only come from ko.json) and the 우리말샘 link on the card whose entry
# carries a sense code.
KO_DEFINITION = ("a Korean definition is on screen",
                 '[...globalThis.__hanjaHover.queryAll(".card .glosses .gloss-text")]'
                 ".some((n) => /[가-힣]/.test(n.textContent))")
KO_SOURCE_LINK = has_text("우리말샘 link on a card", ".card a.urimalsaem", "우리말샘 ↗")
KOREAN_CARD = [KO_DEFINITION, KO_SOURCE_LINK]

# What every popup shot must be, whatever it shows.
POPUP_SHOT = [
    POPUP_UP,
    ("the popup is in the middle",
     '(() => { let n = globalThis.__hanjaHover.query(".view");'
     ' while (!n.classList.contains("panel")) n = n.parentElement;'
     " const b = n.getBoundingClientRect();"
     " return Math.abs(b.x + b.width / 2 - innerWidth / 2) < 2; })()"),
    ("no line of the article is cut", 'document.documentElement.dataset.whole === "yes"'),
]

# The Japanese and Chinese readings are off by default, so most shots go without.
NO_READINGS = ("no Japanese or Chinese readings",
               '!globalThis.__hanjaHover.query(".sino-line")')


READINGS = "jaReadings,zhReadings"


def japanese_page(caption, extra=()):
    # 学生 on a Japanese page opens 學生, and the note under it says so. The one
    # shot with the Japanese and Chinese readings.
    return {
        "slug": "japanese-page", "kind": "page", "zoom": 1.75, "caption": caption,
        "page": {"article": "reading-room", "w": 400, "set": READINGS},
        "checks": [head_is("學生"),
                   has_text("variant note", ".canonical", "学生 → 學生"),
                   has_text("a row for 學", ".char-rows .reading-row", "배울 학"),
                   has_text("a row for 生", ".char-rows .reading-row", "날 생"),
                   has_text("reading line", ".card .sino-line", "がくせい"), *extra],
    }


def spellings(caption, article, extra=()):
    # The sidebar beside a page, the way it is used. 방화 is a word whose two
    # hanja mean opposite things: preventing fire and setting one.
    return {
        "slug": "sidebar-search", "kind": "docked", "zoom": 1.65, "caption": caption,
        "page": {"article": article, "show": 0, "margin": 28},
        "panel": {"view": "search", "q": "방화"}, "size": (380, None),
        "checks": [has_text("防火 listed", ".spell-chip", "防火"),
                   has_text("放火 listed", ".spell-chip", "放火"), *extra],
    }


SHOTS = {
    "en": [
        {   # A Korean word and the hanja behind it.
            "slug": "korean-word", "kind": "page", "zoom": 1.85,
            "caption": "Highlight a Korean word to see its meaning and hanja",
            "page": {"article": "museum-people"},
            "checks": [head_is("國民"),
                       has_text("hangul headline", ".card .hangul", "국민"),
                       has_text("a row for 國", ".char-rows .reading-row", "나라 국"),
                       has_text("a row for 民", ".char-rows .reading-row", "백성 민"),
                       NO_READINGS],
        },
        {   # One character, its eumhun, its meanings and the words it builds.
            "slug": "character", "kind": "page", "zoom": 1.65,
            "caption": "Highlight a hanja to see Korean words that use it",
            "page": {"article": "museum-primer", "w": 400, "right": 60},
            "checks": [head_is("天"),
                       has_text("compounds listed", ".compounds .cpd-hangul", "천사"),
                       NO_READINGS],
        },
        {
            "slug": "long-word", "kind": "page", "zoom": 1.55,
            "caption": "Long words split into shorter words",
            "page": {"article": "museum-magazine", "w": 500, "top": 12, "right": 54},
            "checks": [head_is("資本主義"),
                       has_text("the words it is made of", ".part-row", "資本"),
                       NO_READINGS],
        },
        japanese_page("Highlight kanji to read them in Korean"),
        {   # One folder with some of its words ticked and the export choice open.
            "slug": "saved-words", "kind": "solo", "zoom": 1.75,
            "caption": "Save words and export them for Anki",
            "panel": {"view": "saved", "folder": "f2", "check": "0,1,2", "export": 1},
            "size": (500, 357),
            "checks": [
                panel_has("saved words listed", ".saved-row", "經濟"),
                panel_has("Anki is offered", ".saved-export-anki"),
                ("the export choice is in frame",
                 'document.querySelector(".saved-export-choice")'
                 ".getBoundingClientRect().bottom < innerHeight")],
        },
        spellings("Search a word to see all its hanja spellings", "museum-fire"),
        {   # 樂 with its "Made of" row open: four parts with their names, and the
            # row underneath that leads to the characters 樂 is inside.
            "slug": "parts", "kind": "solo", "zoom": 1.5,
            "caption": "See what a hanja is made of",
            "panel": {"view": "search", "q": "樂", "expand": "madeof"},
            "size": (420, 420),
            "checks": [
                head_is("樂"), NO_READINGS,
                ("four part rows",
                 'globalThis.__hanjaHover.queryAll(".madeof-part").length === 4'),
                # Every row must carry a name: a bare sound would look like an error.
                has_text("작을 요 among the parts", ".madeof-part", "작을 요"),
                has_text("나무 목 among the parts", ".madeof-part", "나무 목"),
                ("the whole section is in frame",
                 'globalThis.__hanjaHover.query(".foundin-row")'
                 ".getBoundingClientRect().bottom < innerHeight")],
        },
        {
            "slug": "dark-mode", "kind": "page", "zoom": 1.85, "dark": True,
            "caption": "Dark mode",
            "page": {"article": "museum-people"},
            "checks": [head_is("國民")],
        },
    ],
    "ko": [
        {   # 균열: a word everyone knows and few could write in hanja.
            "slug": "korean-word", "kind": "page", "zoom": 1.85,
            "caption": "한글로 쓴 단어를 드래그하면 한자가 나옵니다",
            "page": {"article": "repairs-cracks"},
            "checks": [head_is("龜裂"),
                       has_text("hangul headline", ".card .hangul", "균열"),
                       NO_READINGS, *KOREAN_CARD],
        },
        {   # 與 as a headline writes it, one character for the ruling party.
            "slug": "character", "kind": "page", "zoom": 1.6,
            "caption": "한자를 드래그하면 음훈과 그 한자가 쓰인 단어가 나옵니다",
            "page": {"article": "repairs-headline", "w": 440, "right": 66},
            "checks": [head_is("與"),
                       has_text("compounds listed", ".compounds .cpd-hangul", "여당"),
                       NO_READINGS, *KOREAN_CARD],
        },
        spellings("소리가 같은 한자어를 함께 보여 줍니다", "repairs-doors", [KO_DEFINITION]),
        {
            "slug": "long-word", "kind": "page", "zoom": 1.55,
            "caption": "긴 단어는 나누어 보여 줍니다",
            "page": {"article": "repairs-office", "w": 560, "top": 12, "right": 26},
            "checks": [head_is("袖手傍觀"),
                       has_text("the words it is made of", ".part-row", "傍觀"),
                       NO_READINGS, *KOREAN_CARD],
        },
        japanese_page("일본 한자를 드래그하면 한국 음과 뜻이 나옵니다", KOREAN_CARD),
    ],
}


def file_name(shot, lang):
    return f"{SHOTS[lang].index(shot) + 1}-{shot['slug']}.png"


def stage_url(port, page, params, lang):
    if lang == "ko":
        params = {**params, "lang": "ko"}
    return f"http://127.0.0.1:{port}/{STAGE_DIR}/{page}?{urllib.parse.urlencode(params)}"


def run_checks(tab, checks, shot_name):
    for label, expression in checks:
        try:
            ok = tab.evaluate(expression)
        except RuntimeError as exc:
            raise AssertionError(f"{shot_name}: check {label!r} threw: {exc}") from None
        if ok is not True:
            raise AssertionError(f"{shot_name}: check failed -- {label}")


def capture(chrome, port, page, params, box, zoom, checks, lang, dark=False, min_height=0):
    """The top left `box` (width, height) pixels of a staging page at this zoom."""
    width, height = box
    tab = Tab(chrome, math.ceil(width / zoom), max(math.ceil(height / zoom), min_height),
              dark, zoom)
    try:
        tab.navigate(stage_url(port, page, params, lang))
        tab.wait_ready()
        run_checks(tab, checks, page)
        image = tab.screenshot()
    finally:
        tab.close()
    if image.width < width or image.height < height:
        raise AssertionError(f"{page}: captured {image.size}, wanted {box}")
    return image.crop((0, 0, width, height))


def capture_page(chrome, port, shot, width, checks, lang):
    params = {**shot["page"], "bottom": round(CARD_H / shot["zoom"], 1)}
    return capture(chrome, port, "shots-page.html", params, (width, CARD_H), shot["zoom"],
                   checks, lang, shot.get("dark", False), PAGE_MIN_H)


def capture_panel(chrome, port, shot, height, lang):
    width = round(shot["size"][0] * shot["zoom"])
    return capture(chrome, port, "shots-panel.html", shot["panel"], (width, height),
                   shot["zoom"], shot["checks"], lang)


def frame(chrome, port, caption, cards, lang):
    """The captures on the green, each (image, x, corners), under the caption."""
    def data_url(image):
        data = io.BytesIO()
        image.save(data, "PNG")
        return "data:image/png;base64," + base64.b64encode(data.getvalue()).decode()

    placed = [{"x": x, "y": CARD_Y, "w": image.width, "h": image.height,
               "corners": corners, "src": data_url(image)} for image, x, corners in cards]
    tab = Tab(chrome, SHOT_W, SHOT_H)
    try:
        tab.navigate(stage_url(port, "shots-frame.html", {"text": caption}, lang))
        tab.wait_ready()
        run_checks(tab, [
            ("the caption's font is installed", 'document.fonts.check(\'600 40px "Noto Serif KR"\')'),
            ("the caption fits on its line",
             'document.getElementById("text").getBoundingClientRect().width <= innerWidth - 100'),
            ("the captures are on the frame", f"place({json.dumps(placed)})")], caption)
        return tab.screenshot()
    finally:
        tab.close()


def assert_image(image, name):
    if image.size != (SHOT_W, SHOT_H):
        raise AssertionError(f"{name}: {image.size}, wanted {(SHOT_W, SHOT_H)}")
    if image.mode != "RGB":
        raise AssertionError(f"{name}: mode {image.mode}, wanted RGB")
    if "transparency" in image.info:
        raise AssertionError(f"{name}: carries a transparency key")


def build(shot, chrome, port, work_dir, lang):
    name = file_name(shot, lang)
    r = f"{RADIUS}px"
    if shot["kind"] == "page":
        page = capture_page(chrome, port, shot, CARD_W, [*POPUP_SHOT, *shot["checks"]], lang)
        cards = [(page, CARD_X, f"{r} {r} 0 0")]
    elif shot["kind"] == "docked":
        panel = capture_panel(chrome, port, shot, CARD_H, lang)
        # The line Chrome draws between a page and its sidebar is the page's edge.
        page = capture_page(chrome, port, shot, CARD_W - panel.width, POPUP_SHOT[2:], lang)
        page.paste(SEPARATOR, (page.width - 2, 0, page.width, page.height))
        cards = [(page, CARD_X, f"{r} 0 0 0"), (panel, CARD_X + page.width, f"0 {r} 0 0")]
    else:
        panel = capture_panel(chrome, port, shot, round(shot["size"][1] * shot["zoom"]), lang)
        cards = [(panel, (SHOT_W - panel.width) // 2, r)]
    image = frame(chrome, port, shot["caption"], cards, lang)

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
    parser.add_argument("--out", type=Path, default=OUT_DIR,
                        help="write the sets here instead of screenshots/")
    parser.add_argument("--keep-temp", action="store_true")
    args = parser.parse_args()

    langs = ("en", "ko") if args.lang == "both" else (args.lang,)
    keep = set(args.only.split(",")) if args.only else None
    wanted = [(shot, lang) for lang in langs for shot in SHOTS[lang]
              if keep is None or shot["slug"] in keep]
    if not wanted:
        raise SystemExit(f"--only {args.only} matched no shots")

    server, port = serve_root()
    work_dir = Path(tempfile.mkdtemp(prefix="okp-screenshots-"))
    # Letters are smoothed in grey: colored edges would show at this size.
    chrome = Chrome(extra_args=["--disable-lcd-text"])
    written = []
    try:
        for shot, lang in wanted:
            started = time.time()
            path = build(shot, chrome, port, work_dir, lang)
            written.append((lang, path))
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
    # The Korean set sits in a folder of its own beside the English one.
    for lang, path in written:
        out = args.out if lang == "en" else args.out / lang
        out.mkdir(parents=True, exist_ok=True)
        shutil.move(str(path), str(out / path.name))
    if not args.keep_temp:
        shutil.rmtree(work_dir, ignore_errors=True)
    print(f"wrote {len(written)} screenshot(s) to {args.out}")


if __name__ == "__main__":
    sys.exit(main())
