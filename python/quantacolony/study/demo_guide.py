"""The website demo's guided tutorial on a real plate (Qt-free): the study's lessons (study/guide.py), each
moved onto a real example on the demo plate (study/demo_bundle, built by tools/study/build_demo.py).

The study's practice plate is synthetic, so its checks compare outlines with the plate's true colonies.
The demo plate is a real photo with no answer key, so each lesson's check reads geometry at its marked
place: whether an outline sits on a marked colony, or whether any outline is left inside a marked box.
The tutorial ends without a pass or fail: the last step asks the visitor to finish the plate.

    DemoPlate       the demo bundle's manifest: photo, scale, dish, POOR and TUNED settings, marks
    steps(plate)    the tutorial's steps, with the plate's own lesson values in their texts
    places(...)     the marked places' checks, under the names study/guide.py facts_from reads
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ..core.autoparams import maxpix_for
from ..core.params import DetectionParams
from . import guide as gd
from .guide import GuideStep, Need, opened

ADDED_NEAR = 0.5                   # an outline counts as a colony's when its center is within this many radii
ADDED_SIZE = (0.6, 1.6)            # and its radius is within these multiples of the colony's


@dataclass(frozen=True)
class DemoPlate:
    folder: Path
    file: str
    source: str
    px_per_mm: float
    dish: tuple
    poor: DetectionParams
    tuned: DetectionParams
    region_pinch: float
    marks: dict

    def photo_path(self) -> Path:
        return self.folder / self.file


def _params(d: dict) -> DetectionParams:
    return DetectionParams(level=d["level"], sense=d["sense"], rmin=d["rmin"], rmax=d["rmax"],
                           maxpix=maxpix_for(d["rmax"]), detection_type=d["detection_type"], split=d["split"])


def load_plate(folder: Path) -> DemoPlate:
    m = json.loads((Path(folder) / "manifest.json").read_text(encoding="utf-8"))
    return DemoPlate(Path(folder), m["file"], m["source"], float(m["px_per_mm"]), tuple(m["dish"]),
                     _params(m["poor"]), _params(m["tuned"]), float(m["region_pinch"]), m["marks"])


# ===== the marked places' checks ======================================================
def has_outline(colonies, x: float, y: float, r: float) -> bool:
    """An outline sits on the colony at (x, y, r): its center near, its size close."""
    if len(colonies) == 0:
        return False
    d = np.hypot(colonies.centers[:, 0] - x, colonies.centers[:, 1] - y)
    ratio = colonies.radii / r
    return bool(np.any((d <= ADDED_NEAR * r) & (ratio >= ADDED_SIZE[0]) & (ratio <= ADDED_SIZE[1])))


def merges(colonies, members) -> bool:
    """Some outline covers two or more of the member colonies (their centers inside its radius)."""
    for k in range(len(colonies)):
        cx, cy = colonies.centers[k]
        inside = sum(np.hypot(cx - x, cy - y) < colonies.radii[k] for x, y, _ in members)
        if inside >= 2:
            return True
    return False


def inside_box(colonies, box) -> int:
    """How many outlines have their center inside the box (x0, y0, x1, y1)."""
    if len(colonies) == 0:
        return 0
    x0, y0, x1, y1 = box
    c = colonies.centers
    return int(np.sum((c[:, 0] >= x0) & (c[:, 0] <= x1) & (c[:, 1] >= y0) & (c[:, 1] <= y1)))


def holds(rect, box) -> bool:
    """The dragged rectangle (x0, y0, x1, y1, any corner order) holds the whole box."""
    x0, y0, x1, y1 = rect
    return min(x0, x1) <= box[0] and max(x0, x1) >= box[2] and min(y0, y1) <= box[1] and max(y0, y1) >= box[3]


def places(plate: DemoPlate, colonies, selection_rect, roi, candidates) -> dict:
    """The checks study/guide.py facts_from reads, at the demo plate's marks:
    marker_clear (the scuff has no outline), condensation_clear and cond_boxed (the badly cut group),
    faint_added (an outline on the Add colonies target; the step itself takes any added circle), snap_added, dots_boxed / dots_found / added_dots (the chain),
    mass (the pair: no outline over both, each with its own outline)."""
    m = plate.marks
    sx, sy, sr = m["scuff"]["circle"]
    out = {"marker_clear": not (len(colonies) and bool(np.any(
        np.hypot(colonies.centers[:, 0] - sx, colonies.centers[:, 1] - sy) < sr)))}
    clump = m["clump"]["box"]
    out["condensation_clear"] = inside_box(colonies, clump) == 0
    if selection_rect is not None:
        out["cond_boxed"] = holds(selection_rect, clump)
    out["faint_added"] = has_outline(colonies, *m["add"]["circle"])
    out["snap_added"] = has_outline(colonies, *m["snap"]["circle"])
    chain, chain_box = m["chain"]["colonies"], m["chain"]["box"]
    if roi is not None:
        rx, ry, rw, rh = roi
        out["dots_boxed"] = holds((rx, ry, rx + rw, ry + rh), chain_box)
        found = candidates if candidates is not None else None
        out["dots_found"] = bool(out["dots_boxed"] and found is not None and all(
            has_outline(found, *c) or has_outline(colonies, *c) for c in chain))
    out["added_dots"] = all(has_outline(colonies, *c) for c in chain)
    pair = m["pair"]["colonies"]
    out["mass"] = (not merges(colonies, pair), not merges(colonies, pair) and all(has_outline(colonies, *c)
                                                                                 for c in pair))
    return out


def corners(plate: DemoPlate, name: str) -> list:
    """The four corner dots of a box lesson ('clump' or 'chain'), [x, y]."""
    box = plate.marks[name]["box"]
    x0, y0, x1, y1 = box
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


def arrow(plate: DemoPlate, name: str) -> list:
    """[x, y, r] an arrow points at, or the page brings into view: a marked circle, a marked box's middle,
    or the circle around a mark's colonies."""
    m = plate.marks[name]
    if "circle" in m:
        return list(m["circle"])
    if "box" in m:
        x0, y0, x1, y1 = m["box"]
        return [(x0 + x1) / 2, (y0 + y1) / 2, float(np.hypot(x1 - x0, y1 - y0)) / 2]
    pts = np.array(m["colonies"], dtype=float)
    cx, cy = pts[:, 0].mean(), pts[:, 1].mean()
    r = float(np.max(np.hypot(pts[:, 0] - cx, pts[:, 1] - cy) + pts[:, 2]))
    return [float(cx), float(cy), r]


BOX_LESSONS = ("clump", "chain")


# ===== the steps =====================================================================
def steps(plate: DemoPlate) -> tuple:
    t = plate.tuned
    threshold, rmax, sense = f"{t.level:.2f}", f"{t.rmax:g}", f"{t.sense:.2f}"
    return (
        GuideStep("photo", "A real plate",
                  "This photo shows yeast colonies on a petri dish, six days after plating. Most dark spots are "
                  "colonies; a few things on the dish are not. Each colony you can tell apart gets its own outline, "
                  "on its outer edge.",
                  (Need("Scroll to zoom in and out"),
                   Need("Hold Space and drag, or drag with the middle mouse button, to move around")),
                  hide_outlines=True),
        GuideStep("detection", "Step 1 · Automatic detection",
                  "The program outlines colonies on its own, using the settings under Step 1. These settings start "
                  "poorly tuned on purpose, so few colonies have outlines. The next steps fix them one at a time; "
                  "watch the count and the size distribution below the plate change with each. " + gd.COLORS,
                  (Need("Open Step 1 · Automatic detection on the left", "grp-auto", opened("grp-auto")),)),
        GuideStep("color", "Colony color",
                  "Colony color tells the program whether colonies are darker or lighter than the agar. These "
                  "colonies are dark.",
                  (Need("Open Colony appearance", "sec-appearance", opened("sec-appearance")),
                   Need("Choose Light: the outlines disappear", "ctl-color", lambda f: f.seen_light),
                   Need("Choose Dark again", "ctl-color", lambda f: f.seen_light and f.params.level > 0))),
        GuideStep("shape", "Colony shape",
                  "Circular fits a circle to each colony and errs toward missing colonies. Irregular follows each "
                  "colony's own edge and errs toward outlining things that are not colonies, which you then delete. "
                  "Circular has one more setting, Largest object: blobs covering more pixels than this are left out "
                  "before circles are fitted.",
                  (Need("Choose Circular", "ctl-shape", lambda f: f.seen_circular),
                   Need("Find Largest object under it (it shows only with Circular)", "ctl-shape",
                        lambda f: f.seen_circular),
                   Need("Choose Irregular again", "ctl-shape",
                        lambda f: f.seen_circular and f.params.detection_type == "Irregular"))),
        GuideStep("threshold", "Brightness threshold",
                  "Pixels darker than this threshold count as colony. Too low, and only the darkest centers count, "
                  "so the outlines come out small; too high, and the agar starts to count too.",
                  (Need("Open Brightness threshold", "sec-threshold", opened("sec-threshold")),
                   Need(f"Set it to {threshold} (click the slider, then use the arrow keys)", "ctl-threshold",
                        lambda f: abs(f.params.level - t.level) <= 0.004))),
        GuideStep("size", "Colony size",
                  "Objects smaller than Min radius or larger than Max radius are left out. The largest colonies on "
                  "this plate are bigger than the current Max radius.",
                  (Need("Open Colony size", "sec-size", opened("sec-size")),
                   Need(f"Set Max radius to {rmax}", "ctl-rmax", lambda f: f.params.rmax == t.rmax))),
        GuideStep("sensitivity", "Sensitivity",
                  "Sensitivity sets how far from round an object can be and still count as a colony. Low values keep "
                  "only round objects, so touching colonies are left out.",
                  (Need("Open Sensitivity", "sec-sensitivity", opened("sec-sensitivity")),
                   Need(f"Set it to {sense}", "ctl-sense", lambda f: abs(f.params.sense - t.sense) < 1e-6))),
        GuideStep("split", "Touching colonies",
                  "With Split touching colonies on, the program cuts a mass of touching colonies where it narrows. "
                  "The two sliders under the switch tune where it cuts.",
                  (Need("Open Touching colonies", "sec-split", opened("sec-split")),
                   Need("Turn on Split touching colonies: cut colonies get purple outlines", "ctl-split",
                        lambda f: f.params.split))),
        GuideStep("manual", "Step 2 · Manual correction",
                  "Automatic detection misses some colonies and outlines some things that are not colonies. The tools "
                  "under Step 2 fix outlines one at a time or a box at a time. Each of the next steps uses one tool "
                  "on a part of the plate, marked by an arrow or by four dots. " + gd.TUNED_NOTE,
                  (Need("Open Step 2 · Manual correction on the left", "grp-manual", opened("grp-manual")),),
                  tuned=True),
        GuideStep("delete", "Delete colonies",
                  "The patch the arrow points to is a scuff on the dish, not a colony, so its outline is deleted. "
                  "Writing on the dish, bubbles in the agar and dust get the same treatment.",
                  (Need("Choose Delete colonies", "mode-DeleteIndividualColonies",
                        lambda f: f.mode == "DeleteIndividualColonies" or f.deleted_one),
                   Need("Click the outline on the scuff the arrow points to (it turns red)", "plate",
                        lambda f: f.selected_click or f.marker_clear),
                   Need("Press Delete colonies", "btn-delete", lambda f: f.deleted_one and f.marker_clear)),
                  ring="scuff", tuned=True),
        GuideStep("add", "Add colonies",
                  "The chain of pale, touching colonies at the lower left has no outlines: automatic detection sees "
                  "it as one long blob and leaves it out. Drag across a colony from one edge to the other; the drag "
                  "is its diameter. A drawn circle (white, dashed) is not a colony yet. Add colonies turns drawn "
                  "circles into colonies, outlined in lime.",
                  (Need("Choose Add colonies", "mode-AddIndividualColonies",
                        lambda f: f.mode == "AddIndividualColonies" or f.added_one),
                   Need("Drag across the colony the arrow points to, edge to edge", "plate",
                        lambda f: f.drew or f.added_one),
                   Need("Press Add colonies: the circle turns lime and the count goes up", "btn-add",
                        lambda f: f.added_one)),
                  ring="add", tuned=True),
        GuideStep("add_tools", "Snap and remove",
                  "Snap to colony edge fits a drawn circle to the colony's own outline. It needs a clear edge, like "
                  "the one around the chain colony the arrow points to. Where colonies blur into each other it finds no edge and "
                  "leaves the circle as drawn; size that circle by hand. A right-click removes a drawn circle before "
                  "it is added.",
                  (Need("Turn on Snap to colony edge", "sw-contour", lambda f: f.contour_on or f.snapped),
                   Need("Drag across the colony the arrow points to: the circle snaps to its edge", "plate",
                        lambda f: f.snapped or f.snap_added),
                   Need("Right-click the circle to remove it", "plate", lambda f: f.removed_drawn or f.snap_added),
                   Need("Drag across it again, then press Add colonies", "btn-add",
                        lambda f: f.removed_drawn and f.snap_added)),
                  ring="snap", tuned=True),
        GuideStep("region", "Detect in a region",
                  "Detect in a region runs automatic detection inside a box only, with its own settings. The rest "
                  "of the chain stays one blob at the plate-wide settings. Cutting at a shallower pinch inside its "
                  "box splits it into its colonies, without changing the rest of the plate.",
                  (Need("Choose Detect in a region", "mode-AddManyColonies",
                        lambda f: f.mode == "AddManyColonies" or f.added_dots),
                   Need("Drag a box around the four dots (each turns green inside the box)", "plate",
                        lambda f: f.dots_boxed or f.added_dots),
                   Need(f"Under the tool, open Touching colonies and set Minimum pinch to {plate.region_pinch:.2f}: "
                        "dashed outlines appear", "sec-split", lambda f: f.dots_found or f.added_dots),
                   Need("Press Add detected colonies", "btn-add-region", lambda f: f.added_dots)),
                  ring="chain", tuned=True),
        GuideStep("delete_region", "Delete a region",
                  "Splitting cut the touching colonies between the dots in the wrong places: one outline covers "
                  "three colonies. Delete a region removes every outline inside a box, so an area like this can be "
                  "measured again; you outline these colonies by hand at the end.",
                  (Need("Choose Delete a region", "mode-DeleteManyColonies",
                        lambda f: f.mode == "DeleteManyColonies" or f.deleted_box),
                   Need("Drag a box around the four dots (each turns green inside the box)", "plate",
                        lambda f: f.cond_boxed or (f.deleted_box and f.condensation_clear)),
                   Need("Press Delete colonies", "btn-delete-region",
                        lambda f: f.deleted_box and f.condensation_clear)),
                  ring="clump", tuned=True),
        GuideStep("undo", "Undo and redo",
                  "Every change can be undone and redone, from the top bar or with Ctrl+Z and Ctrl+Y.",
                  (Need("Press Undo: the outlines you just deleted come back", "btn-undo", lambda f: f.undone),
                   Need("Press Redo: they are deleted again", "btn-redo", lambda f: f.undone and f.redone)),
                  tuned=True),
        GuideStep("mass", "A mass of two",
                  "Touching colonies are separate colonies, so two touching colonies get two outlines. One outline "
                  "around both measures one colony of the wrong size.",
                  (Need("Delete the outline that covers both colonies the arrow points to", "plate",
                        lambda f: f.mass_unmerged),
                   Need("Draw and add one outline for each of the two", "plate", lambda f: f.mass_resolved)),
                  ring="pair", tuned=True),
        GuideStep("finish", "Measure the whole plate",
                  "The plate holds more of everything you have practiced: other touching pairs outlined as one, "
                  "and specks at the dish edge outlined as colonies. Each correction changes the size distribution "
                  "below the plate.",
                  (Need("Outline each colony of the group you cleared with Delete a region"),
                   Need("Look over the rest of the plate and correct what you find"),
                   Need("Press Finish image when every outline is right", "btn-finish", lambda f: f.saved))),
    )
