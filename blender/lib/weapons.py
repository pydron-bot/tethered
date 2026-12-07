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
        copper=material("copper", srgb(0xb8693a), 0.55, 0.35),
        arc=material("glow_arc", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(0x8fe3ff), emit_strength=3.0),
        teal=material("glow_teal", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(0x3dffc8), emit_strength=3.0),
        lime=material("glow_lime", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(0xc6ff3a), emit_strength=3.0),
        violet=material("glow_violet", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(0xb48cff), emit_strength=3.0),
        blue=material("glow_blue", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(0x5aa8ff), emit_strength=3.0),
        gunmetal=material("vm_gunmetal", srgb(0x34383f), 0.4, 0.45, image=wear),
        yellow=material("machine_yellow", srgb(0xc9971a), 0.3, 0.55, image=wear),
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


def lights(root, prefix, n, color, size, at, step):
    """Separate emissive meshes (own material each) the game lights up one by one."""
    for i in range(n):
        L = Build()
        L.box(size, (0, 0, 0), material(f"{prefix}{i}", (0.02, 0.02, 0.02), 0.2, 0.4, emit=srgb(color), emit_strength=3.0), 0.004)
        L.object(f"{prefix}{i}", parent=root, loc=(at[0] + step[0] * i, at[1] + step[1] * i, at[2] + step[2] * i))


def arc_blade(M):
    """Energy-edged knife: heavy grip, guard with an emitter, a slab blade whose
    edge glows. Held point-forward. Alt (lunge) is a code-side motion."""
    root = empty("arc_blade")
    b = Build()
    b.box((0.045, 0.12, 0.06), (0, -0.05, -0.04), M["grip"], 0.012, rot=(-0.2, 0, 0))          # grip
    for i in range(3):
        b.box((0.05, 0.012, 0.065), (0, -0.09 + i * 0.035, -0.04), M["dark"], 0.003, rot=(-0.2, 0, 0))
    b.box((0.055, 0.035, 0.055), (0, -0.112, -0.052), M["metal"], 0.008, rot=(-0.2, 0, 0))    # pommel
    b.box((0.11, 0.035, 0.05), (0, 0.025, -0.02), M["gunmetal"], 0.01)                         # guard
    b.cyl(0.016, 0.02, (0.045, 0.045, -0.02), M["arc"], axis="Y", segs=10)                   # emitter
    b.cyl(0.016, 0.02, (-0.045, 0.045, -0.02), M["arc"], axis="Y", segs=10)
    # Blade: a flat slab with a chisel tip, spine on top and a glowing edge below.
    b.prism([(0.04, -0.01), (0.3, -0.01), (0.36, 0.03), (0.3, 0.045), (0.04, 0.045)], 0.014, (0, 0, -0.02), M["metal"],
            axis="X", bevel=0.003)
    b.prism([(0.05, -0.022), (0.3, -0.022), (0.37, 0.025), (0.3, -0.008), (0.05, -0.008)], 0.006, (0, 0, -0.02), M["arc"],
            axis="X", bevel=0.0)
    b.box((0.02, 0.22, 0.012), (0, 0.17, 0.03), M["dark"], 0.003)                              # spine
    # Frame-sized knife: built at hand scale, shown 1.4x so it reads in first person.
    b.object("arc_blade_mesh", parent=root, uv_scale=4.0).scale = (1.4, 1.4, 1.4)
    empty("tip", (0, 0.38 * 1.4, 0.0), parent=root)
    return root


def coil_pistol(M):
    """Magnetic slug thrower: boxy slide over a barrel wrapped in copper coils."""
    root = empty("coil_pistol")
    b = Build()
    b.box((0.06, 0.26, 0.06), (0, 0.06, 0.02), M["gunmetal"], 0.01)                            # slide
    b.box((0.05, 0.1, 0.02), (0, 0.0, 0.058), M["dark"], 0.005)                                 # top
    b.box((0.012, 0.014, 0.014), (0, -0.06, 0.07), M["teal"], 0.002)                            # rear sight
    b.box((0.012, 0.014, 0.014), (0, 0.17, 0.06), M["teal"], 0.002)                             # front sight
    b.cyl(0.014, 0.16, (0, 0.24, 0.015), M["dark"], axis="Y", segs=14)                         # barrel
    for i in range(4):
        b.cyl(0.03, 0.022, (0, 0.2 + i * 0.03, 0.015), M["copper"], axis="Y", segs=16)          # coils
    b.cyl(0.032, 0.012, (0, 0.18, 0.015), M["teal"], axis="Y", segs=16)
    b.cyl(0.024, 0.02, (0, 0.33, 0.015), M["metal"], axis="Y", segs=14)                        # muzzle
    b.box((0.05, 0.1, 0.03), (0, 0.11, -0.025), M["dark"], 0.006)                               # frame / rail
    grip(b, M, -0.03, z=-0.1, rake=0.28)
    b.box((0.04, 0.03, 0.03), (0, -0.07, -0.19), M["hazard"], 0.004, rot=(-0.28, 0, 0))        # mag base
    b.object("coil_pistol_mesh", parent=root, uv_scale=4.0)
    empty("muzzle", (0, 0.35, 0.015), parent=root)
    return root


def flechette_smg(M):
    """Compact SMG with a top-mounted dart cassette and vertical foregrip."""
    root = empty("flechette_smg")
    b = Build()
    b.box((0.075, 0.36, 0.09), (0, 0.06, 0.0), M["gunmetal"], 0.012)                           # receiver
    b.box((0.06, 0.22, 0.04), (0, 0.08, 0.065), M["yellow"], 0.008)                            # dart cassette
    for i in range(6):
        b.box((0.064, 0.008, 0.02), (0, 0.0 + i * 0.03, 0.09), M["dark"], 0)                   # cassette ribs
    b.box((0.008, 0.2, 0.014), (0.034, 0.08, 0.07), M["lime"], 0)                              # count window
    b.box((0.06, 0.16, 0.07), (0, 0.3, 0.01), M["dark"], 0.01, taper=(0.9, 1))                # shroud
    for i in range(3):
        b.box((0.062, 0.025, 0.012), (0, 0.26 + i * 0.04, 0.048), M["metal"], 0)               # vents
    b.cyl(0.014, 0.08, (0, 0.42, 0.015), M["dark"], axis="Y", segs=12)                        # barrel
    b.cyl(0.024, 0.04, (0, 0.45, 0.015), M["metal"], axis="Y", segs=12)                       # flash hider
    b.box((0.008, 0.18, 0.02), (-0.04, 0.12, -0.01), M["lime"], 0)                              # side strip
    grip(b, M, 0.0, z=-0.11)
    b.box((0.04, 0.045, 0.12), (0, 0.26, -0.09), M["grip"], 0.01)                               # foregrip
    b.box((0.05, 0.08, 0.04), (0, -0.16, 0.0), M["dark"], 0.008)                               # folded stock
    b.box((0.012, 0.16, 0.012), (0.03, -0.25, 0.0), M["metal"], 0)
    b.box((0.012, 0.16, 0.012), (-0.03, -0.25, 0.0), M["metal"], 0)
    b.box((0.075, 0.025, 0.08), (0, -0.335, -0.01), M["grip"], 0.008)                           # butt plate
    b.object("flechette_smg_mesh", parent=root, uv_scale=4.0)
    empty("muzzle", (0, 0.48, 0.015), parent=root)
    return root


def rail_rifle(M):
    """Long charge rifle: twin rails, capacitor bank (charge0..3 light up as it
    charges), a big scope. The barrel reaches far forward; the code may want to
    push it out a little."""
    root = empty("rail_rifle")
    b = Build()
    b.box((0.09, 0.5, 0.11), (0, 0.0, 0.0), M["gunmetal"], 0.014)                              # receiver
    for sx in (-1, 1):
        b.box((0.022, 0.62, 0.04), (sx * 0.028, 0.55, 0.01), M["metal"], 0.005)               # rails
        b.box((0.006, 0.56, 0.012), (sx * 0.012, 0.55, 0.01), M["violet"], 0)                 # rail glow
    for y in (0.32, 0.58, 0.84):
        b.box((0.1, 0.03, 0.07), (0, y, 0.01), M["dark"], 0.008)                               # rail braces
    b.box((0.08, 0.2, 0.08), (0, 0.12, -0.09), M["dark"], 0.012)                               # capacitor bank
    b.box((0.03, 0.14, 0.04), (0.044, 0.12, -0.08), M["copper"], 0.005)
    b.cyl(0.03, 0.2, (0, -0.02, 0.12), M["dark"], axis="Y", segs=16)                          # scope tube
    b.cyl(0.04, 0.06, (0, 0.1, 0.12), M["dark"], axis="Y", segs=16)                           # objective
    b.cyl(0.034, 0.005, (0, 0.13, 0.12), M["violet"], axis="Y", segs=16)                      # lens
    b.box((0.03, 0.06, 0.05), (0, 0.0, 0.08), M["metal"], 0.006)                               # scope mount
    grip(b, M, 0.02, z=-0.13)
    b.box((0.07, 0.26, 0.1), (0, -0.33, -0.02), M["dark"], 0.014, taper=(1, 0.8))             # stock
    b.box((0.075, 0.03, 0.14), (0, -0.46, -0.03), M["grip"], 0.01)                             # butt pad
    b.object("rail_rifle_mesh", parent=root, uv_scale=4.0)
    lights(root, "charge", 4, 0xb48cff, (0.02, 0.03, 0.015), (0.0, 0.05, 0.062), (0, 0.035, 0))
    empty("muzzle", (0, 0.88, 0.01), parent=root)
    return root


def arc_mortar(M):
    """Stubby drum-fed grenade launcher: fat bore, revolving drum with charge
    windows, a top handle. `sticky` lights up in sticky mode."""
    root = empty("arc_mortar")
    b = Build()
    b.cyl(0.075, 0.42, (0, 0.3, 0.02), M["dark"], axis="Y", segs=20, bevel=0.006)            # barrel
    b.cyl(0.085, 0.05, (0, 0.5, 0.02), M["hazard"], axis="Y", segs=20)                       # muzzle band
    b.cyl(0.058, 0.01, (0, 0.53, 0.02), M["grip"], axis="Y", segs=18)                        # bore
    b.cyl(0.11, 0.16, (0, 0.03, -0.01), M["yellow"], axis="Y", segs=8, bevel=0.01)           # drum
    for i in range(6):
        a = i * math.pi / 3 + math.pi / 6
        b.box((0.03, 0.08, 0.02), (math.cos(a) * 0.1, 0.03, -0.01 + math.sin(a) * 0.1), M["blue"], 0.004,
              rot=(0, -a + math.pi / 2, 0))                                                       # charge windows
    b.box((0.12, 0.22, 0.1), (0, -0.14, 0.0), M["gunmetal"], 0.015)                            # breech
    b.box((0.03, 0.2, 0.03), (0, 0.12, 0.13), M["grip"], 0.008)                                # carry handle
    for y in (0.04, 0.2):
        b.box((0.03, 0.03, 0.06), (0, y, 0.1), M["dark"], 0.006)
    grip(b, M, -0.12, z=-0.13)
    b.box((0.05, 0.1, 0.05), (0, 0.3, -0.09), M["grip"], 0.01)                                  # fore grip
    b.object("arc_mortar_mesh", parent=root, uv_scale=4.0)
    S = Build()
    S.box((0.05, 0.03, 0.015), (0, 0, 0), material("sticky", (0.02, 0.02, 0.02), 0.2, 0.4, emit=srgb(0x3dff7a), emit_strength=3.0), 0.004)
    S.object("sticky", parent=root, loc=(0, -0.14, 0.058))
    empty("muzzle", (0, 0.54, 0.02), parent=root)
    return root


BUILDERS = {"pulse_carbine": pulse_carbine, "scatter_cannon": scatter_cannon, "hydra_launcher": hydra,
            "arc_blade": arc_blade, "coil_pistol": coil_pistol, "flechette_smg": flechette_smg,
            "rail_rifle": rail_rifle, "arc_mortar": arc_mortar}
