"""The combat frame: repurposed mining machinery, ~1.9 m tall, facing +Y
(three.js -Z). One chassis, two liveries.

Node contract (matches FrameModel in src/client/models.ts):
  frame                      root, origin at the feet
    body                     pelvis + everything above it (crouch moves it down)
      hipL / hipR            leg pivots at (+-0.2, 0, 0.88); rotate about x to swing
        kneeL / kneeR        knee pivots 0.47 below the hip: shin + foot (bend = -x)
      chest                  waist pivot at (0, 0, 1.05): torso, arms, head lean/twist
        armL / armR          shoulder pivots at (+-0.48, 0, 1.5); arms hang straight
                             down at rest, the game rotates them ~1.5 rad forward
                             to aim (armR carries the arm cannon, armL a mining claw)
          elbowL / elbowR    elbow pivots 0.39 below the shoulder: forearm + cannon/claw
            muzzleR          (child of elbowR) arm cannon muzzle
        head                 sensor head pivot at (0, 0, 1.64)
        spineLight           uplink beacon on the back mast (own material: pulse it)
Positions above are in frame space; pivots carry no rotation at rest.
Materials by name: plate, trim (team colours, flashed on hit), dark, metal,
hazard, visor, light (team glow), worklight, decal_* (alpha stencils).
"""
import math

from .kit import Build, decal, empty, hazard_texture, material, save_image, srgb, stencil_texture, wear_texture

LIVERIES = {
    # Local 9: blue-collar blue, navy trim, amber visor, hand-painted numbers, welded patches.
    "union": dict(plate=0x2d5fb5, trim=0x1b2f52, visor=0xffb347, light=0x4f8cff, stencil="9", stencil_col=0xf2efe6),
    # Cassius Ore: corporate white, red trim and visor, clean logos and asset tags.
    "company": dict(plate=0xd8d6cf, trim=0xb3242b, visor=0xff3b3b, light=0xff4d4d, stencil="CO", stencil_col=0xb3242b),
}


def mats(livery):
    L = LIVERIES[livery]
    wear = save_image("wear", wear_texture())
    haz = save_image("hazard", hazard_texture())
    return dict(
        plate=material("plate", srgb(L["plate"]), 0.3, 0.55, image=wear),
        trim=material("trim", srgb(L["trim"]), 0.45, 0.5, image=wear),
        dark=material("dark", srgb(0x2c2e31), 0.45, 0.5),
        metal=material("metal", srgb(0x6a6e73), 0.55, 0.38),
        rubber=material("rubber", srgb(0x161616), 0.0, 0.85),
        hazard=material("hazard", (1, 1, 1), 0.2, 0.6, image=haz),
        visor=material("visor", (0.02, 0.02, 0.02), 0.2, 0.25, emit=srgb(L["visor"]), emit_strength=2.5),
        light=material("light", (0.02, 0.02, 0.02), 0.2, 0.3, emit=srgb(L["light"]), emit_strength=2.5),
        worklight=material("worklight", (0.05, 0.05, 0.05), 0.1, 0.2, emit=srgb(0xfff1d6), emit_strength=2.5),
    )


# Joint offsets: waist above the feet, knee below the hip, elbow below the shoulder.
WAIST = 1.05
KNEE = 0.47
ELBOW = 0.39


def build(livery):
    M = mats(livery)
    L = LIVERIES[livery]
    union = livery == "union"
    root = empty("frame")
    body = empty("body", parent=root)

    # ---------------------------------------------------------------- torso
    pv = Build()
    pv.box((0.54, 0.34, 0.2), (0, 0, 0.96), M["dark"], 0.03)                      # pelvis block
    pv.box((0.3, 0.12, 0.16), (0, 0.17, 0.94), M["trim"], 0.02, taper=(0.8, 1))  # codpiece plate
    for sx in (-1, 1):
        pv.cyl(0.05, 0.16, (sx * 0.3, -0.05, 1.03), M["dark"], segs=8)          # hydraulic sleeves
    pv.object("pelvis", parent=body)

    # Everything above the waist rides on the chest pivot (built in frame space, shifted back).
    chest = empty("chest", (0, 0, WAIST), parent=body)
    b = Build()
    b.cyl(0.2, 0.12, (0, 0, 1.1), M["metal"], segs=14, bevel=0.01)              # waist ring
    b.cyl(0.17, 0.08, (0, 0, 1.18), M["dark"], segs=14)
    # Main hull: wider at the top, deep chest.
    b.box((0.7, 0.46, 0.46), (0, -0.02, 1.4), M["plate"], 0.04, taper=(1.12, 1.04))
    # Chest: a sloped armour wedge over the front.
    b.prism([(0.0, 0.0), (0.12, 0.06), (0.12, 0.36), (0.0, 0.42)], 0.56, (0, 0.2, 1.17), M["trim"], bevel=0.02)
    b.box((0.5, 0.05, 0.08), (0, 0.33, 1.2), M["hazard"], 0.01)                  # hazard band
    b.box((0.16, 0.06, 0.1), (0.15, 0.33, 1.45), M["dark"], 0.01)                # intake grilles
    b.box((0.16, 0.06, 0.1), (-0.15, 0.33, 1.45), M["dark"], 0.01)
    for i in range(3):
        b.box((0.13, 0.02, 0.012), (0.15, 0.365, 1.42 + i * 0.03), M["metal"], 0)
        b.box((0.13, 0.02, 0.012), (-0.15, 0.365, 1.42 + i * 0.03), M["metal"], 0)
    # Collar / neck guard.
    b.box((0.44, 0.3, 0.08), (0, -0.02, 1.66), M["dark"], 0.02)
    # Side hydraulics: pelvis to hull.
    for sx in (-1, 1):
        b.cyl(0.035, 0.34, (sx * 0.3, -0.05, 1.12), M["metal"], segs=8)
    # Pauldrons: heavy shoulder blocks sitting over the arm pivots.
    for sx in (-1, 1):
        b.box((0.3, 0.46, 0.2), (sx * 0.5, 0, 1.68), M["trim"], 0.04, rot=(0, sx * -0.18, 0), taper=(0.85, 0.9))
        b.box((0.32, 0.06, 0.06), (sx * 0.52, 0.2, 1.6), M["hazard"], 0.01, rot=(0, sx * -0.18, 0))
        # Shoulder work light, facing forward.
        b.box((0.1, 0.08, 0.08), (sx * 0.5, 0.22, 1.78), M["dark"], 0.01)
        b.cyl(0.032, 0.02, (sx * 0.5, 0.265, 1.78), M["worklight"], axis="Y", segs=10)
    # Back: power pack with vents and exhausts, the uplink mast.
    b.box((0.5, 0.2, 0.42), (0, -0.33, 1.4), M["dark"], 0.03)
    for i in range(4):
        b.box((0.42, 0.02, 0.025), (0, -0.44, 1.26 + i * 0.07), M["metal"], 0)
    for sx in (-1, 1):
        b.cyl(0.045, 0.28, (sx * 0.2, -0.42, 1.68), M["metal"], segs=8, r2=0.035)
        b.cyl(0.05, 0.04, (sx * 0.2, -0.42, 1.83), M["rubber"], segs=8)
    b.box((0.1, 0.08, 0.5), (0, -0.4, 1.78), M["metal"], 0.015)                    # mast
    b.cyl(0.015, 0.3, (0, -0.4, 2.15), M["dark"], segs=6)                          # antenna
    # Bolts on the chest wedge.
    b.bolts([(sx * 0.22, 0.29, 1.32) for sx in (-1, 1)] + [(sx * 0.22, 0.32, 1.22) for sx in (-1, 1)], M["metal"])
    if union:
        # Field repairs: welded patch plates, slightly askew, and a cable bundle.
        b.box((0.2, 0.03, 0.16), (0.2, 0.235, 1.53), M["metal"], 0.008, rot=(0.25, 0.08, 0.12))
        b.box((0.16, 0.025, 0.12), (-0.33, -0.25, 1.5), M["metal"], 0.008, rot=(0, 0.1, -0.2))
        b.bolts([(0.13, 0.255, 1.48), (0.27, 0.25, 1.48), (0.13, 0.27, 1.59), (0.27, 0.265, 1.59)], M["dark"], r=0.012)
        for i in range(3):
            b.cyl(0.018, 0.5, (0.15 + i * 0.04, -0.45, 1.35), M["rubber"], segs=6, rot=(0.25, 0, 0))
    else:
        # Corporate fit-out: a clean dorsal panel and a status strip.
        b.box((0.36, 0.03, 0.2), (0, -0.445, 1.45), M["plate"], 0.01)
        b.box((0.3, 0.015, 0.02), (0, -0.462, 1.53), M["light"], 0)
    b.object("torso", parent=chest, loc=(0, 0, -WAIST))

    spine = Build()
    spine.box((0.08, 0.08, 0.08), (0, 0, 0), M["light"], 0.015)
    spine.object("spineLight", parent=chest, loc=(0, -0.4, 2.13 - WAIST))

    # Livery stencils.
    st = material(f"decal_{livery}", (1, 1, 1), 0.1, 0.7,
                  image=save_image(f"stencil_{livery}", stencil_texture(L["stencil"], color=srgb(L["stencil_col"]), rough=union)),
                  alpha=True)
    if union:
        # Hand-painted crew number on the left pauldron and big on the back pack.
        decal("stencil_pauldron", st, 0.2, 0.2, (-0.672, 0.0, 1.67 - WAIST), rot=(0, 0, -math.pi / 2), parent=chest)
        decal("stencil_back", st, 0.3, 0.3, (0, -0.456, 1.4 - WAIST), parent=chest)
    else:
        st_w = material("decal_company_white", (1, 1, 1), 0.1, 0.7,
                        image=save_image("stencil_company_white", stencil_texture("CO", color=srgb(0xf4f2ec), rough=False)), alpha=True)
        decal("stencil_pauldronL", st_w, 0.24, 0.16, (-0.672, 0.0, 1.67 - WAIST), rot=(0, 0, -math.pi / 2), parent=chest)
        decal("stencil_pauldronR", st_w, 0.24, 0.16, (0.672, 0.0, 1.67 - WAIST), rot=(0, 0, math.pi / 2), parent=chest)
        decal("stencil_back", st, 0.3, 0.2, (0, -0.477, 1.45 - WAIST), parent=chest)

    # ----------------------------------------------------------------- legs
    for side, sx in (("L", -1), ("R", 1)):
        hip = empty(f"hip{side}", (sx * 0.2, 0, 0.88), parent=body)
        g = Build()
        g.cyl(0.11, 0.18, (sx * 0.02, 0, 0), M["metal"], axis="X", segs=12, bevel=0.01)  # hip actuator
        g.box((0.22, 0.26, 0.4), (0, 0, -0.24), M["dark"], 0.03)                         # thigh frame
        g.box((0.25, 0.08, 0.32), (0, 0.15, -0.22), M["plate"], 0.025, taper=(0.9, 1))   # thigh armour
        g.box((0.06, 0.24, 0.3), (sx * 0.13, 0, -0.24), M["trim"], 0.015)                 # outer plate
        if union and side == "L":
            g.box((0.1, 0.02, 0.12), (0.03, 0.195, -0.2), M["metal"], 0.005, rot=(0, 0.2, 0.15))
        g.object(f"leg{side}", parent=hip)
        # Below the knee: hip-space coordinates, shifted back by the knee offset.
        knee = empty(f"knee{side}", (0, 0, -KNEE), parent=hip)
        g = Build()
        g.cyl(0.1, 0.24, (0, 0, -0.47), M["metal"], axis="X", segs=12, bevel=0.01)       # knee
        g.box((0.2, 0.1, 0.16), (0, 0.13, -0.47), M["trim"], 0.03, rot=(0.3, 0, 0))      # knee pad
        g.box((0.27, 0.3, 0.34), (0, -0.01, -0.66), M["plate"], 0.035, taper=(1.08, 1.1))  # shin
        g.box((0.04, 0.04, 0.2), (0, 0.17, -0.66), M["hazard"], 0.005)                    # shin stripe
        g.cyl(0.03, 0.42, (0, -0.17, -0.56), M["metal"], segs=8, rot=(-0.12, 0, 0))     # calf piston
        g.cyl(0.045, 0.16, (0, -0.19, -0.7), M["dark"], segs=8, rot=(-0.12, 0, 0))
        g.box((0.22, 0.2, 0.06), (0, -0.01, -0.81), M["dark"], 0.015)                    # ankle
        g.box((0.3, 0.44, 0.07), (0, 0.04, -0.845), M["trim"], 0.02)                     # sole plate
        g.box((0.26, 0.14, 0.06), (0, 0.2, -0.8), M["trim"], 0.02, taper=(0.9, 0.6))     # toe cap
        g.box((0.32, 0.46, 0.012), (0, 0.04, -0.874), M["rubber"], 0)                     # tread
        g.object(f"shin{side}", parent=knee, loc=(0, 0, KNEE))

    # ----------------------------------------------------------------- arms
    for side, sx in (("L", -1), ("R", 1)):
        sh = empty(f"arm{side}", (sx * 0.48, 0, 1.5 - WAIST), parent=chest)
        a = Build()
        a.cyl(0.1, 0.16, (sx * 0.02, 0, 0), M["metal"], axis="X", segs=12, bevel=0.01)   # shoulder joint
        a.box((0.17, 0.19, 0.34), (0, 0, -0.2), M["dark"], 0.025)                         # upper arm
        a.box((0.2, 0.08, 0.24), (sx * 0.02, 0.1, -0.2), M["plate"], 0.02)               # bicep plate
        a.object(f"arm{side}_mesh", parent=sh)
        # Below the elbow: shoulder-space coordinates, shifted back by the elbow offset.
        el = empty(f"elbow{side}", (0, 0, -ELBOW), parent=sh)
        a = Build()
        a.cyl(0.08, 0.2, (0, 0, -0.39), M["metal"], axis="X", segs=10)                   # elbow
        a.box((0.22, 0.24, 0.3), (0, 0, -0.55), M["plate"], 0.03, taper=(0.9, 0.9))       # forearm
        a.box((0.24, 0.05, 0.05), (0, 0.11, -0.47), M["hazard"], 0.005)
        if side == "R":
            # Arm cannon slung under the forearm (the -Y side faces down when aimed).
            a.box((0.15, 0.16, 0.36), (0, -0.07, -0.78), M["dark"], 0.02)                 # receiver
            a.box((0.17, 0.08, 0.16), (0, -0.1, -0.68), M["trim"], 0.015)                 # shroud
            a.cyl(0.045, 0.34, (0, -0.07, -1.05), M["metal"], segs=10, bevel=0.005)       # barrel
            a.cyl(0.058, 0.06, (0, -0.07, -1.2), M["dark"], segs=10)                      # muzzle brake
            for i in range(3):
                a.box((0.16, 0.012, 0.03), (0, 0.015, -0.72 - i * 0.06), M["light"], 0)    # charge lights
            a.box((0.08, 0.05, 0.14), (0, -0.17, -0.82), M["hazard"], 0.01)               # cell
        else:
            # Mining claw: palm block and three heavy fingers.
            a.box((0.18, 0.18, 0.12), (0, 0, -0.75), M["dark"], 0.02)
            for fx, fy in ((-0.05, 0.06), (0.05, 0.06), (0.0, -0.07)):
                a.box((0.05, 0.06, 0.18), (fx, fy, -0.88), M["metal"], 0.01, rot=(-0.25 if fy > 0 else 0.25, 0, 0))
                a.box((0.045, 0.05, 0.08), (fx, fy * 1.25, -0.99), M["dark"], 0.01, taper=(0.8, 0.6))
        a.object(f"forearm{side}", parent=el, loc=(0, 0, ELBOW))
        if side == "R":
            empty("muzzleR", (0, -0.07, -1.24 + ELBOW), parent=el)

    # ----------------------------------------------------------------- head
    head = empty("head", (0, 0, 1.64 - WAIST), parent=chest)
    h = Build()
    h.box((0.32, 0.32, 0.24), (0, 0.02, 0.1), M["dark"], 0.035, taper=(0.9, 0.95))
    h.box((0.36, 0.1, 0.1), (0, 0.17, 0.11), M["trim"], 0.02)                         # brow
    h.box((0.28, 0.03, 0.05), (0, 0.22, 0.1), M["visor"], 0.008)                      # visor slit
    h.box((0.3, 0.06, 0.06), (0, 0.18, 0.03), M["plate"], 0.015, taper=(0.8, 1))       # jaw
    for sx in (-1, 1):
        h.cyl(0.05, 0.06, (sx * 0.19, 0.04, 0.12), M["metal"], axis="X", segs=10)    # ear sensors
        h.cyl(0.025, 0.02, (sx * 0.22, 0.04, 0.12), M["light"], axis="X", segs=8)
    h.cyl(0.012, 0.22, (0.12, -0.08, 0.32), M["dark"], segs=6)                        # whip antenna
    if not union:
        h.box((0.06, 0.06, 0.04), (0, 0.0, 0.24), M["light"], 0.01)                   # company beacon
    else:
        h.cyl(0.04, 0.05, (-0.11, 0.14, 0.24), M["dark"], segs=8, axis="Y")           # bolted-on lamp
        h.cyl(0.03, 0.01, (-0.11, 0.17, 0.24), M["worklight"], segs=8, axis="Y")
    h.object("head_mesh", parent=head)
    return root
