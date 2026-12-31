"""Render the Chrome Web Store promotional tiles: a hanja dictionary open at
its title page, with ginkgo leaves on it.

    python pipeline/make_promo.py [tile] [wide] [--draft] [--keep]

Writes both sizes the store accepts, or only the one named:
  screenshots/promo-440x280.png    small tile
  screenshots/promo-1400x560.png   wide (marquee) tile

--draft is quick and grainy, and leaves its pictures in pipeline/promo/build
instead of screenshots. --keep reuses the textures already in that folder:
use it after changing promo/scene.py or promo/shots.py, but not after changing
the type or page_set.

Needs Blender 5.2 (set BLENDER to its path if it is not in the usual place),
Chrome, Pillow and the variable font Noto Serif KR. The files in promo/:
  shots.py        size, camera, leaves, colors and light of each picture
  page.html       the title page; each color channel is one ink
  tabs.html       the numerals on the thumb tabs
  html_to_png.py  draws those two in headless Chrome, through cdp.py
  textures.py     makes the type look printed and draws the paper
  scene.py        builds the book in Blender and renders it

Both pictures are RGB with no alpha channel, which the store requires.
"""

import json
import os
import re
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageFilter

sys.dont_write_bytecode = True
PIPELINE = Path(__file__).resolve().parent
PROMO = PIPELINE / "promo"
BUILD = PROMO / "build"
OUT_DIR = PIPELINE.parent / "screenshots"
sys.path.insert(0, str(PROMO))
from shots import SHOTS  # noqa: E402

BLENDER = os.environ.get("BLENDER", r"C:\Program Files\Blender Foundation\Blender 5.2\blender.exe")


def run(*args):
    subprocess.run([str(a) for a in args], check=True, stdout=subprocess.DEVNULL)


def textures(names):
    """The printed page of each picture, the tabs and the paper."""
    page = (PROMO / "page.html").read_text("utf-8")
    for name in names:
        html = BUILD / f"page-{name}.html"
        html.write_text(re.sub(r"\{/\*SET\*/.*?\}", lambda m: json.dumps(SHOTS[name]["page_set"]), page), "utf-8")
        run(sys.executable, PROMO / "html_to_png.py", html, 3360, 4200, BUILD / f"inks-{name}.png")
    run(sys.executable, PROMO / "html_to_png.py", PROMO / "tabs.html", 600, 3000, BUILD / "tabs.png")
    run(sys.executable, PROMO / "textures.py", BUILD, *names)


def render(name, draft):
    """Rendered several times too large and scaled down, for clean small type."""
    size = SHOTS[name]["size"]
    if draft:
        samples, scale = 64, 3 if name == "tile" else 1
    else:
        samples, scale = 500, 6 if name == "tile" else 3
    raw = BUILD / f"render-{name}.png"
    run(BLENDER, "-b", "--python-exit-code", 1, "-P", PROMO / "scene.py", "--", name, BUILD, raw, samples, scale)
    img = Image.open(raw).convert("RGB").resize(size, Image.LANCZOS).filter(ImageFilter.UnsharpMask(.65, 25, 0))
    path = (BUILD if draft else OUT_DIR) / f"promo-{size[0]}x{size[1]}.png"
    img.save(path)
    print("wrote", path)


def main():
    names = [n for n in ("tile", "wide") if n in sys.argv] or ["tile", "wide"]
    BUILD.mkdir(exist_ok=True)
    if "--keep" not in sys.argv:
        textures(names)
    for name in names:
        render(name, "--draft" in sys.argv)


if __name__ == "__main__":
    main()
