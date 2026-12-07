"""First-person weapon viewmodels, in view space like buildViewWeapons():
Blender +Y = forward (three.js -Z), +Z up, right-hand side handled by the game.
Sizes match the stand-ins so the existing vmRoot placement still works.

Node contract per GLB: root named after the weapon, a `muzzle` empty at the
barrel tip, Hydra also `load0..2` meshes (own materials, pulse emissive per shot loaded).
Materials: vm_dark, vm_metal (low metalness: the viewmodel scene has no env map),
glow_cyan / glow_orange (emissive), hazard, grip.
"""
import math

from .kit import Build, empty, hazard_texture, material, save_image, srgb, wear_texture


def mats():
    wear = save_image("wear", wear_texture(seed=21, size=256))
    haz = save_image("hazard", hazard_texture())
    return dict(
        dark=material("vm_dark", srgb(0x45484e), 0.3, 0.5, image=wear),
        metal=material("vm_metal", srgb(0x7a7e85), 0.35, 0.4),
        grip=material("grip", srgb(0x1d1e20), 0.0, 0.85),
        hazard=material("hazard", (1, 1, 1), 0.2, 0.6, image=haz),
        cyan=material("glow_cyan", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(0x37d6ff), emit_strength=3.0),
        orange=material("glow_orange", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(0xff8a1f), emit_strength=3.0),
        olive=material("hydra_body", srgb(0x6a5a3a), 0.3, 0.55, image=wear),
    )


def grip(b, M, y, z=-0.12, rake=0.3):
    b.box((0.055, 0.075, 0.16), (0, y, z), M["grip"], 0.015, rot=(-rake, 0, 0))
    b.box((0.06, 0.09, 0.025), (0, y + 0.015, z + 0.075), M["dark"], 0.006)          # trigger guard top
    b.box((0.012, 0.012, 0.05), (0, y + 0.06, z + 0.04), M["metal"], 0.003)           # trigger


def pulse_carbine(M):
    root = empty("pulse_carbine")
    b = Build()
    b.box((0.09, 0.46, 0.1), (0, 0.04, 0.0), M["dark"], 0.012)                         # receiver
    b.box((0.1, 0.2, 0.05), (0, -0.05, 0.065), M["metal"], 0.01, taper=(0.8, 0.9))     # top cover
    b.box((0.03, 0.16, 0.025), (0, 0.06, 0.1), M["dark"], 0.005)                       # rail
    b.box((0.05, 0.05, 0.045), (0, -0.04, 0.115), M["dark"], 0.008)                    # sight
    b.box((0.03, 0.006, 0.02), (0, -0.013, 0.12), M["cyan"], 0)                        # sight emitter
    b.box((0.075, 0.3, 0.08), (0, 0.4, 0.02), M["metal"], 0.012, taper=(0.85, 1))      # shroud
    for i in range(4):
        b.box((0.08, 0.03, 0.012), (0, 0.3 + i * 0.055, 0.062), M["dark"], 0)           # vents
    b.cyl(0.018, 0.18, (0, 0.58, 0.02), M["dark"], axis="Y", segs=16)                 # barrel
    for i in range(3):
        b.cyl(0.032, 0.014, (0, 0.53 + i * 0.035, 0.02), M["cyan"], axis="Y", segs=18)  # coils
    b.cyl(0.026, 0.03, (0, 0.66, 0.02), M["metal"], axis="Y", segs=16)                # muzzle cap
    for sx in (-1, 1):
        b.box((0.008, 0.3, 0.022), (sx * 0.047, 0.08, 0.025), M["cyan"], 0)            # side strips
    b.cyl(0.026, 0.26, (0, 0.38, -0.055), M["dark"], axis="Y", segs=16)               # EMP tube
    b.cyl(0.03, 0.03, (0, 0.5, -0.055), M["hazard"], axis="Y", segs=16)
    b.box((0.07, 0.1, 0.14), (0, 0.17, -0.1), M["hazard"], 0.01, rot=(0.15, 0, 0))     # power cell
    grip(b, M, 0.0)
    b.box((0.06, 0.14, 0.07), (0, -0.25, 0.0), M["dark"], 0.012, taper=(1, 0.7))       # stock stub
    b.box((0.065, 0.03, 0.1), (0, -0.33, -0.01), M["grip"], 0.01)
    b.object("pulse_carbine_mesh", parent=root, uv_scale=4.0)
    empty("muzzle", (0, 0.68, 0.02), parent=root)
    return root


def scatter_cannon(M):
    root = empty("scatter_cannon")
    b = Build()
    b.box((0.16, 0.42, 0.14), (0, 0.0, 0.0), M["metal"], 0.018)                        # receiver
    b.box((0.17, 0.2, 0.06), (0, -0.04, 0.09), M["dark"], 0.01)                        # top plate
    b.box((0.172, 0.04, 0.062), (0, 0.04, 0.09), M["hazard"], 0.004)                   # warning band
    for i in range(5):
        b.box((0.13, 0.012, 0.035), (0, 0.12 + i * 0.03, 0.085), M["dark"], 0.003)      # heat fins
    for sx in (-1, 1):
        b.cyl(0.038, 0.38, (sx * 0.042, 0.42, 0.02), M["dark"], axis="Y", segs=18, bevel=0.004)
        b.cyl(0.045, 0.05, (sx * 0.042, 0.6, 0.02), M["metal"], axis="Y", segs=18)     # muzzle rings
        b.box((0.008, 0.28, 0.03), (sx * 0.083, 0.02, -0.02), M["orange"], 0)          # glow strips
    b.box((0.14, 0.06, 0.1), (0, 0.3, 0.02), M["metal"], 0.012)                        # barrel clamp
    b.box((0.14, 0.05, 0.08), (0, 0.5, 0.02), M["dark"], 0.01)
    b.box((0.12, 0.16, 0.06), (0, 0.3, -0.06), M["grip"], 0.015)                       # pump
    for i in range(3):
        b.box((0.125, 0.012, 0.012), (0, 0.25 + i * 0.05, -0.09), M["dark"], 0)
    b.box((0.03, 0.06, 0.08), (0.095, -0.05, 0.0), M["orange"], 0.005)                 # shell window
    grip(b, M, 0.04, z=-0.13)
    b.box((0.1, 0.12, 0.09), (0, -0.26, 0.0), M["dark"], 0.015, taper=(0.9, 0.8))
    b.object("scatter_cannon_mesh", parent=root, uv_scale=4.0)
    empty("muzzle", (0, 0.66, 0.02), parent=root)
    return root


def hydra(M):
    root = empty("hydra_launcher")
    b = Build()
    for x, z in ((-0.05, 0), (0.05, 0), (0, 0.085)):
        b.cyl(0.045, 0.66, (x, 0.24, z), M["dark"], axis="Y", segs=20, r2=0.05, bevel=0.004)
        b.cyl(0.05, 0.03, (x, 0.58, z), M["hazard"], axis="Y", segs=20)               # muzzle bands
        b.cyl(0.032, 0.01, (x, 0.595, z), M["grip"], axis="Y", segs=18)                # bore shadow
    for y in (0.12, 0.42):
        b.box((0.2, 0.04, 0.2), (0, y, 0.035), M["olive"], 0.012)                      # tube clamps
    b.box((0.2, 0.3, 0.18), (0, -0.02, 0.03), M["olive"], 0.02)                        # breech housing
    b.box((0.13, 0.1, 0.05), (0, 0.02, 0.14), M["dark"], 0.01)                          # load window
    b.box((0.16, 0.16, 0.06), (0.11, 0.0, 0.0), M["dark"], 0.012)                      # side box
    b.box((0.012, 0.1, 0.03), (0.19, 0.0, 0.0), M["orange"], 0)
    b.cyl(0.03, 0.08, (-0.1, -0.15, 0.08), M["metal"], axis="Y", segs=12)               # exhaust
    grip(b, M, 0.08, z=-0.13)
    b.box((0.06, 0.12, 0.05), (0, 0.32, -0.08), M["grip"], 0.012)                       # fore grip
    b.object("hydra_mesh", parent=root, uv_scale=4.0)
    for i in range(3):
        L = Build()
        L.box((0.03, 0.03, 0.02), (0, 0, 0), material(f"load{i}", (0.02, 0.02, 0.02), 0.2, 0.4,
                                                     emit=srgb(0xff5a1f), emit_strength=3.0), 0.005)
        L.object(f"load{i}", parent=root, loc=(-0.04 + i * 0.04, 0.02, 0.17))
    empty("muzzle", (0, 0.62, 0.03), parent=root)
    return root


BUILDERS = {"pulse_carbine": pulse_carbine, "scatter_cannon": scatter_cannon, "hydra_launcher": hydra}
