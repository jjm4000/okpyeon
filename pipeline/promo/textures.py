"""python textures.py BUILD_FOLDER
Turns the clean ink masks into printed ink, and draws the paper. Every random number is seeded, so the result repeats."""
import math, random, sys, pathlib
from PIL import Image, ImageChops, ImageDraw, ImageFilter
B = pathlib.Path(sys.argv[1]); W, H = 3360, 4200; P = 2600
seeds = random.Random(5)

def noise(w, h, cell, spread):
    size = max(2, int(w / cell)), max(2, int(h / cell))
    raw = Image.frombytes("L", size, random.Random(seeds.random()).randbytes(size[0] * size[1]))
    return raw.filter(ImageFilter.GaussianBlur(.6)).point(lambda v: max(0, min(255, int(128 + (v - 128) * spread / 32)))).resize((w, h), Image.BICUBIC)

# ink: it spreads a hair past the type and its edge is slightly uneven
fine, mid = noise(W, H, 5, 60), noise(W, H, 16, 50)
for name in sys.argv[2:]:
    out = []
    for ch in Image.open(B / f"inks-{name}.png").convert("RGB").split():
        b = ch.filter(ImageFilter.GaussianBlur(4))
        b = Image.blend(b, ImageChops.add(b, fine, 1, -128), .13)
        b = Image.blend(b, ImageChops.add(b, mid, 1, -128), .06)
        out.append(b.point(lambda v: max(0, min(255, int((v - 104) * 6.5)))).filter(ImageFilter.GaussianBlur(1)))
    Image.merge("RGB", out).save(B / f"print-{name}.png")
    allink = ImageChops.lighter(ImageChops.lighter(out[0], out[1]), out[2])
    allink.filter(ImageFilter.GaussianBlur(5)).save(B / f"press-{name}.png")
Image.blend(noise(W, H, 60, 50), noise(W, H, 7, 50), .45).save(B / "density.png")

# paper: red channel pale fibers, green channel dark fibers and specks, blue channel height
r = random.Random(11)
def fibers(n, l0, l1, a0, a1, widths):
    im = Image.new("L", (P, P), 0); d = ImageDraw.Draw(im)
    for _ in range(n):
        x, y, a, k = r.uniform(-50, P + 50), r.uniform(-50, P + 50), r.uniform(0, 2 * math.pi), r.gauss(0, .05); pts = [(x, y)]
        for _ in range(int(r.uniform(l0, l1) / 6)): a += k + r.gauss(0, .10); x += 6 * math.cos(a); y += 6 * math.sin(a); pts.append((x, y))
        d.line(pts, fill=r.randint(a0, a1), width=r.choice(widths))
    return im.filter(ImageFilter.GaussianBlur(.8))
pale, dark = fibers(9000, 30, 190, 40, 130, (1, 2, 2, 3)), fibers(1500, 20, 120, 30, 120, (1, 1, 2))
specks = Image.new("L", (P, P), 0); d = ImageDraw.Draw(specks)
for _ in range(420): x, y, q = r.uniform(0, P), r.uniform(0, P), r.uniform(.8, 2.4); d.ellipse((x - q, y - q * .7, x + q, y + q * .7), fill=r.randint(60, 190))
dark = ImageChops.lighter(dark, specks.filter(ImageFilter.GaussianBlur(.7)))
height = Image.blend(Image.blend(noise(P, P, 9, 55), noise(P, P, 3, 45), .4), ImageChops.lighter(pale, fibers(7000, 40, 200, 60, 200, (2, 3, 4))), .45)
Image.merge("RGB", (pale, dark, height)).save(B / "paper.png")
