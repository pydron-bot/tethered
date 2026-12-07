"""Modular trim pieces for dressing the sim's boxes, all in one kit.glb. The
code finds each by name and instances it along box edges.

Conventions (three.js axes): a piece runs along +X from x = 0 to its length
L, faces outward along +Z, with +Y up. The origin sits ON the box edge (the
corner line), so place it at the edge's start and rotate about Y to follow
the edge. "stretch" pieces may be scaled along the axis named; the others
repeat at their module length (fill the remainder with a scaled last copy).

In Blender terms: +X along, -Y outward, +Z up.
"""
import math

from .kit import Build, empty, hazard_texture, material, save_image, srgb, wear_texture

PIECES = {}  # name -> dict(length=..., stretch=..., note=...) for kit.json


def piece(length, stretch=None, note=""):
    def deco(fn):
        PIECES[fn.__name__] = dict(length=length, stretch=stretch, note=note, fn=fn)
        return fn
    return deco


def mats():
    wear = save_image("wear", wear_texture(seed=61, size=512))
    return dict(
        steel=material("steel", srgb(0x6c7076), 0.5, 0.45, image=wear),
        dark=material("dark", srgb(0x2c2e31), 0.45, 0.5, image=wear),
        yellow=material("machine_yellow", srgb(0xc9971a), 0.3, 0.55, image=wear),
        hazard=material("hazard", (1, 1, 1), 0.2, 0.6, image=save_image("hazard", hazard_texture())),
        rubber=material("rubber", srgb(0x161616), 0.0, 0.85),
        grate=material("grate", srgb(0x3a3d40), 0.5, 0.5),
        worklight=material("worklight", (0.05, 0.05, 0.05), 0.1, 0.2, emit=srgb(0xfff1d6), emit_strength=2.5),
        light=material("light", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(0xffffff), emit_strength=2.5),
    )


@piece(2.0, note="top edge of decks, towers, catwalks, roofs: steel angle with a hazard face")
def edge_cap(M):
    b = Build()
    b.box((2.0, 0.16, 0.025), (1.0, 0.08, 0.0125), M["steel"], 0.006)           # lip on the walking surface
    b.box((2.0, 0.025, 0.18), (1.0, -0.0125, -0.09), M["hazard"], 0.006)        # outside face
    for x in (0.25, 0.75, 1.25, 1.75):
        b.cyl(0.014, 0.01, (x, 0.1, 0.027), M["dark"], segs=6)
    return b


@piece(2.0, note="catwalk/deck guard rail segment, post at x=0; add railing_post at the far end")
def railing(M):
    b = Build()
    b.box((0.06, 0.06, 1.1), (0.03, 0.12, 0.55), M["yellow"], 0.01)            # post
    b.box((0.12, 0.12, 0.02), (0.03, 0.12, 0.01), M["dark"], 0.004)            # foot plate
    b.cyl(0.024, 2.0, (1.0, 0.12, 1.08), M["yellow"], axis="X", segs=10)       # top rail
    b.cyl(0.018, 2.0, (1.0, 0.12, 0.58), M["yellow"], axis="X", segs=8)        # mid rail
    b.box((2.0, 0.012, 0.12), (1.0, 0.1, 0.06), M["steel"], 0.003)              # toe board
    return b


@piece(0.06, note="end post for a railing run")
def railing_post(M):
    b = Build()
    b.box((0.06, 0.06, 1.1), (0.03, 0.12, 0.55), M["yellow"], 0.01)
    b.box((0.12, 0.12, 0.02), (0.03, 0.12, 0.01), M["dark"], 0.004)
    b.cyl(0.03, 0.03, (0.03, 0.12, 1.115), M["yellow"], segs=8)
    return b


@piece(1.0, stretch="x", note="stair step nose: hazard-striped angle on each tread's front top edge")
def stair_nosing(M):
    b = Build()
    b.box((1.0, 0.07, 0.015), (0.5, 0.035, 0.0075), M["hazard"], 0.003)
    b.box((1.0, 0.015, 0.06), (0.5, -0.0075, -0.03), M["steel"], 0.003)
    return b


@piece(1.0, stretch="y", note="I-beam column against a wall, 1 m tall unit: scale Y to the wall height")
def wall_column(M):
    b = Build()
    b.box((0.36, 0.03, 1.0), (0.0, -0.33, 0.5), M["dark"], 0)                   # outer flange
    b.box((0.03, 0.3, 1.0), (0.0, -0.165, 0.5), M["dark"], 0)                   # web
    b.box((0.36, 0.03, 1.0), (0.0, -0.015, 0.5), M["dark"], 0)                  # wall flange
    return b


@piece(0.6, note="column base: put one at the foot of each wall_column")
def column_base(M):
    b = Build()
    b.box((0.6, 0.5, 0.05), (0.0, -0.25, 0.025), M["steel"], 0.01)
    for sx in (-1, 1):
        b.cyl(0.03, 0.04, (sx * 0.22, -0.42, 0.07), M["dark"], segs=6)
        b.prism([(0, 0.05), (0.3, 0.05), (0, 0.4)], 0.02, (sx * 0.1, -0.03, 0), M["steel"], axis="X", bevel=0)
    b.box((0.4, 0.02, 0.12), (0.0, -0.355, 0.6), M["hazard"], 0.002)            # hazard band at 0.6 m
    return b


@piece(4.0, note="wall foot: kick plate with a drain grate, along the base of walls")
def wall_base(M):
    b = Build()
    b.box((4.0, 0.06, 0.35), (2.0, -0.03, 0.175), M["steel"], 0.01)
    b.box((4.0, 0.25, 0.02), (2.0, -0.185, 0.01), M["grate"], 0.004)
    for x in (0.5, 1.5, 2.5, 3.5):
        b.box((0.3, 0.07, 0.08), (x, -0.035, 0.28), M["dark"], 0.006)           # vent slots
    return b


@piece(4.0, note="wall pipe run (three pipes on brackets), mount at ~5-7 m")
def wall_pipes(M):
    b = Build()
    for z, r, d in ((0.0, 0.12, 0.25), (0.3, 0.08, 0.2), (0.55, 0.06, 0.18)):
        b.cyl(r, 4.0, (2.0, -d, z), M["steel"] if r > 0.1 else M["dark"], axis="X", segs=12)
    for x in (0.4, 2.4):
        b.box((0.08, 0.36, 0.06), (x, -0.18, -0.14), M["dark"], 0.008)           # bracket arm
        b.box((0.08, 0.04, 0.9), (x, -0.02, 0.25), M["dark"], 0.008)             # bracket back
    b.cyl(0.13, 0.08, (3.6, -0.25, 0.0), M["dark"], axis="X", segs=12)          # flange
    b.cyl(0.13, 0.08, (1.6, -0.25, 0.0), M["dark"], axis="X", segs=12)
    b.box((0.2, 0.02, 0.06), (1.0, -0.37, 0.0), M["hazard"], 0.002)
    return b


@piece(0.5, note="caged bulkhead work light for walls and pillars")
def wall_light(M):
    b = Build()
    b.box((0.36, 0.06, 0.24), (0.0, -0.03, 0.0), M["dark"], 0.01)
    b.cyl(0.1, 0.1, (0.0, -0.1, 0.0), M["worklight"], axis="Y", segs=12)
    for a in range(4):
        r = a * math.pi / 4
        b.box((0.24, 0.012, 0.012), (0, -0.16, 0), M["yellow"], 0, rot=(0, r, 0))  # cage bars
    b.cyl(0.12, 0.012, (0.0, -0.15, 0.0), M["yellow"], axis="Y", segs=12)
    return b


@piece(1.0, stretch="y", note="pressure-door jamb, 1 m tall unit centred on the doorway's side edge: scale Y to the doorway height")
def door_jamb(M):
    b = Build()
    b.box((0.4, 0.12, 1.0), (0.0, -0.06, 0.5), M["steel"], 0)
    b.box((0.1, 0.13, 1.0), (0.0, -0.065, 0.5), M["hazard"], 0)
    for sx in (-1, 1):
        b.box((0.05, 0.14, 1.0), (sx * 0.175, -0.07, 0.5), M["dark"], 0)
    return b


@piece(1.0, stretch="x", note="door header strip under a door lintel: warning light bar")
def door_header(M):
    b = Build()
    b.box((1.0, 0.14, 0.2), (0.5, -0.07, -0.1), M["dark"], 0)
    b.box((1.0, 0.02, 0.05), (0.5, -0.145, -0.1), M["light"], 0)
    return b


@piece(0.2, note="container corner casting: put one at each corner of a crate box (mirror per corner)")
def crate_corner(M):
    b = Build()
    b.box((0.2, 0.2, 0.2), (0.1, 0.07, -0.1), M["dark"], 0.015)          # proud of the faces by 3 cm
    b.box((0.06, 0.02, 0.1), (0.1, -0.035, -0.1), M["rubber"], 0)
    return b


@piece(1.0, stretch="x", note="crate edge frame rail along a container's edges")
def crate_rail(M):
    b = Build()
    b.box((1.0, 0.1, 0.1), (0.5, 0.04, -0.05), M["dark"], 0)
    return b


@piece(1.2, note="roof/wall vent fan housing")
def vent(M):
    b = Build()
    b.box((1.2, 0.2, 1.2), (0.6, -0.1, 0.6), M["steel"], 0.02)
    b.cyl(0.48, 0.05, (0.6, -0.21, 0.6), M["grate"], axis="Y", segs=20)
    for a in range(5):
        r = a * math.pi / 5
        b.box((0.9, 0.03, 0.08), (0.6, -0.24, 0.6), M["dark"], 0.005, rot=(0, r, 0))
    b.cyl(0.08, 0.06, (0.6, -0.26, 0.6), M["dark"], axis="Y", segs=10)
    return b


# ---- top-surface pieces: "outward" is up, so they lie flat on roofs and tank tops
# (place with n = +Y; local +Y then points along -Z, which doesn't matter for these).

@piece(1.2, note="roof/tank hatch, lies flat (place with outward = up)")
def roof_hatch(M):
    b = Build()
    b.box((1.2, 0.12, 1.2), (0.6, -0.06, 0.6), M["steel"], 0.02)               # coaming
    b.box((1.0, 0.06, 1.0), (0.6, -0.14, 0.6), M["yellow"], 0.015)             # lid
    b.box((0.06, 0.08, 0.5), (0.95, -0.2, 0.6), M["dark"], 0.01)                 # handle
    for z in (0.25, 0.95):
        b.cyl(0.04, 0.12, (0.12, -0.15, z), M["dark"], axis="Z", segs=8)        # hinges
    b.box((1.0, 0.012, 0.08), (0.6, -0.171, 0.2), M["hazard"], 0.002)
    return b


@piece(0.8, note="pipe stub with a hand wheel, lies flat on tank tops (outward = up)")
def tank_valve(M):
    b = Build()
    b.box((0.5, 0.06, 0.5), (0.4, -0.03, 0.4), M["dark"], 0.01)
    b.cyl(0.1, 0.5, (0.4, -0.3, 0.4), M["steel"], axis="Y", segs=12)
    b.cyl(0.14, 0.05, (0.4, -0.3, 0.4), M["dark"], axis="Y", segs=12)            # flange
    b.cyl(0.04, 0.2, (0.4, -0.6, 0.4), M["steel"], axis="Y", segs=8)             # stem
    b.cyl(0.2, 0.025, (0.4, -0.7, 0.4), M["yellow"], axis="Y", segs=16)          # hand wheel
    return b


@piece(1.0, stretch="y", note="wall ladder, 1 m tall unit: scale Y to the climb (visual only)")
def ladder(M):
    b = Build()
    for x in (-0.22, 0.22):
        b.box((0.05, 0.05, 1.0), (x, -0.18, 0.5), M["yellow"], 0)                # stiles
    for z in (0.15, 0.45, 0.75):
        b.cyl(0.016, 0.44, (0, -0.18, z), M["steel"], axis="X", segs=6)          # rungs
    for x in (-0.22, 0.22):
        b.box((0.04, 0.16, 0.04), (x, -0.09, 0.5), M["dark"], 0)                 # stand-offs
    return b


def build_all():
    M = mats()
    root = empty("kit")
    for name, info in PIECES.items():
        info["fn"](M).object(name, parent=root, uv_scale=1.5)
    return root


def meta():
    return {k: {kk: vv for kk, vv in v.items() if kk != "fn"} for k, v in PIECES.items()}
