"""Tileable surface sets for skinning the sim's boxes, baked from real geometry.

Each surface is modelled as a periodic high-detail tile (T x T metres, lying in
XY, relief in +Z). Blender renders it top-down in passes (normal, height,
material id, ambient occlusion) with a 3x3 ring of copies so edges tile; numpy
then composes the final maps:

  tex/<name>_albedo.jpg  sRGB colour (tintable sets are near-white: multiply by material.color)
  tex/<name>_normal.jpg  tangent-space normal, OpenGL convention (green = +v), as three.js expects
  tex/<name>_orm.jpg     R = ambient occlusion, G = roughness, B = metalness (three.js aoMap/roughnessMap/metalnessMap)

UVs in the game are metres (boxGeometry sets uv = world coords), so a texture's
repeat should be 1 / T: SURFACES[name]["tile"] gives T, and surfaces.json lists them all.
"""
import json
import math
from pathlib import Path

import bpy
import numpy as np

from .kit import Build, material, value_noise

RES = 1024


# ------------------------------------------------------------------ geometry
# Each builder fills a Build with geometry for one tile and returns
# {material id name: (albedo rgb 0..1, roughness, metalness)} for compositing.
# Material ids are the Build's material slots, in order.

def _ids(b, names):
    return [material(f"id_{n}") for n in names]


def concrete_slabs(T=4.0):
    """Poured slabs, 2 m bays with saw-cut joints, a few patched squares."""
    b = Build()
    slab, joint, patch = _ids(b, ["slab", "joint", "patch"])
    b.box((T, T, 0.04), (0, 0, -0.02), joint, 0)
    b.box((T - 0.025, T - 0.025, 0.05), (0, 0, 0.0), slab, 0.006)
    b.box((0.6, 0.45, 0.052), (0.7, -1.1, 0.002), patch, 0.004)
    b.box((0.35, 0.5, 0.052), (-1.3, 0.9, 0.002), patch, 0.004)
    look = {"slab": ((0.2, 0.197, 0.19), 0.92, 0.0), "joint": ((0.08, 0.08, 0.08), 0.95, 0.0),
            "patch": ((0.18, 0.177, 0.172), 0.9, 0.0)}
    return b, look


def wall_cladding(T=4.0):
    """Ribbed steel cladding: 1 m wide trapezoid-ribbed sheets, 2 m courses
    with overlapping lap seams and bolt rows."""
    b = Build()
    sheet, seam, bolt = _ids(b, ["sheet", "seam", "bolt"])
    b.box((T, T, 0.02), (0, 0, -0.01), sheet, 0)
    for k in range(int(T / 0.25)):  # ribs every 25 cm
        x = -T / 2 + 0.125 + k * 0.25
        b.prism([(-0.06, 0), (0.06, 0), (0.035, 0.035), (-0.035, 0.035)], T, (x, 0, 0), sheet, axis="Y", bevel=0.004)
    for y in (-T / 4, T / 4):  # lap seams between courses
        b.box((T, 0.06, 0.05), (0, y, 0.025), seam, 0.008)
        for k in range(int(T / 0.25)):
            b.cyl(0.012, 0.012, (-T / 2 + 0.125 + k * 0.25, y, 0.055), bolt, segs=6)
    look = {"sheet": ((0.82, 0.82, 0.8), 0.6, 0.35), "seam": ((0.62, 0.62, 0.6), 0.55, 0.4),
            "bolt": ((0.5, 0.5, 0.5), 0.4, 0.6)}
    return b, look


def tread_plate(T=2.0):
    """Diamond tread plate in 1 m plates, bolted at the corners."""
    b = Build()
    plate, bump, bolt, gap = _ids(b, ["plate", "bump", "bolt", "gap"])
    b.box((T, T, 0.01), (0, 0, -0.005), gap, 0)
    for i in range(int(T)):
        for j in range(int(T)):
            cx, cy = -T / 2 + 0.5 + i, -T / 2 + 0.5 + j
            b.box((0.99, 0.99, 0.012), (cx, cy, 0.0), plate, 0.002)
            for (bx, by) in ((-0.44, -0.44), (0.44, -0.44), (-0.44, 0.44), (0.44, 0.44)):
                b.cyl(0.014, 0.012, (cx + bx, cy + by, 0.01), bolt, segs=8)
    pitch = 0.04
    n = int(T / pitch)
    for i in range(n):
        for j in range(n):
            x, y = -T / 2 + (i + 0.5) * pitch, -T / 2 + (j + 0.5) * pitch
            if abs(((x + T / 2) % 1) - 0.5) > 0.45 or abs(((y + T / 2) % 1) - 0.5) > 0.45:
                continue
            ang = math.pi / 4 if (i + j) % 2 else -math.pi / 4
            b.box((0.034, 0.009, 0.004), (x, y, 0.008), bump, 0.0015, rot=(0, 0, ang), taper=(0.6, 0.4))
    look = {"plate": ((0.3, 0.3, 0.295), 0.5, 0.75), "bump": ((0.36, 0.36, 0.355), 0.38, 0.8),
            "bolt": ((0.45, 0.45, 0.45), 0.4, 0.7), "gap": ((0.1, 0.1, 0.1), 0.9, 0.2)}
    return b, look


def bar_grating(T=1.0):
    """Bar grating: bearing bars every 3 cm, cross rods every 10 cm, over a void."""
    b = Build()
    void, bar, rod = _ids(b, ["void", "bar", "rod"])
    b.box((T, T, 0.01), (0, 0, -0.08), void, 0)
    for k in range(int(T / 0.03333)):
        b.box((0.006, T, 0.04), (-T / 2 + 0.0167 + k * 0.03333, 0, 0.0), bar, 0.001)
    for k in range(int(T / 0.1)):
        b.cyl(0.004, T, (0, -T / 2 + 0.05 + k * 0.1, 0.018), rod, axis="X", segs=6)
    look = {"void": ((0.03, 0.03, 0.03), 1.0, 0.0), "bar": ((0.55, 0.56, 0.56), 0.5, 0.7),
            "rod": ((0.5, 0.5, 0.5), 0.5, 0.7)}
    return b, look


def riveted_plate(T=2.0):
    """Big painted steel plates (1 x 0.5 m, staggered) with rivet lines.
    Near-white: tint with the team/kind colour."""
    b = Build()
    plate, seam, rivet = _ids(b, ["plate", "seam", "rivet"])
    b.box((T, T, 0.01), (0, 0, -0.005), seam, 0)
    for r in range(int(T)):  # 2 x 1 m plates, staggered courses
        off = 1.0 if r % 2 else 0.0
        for c in range(-1, int(T / 2) + 1):
            x = -T / 2 + 1.0 + c * 2 + off
            y = -T / 2 + 0.5 + r
            b.box((1.985, 0.985, 0.016), (x, y, 0.0), plate, 0.005)
            for k in range(11):
                b.cyl(0.01, 0.008, (x - 0.92 + k * 0.184, y + 0.45, 0.01), rivet, segs=6)
                b.cyl(0.01, 0.008, (x - 0.92 + k * 0.184, y - 0.45, 0.01), rivet, segs=6)
    look = {"plate": ((0.85, 0.85, 0.84), 0.55, 0.3), "seam": ((0.35, 0.35, 0.35), 0.7, 0.3),
            "rivet": ((0.7, 0.7, 0.7), 0.45, 0.45)}
    return b, look


def corrugated(T=2.0):
    """Shipping-container corrugation (vertical trapezoid ribs) with a top
    rail. Near-white: tint per crate."""
    b = Build()
    sheet, rail = _ids(b, ["sheet", "rail"])
    b.box((T, T, 0.01), (0, 0, -0.005), sheet, 0)
    pitch = 0.2
    for k in range(int(T / pitch)):
        x = -T / 2 + pitch / 2 + k * pitch
        b.prism([(-0.07, 0), (0.07, 0), (0.04, 0.03), (-0.04, 0.03)], T, (x, 0, 0), sheet, axis="Y", bevel=0.003)
    b.box((T, 0.1, 0.05), (0, T / 2 - 0.05, 0.02), rail, 0.01)
    look = {"sheet": ((0.85, 0.85, 0.85), 0.7, 0.3), "rail": ((0.75, 0.75, 0.75), 0.6, 0.35)}
    return b, look


def tank_steel(T=2.0):
    """Welded tank plates (1 m courses) with raised weld beads and a few
    inspection bosses. Near-white: tint."""
    b = Build()
    plate, weld, boss = _ids(b, ["plate", "weld", "boss"])
    b.box((T, T, 0.01), (0, 0, -0.005), plate, 0)
    for r in range(int(T)):
        y = -T / 2 + r + 0.5
        b.cyl(0.008, T, (0, y + 0.5, 0.0), weld, axis="X", segs=6)
        off = 0.5 if r % 2 else 0
        for c in range(int(T) + 1):
            b.cyl(0.008, 1.0, (-T / 2 + c + off, y, 0.0), weld, axis="Y", segs=6)
    b.cyl(0.12, 0.03, (0.3, 0.2, 0.01), boss, segs=16, bevel=0.005)
    for k in range(8):
        a = k * math.pi / 4
        b.cyl(0.012, 0.02, (0.3 + math.cos(a) * 0.09, 0.2 + math.sin(a) * 0.09, 0.03), boss, segs=6)
    look = {"plate": ((0.86, 0.86, 0.85), 0.5, 0.35), "weld": ((0.6, 0.58, 0.55), 0.7, 0.4),
            "boss": ((0.7, 0.7, 0.7), 0.45, 0.45)}
    return b, look


SURFACES = {
    # name: (builder, tile metres, wear amount, tintable)
    "concrete": (concrete_slabs, 4.0, 0.8, False),
    "cladding": (wall_cladding, 4.0, 0.6, True),
    "tread": (tread_plate, 2.0, 0.7, False),
    "grating": (bar_grating, 1.0, 0.4, False),
    "plate": (riveted_plate, 4.0, 0.6, True),
    "corrugated": (corrugated, 2.0, 0.7, True),
    "tank": (tank_steel, 2.0, 0.6, True),
}


# ------------------------------------------------------------------ baking

def _pass_material(kind, idx=0, hmax=0.1):
    m = bpy.data.materials.new(f"pass_{kind}_{idx}")
    m.use_nodes = True
    nt = m.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    em = nt.nodes.new("ShaderNodeEmission")
    nt.links.new(em.outputs[0], out.inputs[0])
    if kind == "normal":
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        ma = nt.nodes.new("ShaderNodeVectorMath")
        ma.operation = "MULTIPLY_ADD"
        ma.inputs[1].default_value = (0.5, 0.5, 0.5)
        ma.inputs[2].default_value = (0.5, 0.5, 0.5)
        nt.links.new(geo.outputs["Normal"], ma.inputs[0])
        nt.links.new(ma.outputs[0], em.inputs["Color"])
    elif kind == "height":
        geo = nt.nodes.new("ShaderNodeNewGeometry")
        sep = nt.nodes.new("ShaderNodeSeparateXYZ")
        mr = nt.nodes.new("ShaderNodeMapRange")
        mr.inputs["From Min"].default_value = -hmax
        mr.inputs["From Max"].default_value = hmax
        nt.links.new(geo.outputs["Position"], sep.inputs[0])
        nt.links.new(sep.outputs["Z"], mr.inputs["Value"])
        nt.links.new(mr.outputs["Result"], em.inputs["Color"])
    elif kind == "id":
        em.inputs["Color"].default_value = ((idx + 1) / 255.0, 0, 0, 1)
    elif kind == "ao":
        ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
        ao.samples = 16
        ao.inputs["Distance"].default_value = hmax * 2.5
        nt.links.new(ao.outputs["AO"], em.inputs["Color"])
    return m


def _render(objs, n_ids, kind, T, hmax, samples):
    mats = [_pass_material(kind, i, hmax) for i in range(n_ids)]
    for o in objs:
        for i in range(len(o.data.materials)):
            o.data.materials[i] = mats[i]
    sc = bpy.context.scene
    sc.cycles.samples = samples
    path = Path(f"/tmp/tethered-blender/bake_{kind}.png")
    sc.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    img = bpy.data.images.load(str(path), check_existing=False)
    img.colorspace_settings.name = "Non-Color"
    a = np.array(img.pixels[:], dtype=np.float32).reshape(RES, RES, 4)[::-1]
    bpy.data.images.remove(img)
    return a


def bake(name, out_dir):
    builder, T, wear, tint = SURFACES[name]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    b, look = builder(T)
    names = [m.name[3:] for m in b.mats]
    ob = b.object("tile")
    zs = [v.co.z for v in ob.data.vertices]
    hmax = max(abs(min(zs)), abs(max(zs)), 0.01)
    # 3x3 ring of linked copies so AO and bevels wrap across the tile edges.
    objs = [ob]
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            if i == 0 and j == 0:
                continue
            c = ob.copy()
            c.location = (i * T, j * T, 0)
            bpy.context.scene.collection.objects.link(c)
            objs.append(c)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    sc.cycles.device = "CPU"
    sc.cycles.use_denoising = False
    sc.cycles.pixel_filter_type = "BOX"
    sc.cycles.filter_width = 1.0
    sc.render.resolution_x = sc.render.resolution_y = RES
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_depth = "8"
    sc.render.dither_intensity = 0.0  # dither noise would flip material ids pixel by pixel
    try:
        sc.view_settings.view_transform = "Raw"
    except TypeError:
        sc.view_settings.view_transform = "Standard"
        sc.display_settings.display_device = "None"
    sc.world = bpy.data.worlds.new("w")
    sc.world.use_nodes = True
    sc.world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.0
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam)
    sc.camera = cam
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = T
    cam.location = (0, 0, 5)
    cam.data.clip_end = 20

    # Mesh normals stay flat per face (Build's convention) except smooth cylinders.
    nrm = _render(objs, len(names), "normal", T, hmax, 4)[..., :3]
    hgt = _render(objs, len(names), "height", T, hmax, 4)[..., 0]
    ids = np.rint(_render(objs, len(names), "id", T, hmax, 1)[..., 0] * 255).astype(int) - 1
    ao = _blur(_render(objs, len(names), "ao", T, hmax, 32)[..., 0], 2)
    ids = np.clip(ids, 0, len(names) - 1)

    albedo = np.zeros((RES, RES, 3), np.float32)
    rough = np.zeros((RES, RES), np.float32)
    metal = np.zeros((RES, RES), np.float32)
    for i, n in enumerate(names):
        col, r, m = look[n]
        sel = ids == i
        albedo[sel] = col
        rough[sel] = r
        metal[sel] = m

    # Wear: grime pooling in low areas, chipped paint on high edges, streaks.
    seed = sum(map(ord, name))
    g = value_noise(RES, 4, seed, 5).astype(np.float32)
    fine = value_noise(RES, 32, seed + 1, 3).astype(np.float32)
    low = np.clip(1 - (hgt - 0.5) * 4, 0, 1)
    grime = np.clip((g - 0.35) * 1.6, 0, 1) * wear
    albedo *= (1 - 0.35 * grime * (0.5 + 0.5 * low))[..., None]
    albedo *= (0.9 + 0.12 * fine)[..., None]
    edge = np.clip((np.abs(nrm[..., 0] - 0.5) + np.abs(nrm[..., 1] - 0.5)) * 3 - 0.3, 0, 1)
    chips = (value_noise(RES, 12, seed + 2, 4) > 0.62) & (edge > 0.2)
    if tint:
        # Bare metal shows through paint chips (darker, more metallic).
        albedo[chips] = albedo[chips] * 0.55
        metal[chips] = 0.8
        rough[chips] = 0.4
    else:
        albedo[chips] *= 1.15
    yy = np.linspace(0, 1, RES, dtype=np.float32)[:, None]
    streak = value_noise(RES, 8, seed + 3, 2).astype(np.float32)
    albedo *= (1 - 0.12 * wear * np.clip((streak - 0.5) * 3, 0, 1) * yy)[..., None]
    rough = np.clip(rough + 0.08 * (g - 0.5) + 0.1 * grime, 0.05, 1)
    albedo *= (0.55 + 0.45 * ao)[..., None]  # baked cavity darkening, then a lighter aoMap below

    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    _save(out_dir / f"{name}_albedo.jpg", np.clip(albedo, 0, 1) ** (1 / 2.2))
    # Normal: renormalise, OpenGL convention (three.js default).
    v = nrm * 2 - 1
    v /= np.linalg.norm(v, axis=-1, keepdims=True) + 1e-6
    _save(out_dir / f"{name}_normal.jpg", v * 0.5 + 0.5)
    orm = np.stack([0.6 + 0.4 * ao, rough, metal], -1)
    _save(out_dir / f"{name}_orm.jpg", orm)
    print(f"  baked {name}: tile {T} m, ids {names}")
    return {"tile": T, "tint": tint}


def _blur(a, r):
    """Box blur with wrap-around (keeps the tile seamless), radius r pixels, twice."""
    for _ in range(2):
        acc = np.zeros_like(a)
        for d in range(-r, r + 1):
            acc += np.roll(a, d, 0)
        a = acc / (2 * r + 1)
        acc = np.zeros_like(a)
        for d in range(-r, r + 1):
            acc += np.roll(a, d, 1)
        a = acc / (2 * r + 1)
    return a


def _save(path, rgb):
    h, w = rgb.shape[:2]
    img = bpy.data.images.new(path.stem, w, h, alpha=False)
    px = np.ones((h, w, 4), np.float32)
    px[..., :3] = rgb
    img.pixels.foreach_set(px[::-1].ravel())
    img.filepath_raw = str(path)
    img.file_format = "JPEG"
    bpy.context.scene.render.image_settings.quality = 90
    img.save()
    bpy.data.images.remove(img)
    # Half resolution for phones / slow GPUs: tex/half/<same name>.
    if path.parent.name != "half" and h >= 512:
        half = rgb.reshape(h // 2, 2, w // 2, 2, 3).mean(axis=(1, 3))
        (path.parent / "half").mkdir(exist_ok=True)
        _save(path.parent / "half" / path.name, half)


def bake_all(out_dir, only=None):
    meta = {}
    for name in SURFACES:
        if only and name not in only:
            continue
        meta[name] = bake(name, Path(out_dir) / "tex")
    p = Path(out_dir) / "tex" / "surfaces.json"
    old = json.loads(p.read_text()) if p.exists() else {}
    old.update(meta)
    p.write_text(json.dumps(old, indent=1))
