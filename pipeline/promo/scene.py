"""Run by make_promo.py: blender -b -P scene.py -- SHAPE BUILD_FOLDER OUT.png SAMPLES SCALE
Builds the open dictionary and renders it. Units: 1 unit is 100 px of the 440x280 tile, x to the right, y up, z out of the table."""
import bpy, math, random, sys, pathlib
import numpy as np
from mathutils import Vector
SHAPE, BUILD, OUT, SPP, SCALE = sys.argv[sys.argv.index("--") + 1:]
BUILD = pathlib.Path(BUILD); HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE)); sys.dont_write_bytecode = True
import shots; C = {**shots.COMMON, **shots.SHOTS[SHAPE]}

# ---------------------------------------------------------------- render settings
bpy.ops.wm.read_factory_settings(use_empty=True)
S = bpy.context.scene; S.render.engine = "CYCLES"
prefs = bpy.context.preferences.addons["cycles"].preferences
for kind in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
    try: prefs.compute_device_type = kind
    except TypeError: continue
    prefs.get_devices(); gpu = [d for d in prefs.devices if d.type == kind]
    if gpu:
        for d in prefs.devices: d.use = d.type == kind
        S.cycles.device = "GPU"; break
S.cycles.samples = int(SPP); S.cycles.use_denoising = True; S.cycles.denoiser = "OPENIMAGEDENOISE"; S.cycles.max_bounces = 10; S.cycles.diffuse_bounces = 5
S.render.resolution_x, S.render.resolution_y = (int(v * float(SCALE)) for v in C["size"])
S.view_settings.view_transform = "Khronos PBR Neutral"; S.view_settings.exposure = C["exposure"]

# ---------------------------------------------------------------- helpers
def lin(h): return tuple((int(h[i:i + 2], 16) / 255) ** 2.2 for i in (0, 2, 4)) + (1,)
def image(name): i = bpy.data.images.load(str(BUILD / name)); i.colorspace_settings.name = "Non-Color"; return i
def grid(rows, cols, base=0):
    r, c = np.mgrid[0:rows - 1, 0:cols - 1]; q = (r * cols + c).ravel() + base; return np.stack([q, q + 1, q + cols + 1, q + cols], 1)
def mesh(name, v, f, mat, uv=None, edge=None, smooth=True):
    me = bpy.data.meshes.new(name); v = np.asarray(v, np.float32); f = np.asarray(f, np.int32)
    me.vertices.add(len(v)); me.vertices.foreach_set("co", v.ravel()); me.loops.add(f.size); me.loops.foreach_set("vertex_index", f.ravel())
    me.polygons.add(len(f)); me.polygons.foreach_set("loop_start", np.arange(0, f.size, f.shape[1])); me.update(calc_edges=True)
    if uv is not None: me.uv_layers.new(name="UV").data.foreach_set("uv", np.asarray(uv, np.float32)[f.ravel()].ravel())
    if edge is not None: me.attributes.new("edge", "FLOAT", "POINT").data.foreach_set("value", np.asarray(edge, np.float32).ravel())
    if smooth: me.polygons.foreach_set("use_smooth", np.ones(len(f), bool))
    o = bpy.data.objects.new(name, me); S.collection.objects.link(o); me.materials.append(mat); return o
def xyz(x, y, z): x, y, z = np.broadcast_arrays(x, y, z); return np.stack([x, y, z], -1).reshape(-1, 3)
class Mat:
    def __init__(s, name): s.m = bpy.data.materials.new(name); s.m.use_nodes = True; s.n = s.m.node_tree.nodes; s.l = s.m.node_tree.links; s.b = s.n["Principled BSDF"]; s.o = s.n["Material Output"]
    def add(s, t, **k):
        x = s.n.new("ShaderNode" + t)
        for a, b in k.items(): setattr(x, a, b)
        return x
    def put(s, value, socket):
        if isinstance(value, (int, float, tuple)): socket.default_value = value
        else: s.l.new(value, socket)
    def set(s, **k):
        for a, v in k.items(): s.put(v, s.b.inputs[a.replace("_", " ")])
    def mix(s, f, a, b): m = s.add("Mix", data_type="RGBA"); s.put(f, m.inputs[0]); s.put(a, m.inputs[6]); s.put(b, m.inputs[7]); return m.outputs[2]
    def math(s, op, a, b): m = s.add("Math", operation=op); s.put(a, m.inputs[0]); s.put(b, m.inputs[1]); return m.outputs[0]
    def coord(s, kind): return s.add("TexCoord").outputs[kind]
    def noise(s, scale, detail=5, vec=None):
        t = s.add("TexNoise"); t.inputs["Scale"].default_value = scale; t.inputs["Detail"].default_value = detail; s.l.new(vec or s.coord("Object"), t.inputs["Vector"]); return t.outputs[0]
    def tex(s, name, vec, clip=False): t = s.add("TexImage", extension="CLIP" if clip else "REPEAT"); t.image = image(name) if isinstance(name, str) else name; s.l.new(vec, t.inputs[0]); return t.outputs[0]
    def split(s, col): x = s.add("SeparateColor"); s.l.new(col, x.inputs[0]); return x.outputs
    def remap(s, v, a, b, c=0, d=1):
        x = s.add("MapRange")
        for i, k in enumerate((a, b, c, d)): x.inputs[i + 1].default_value = k
        s.l.new(v, x.inputs[0]); return x.outputs[0]
    def bump(s, h, strength, dist, normal=None):
        b = s.add("Bump"); b.inputs["Strength"].default_value = strength; b.inputs["Distance"].default_value = dist; s.l.new(h, b.inputs["Height"])
        if normal: s.l.new(normal, b.inputs["Normal"])
        return b.outputs[0]
    def edge(s): a = s.add("Attribute"); a.attribute_name = "edge"; return a.outputs["Fac"]
    def see_through(s, col, amount): t = s.add("BsdfTranslucent"); s.put(col, t.inputs[0]); m = s.add("MixShader"); m.inputs[0].default_value = amount; s.l.new(s.b.outputs[0], m.inputs[1]); s.l.new(t.outputs[0], m.inputs[2]); s.l.new(m.outputs[0], s.o.inputs[0])

# ---------------------------------------------------------------- materials
def paper(c0, c1, toned, printed=False, green=False):
    """Fibered paper. The vertex attribute "edge" tones it toward the third color."""
    t = Mat("paper"); uv = t.coord("UV"); col = t.mix(t.noise(.9, 4), lin(c0), lin(c1)); col = t.mix(t.math("MULTIPLY", t.edge(), .75), col, lin(toned))
    mp = t.add("Mapping"); mp.inputs["Scale"].default_value = (3.36 / 2.6, 4.2 / 2.6, 1); t.l.new(uv, mp.inputs[0]); f = t.split(t.tex("paper.png", mp.outputs[0]))
    col = t.mix(t.math("MULTIPLY", f[0], .30 if green else .45), col, lin("5f9a82" if green else "fff8e6")); col = t.mix(t.math("MULTIPLY", f[1], .40 if green else .50), col, lin("16382d" if green else "9a7440"))
    h = t.bump(f[2], .17, .010); t.set(Roughness=.88)
    if printed:
        k = t.split(t.tex(f"print-{SHAPE}.png", uv, True)); dens = t.remap(t.tex("density.png", uv), .28, .50, .98, 1)
        for i, c in ((1, "1f5a47"), (0, "a02a26"), (2, "1a1512")): col = t.mix(t.math("MULTIPLY", k[i], dens), col, lin(c))
        h = t.bump(t.math("SUBTRACT", 1.0, t.tex(f"press-{SHAPE}.png", uv, True)), .22, .010, h); t.set(Roughness=t.math("SUBTRACT", .86, t.math("MULTIPLY", k[2], .30)))
    t.set(Specular_IOR_Level=.22, Normal=h, Base_Color=col)
    if not green: t.see_through(col, .12)
    return t.m
def cloth(c1, c2, c3, scale):
    t = Mat("cloth"); tc = t.coord("Object"); w = []
    for ax in "XY":
        x = t.add("TexWave", bands_direction=ax)
        for a, b in (("Scale", scale), ("Distortion", 1.2), ("Detail", 2), ("Detail Scale", 3)): x.inputs[a].default_value = b
        t.l.new(tc, x.inputs[0]); w.append(x.outputs[1])
    h = t.math("ADD", t.math("MULTIPLY", w[0], w[1]), t.math("MULTIPLY", t.noise(40, 3), .5)); col = t.mix(t.math("MULTIPLY", h, .35), t.mix(t.noise(3, 6), lin(c1), lin(c2)), lin(c3))
    t.set(Base_Color=col, Roughness=.8, Sheen_Weight=.25, Normal=t.bump(h, .6, .012)); return t.m

# ---------------------------------------------------------------- the book
GX, UW, SHEAR, YB = C["gutter"], C["page"], C["fan"], C["foot"]     # gutter x, page width, how far the fore-edge slopes out, bottom of the pages
H, T0, HL, ZG, YT = .60, .07, .34, .27, 2.1                         # right stack, board, left stack, height of the gutter, top (out of frame)
N, NL = 168, 80                                                     # sheets in the right and left stacks
def rise(u, zi, zg, w=.27): return zg + (zi - zg) * (1 - np.exp(-(np.maximum(u, 0) / w) ** 1.55))
def wave(x, y): return .010 * np.sin(1.7 * x + .9 * y + .4) + .006 * np.sin(3.1 * y - 1.3 * x) + .004 * np.sin(5.3 * x + 2.2 * y)
def zpage(u, y): return rise(u, T0 + H, ZG) - .03 * (np.clip(u, 0, 4) / UW) ** 2 + .004 + wave(u, y) * np.clip(u / .8, 0, 1) + .008 * np.clip((u - UW + .66) / .66, 0, 1) ** 2 * (1 + .5 * np.sin(y * 1.4 + 1))
def zsheet(u, y, fr): return rise(u, T0 + H * fr, T0 + .02 + (ZG - T0 - .02) * fr) - .03 * (u / UW) ** 2 * fr + wave(u, y) * fr
def zfacing(u): return rise(u, T0 + HL, ZG, .24) - .02 * (np.clip(u, 0, 4) / UW) ** 2 + .02 * np.exp(-((u - .55) / .3) ** 2)
def foredge(fr): return UW + SHEAR * (1 - fr) ** 1.05

# thumb cuts: half ellipses, HW half height, DP depth. FLOOR is the sheet each one stops at (1 is the title page).
CUTS, HW, DP, FLOOR = C["cuts"], C["cut_half_height"], C["cut_depth"], (.925, .905, .885, .865, .845)
arc = np.sin(np.linspace(-math.pi / 2, math.pi / 2, 97))
def cut(y, fr, extra=0):
    d = np.zeros_like(y)
    for yk, f in zip(CUTS, FLOOR):
        if fr > f: q = 1 - ((y - yk) / HW) ** 2; d = np.maximum(d, np.where(q > 1e-9, DP * np.sqrt(np.maximum(q, 0)) + extra, 0))
    return d
ys = set(np.linspace(YB, YT, 61).round(6))
for yk in CUTS: ys = {y for y in ys if abs(y - yk) > HW + .002} | set((yk + HW * arc).round(6))
ys = np.array(sorted(ys)); NY = len(ys); calm = np.ones(NY)
for yk in CUTS: calm = np.minimum(calm, np.clip((np.abs(ys - yk) - HW) / .05, 0, 1))      # sheets are even beside a cut
rs = np.random.RandomState(4)

# title page. The print is laid out along the paper, so it follows the curve into the gutter.
AU = np.linspace(0, UW + .2, 3000); AS = np.concatenate([[0], np.cumsum(np.hypot(np.diff(AU), np.diff(rise(AU, T0 + H, ZG) - .03 * (AU / UW) ** 2)))]); SHIFT = np.interp(C["title_x"] - GX, AU, AS) - 1.83
a = np.concatenate([np.linspace(0, .35, 110)[:-1], np.linspace(.35, .88, 90)[:-1], np.linspace(.88, 1, 18)]); nd = cut(ys, 1.0)
UA = np.where(a[None] <= .88, a[None] * UW, .88 * UW + (a[None] - .88) / .12 * (.12 * UW - nd[:, None])); YA = np.repeat(ys[:, None], len(a), 1); YA[0] += .006 * np.sin(UA[0] * 2 + 1)
tone = np.clip(1 - (UW - UA) / .16, 0, 1) ** 2 * .20 + np.clip(1 - (YA - YB) / .16, 0, 1) ** 2 * .35 + np.exp(-(UA / .10) ** 1.2)
mesh("title page", xyz(GX + UA, YA, zpage(UA, YA)), grid(NY, len(a)), paper("f3f1eb", "fbfaf5", "95897a", printed=True), np.stack([(np.interp(UA, AU, AS) - SHIFT) / 3.36, (YA + 2.1) / 4.2], -1).reshape(-1, 2), tone)

def tones(n):   # sheets are bound in gatherings; a darker line falls between them
    t = np.zeros(n); w = 0; k = rs.randint(5, 12)
    for i in range(n):
        w = .6 * w + rs.normal(0, .12); t[i] = .30 + w + rs.uniform(-.12, .12); k -= 1
        if k <= 0: t[i] += rs.uniform(.35, .9); k = rs.randint(9, 17)
    return np.clip(t, 0, 1.3)
EDGE = paper("ece8de", "f6f3ea", "9c9080")
side, foot, fore, tn, walk = [], [], [], tones(N), 0
back = np.array([.34, .24, .16, .10, .05, .02, 0]); ut = np.concatenate([np.linspace(0, 1.2, 60), np.linspace(1.25, UW, 24)])
for i in range(N):
    fr = i / N; walk = .8 * walk + rs.normal(0, .0012); ph = i * .05; yb = YB + .0035 * math.sin(i * .3) + rs.normal(0, .0015)
    ex = foredge(fr) + (walk + .0025 * np.sin(ys * 3.1 + ph) + .0016 * np.sin(ys * 9.7 - ph * 2.3)) * calm; x = (ex - cut(ys, fr, .014))[:, None] - back[None]; Y = np.repeat(ys[:, None], 7, 1); Y[0] = yb
    side.append(xyz(GX + x, Y, zsheet(x, ys[:, None], fr))); fore.append(xyz(GX + x[:, -1] - .0015, Y[:, -1], zsheet(x[:, -1], ys, fr) - .0008))
    u = ut * ex[0] / UW; foot.append(xyz(GX + u, yb + .0015 + .002 * np.sin(u * 4 + ph), zsheet(u, YB, fr) - .0008))
v = np.concatenate(side); mesh("sheets", v, np.concatenate([grid(NY, 7, i * NY * 7) for i in range(N)]), EDGE, v[:, :2] / 3, np.repeat(tn * .6, NY * 7))
v = np.concatenate(fore); mesh("fore-edge", v, grid(N, NY), EDGE, v[:, :2], np.repeat(tn, NY), smooth=False)
v = np.concatenate(foot); mesh("foot", v, grid(N, len(ut)), EDGE, v[:, [0, 2]], np.repeat(tn, len(ut)), smooth=False)

# the cuts themselves: one smooth wall from the title page down to the tab, then the tab, with its numeral centered on what shows of it
t = Mat("tab"); numeral = t.tex("tabs.png", t.coord("UV"), True); t.set(Base_Color=t.mix(numeral, t.mix(t.noise(6, 5), lin(C["tab"][0]), lin(C["tab"][1])), lin("fff6e4")), Roughness=.6); TAB = t.m
WALL = paper("f1eee5", "f9f7f0", "a69a86")
for k, (yk, f) in enumerate(zip(CUTS, FLOOR)):
    y = (yk + HW * arc).round(6); d = DP * np.sqrt(np.maximum(1 - ((y - yk) / HW) ** 2, 0)); s = np.linspace(0, 1, 15)[:, None]; fr = f + (1 - f) * s
    x = foredge(fr) - d[None]; floor = zsheet(foredge(f) - d, y, f) + .003; z = floor[None] * (1 - s) + zpage(UW - d, y)[None] * s
    mesh("cut", xyz(GX + x, y[None], z), grid(15, len(y)), WALL, np.stack([np.broadcast_to(y[None], x.shape), z], -1).reshape(-1, 2), np.repeat(.12 + .22 * (np.arange(15) % 3 == 1), len(y)))
    r = np.linspace(0, 1.03, 10)[:, None]; xt = foredge(f) - .016 - np.maximum(d - .016, 0)[None] * r;     # set in a little from the page edge
    yt = np.broadcast_to(y[None], xt.shape); zt = zsheet(xt, yt, f) + .006
    drop = H * (1 - f) * -C["camera"][1] / 10.5                                  # the near lip hides this much of the tab
    uu = (xt - (foredge(f) - DP * .505)) / .385 + .5; vv = ((yt - yk - drop * .5) / .385 + .5 + (4 - k)) / 5
    mesh("tab", xyz(GX + xt, yt, zt), grid(10, len(y)), TAB, np.stack([uu, vv], -1).reshape(-1, 2))

# facing page: green endpaper on a thinner stack
ul = np.concatenate([np.linspace(0, .9, 90)[:-1], np.linspace(.9, UW, 40)]); UL, YL = np.meshgrid(ul, np.linspace(YB, YT, 60)); lie = lambda u, y: wave(u * 1.2 + 2, y) * .8 * np.clip(u / .5, 0, 1)
mesh("endpaper", xyz(GX - UL, YL, zfacing(UL) + lie(UL, YL)), grid(60, len(ul))[:, ::-1], paper(*C["endpaper"], "12291f", green=True), np.stack([UL / 3.36, (YL + 2.1) / 4.2], -1).reshape(-1, 2), np.exp(-UL / .09) * 1.25)
v = []; tl = tones(NL)
for i in range(NL):
    fr = i / (NL - 1); z = rise(ul, T0 + HL * fr, T0 + .02 + (ZG - T0 - .02) * fr, .24) + (-.02 * (ul / UW) ** 2 + .02 * np.exp(-((ul - .55) / .3) ** 2) + lie(ul, YB)) * fr; v.append(xyz(GX - ul, YB + .0015 + rs.normal(0, .0015), z - .0008))
v = np.concatenate(v); mesh("foot of the facing stack", v, grid(NL, len(ul))[:, ::-1], EDGE, v[:, [0, 2]], np.repeat(tl, len(ul)), smooth=False)

# cover boards, spine and the linen under the book
COVER = cloth(*C["cover"], 27); Q = C["board"]
def box(x0, x1, y0, y1, z0, z1, bevel):
    bpy.ops.mesh.primitive_cube_add(size=1, location=((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)); o = bpy.context.object; o.scale = (x1 - x0, y1 - y0, z1 - z0); bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    b = o.modifiers.new("b", "BEVEL"); b.width = bevel; b.segments = 4; o.data.materials.append(COVER); bpy.ops.object.shade_smooth()
box(GX + .10, GX + UW + SHEAR + Q, YB - Q, 2.4, -.03, T0 - .004, .032); box(GX - UW - .2, GX - .10, YB - Q, 2.4, -.03, T0 - .004, .032); box(GX - .2, GX + .2, YB - Q + .01, 2.4, -.035, T0 - .03, .02)
X, Y = np.meshgrid(np.linspace(-8, 8, 300), np.linspace(-6, 6, 200)); mesh("linen", xyz(X, Y, -.055 + .010 * np.sin(X * 1.1 + Y * .6) + .005 * np.sin(Y * 2.3 - X * .7 + 1)), grid(200, 300), cloth(*C["linen"], 22))

# ---------------------------------------------------------------- ginkgo leaves
def veins(seed):
    r = np.random.RandomState(seed); w, h = 3072, 1024; u = np.linspace(0, 1, w)[None]; v = np.linspace(0, 1, h)[:, None]; g = np.zeros((h, w), np.float32); wob = np.interp(u[0], np.linspace(0, 1, 14), r.rand(14))[None] * .012
    for k, (n0, r0) in enumerate([(30, 0), (60, .22), (120, .45), (240, .70)]):      # each vein forks again further out
        ph = np.interp(u[0], np.linspace(0, 1, 11), r.rand(11) * .7)[None]; g = np.maximum(g, np.clip((v - r0) * 7 + (k == 0), 0, 1) * (.5 + .5 * np.cos(2 * np.pi * ((u + wob * v) * n0 + ph))) ** 9 * (1 - .13 * k))
    im = np.ones((h, w, 4), np.float32); im[..., 0] = g; im[..., 1] = v; im[..., 2] = u; i = bpy.data.images.new("veins", w, h, float_buffer=True); i.colorspace_settings.name = "Non-Color"; i.pixels.foreach_set(im.ravel()); i.pack(); return i
def leaf_material(seed, c1, c2, base):
    t = Mat("leaf"); s = t.split(t.tex(veins(seed), t.coord("UV"))); vein, out = s[0], s[1]; col = t.mix(t.noise(1.9, 6), lin(c1), lin(c2)); col = t.mix(t.remap(out, .02, .50, .75, 0), col, lin(base))
    rim = t.remap(t.math("ADD", out, t.math("MULTIPLY", t.math("SUBTRACT", t.noise(5, 5), .5), .22)), .90, 1); col = t.mix(t.math("MULTIPLY", rim, .60), col, lin("b06a1c")); col = t.mix(t.math("MULTIPLY", t.remap(t.noise(13, 2), .70, .76), .55), col, lin("9a5a18"))
    t.set(Base_Color=t.mix(t.math("MULTIPLY", vein, .34), col, lin("b98a24")), Roughness=.46, Specular_IOR_Level=.38, Normal=t.bump(vein, .30, .012, t.bump(t.noise(26, 4), .12, .012))); t.see_through(t.mix(t.math("MULTIPLY", vein, .5), col, lin("a86f14")), .33); return t.m
LEAF = [leaf_material(1, "e99a10", "f5b522", "b9a42c"), leaf_material(5, "de8c10", "ec9f22", "c08e22"), leaf_material(9, "e2a818", "eba416", "8fa03c")]
t = Mat("stem"); t.set(Base_Color=t.mix(t.noise(5, 3), lin("c79e38"), lin("9a7428")), Roughness=.5); STEM = t.m
def lies_on(x, y, where):
    if where == "table": return np.full_like(x, -.03)
    left = zfacing(np.maximum(GX - x, 0)) + lie(GX - x, y) + .006
    if where == "facing": return left
    u = np.clip(x - GX, 0, UW); right = zpage(u, np.maximum(y, YB)) + .012
    if where == "page": return right
    k = np.clip((x - GX + .30) / .85, 0, 1); a, b = T0 + HL + .01, T0 + H + .005; bridge = a + (b - a) * k * k * (3 - 2 * k)       # across the gutter: too stiff to sink into it
    top = lambda p, q: (p + q + np.sqrt((p - q) ** 2 + .0016)) / 2
    return top(top(left, bridge), right) - .02
def ginkgo(px, py, turn, R, seed, mat, on="facing", spread=76, cleft=(.03, .42, .045), slits=(), lean=0, shoulder=.10, lift=.05, curl=None, stem=.86, bend=.2, gap=.008, belly=.60):
    """px, py: where fan meets stem, in tile pixels. cleft and slits: (where across the fan, how deep, how wide). curl: (where, width, height) of the rim that has lifted."""
    r = random.Random(seed); ph = [r.random() * 6.28 for _ in range(12)]; a = np.linspace(-1, 1, 421)[None]; q = np.linspace(0, 1, 81)[:, None]; th = np.radians(spread) * a
    e = .95 - shoulder * np.abs(a) ** 3 + lean * a + .026 * np.sin(r.uniform(5, 9) * a + ph[0]) + .015 * np.sin(r.uniform(16, 25) * a + ph[1]) + .007 * np.sin(51 * a + ph[2]) + .004 * np.sin(97 * a + ph[6])
    for p, d, w in (cleft,) + tuple(slits): e = e - d * np.exp(-(np.abs(a - p) / w) ** 1.15)
    e = e * (1 - .55 * np.clip((np.abs(a) - .93) / .07, 0, 1) ** 2); rad = R * (.02 + .98 * q) * e; th = th * (belly + (1.04 - belly) * q ** .8); x = rad * np.sin(th); y = rad * np.cos(th)
    z = R * lift * q ** 1.6 * (.5 + .5 * np.sin(2.6 * a + ph[3]) + .3 * np.sin(6 * a + ph[4]) * q) + R * .004 * np.sin(27 * a + ph[5]) * q
    if curl: z = z + R * curl[2] * np.exp(-((a - curl[0]) / curl[1]) ** 2) * np.clip((q - .5) / .5, 0, 1) ** 2
    z = z - min(0, z.min()) * .8; X0, Y0, c, s = px / 100 - 2.2, 1.4 - py / 100, math.cos(math.radians(turn)), math.sin(math.radians(turn))
    def place(x, y, z): X, Y = X0 + c * x - s * y, Y0 + s * x + c * y; return xyz(X, Y, lies_on(X, Y, on) + gap + z)
    o = mesh("leaf", place(x, y, z), grid(81, 421), LEAF[mat], np.stack([np.repeat(a * .5 + .5, 81, 0), np.repeat(q, 421, 1)], -1).reshape(-1, 2)); m = o.modifiers.new("s", "SOLIDIFY"); m.thickness = .005; m.offset = 1
    t = np.linspace(0, 1, 30); cu = bpy.data.curves.new("stem", "CURVE"); cu.dimensions = "3D"; cu.bevel_depth = R * .0145; cu.bevel_resolution = 5; cu.use_fill_caps = True; sp = cu.splines.new("POLY"); sp.points.add(29)
    for i, v in enumerate(place(bend * R * t ** 1.8, R * (.06 - stem * t), .014 + .012 * np.sin(t * 2.8))): sp.points[i].co = (*v, 1); sp.points[i].radius = 1.25 - .5 * math.sin(min(1, t[i] * 1.25) * math.pi * .62) + .8 * max(0, (t[i] - .9) / .1)
    S.collection.objects.link(bpy.data.objects.new("stem", cu)); cu.materials.append(STEM)
for args, more in C["leaves"]: ginkgo(*args, **more)

# ---------------------------------------------------------------- light and camera
def light(kind, energy, color, **k):
    d = bpy.data.lights.new(kind, kind); d.energy = energy; d.color = color
    for a, b in k.items(): setattr(d, a, b)
    o = bpy.data.objects.new(kind, d); S.collection.objects.link(o); return o
sd = Vector(C["sun_direction"]).normalized(); light("SUN", C["sun"], C["sun_color"], angle=math.radians(C["sun_softness"])).rotation_euler = sd.to_track_quat("-Z", "Y").to_euler()
o = light("AREA", C["fill"], (1, .95, .89), size=4); o.location = (2.5, -8, 3.2); o.rotation_euler = (-Vector(o.location)).to_track_quat("-Z", "Y").to_euler()
if C["window"]:     # four cards high above, out of sight, so the sunlight falls off softly at the edges of the picture
    x0, x1, y0, y1 = C["window"]; hz = 13; ox, oy = sd.x / sd.z * (hz - .6), sd.y / sd.z * (hz - .6); black = Mat("card"); black.set(Base_Color=(0, 0, 0, 1))
    for a, b, c, d in ((-40, x0, -40, 40), (x1, 40, -40, 40), (x0, x1, -40, y0), (x0, x1, y1, 40)):
        o = mesh("card", [(a + ox, c + oy, hz), (b + ox, c + oy, hz), (b + ox, d + oy, hz), (a + ox, d + oy, hz)], [(0, 1, 2, 3)], black.m); o.visible_camera = o.visible_diffuse = o.visible_glossy = o.visible_transmission = False
w = bpy.data.worlds.new("sky"); S.world = w; w.use_nodes = True; bg = w.node_tree.nodes["Background"]; bg.inputs[0].default_value = C["sky_color"] + (1,); bg.inputs[1].default_value = C["sky"]
# The camera looks straight down from below the book with a shifted lens: the page stays square and the page edges still show.
cam = bpy.data.cameras.new("camera"); o = bpy.data.objects.new("camera", cam); S.collection.objects.link(o); S.camera = o; dist = 10.5; cx, cy = C["camera"]; o.location = (cx, cy, T0 + H - .02 + dist)
cam.sensor_fit = "VERTICAL"; cam.sensor_height = 24; cam.lens = 24 * dist / 2.8; cam.shift_x = -cx / 2.8; cam.shift_y = -cy / 2.8; cam.dof.use_dof = True; cam.dof.focus_distance = dist; cam.dof.aperture_fstop = 1.6
S.render.filepath = OUT; bpy.ops.render.render(write_still=True)
