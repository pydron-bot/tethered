"""Renders turntable previews of built GLBs with Cycles (CPU, headless):
blender -b --factory-startup -P blender/preview.py -- out.png a.glb [b.glb ...] [--angles 30,150] [--size 900x700] [--pose aim]

Each GLB is imported side by side; --pose aim swings armL/armR forward like the game does.
"""
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector

a = sys.argv[sys.argv.index("--") + 1:]
out, files, angles, size, pose = a[0], [], [35], (900, 700), None
i = 1
while i < len(a):
    if a[i] == "--angles":
        angles = [float(x) for x in a[i + 1].split(",")]; i += 2
    elif a[i] == "--size":
        size = tuple(int(x) for x in a[i + 1].split("x")); i += 2
    elif a[i] == "--fpv":
        pose = "fpv"; i += 1
    elif a[i] == "--pose":
        pose = a[i + 1]; i += 2
    else:
        files.append(a[i]); i += 1

bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
roots = []
for f in files:
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=f)
    new = [o for o in bpy.data.objects if o not in before]
    roots.append([o for o in new if o.parent is None])
    if pose == "aim":
        for o in new:
            n = o.name.split(".")[0]
            if n == "armR":
                o.rotation_mode = "XYZ"; o.rotation_euler.x += 1.5
            if n == "armL":
                o.rotation_mode = "XYZ"; o.rotation_euler.x += 1.3; o.rotation_euler.y -= 0.5

# Lay copies out per angle: each file x each angle in a row.
items = []
for ri, rs in enumerate(roots):
    for ai, ang in enumerate(angles):
        if ai == 0:
            group = rs
        else:
            group = []
            for r in rs:
                for o in [r] + list(r.children_recursive):
                    pass
            # duplicate hierarchy
            bpy.ops.object.select_all(action="DESELECT")
            for r in rs:
                for o in [r] + list(r.children_recursive):
                    o.select_set(True)
            bpy.ops.object.duplicate(linked=True)
            group = [o for o in bpy.context.selected_objects if o.parent is None]
        items.append((group, ang))

bpy.context.view_layer.update()


def bounds(objs):
    lo, hi = Vector((1e9,) * 3), Vector((-1e9,) * 3)
    for r in objs:
        for o in [r] + list(r.children_recursive):
            if o.type != "MESH":
                continue
            for c in o.bound_box:
                w = o.matrix_world @ Vector(c)
                lo = Vector(map(min, lo, w)); hi = Vector(map(max, hi, w))
    return lo, hi


x = 0.0
for group, ang in items:
    for r in group:
        r.rotation_mode = "XYZ"
        r.rotation_euler.z = math.radians(ang)
    bpy.context.view_layer.update()
    lo, hi = bounds(group)
    w = hi.x - lo.x
    for r in group:
        r.location.x += x - lo.x
        r.location.y -= (lo.y + hi.y) / 2
    x += w + max(0.15, w * 0.25)
bpy.context.view_layer.update()
lo, hi = bounds([r for g, _ in items for r in g])
ctr = (lo + hi) / 2
ext = max(hi.x - lo.x, (hi.z - lo.z) * size[0] / size[1]) * 0.6

# Floor, world, lights.
bpy.ops.mesh.primitive_plane_add(size=200, location=(0, 0, lo.z))
fl = bpy.context.object
m = bpy.data.materials.new("floor"); m.use_nodes = True
m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.09, 0.09, 0.1, 1)
m.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.8
fl.data.materials.append(m)
w = bpy.data.worlds.new("w"); sc.world = w; w.use_nodes = True
w.node_tree.nodes["Background"].inputs["Color"].default_value = (0.11, 0.12, 0.15, 1)
w.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.6
for loc, e, s in (((4, -6, 7), 900, 3), ((-6, -2, 4), 300, 4), ((0, 8, 5), 600, 2)):
    bpy.ops.object.light_add(type="AREA", location=Vector(loc) + ctr)
    L = bpy.context.object; L.data.energy = e; L.data.size = s
    d = ctr - L.location; L.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()

cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
sc.collection.objects.link(cam); sc.camera = cam
cam.data.type = "ORTHO"; cam.data.ortho_scale = ext * 2
cam.location = ctr + Vector((0, -20, 20 * math.tan(math.radians(12))))
cam.rotation_euler = (math.radians(78), 0, 0)
cam.data.clip_end = 100

if pose == "fpv":
    # Roughly where the game's view camera sits relative to the weapon origin.
    # The game: vmRoot scale 0.55 at (0.17, -0.17, -0.36) from a 55 deg camera.
    cam.data.type = "PERSP"; cam.data.sensor_fit = "VERTICAL"; cam.data.angle = math.radians(55)
    for r in roots[0]:
        r.location = (0, 0, 0); r.rotation_euler = (0, 0, 0)
    cam.location = (-0.17 / 0.55, -0.36 / 0.55, 0.17 / 0.55)
    cam.rotation_euler = (math.pi / 2, 0, 0)
    cam.data.clip_start = 0.01
    fl.location.z = -2

sc.render.engine = "CYCLES"
sc.cycles.device = "CPU"
sc.cycles.samples = 48
sc.cycles.use_denoising = True
sc.render.resolution_x, sc.render.resolution_y = size
sc.view_settings.view_transform = "AgX"
sc.render.filepath = str(Path(out).resolve())
bpy.ops.render.render(write_still=True)
print("rendered", out)
