"""World pickups (the game spins and bobs them). Origin at the centre, about
0.5 m across, matching buildPickup(). Each GLB root is `pickup_<kind>`; glowing
parts use a material named `glow` so the game can pulse it.
"""
import math

from . import weapons
from .kit import Build, empty, hazard_texture, material, save_image, srgb, wear_texture

GLOW = {"health": 0x3dff7a, "armour": 0x5fb8ff, "plating": 0x5fb8ff, "shield": 0xb070ff, "hydra": 0xff7a2a, "ammo": 0xffd84a,
        "rail": 0xb48cff, "mortar": 0x5aa8ff}
# Weapon pickups reuse the viewmodel, scaled up so they read at distance.
WEAPON_PICKUPS = {"hydra": "hydra_launcher", "rail": "rail_rifle", "mortar": "arc_mortar"}


def _mats(kind):
    wear = save_image("wear", wear_texture(seed=31, size=256))
    return dict(
        white=material("casing", srgb(0xe8e8e8), 0.2, 0.45, image=wear),
        dark=material("dark", srgb(0x2c2e31), 0.45, 0.45),
        metal=material("metal", srgb(0x8a8f96), 0.55, 0.35),
        plate=material("plate", srgb(0x7d8896), 0.5, 0.4, image=wear),
        olive=material("ammo_box", srgb(0x4b5a2a), 0.3, 0.65, image=wear),
        hazard=material("hazard", (1, 1, 1), 0.2, 0.6, image=save_image("hazard", hazard_texture())),
        glow=material("glow", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(GLOW[kind]), emit_strength=2.5),
        core=material("core", srgb(0x220033), 0.2, 0.25, emit=srgb(GLOW[kind]), emit_strength=2.5),
    )


def health(M):
    b = Build()
    b.cyl(0.17, 0.42, (0, 0, 0), M["white"], segs=16, bevel=0.01)                    # canister
    for z in (-0.17, 0.17):
        b.cyl(0.19, 0.06, (0, 0, z), M["dark"], segs=16, bevel=0.006)                # end caps
    b.cyl(0.06, 0.05, (0, 0, 0.225), M["metal"], segs=10)                           # valve
    for a in range(4):  # green crosses on four sides
        r = a * math.pi / 2
        c, s = math.cos(r), math.sin(r)
        b.box((0.13, 0.02, 0.04), (s * 0.17, -c * 0.17, 0), M["glow"], 0.004, rot=(0, 0, r))
        b.box((0.04, 0.02, 0.13), (s * 0.17, -c * 0.17, 0), M["glow"], 0.004, rot=(0, 0, r))
    return b


def armour(M, s=1.0):
    b = Build()
    # A chest plate: wide, sloped, with a glowing seam and hazard tab.
    b.prism([(-0.04, -0.25), (0.05, -0.2), (0.07, 0.18), (0.0, 0.25), (-0.06, 0.2)], 0.66 * s, (0, 0, 0), M["plate"], bevel=0.015)
    b.box((0.5 * s, 0.02, 0.05), (0, 0.06, 0.04), M["glow"], 0.005)
    b.box((0.16 * s, 0.03, 0.2), (0.25 * s, 0.03, -0.08), M["hazard"], 0.008)
    b.bolts([(x * s, 0.075, z) for x in (-0.26, 0.26) for z in (0.14, -0.16)], M["metal"], r=0.02)
    for sx in (-1, 1):
        b.box((0.05, 0.06, 0.16), (sx * 0.34 * s, -0.02, 0.18), M["dark"], 0.01)       # strap lugs
    return b


def plating(M):
    b = Build()
    for i, (dx, rz) in enumerate(((0, 0.0), (0.02, 0.15), (-0.02, -0.1))):
        b.box((0.42, 0.3, 0.04), (dx, 0, -0.08 + i * 0.07), M["plate"], 0.01, rot=(0, 0, rz))
    b.box((0.3, 0.32, 0.03), (0, 0, 0.0), M["glow"], 0.005)
    b.box((0.06, 0.34, 0.24), (0.18, 0, 0), M["hazard"], 0.008)                          # binding strap
    return b


def shield(M):
    b = Build()
    b.cyl(0.14, 0.06, (0, 0, -0.2), M["dark"], segs=12, bevel=0.01)                   # emitter base
    b.cyl(0.14, 0.06, (0, 0, 0.2), M["dark"], segs=12, bevel=0.01)
    for a in range(3):
        r = a * 2 * math.pi / 3
        b.box((0.03, 0.03, 0.4), (math.cos(r) * 0.12, math.sin(r) * 0.12, 0), M["metal"], 0.005)
    b.cyl(0.11, 0.24, (0, 0, 0), M["core"], segs=6, r2=0.11)                           # core crystal
    return b


def ammo(M):
    b = Build()
    b.box((0.58, 0.36, 0.3), (0, 0, 0), M["olive"], 0.025)
    b.box((0.6, 0.38, 0.05), (0, 0, 0.1), M["hazard"], 0.01)
    for sx in (-1, 1):
        b.box((0.06, 0.08, 0.04), (sx * 0.2, 0, 0.17), M["dark"], 0.01)                # handles
        b.box((0.04, 0.38, 0.26), (sx * 0.26, 0, -0.01), M["dark"], 0.01)              # ribs
    b.box((0.2, 0.02, 0.05), (0, -0.185, -0.02), M["glow"], 0.005)
    return b


def build(kind):
    M = _mats(kind)
    root = empty(f"pickup_{kind}")
    if kind in WEAPON_PICKUPS:
        w = weapons.BUILDERS[WEAPON_PICKUPS[kind]](weapons.mats())
        w.parent = root
        k = 1.35 if kind == "hydra" else 1.1
        w.scale = (k, k, k)
        w.location = (0, {"hydra": -0.1, "rail": -0.25, "mortar": -0.1}[kind], 0)
        return root
    b = {"health": health, "armour": armour, "plating": plating, "shield": shield, "ammo": ammo}[kind](M)
    b.object(f"pickup_{kind}_mesh", parent=root, uv_scale=3.0)
    return root


KINDS = list(GLOW)
