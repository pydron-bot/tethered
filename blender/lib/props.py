"""Map dressing for colony infrastructure: no collision of their own (the sim's
boxes do that), so they sit on or against grey-box geometry. Origin at the
base centre on the floor, facing +Y (three.js -Z) unless noted.

Team-dressed props use `light` (team glow) and `teamplate` (team colour)
materials the game can recolour; `glow` is for neutral emissives.
"""
import math

from .kit import Build, decal, empty, hazard_texture, material, save_image, srgb, stencil_texture, value_noise, wear_texture
from .frame import LIVERIES

import numpy as np


def mats(team=None):
    wear = save_image("wear", wear_texture(seed=41, size=512))
    L = LIVERIES[team] if team else None
    return dict(
        steel=material("steel", srgb(0x6c7076), 0.5, 0.45, image=wear),
        dark=material("dark", srgb(0x2c2e31), 0.45, 0.5, image=wear),
        rust=material("rust", srgb(0x7a4a2c), 0.4, 0.75, image=wear),
        yellow=material("machine_yellow", srgb(0xc9971a), 0.3, 0.55, image=wear),
        rubber=material("rubber", srgb(0x161616), 0.0, 0.85),
        hazard=material("hazard", (1, 1, 1), 0.2, 0.6, image=save_image("hazard", hazard_texture())),
        grate=material("grate", srgb(0x3a3d40), 0.5, 0.5),
        worklight=material("worklight", (0.05, 0.05, 0.05), 0.1, 0.2, emit=srgb(0xfff1d6), emit_strength=2.5),
        glow=material("glow", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(0x6fb8ff), emit_strength=2.5),
        teamplate=material("teamplate", srgb(L["plate"] if L else 0x8a8d90), 0.3, 0.55, image=wear),
        light=material("light", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(L["light"] if L else 0xffffff), emit_strength=2.5),
    )


def jump_pad(M):
    """Matches the game's pad: 1.1-1.2 m radius, 0.12 tall."""
    b = Build()
    b.cyl(1.2, 0.08, (0, 0, 0.04), M["dark"], segs=32, bevel=0.015)
    b.cyl(1.05, 0.05, (0, 0, 0.1), M["hazard"], segs=32)
    b.cyl(0.85, 0.06, (0, 0, 0.11), M["grate"], segs=32, bevel=0.01)
    for i in range(8):
        a = i * math.pi / 4
        b.box((0.06, 0.6, 0.02), (math.cos(a) * 0.5, math.sin(a) * 0.5, 0.145), M["steel"], 0.005, rot=(0, 0, a + math.pi / 2))
    b.cyl(0.25, 0.04, (0, 0, 0.15), M["glow"], segs=20)
    for i in range(4):
        a = i * math.pi / 2 + math.pi / 4
        b.box((0.16, 0.24, 0.1), (math.cos(a) * 1.1, math.sin(a) * 1.1, 0.1), M["steel"], 0.015, rot=(0, 0, a))
    return b


def barrel(M, rusty=False):
    b = Build()
    body = M["rust"] if rusty else M["yellow"]
    b.cyl(0.3, 0.88, (0, 0, 0.44), body, segs=20)
    for z in (0.02, 0.3, 0.58, 0.86):
        b.cyl(0.31, 0.03, (0, 0, z), M["steel"], segs=20)
    b.cyl(0.31, 0.1, (0, 0, 0.72), M["hazard"], segs=20)
    b.cyl(0.04, 0.04, (0.15, 0, 0.9), M["dark"], segs=8)                              # bung
    return b


def floodlight(M):
    """A 5 m work-light mast with a two-lamp head aimed forward and down."""
    b = Build()
    b.box((0.7, 0.7, 0.1), (0, 0, 0.05), M["dark"], 0.02)
    b.bolts([(x, y, 0.105) for x in (-0.28, 0.28) for y in (-0.28, 0.28)], M["steel"], r=0.03, normal="Z")
    b.cyl(0.09, 4.8, (0, 0, 2.5), M["yellow"], segs=12)
    b.box((0.26, 0.2, 0.5), (0, -0.16, 1.2), M["dark"], 0.02)                         # junction box
    b.box((0.24, 0.02, 0.08), (0, -0.265, 1.32), M["hazard"], 0.004)
    b.cyl(0.03, 3.4, (0.12, -0.04, 2.9), M["rubber"], segs=6)                         # cable
    b.box((1.2, 0.12, 0.12), (0, 0, 4.9), M["yellow"], 0.02)                          # yoke
    for sx in (-1, 1):
        head = (sx * 0.4, 0.12, 4.75)
        b.box((0.42, 0.26, 0.32), head, M["dark"], 0.03, rot=(-0.5, 0, 0))
        b.box((0.36, 0.04, 0.26), (sx * 0.4, 0.26, 4.68), M["worklight"], 0.01, rot=(-0.5, 0, 0))
        b.box((0.46, 0.08, 0.04), (sx * 0.4, 0.27, 4.86), M["steel"], 0.01, rot=(-0.5, 0, 0))  # visor
    return b


def pipe_run(M, length=4.0):
    """Two parallel pipes along X on stands, for walls and catwalk edges."""
    b = Build()
    for z, r in ((0.55, 0.16), (0.95, 0.11)):
        b.cyl(r, length, (0, 0, z), M["steel"], axis="X", segs=16)
        for x in np.linspace(-length / 2 + 0.1, length / 2 - 0.1, 3):
            b.cyl(r * 1.25, 0.08, (x, 0, z), M["dark"], axis="X", segs=16)             # flanges
    b.cyl(0.12, 0.1, (length * 0.15, 0, 0.55), M["hazard"], axis="X", segs=16)         # valve band
    b.cyl(0.03, 0.25, (length * 0.15, 0, 0.8), M["steel"], segs=8)
    b.cyl(0.12, 0.03, (length * 0.15, 0, 0.93), M["rust"], segs=10)                   # valve wheel
    for x in (-length / 2 + 0.5, length / 2 - 0.5):
        b.box((0.1, 0.4, 1.0), (x, 0, 0.5), M["dark"], 0.015)                          # stands
        b.box((0.3, 0.5, 0.05), (x, 0, 0.025), M["dark"], 0.01)
    return b


def ore_cart(M):
    """Mining ore hauler on a short length of rail, ~2.6 m long along Y."""
    b = Build()
    for sx in (-1, 1):
        b.box((0.08, 4.0, 0.1), (sx * 0.55, 0, 0.05), M["steel"], 0.01)                # rails
    for y in np.linspace(-1.8, 1.8, 7):
        b.box((1.5, 0.2, 0.06), (0, y, 0.0), M["rust"], 0.01)                          # sleepers
    for sx in (-1, 1):
        for y in (-0.8, 0.8):
            b.cyl(0.22, 0.12, (sx * 0.55, y, 0.3), M["dark"], axis="X", segs=14)       # wheels
    b.box((1.3, 2.4, 0.18), (0, 0, 0.42), M["dark"], 0.02)                             # chassis
    b.box((1.5, 2.6, 0.9), (0, 0, 0.96), M["yellow"], 0.04, taper=(1.12, 1.06))         # tub
    b.box((1.36, 2.46, 0.06), (0, 0, 1.37), M["rust"], 0)                              # ore inside
    for i, (x, y, s) in enumerate(((0.2, 0.3, 0.3), (-0.3, -0.5, 0.36), (0.35, -0.8, 0.24), (-0.1, 0.9, 0.3))):
        b.box((s, s * 1.1, s * 0.6), (x, y, 1.42), M["rust"], 0.06, rot=(0.3 * i, 0.2, i))
    for y in (-1.31, 1.31):
        b.box((1.0, 0.04, 0.16), (0, y, 1.2), M["hazard"], 0.01)
    b.box((0.3, 0.3, 0.1), (0, 1.35, 0.5), M["dark"], 0.02)                            # coupler
    return b


def tether_pod(M):
    """Re-tethering pylon: where frames spawn. Team light ring + uplink dish."""
    b = Build()
    b.cyl(0.9, 0.16, (0, 0, 0.08), M["dark"], segs=8, bevel=0.02)
    b.cyl(0.75, 0.04, (0, 0, 0.18), M["light"], segs=8)
    b.cyl(0.6, 0.06, (0, 0, 0.21), M["grate"], segs=8)
    for i in range(3):
        a = i * 2 * math.pi / 3
        x, y = math.cos(a) * 0.82, math.sin(a) * 0.82
        b.box((0.16, 0.22, 2.4), (x, y, 1.3), M["teamplate"], 0.03, rot=(0, 0, a))
        b.box((0.04, 0.08, 1.6), (x * 0.93, y * 0.93, 1.4), M["light"], 0.005, rot=(0, 0, a))
    b.cyl(0.95, 0.14, (0, 0, 2.55), M["dark"], segs=8, bevel=0.02)                     # crown ring
    b.cyl(0.08, 0.6, (0, 0, 2.9), M["steel"], segs=8)
    b.cyl(0.4, 0.1, (0, 0, 3.2), M["teamplate"], segs=16, r2=0.1)                       # dish
    b.cyl(0.06, 0.06, (0, 0, 3.3), M["light"], segs=8)
    return b


def cloth_texture(text, bg, fg, seed=5):
    t = stencil_texture(text, size=512, color=fg, seed=seed, rough=True)
    a = t[..., 3:4]
    n = value_noise(512, 6, seed, 4)[..., None]
    col = np.array(bg) * (0.75 + 0.35 * n)
    out = np.ones((512, 512, 4))
    out[..., :3] = col * (1 - a) + t[..., :3] * a
    # Frayed lower edge and folds.
    yy, xx = np.mgrid[0:512, 0:512]
    out[..., :3] *= (0.85 + 0.15 * np.sin(xx / 512 * 18))[..., None]
    out[..., 3] = (yy < 470 + 30 * value_noise(512, 24, seed + 1, 2)).astype(float)
    return out


def banner_union(M):
    """Hand-painted LOCAL 9 banner on a pole frame. 3 m wide."""
    root = empty("banner_union")
    b = Build()
    for sx in (-1, 1):
        b.cyl(0.05, 3.4, (sx * 1.55, 0, 1.7), M["steel"], segs=8)
        b.box((0.3, 0.3, 0.06), (sx * 1.55, 0, 0.03), M["dark"], 0.01)
    b.cyl(0.04, 3.2, (0, 0, 3.3), M["steel"], axis="X", segs=8)
    b.object("banner_frame", parent=root)
    cloth = material("banner_cloth_union", (1, 1, 1), 0.0, 0.9,
                     image=save_image("banner_union", cloth_texture("LOCAL 9", srgb(0x2d5fb5), srgb(0xf2efe6))), alpha=True)
    decal("banner_front", cloth, 3.0, 1.6, (0, 0.02, 2.48), rot=(0, 0, math.pi), parent=root)
    decal("banner_back", cloth, 3.0, 1.6, (0, -0.02, 2.48), parent=root)
    return root


def sign_company(M):
    """Corporate CASSIUS ORE wall sign with a lit strip. Mount against a wall
    (origin at the bottom of the back face), 3.6 m wide."""
    root = empty("sign_company")
    b = Build()
    b.box((3.6, 0.12, 1.0), (0, 0.06, 0.5), M["teamplate"], 0.02)
    b.box((3.6, 0.13, 0.08), (0, 0.065, 0.04), M["light"], 0.005)
    for x in (-1.84, 1.84):
        b.box((0.08, 0.2, 1.1), (x, 0.08, 0.5), M["dark"], 0.01)
    b.object("sign_panel", parent=root)
    face = material("sign_face_company", (1, 1, 1), 0.1, 0.5,
                    image=save_image("sign_company", stencil_texture("CASSIUS ORE", size=512, color=srgb(0xb3242b), rough=False)), alpha=True)
    decal("sign_face", face, 3.2, 3.2, (0, 0.125, 0.52), rot=(0, 0, math.pi), parent=root)
    return root


SIMPLE = {
    "jump_pad": lambda M: jump_pad(M),
    "barrel": lambda M: barrel(M),
    "barrel_rusty": lambda M: barrel(M, rusty=True),
    "floodlight": lambda M: floodlight(M),
    "pipe_run": lambda M: pipe_run(M),
    "ore_cart": lambda M: ore_cart(M),
}
TEAM = {"tether_pod": tether_pod}


def build_all():
    """Yields (filename, root builder) pairs; each is built in a fresh scene."""
    for name, fn in SIMPLE.items():
        def make(fn=fn, name=name):
            root = empty(name)
            fn(mats()).object(f"{name}_mesh", parent=root, uv_scale=1.5)
            return root
        yield f"prop_{name}", make
    for team in ("union", "company"):
        def make(team=team):
            root = empty(f"tether_pod_{team}")
            tether_pod(mats(team)).object("tether_pod_mesh", parent=root, uv_scale=1.5)
            return root
        yield f"prop_tether_pod_{team}", make
    yield "prop_banner_union", lambda: banner_union(mats("union"))
    yield "prop_sign_company", lambda: sign_company(mats("company"))
