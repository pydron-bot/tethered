"""Builds TETHER's art: blender -b --factory-startup -P blender/build.py -- [--out public/assets] [--only frames,weapons,...]

Deterministic (fixed seeds). Writes GLBs with embedded textures.
"""
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import json  # noqa: E402

from lib import frame, kitparts, pickups, props, surfaces, throwables, weapons  # noqa: E402
from lib.kit import export_glb, reset  # noqa: E402


def args():
    a = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out, only = Path("public/assets"), None
    for i, k in enumerate(a):
        if k == "--out":
            out = Path(a[i + 1])
        if k == "--only":
            only = set(a[i + 1].split(","))
        if k == "--surface":  # bake just these surfaces: --surface tread,grating
            global ONLY_SURF
            ONLY_SURF = set(a[i + 1].split(","))
    return out, only


def build_frames(out):
    for livery in ("union", "company"):
        reset()
        export_glb(out / f"frame_{livery}.glb", [frame.build(livery)])


def build_weapons(out):
    for name, fn in weapons.BUILDERS.items():
        reset()
        export_glb(out / f"vm_{name}.glb", [fn(weapons.mats())])
    for name, fn in throwables.BUILDERS.items():
        reset()
        export_glb(out / f"{name}.glb", [fn(throwables.mats())])


def build_pickups(out):
    for kind in pickups.KINDS:
        reset()
        export_glb(out / f"pickup_{kind}.glb", [pickups.build(kind)])


def build_props(out):
    for name, make in props.build_all():
        reset()
        export_glb(out / f"{name}.glb", [make()])


def build_surfaces(out):
    surfaces.bake_all(out, ONLY_SURF)


def build_kit(out):
    reset()
    export_glb(out / "kit.glb", [kitparts.build_all()])
    (out / "kit.json").write_text(json.dumps(kitparts.meta(), indent=1))


ONLY_SURF = None
PARTS = {"surfaces": build_surfaces, "kit": build_kit, "frames": build_frames, "weapons": build_weapons, "pickups": build_pickups, "props": build_props}


def main():
    out, only = args()
    for name, fn in PARTS.items():
        if only and name not in only:
            continue
        t = time.time()
        print(f"[{name}]")
        fn(out)
        print(f"  {time.time() - t:.1f}s")


main()
