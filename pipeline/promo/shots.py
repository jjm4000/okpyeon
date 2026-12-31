"""What differs between the two pictures, and what they share. Positions are in units of 100 tile pixels unless a comment says pixels."""
COMMON = dict(
    title_x=0, cut_half_height=.20, cut_depth=.29, cuts=(1.115, .670, .225, -.220, -.665), board=.15, foot=-1.10,
    tab=("98301f", "ac3b2a"), endpaper=("305a4c", "396858"), cover=("2a5548", "376c5d", "5d9581"), linen=("8b9484", "9ea694", "b4bba9"),
    exposure=.38, sun=4.8, sun_color=(1, .92, .81), sun_direction=(-.62, -.44, -.69), sun_softness=3.2, sky=.44, sky_color=(.88, .88, .90), fill=110, window=None)
SHOTS = {
    "tile": dict(size=(440, 280), page_set=dict(w=2580, h=1770, y=1010, pad=175), gutter=-1.72, page=3.44, fan=.26, board=.17, foot=-1.00, cuts=(1.155, .745, .335, -.075, -.485), cut_half_height=.19, camera=(0, -2.3), window=(-2.60, 3.00, -1.65, 1.95),
        leaves=[
            ((35, 257, -17, .76, 3, 0), dict(on="gutter", cleft=(.05, .40, .05), slits=((.5, .10, .02),), curl=(-.7, .25, .20), bend=-.25, stem=.6, lift=.08)),
            ((408, 231, 143, .57, 21, 1), dict(on="page", spread=74, cleft=(-.06, .30, .05), slits=((.5, .12, .025),), bend=.25, stem=.75, lift=.08))]),
    "wide": dict(size=(1400, 560), page_set=dict(w=2420, h=1720, y=1020, pad=180), title_x=.03, gutter=-1.53, page=3.23, fan=.28, camera=(.5, -2.3), window=(-3.85, 4.30, -1.60, 1.95),
        leaves=[
            ((-24, 174, 28, .80, 3, 0), dict(cleft=(.05, .42, .05), slits=((.5, .10, .02),), curl=(-.7, .25, .22), bend=-.3, stem=.9, lift=.09)),
            ((-84, 66, -64, .56, 17, 2), dict(spread=62, cleft=(-.1, .12, .03), slits=((.55, .16, .03),), lean=.05, shoulder=.02, bend=.35, stem=1.05, lift=.10, belly=.7)),
            ((506, 120, -20, .66, 29, 1), dict(on="table", spread=86, cleft=(-.12, .55, .07), slits=((.42, .24, .04), (-.62, .13, .02)), lean=-.06, curl=(.8, .22, .28), bend=.45, stem=.8, lift=.12, gap=.035))]),
}
