"""Throwables and the Tripmine, at world scale (frames are ~1.9 m, so a
grenade is ~0.14 m). The game can reuse the same GLB scaled up as a viewmodel.

Node contract: root `grenade_<kind>` / `tripmine`, a `light` mesh with its own
material (blink it while the fuse runs / when armed), grenades a `pin` node
(hide it once thrown), tripmine a `laser` empty at the emitter (beam origin,
fires along local +Z = three.js +Y = away from the surface it's planted on).
Origin: grenades at the centre; tripmine on the mounting face, so planting is
"put the origin on the hit point, align +Y with the surface normal".
"""
import math

from .kit import Build, empty, hazard_texture, material, save_image, srgb, wear_texture

COLORS = {"shard": 0xff4a2a, "overload": 0xf4f8ff, "haze": 0x9adf6a, "tripmine": 0xff2a2a}


def mats():
    wear = save_image("wear", wear_texture(seed=51, size=256))
    return dict(
        dark=material("dark", srgb(0x2c2e31), 0.45, 0.5, image=wear),
        metal=material("metal", srgb(0x8a8f96), 0.55, 0.35),
        olive=material("shell_olive", srgb(0x4b5a2a), 0.3, 0.6, image=wear),
        white=material("shell_white", srgb(0xd8d6cf), 0.2, 0.5, image=wear),
        grey=material("shell_grey", srgb(0x6c7076), 0.35, 0.55, image=wear),
        hazard=material("hazard", (1, 1, 1), 0.2, 0.6, image=save_image("hazard", hazard_texture())),
        rubber=material("rubber", srgb(0x161616), 0.0, 0.85),
    )


def _light(root, color, size, loc):
    L = Build()
    L.box(size, (0, 0, 0), material("light", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(color), emit_strength=3.0), 0.003)
    L.object("light", parent=root, loc=loc)


def _pin(root, M):
    P = Build()
    P.cyl(0.018, 0.006, (0, 0, 0), M["metal"], axis="X", segs=12)                       # ring
    P.box((0.008, 0.03, 0.006), (0, -0.018, 0), M["metal"], 0.001)
    P.object("pin", parent=root, loc=(0.03, 0.0, 0.085))


def shard(M):
    """Frag: a faceted, segmented shell (the shards) with a red fuse light."""
    root = empty("grenade_shard")
    b = Build()
    b.cyl(0.055, 0.1, (0, 0, 0), M["olive"], segs=8, bevel=0.006)
    for z in (-0.025, 0.0, 0.025):
        b.cyl(0.058, 0.008, (0, 0, z), M["dark"], segs=8)                                 # segment grooves
    b.cyl(0.03, 0.03, (0, 0, 0.06), M["dark"], segs=10)                                   # fuse head
    b.box((0.02, 0.07, 0.012), (0.03, 0.02, 0.06), M["metal"], 0.003, rot=(0, -0.3, 0))  # spoon
    b.object("grenade_shard_mesh", parent=root, uv_scale=6.0)
    _light(root, COLORS["shard"], (0.014, 0.014, 0.008), (0, 0, 0.078))
    _pin(root, M)
    return root


def overload(M):
    """Sensor-overload: a white canister with a ring of strobe windows."""
    root = empty("grenade_overload")
    b = Build()
    b.cyl(0.045, 0.12, (0, 0, 0), M["white"], segs=16, bevel=0.004)
    b.cyl(0.048, 0.02, (0, 0, -0.05), M["dark"], segs=16)
    b.cyl(0.047, 0.02, (0, 0, 0.045), M["hazard"], segs=16)
    b.cyl(0.028, 0.03, (0, 0, 0.07), M["dark"], segs=12)
    b.box((0.018, 0.06, 0.01), (0.026, 0.015, 0.07), M["metal"], 0.002, rot=(0, -0.3, 0))
    b.object("grenade_overload_mesh", parent=root, uv_scale=6.0)
    # Strobe band: one light mesh wrapping the canister (blink it).
    L = Build()
    L.cyl(0.0465, 0.022, (0, 0, 0), material("light", (0.02, 0.02, 0.02), 0.2, 0.3,
                                          emit=srgb(COLORS["overload"]), emit_strength=3.0), segs=16)
    L.object("light", parent=root, loc=(0, 0, 0.01))
    _pin(root, M)
    return root


def haze(M):
    """Smoke canister: grey tube with vent holes top and bottom, green band."""
    root = empty("grenade_haze")
    b = Build()
    b.cyl(0.04, 0.14, (0, 0, 0), M["grey"], segs=14, bevel=0.003)
    for z in (-0.055, 0.045):
        for i in range(6):
            a = i * math.pi / 3
            b.cyl(0.008, 0.012, (math.cos(a) * 0.038, math.sin(a) * 0.038, z), M["rubber"], segs=6,
                  rot=(0, math.pi / 2, a))                                                      # vents
    b.cyl(0.025, 0.025, (0, 0, 0.08), M["dark"], segs=12)
    b.box((0.016, 0.05, 0.01), (0.022, 0.012, 0.08), M["metal"], 0.002, rot=(0, -0.3, 0))
    b.object("grenade_haze_mesh", parent=root, uv_scale=6.0)
    L = Build()
    L.cyl(0.0415, 0.02, (0, 0, 0), material("light", (0.02, 0.02, 0.02), 0.2, 0.3,
                                          emit=srgb(COLORS["haze"]), emit_strength=2.0), segs=14)
    L.object("light", parent=root, loc=(0, 0, -0.005))
    _pin(root, M)
    return root


def tripmine(M):
    """Plant-on-surface mine: mounting plate, wedge body, eye emitter."""
    root = empty("tripmine")
    b = Build()
    b.box((0.22, 0.16, 0.025), (0, 0, 0.0125), M["dark"], 0.006)                            # mount plate
    for x in (-0.09, 0.09):
        b.box((0.03, 0.18, 0.02), (x, 0, 0.012), M["metal"], 0.004)                         # clamp feet
    b.box((0.16, 0.12, 0.05), (0, 0, 0.05), M["olive"], 0.01, taper=(0.85, 0.85))            # body
    b.box((0.17, 0.02, 0.05), (0, -0.065, 0.045), M["hazard"], 0.004)
    b.cyl(0.03, 0.03, (0, 0.0, 0.09), M["dark"], segs=12)                                   # emitter housing
    b.cyl(0.006, 0.08, (0.06, 0.04, 0.11), M["metal"], segs=6)                              # arming antenna
    b.object("tripmine_mesh", parent=root, uv_scale=6.0)
    _light(root, COLORS["tripmine"], (0.03, 0.03, 0.008), (0, 0, 0.107))
    empty("laser", (0, 0, 0.112), parent=root)
    return root


BUILDERS = {"grenade_shard": shard, "grenade_overload": overload, "grenade_haze": haze, "tripmine": tripmine}
