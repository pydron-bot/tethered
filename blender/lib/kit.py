"""Hard-surface kit: bevelled boxes, cylinders and wedges built with bmesh,
PBR materials, numpy-painted textures and GLB export.

Conventions: 1 unit = 1 m. Blender Z is up and models face Blender +Y. The
glTF exporter turns that into three.js +Y up, facing -Z (the game's forward).
Blender x stays three.js x, so "L" parts sit at negative x like in models.ts.
"""
import math
from pathlib import Path

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector

TMP = Path("/tmp/tethered-blender")  # textures are embedded into the GLBs; PNGs here are scratch


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for c in (bpy.data.materials, bpy.data.images, bpy.data.meshes):
        for x in list(c):
            c.remove(x)


# ------------------------------------------------------------------ textures

def save_image(name, rgba, size=None):
    """rgba: float array (H, W, 4) in 0..1, row 0 at the top. Returns a bpy image.
    Opaque images are saved as JPEG (the GLB embeds them as-is: much smaller)."""
    h, w = rgba.shape[:2]
    TMP.mkdir(parents=True, exist_ok=True)
    img = bpy.data.images.get(name) or bpy.data.images.new(name, w, h, alpha=True)
    img.scale(w, h)
    img.pixels.foreach_set(np.ascontiguousarray(rgba[::-1]).astype(np.float32).ravel())
    opaque = bool((rgba[..., 3] > 0.999).all())
    img.filepath_raw = str(TMP / f"{name}.{'jpg' if opaque else 'png'}")
    img.file_format = "JPEG" if opaque else "PNG"
    if opaque:
        bpy.context.scene.render.image_settings.quality = 88
    img.save()
    return img


def value_noise(size, cells, seed, octaves=4):
    """Tileable fractal value noise in 0..1, shape (size, size)."""
    rng = np.random.default_rng(seed)
    out = np.zeros((size, size))
    amp, total = 1.0, 0.0
    for o in range(octaves):
        n = cells * 2 ** o
        grid = rng.random((n, n))
        t = np.arange(size) / size * n
        i0 = np.floor(t).astype(int)
        f = t - i0
        f = f * f * (3 - 2 * f)
        i1 = (i0 + 1) % n
        a = grid[np.ix_(i0, i0)]
        b = grid[np.ix_(i0, i1)]
        c = grid[np.ix_(i1, i0)]
        d = grid[np.ix_(i1, i1)]
        fy, fx = f[:, None], f[None, :]
        out += amp * ((a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy)
        total += amp
        amp *= 0.5
    return out / total


def wear_texture(seed=7, size=512):
    """Near-white paint with chips, scratches and grime. Multiplied by the
    material colour, so one texture serves every livery."""
    n = value_noise(size, 4, seed, 5)
    fine = value_noise(size, 32, seed + 1, 3)
    v = 0.86 + 0.14 * n
    chips = (value_noise(size, 10, seed + 2, 4) > 0.71)
    v = np.where(chips, 0.55 + 0.15 * fine, v)
    rng = np.random.default_rng(seed + 3)
    yy, xx = np.mgrid[0:size, 0:size]
    for _ in range(70):  # scratches
        x0, y0 = rng.random(2) * size
        ang = rng.random() * math.pi
        ln = rng.uniform(10, 60)
        d = np.abs((xx - x0) * math.sin(ang) - (yy - y0) * math.cos(ang))
        along = (xx - x0) * math.cos(ang) + (yy - y0) * math.sin(ang)
        v = np.where((d < 0.8) & (along > 0) & (along < ln), v * 0.7, v)
    streak = value_noise(size, 6, seed + 4, 2)
    v *= 1 - 0.18 * np.clip((streak - 0.5) * 3, 0, 1) * (yy / size)
    rgba = np.ones((size, size, 4))
    rgba[..., 0] = v
    rgba[..., 1] = v * 0.99
    rgba[..., 2] = v * 0.97
    return rgba


def hazard_texture(seed=11, size=256):
    """Yellow/black diagonal stripes, worn. Two stripe pairs per tile."""
    yy, xx = np.mgrid[0:size, 0:size]
    s = ((xx + yy) // (size // 4)) % 2
    yellow = np.array([0.85, 0.62, 0.02])
    black = np.array([0.05, 0.05, 0.05])
    col = np.where(s[..., None] == 0, yellow, black)
    n = value_noise(size, 8, seed, 4)
    worn = n > 0.68
    col = np.where(worn[..., None], np.array([0.32, 0.31, 0.3]) * (0.7 + 0.5 * n[..., None]), col)
    col *= (0.85 + 0.15 * value_noise(size, 16, seed + 1, 2))[..., None]
    rgba = np.ones((size, size, 4))
    rgba[..., :3] = col
    return rgba


def stencil_texture(text, size=256, color=(1, 1, 1), seed=3, rough=True):
    """White-on-transparent glyphs drawn from a tiny built-in block font
    (no font files on the box). Rough = hand-painted wobble and overspray."""
    glyphs = {
        "0": ["111", "101", "101", "101", "111"], "1": ["010", "110", "010", "010", "111"],
        "2": ["111", "001", "111", "100", "111"], "3": ["111", "001", "011", "001", "111"],
        "4": ["101", "101", "111", "001", "001"], "5": ["111", "100", "111", "001", "111"],
        "6": ["111", "100", "111", "101", "111"], "7": ["111", "001", "010", "010", "010"],
        "8": ["111", "101", "111", "101", "111"], "9": ["111", "101", "111", "001", "111"],
        "C": ["111", "100", "100", "100", "111"], "O": ["111", "101", "101", "101", "111"],
        "L": ["100", "100", "100", "100", "111"], "A": ["111", "101", "111", "101", "101"],
        "S": ["111", "100", "111", "001", "111"], "I": ["111", "010", "010", "010", "111"],
        "U": ["101", "101", "101", "101", "111"], "R": ["110", "101", "110", "101", "101"],
        "E": ["111", "100", "110", "100", "111"], "-": ["000", "000", "111", "000", "000"],
        " ": ["000", "000", "000", "000", "000"],
    }
    rng = np.random.default_rng(seed)
    cols = len(text) * 4 - 1
    cell = size / max(cols + 2, 7)
    a = np.zeros((size, size))
    yy, xx = np.mgrid[0:size, 0:size]
    top = (size - 5 * cell) / 2
    left = (size - cols * cell) / 2
    for gi, ch in enumerate(text):
        g = glyphs[ch]
        for r in range(5):
            for c in range(3):
                if g[r][c] == "1":
                    x0 = left + (gi * 4 + c) * cell
                    y0 = top + r * cell
                    j = rng.normal(0, cell * 0.06, 2) if rough else (0, 0)
                    a = np.maximum(a, ((xx >= x0 + j[0]) & (xx < x0 + cell + j[0]) & (yy >= y0 + j[1]) & (yy < y0 + cell + j[1])).astype(float))
    n = value_noise(size, 12, seed, 3)
    if rough:
        a = a * np.clip((n - 0.25) * 3, 0, 1)  # dry-brush gaps
    rgba = np.zeros((size, size, 4))
    rgba[..., :3] = color
    rgba[..., 3] = a
    return rgba


# ----------------------------------------------------------------- materials

def srgb(h):
    """0xRRGGBB (sRGB, like the hex colours in models.ts) to linear RGB."""
    c = [((h >> s) & 255) / 255 for s in (16, 8, 0)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def material(name, color=(0.5, 0.5, 0.5), metal=0.5, rough=0.5, emit=None, emit_strength=0.0,
             image=None, alpha=False):
    """A Principled material. Names matter: the game looks materials up by
    name (plate, trim, visor, light, glow ...) to recolour or flash them."""
    m = bpy.data.materials.get(name)
    if m:
        return m
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes.get("Principled BSDF")
    bsdf.inputs["Base Color"].default_value = (*color, 1)
    bsdf.inputs["Metallic"].default_value = metal
    bsdf.inputs["Roughness"].default_value = rough
    if emit is not None:
        bsdf.inputs["Emission Color"].default_value = (*emit, 1)
        bsdf.inputs["Emission Strength"].default_value = emit_strength
    if image is not None:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = image
        if color != (1, 1, 1):
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            nt.links.new(tex.outputs["Color"], mix.inputs["A"])
            mix.inputs["B"].default_value = (*color, 1)
            nt.links.new(mix.outputs["Result"], bsdf.inputs["Base Color"])
        else:
            nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
        if alpha:
            nt.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])
    if alpha:
        m.surface_render_method = "BLENDED" if hasattr(m, "surface_render_method") else None
        m.blend_method = "BLEND" if hasattr(m, "blend_method") else None
    return m


# --------------------------------------------------------------------- parts

class Build:
    """Collects geometry for one object (one draw call, several materials)."""

    def __init__(self):
        self.bm = bmesh.new()
        self.mats = []
        self.uvscale = {"hazard": 4.0}

    def _mi(self, mat):
        if mat not in self.mats:
            self.mats.append(mat)
        return self.mats.index(mat)

    def _merge(self, t, mat, loc, rot, smooth_quads=False):
        """Assign the material, move into place, append temp bmesh t."""
        mi = self._mi(mat)
        for f in t.faces:
            f.material_index = mi
            f.smooth = smooth_quads and len(f.verts) == 4 and abs(f.normal.z) < 0.99
        m = Matrix.Translation(Vector(loc)) @ Euler(rot).to_matrix().to_4x4()
        bmesh.ops.transform(t, matrix=m, verts=t.verts[:])
        me = bpy.data.meshes.new("_tmp")
        t.to_mesh(me)
        t.free()
        self.bm.from_mesh(me)
        bpy.data.meshes.remove(me)

    @staticmethod
    def _bevel(t, offset, segments=1, min_angle=0.0):
        edges = [e for e in t.edges if len(e.link_faces) == 2 and
                 e.link_faces[0].normal.angle(e.link_faces[1].normal) > min_angle]
        if offset > 0 and edges:
            bmesh.ops.bevel(t, geom=edges, offset=offset, segments=segments, profile=0.5,
                            affect="EDGES", clamp_overlap=True)

    def box(self, size, loc=(0, 0, 0), mat=None, bevel=0.015, rot=(0, 0, 0), taper=None, segments=1):
        """Box of `size` (x, y, z) centred at loc. taper=(sx, sy) scales the top face."""
        t = bmesh.new()
        bmesh.ops.create_cube(t, size=1.0)
        sx, sy, sz = size
        for v in t.verts:
            k = taper if (taper and v.co.z > 0) else (1, 1)
            v.co = Vector((v.co.x * sx * k[0], v.co.y * sy * k[1], v.co.z * sz))
        self._bevel(t, min(bevel, min(size) * 0.3), segments)
        self._merge(t, mat, loc, rot)

    def cyl(self, r, depth, loc=(0, 0, 0), mat=None, axis="Z", segs=12, r2=None, bevel=0.0, rot=None, cap=True):
        t = bmesh.new()
        bmesh.ops.create_cone(t, cap_ends=cap, cap_tris=False, segments=segs,
                              radius1=r, radius2=r if r2 is None else r2, depth=depth)
        if rot is None:
            rot = {"Z": (0, 0, 0), "X": (0, math.pi / 2, 0), "Y": (math.pi / 2, 0, 0)}[axis]
        self._bevel(t, bevel, 1, min_angle=0.9)
        t.normal_update()
        self._merge(t, mat, loc, rot, smooth_quads=True)

    def prism(self, profile, depth, loc=(0, 0, 0), mat=None, axis="X", bevel=0.01, rot=None):
        """Extrude a 2D profile [(u, v)...] in the YZ plane along X by depth, centred."""
        t = bmesh.new()
        a = [t.verts.new((-depth / 2, u, v)) for u, v in profile]
        b = [t.verts.new((depth / 2, u, v)) for u, v in profile]
        n = len(profile)
        t.faces.new(a)
        t.faces.new(b)
        for i in range(n):
            j = (i + 1) % n
            t.faces.new((a[i], a[j], b[j], b[i]))
        bmesh.ops.recalc_face_normals(t, faces=t.faces[:])
        if rot is None:
            rot = {"X": (0, 0, 0), "Y": (0, 0, math.pi / 2), "Z": (0, -math.pi / 2, 0)}[axis]
        self._bevel(t, bevel)
        self._merge(t, mat, loc, rot)

    def bolts(self, points, mat, r=0.018, h=0.012, normal="Y"):
        for p in points:
            self.cyl(r, h, loc=p, mat=mat, axis=normal, segs=6)

    def mirror_x(self):
        """Duplicate everything mirrored across x = 0."""
        geom = self.bm.verts[:] + self.bm.edges[:] + self.bm.faces[:]
        bmesh.ops.mirror(self.bm, geom=geom, axis="X", merge_dist=-1)

    def object(self, name, parent=None, loc=(0, 0, 0), uv_scale=1.0):
        """Turn the collected geometry into an object. UVs are box-projected in
        metres * uv_scale (in the object's local space) so textures tile evenly."""
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces[:])
        uv = self.bm.loops.layers.uv.new("UVMap")
        for f in self.bm.faces:
            n = f.normal
            ax = max(range(3), key=lambda i: abs(n[i]))
            k = uv_scale * self.uvscale.get(self.mats[f.material_index].name, 1.0)
            for l in f.loops:
                c = l.vert.co
                if ax == 0:
                    l[uv].uv = (c.y * k * (1 if n.x > 0 else -1), c.z * k)
                elif ax == 1:
                    l[uv].uv = (c.x * k * (-1 if n.y > 0 else 1), c.z * k)
                else:
                    l[uv].uv = (c.x * k, c.y * k)
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        for m in self.mats:
            me.materials.append(m)
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        if parent is not None:
            ob.parent = parent
        ob.location = loc
        return ob


def empty(name, loc=(0, 0, 0), parent=None):
    e = bpy.data.objects.new(name, None)
    e.empty_display_size = 0.1
    bpy.context.scene.collection.objects.link(e)
    e.location = loc
    if parent is not None:
        e.parent = parent
    return e


def decal(name, image_mat, w, h, loc, rot=(0, 0, 0), parent=None):
    """A quad in the XZ plane facing -Y (one-sided in three.js); rot z=pi faces +Y."""
    b = Build()
    vs = [b.bm.verts.new(p) for p in ((-w / 2, 0, -h / 2), (w / 2, 0, -h / 2), (w / 2, 0, h / 2), (-w / 2, 0, h / 2))]
    f = b.bm.faces.new(vs)
    f.material_index = b._mi(image_mat)
    uv = b.bm.loops.layers.uv.new("UVMap")
    for l, t in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
        l[uv].uv = t
    me = bpy.data.meshes.new(name)
    b.bm.to_mesh(me)
    b.bm.free()
    me.materials.append(image_mat)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    ob.location = loc
    ob.rotation_euler = rot
    if parent is not None:
        ob.parent = parent
    return ob


def descendants(ob):
    out = [ob]
    for c in ob.children:
        out += descendants(c)
    return out


def export_glb(path, roots):
    bpy.ops.object.select_all(action="DESELECT")
    objs = [o for r in roots for o in descendants(r)]
    for o in objs:
        o.select_set(True)
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=str(path), export_format="GLB", use_selection=True,
        export_apply=True, export_yup=True, export_texcoords=True,
        export_normals=True, export_materials="EXPORT", export_animations=False,
        export_extras=True, export_image_format="AUTO",
    )
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in objs if o.type == "MESH")
    print(f"  wrote {path} ({path.stat().st_size // 1024} KB, {tris} tris)")
    return tris
