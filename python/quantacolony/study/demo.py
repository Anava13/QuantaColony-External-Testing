"""The website demo's Colony Detection in a browser (Pyodide): the study's engine without the study.

One real plate (study/demo_bundle, built by tools/study/build_demo.py) opens two ways:

    guided    from poorly tuned settings, with the guided tutorial (study/demo_guide.py)
    explore   from the settings the program estimates for the photo, with no guide

Both use Colony Detection's own rules (study/web.py, which follows gui/controller.py). Nothing leaves
the browser: the project lives in Pyodide's memory and Finish image saves nothing. Each way keeps its own
session and its own event log (the guide's checkmarks read the log), so switching between them keeps the
work on both; Reset starts the shown one over. The page's second panel draws density(): the kernel density
estimate of the accepted colonies' radii, computed as the Stats module's density plots compute it.

    WebDemo.open(which)    'guided' or 'explore': the plate as it was left
    WebDemo.reset()        the shown plate from its start (guided: the tutorial from step 1)
    WebDemo.tutorial       the guided tutorial's current step (explore: no steps)
    WebDemo.finish_image   guided: ends the tutorial; explore: the count; nothing saved
    WebDemo.density        the curve for the second panel
    WebDemo.snapshot       what the page draws first, saved beside the page so it shows before Python loads
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

from ..core import stats as st
from ..core.session import DetectionSession, session_from_packet
from ..data.packets import LevelSpec, VariableSpec
from . import demo_guide as dg
from . import guide as gd
from . import model as sm
from . import project as sp
from .web import MODES, WebStudy

GRID_POINTS = 200
VALUE = "demo"


class WebDemo(WebStudy):
    def __init__(self, bundle_dir: str, work_dir: str):
        # WebStudy's plate state without its study plates (the study's own __init__ is not used)
        self.plate_info = dg.load_plate(Path(bundle_dir))
        self.steps = dg.steps(self.plate_info)
        self.work = Path(work_dir)
        self.manager = sp.open_manager(sp.work_folder(self.work))
        self._create_project()
        self.participant = sm.Participant()
        self.session = None
        self.recorder = None
        self.mode = MODES[0]
        self.selected_ids: set[int] = set()
        self.selection_rect = None
        self.pending = []
        self.contour = False
        self.roi = None
        self.roi_params = None
        self.candidates = None
        self.reviewing = False
        self.opened_at = 0.0
        self.status = ""
        self.estimate_pressed = False
        self.order = [VALUE]
        self.which = ""
        self.ways: dict = {}                     # 'guided' / 'explore' -> {session, recorder, step, done}

    def _create_project(self) -> None:
        """The demo's project: the photo with its scale, its dish as the one region."""
        p = self.plate_info
        variable = VariableSpec("plate", "nominal", (LevelSpec(VALUE, "Demo plate"),), "Plate")
        self.manager.create_project("QuantaColony demo", [variable], sp.new_project_detection(),
                                    plate={"type": "circular", "sections": 1, "dish_mm": sp.DISH_MM},
                                    estimate_settings=True, record_benchmark=True)
        self.manager.set_new_image_start("estimate")
        photo_id = self.manager.add_photo(p.photo_path(), p.px_per_mm, file_name=p.file, scaling_method="demo")
        shape = next(ph for ph in self.manager.crop_packet().photos if ph.photo_id == photo_id)
        plate = sm.BundlePlate(VALUE, p.file, "demo", p.px_per_mm, p.dish)
        self.manager.commit_photo(photo_id, sp.plate_layout(plate, (shape.height, shape.width)).to_dict(),
                                  [{"plate": VALUE}])
        self.index_id = self.manager.project_info().indices[0].index_id

    # ===== opening the plate ==========================================================
    def open(self, which: str) -> dict:
        """The plate as it was left this way, or from its start the first time."""
        self._keep()
        self.which = "guided" if which == "guided" else "explore"
        way = self.ways.get(self.which)
        if way is None:
            self._start_way()
        else:
            self.session, self.recorder = way["session"], way["recorder"]
            self._clear_pending()
            self.mode = MODES[0]
            self._record("mode", mode=self.mode)
            self._say("DetectionResults", (len(self.session.colonies), self.session.params))
        return self.plate()

    def reset(self) -> dict:
        """The shown plate from its start."""
        self.ways.pop(self.which, None)
        self._start_way()
        return self.plate()

    def _start_way(self) -> None:
        packet = self.manager.checkout_image(self.index_id)
        if self.which == "guided":
            session = DetectionSession(packet.record, self.plate_info.poor)
            session.start_source = "tutorial"
            session.initialize_detection()
        else:
            session = session_from_packet(packet)
        self._bind(session)
        self.ways[self.which] = {"session": session, "recorder": self.recorder, "step": 0, "done": False}

    def _keep(self) -> None:
        if self.which in self.ways:
            self.ways[self.which].update(session=self.session, recorder=self.recorder)

    def plate(self) -> dict:
        rows, cols = self.session.record.image.shape[:2]
        return {"value": VALUE, "label": "Demo plate", "number": 1, "total": 1, "practice": False,
                "reviewing": False, "width": cols, "height": rows, "guided": self.which == "guided"}

    # ===== the guided tutorial ========================================================
    @property
    def step(self) -> int:
        return self.ways[self.which]["step"] if self.which in self.ways else 0

    @step.setter
    def step(self, value: int) -> None:
        self.ways[self.which]["step"] = value

    def _is_practice(self) -> bool:                 # the study's training feedback never shows here
        return False

    def _adding_blocked(self) -> bool:
        """The Snap step holds Add colonies until its right-click task is done (as in the study)."""
        if self.which != "guided" or self.ways[self.which]["done"] or self.steps[self.step].key != "add_tools":
            return False
        events = self.recorder.log.events if self.recorder is not None else []
        return not any(e.kind == "draw_removed" and e.data.get("how") == "right" for e in events)

    def _facts(self, open_sections) -> gd.GuideFacts:
        events = self.recorder.log.events if self.recorder is not None else []
        places = dg.places(self.plate_info, self.session.colonies, self.selection_rect, self.roi, self.candidates)
        return gd.facts_from(events, self.session.params, list(open_sections or ()), self.mode, places,
                             self.ways[self.which]["done"], self.estimate_pressed, self.contour)

    def tutorial(self, open_sections=()) -> dict:
        """The current step with a checkmark per task; explore and a finished tutorial have no steps."""
        if self.which != "guided":
            return {"done": True, "explore": True}
        if self.ways[self.which]["done"]:
            return {"done": True, "finished": True}
        facts = self._facts(open_sections)
        step = self.steps[self.step]
        bullets = [{"text": n.text, "anchor": n.anchor, "done": n.met(facts), "info": n.check is None}
                   for n in step.needs]
        met = step.met(facts)
        changes = gd.settings_changes(self.session.params, self.plate_info.tuned) if step.tuned else []
        if changes:                                    # the lesson's settings first, each change named
            listed = "; ".join(f"{label} to {want} (now {now})" for label, now, want, _ in changes)
            text = f"First set back {listed}"
            if self.mode != "ModifyGlobalParameters":
                text = f"First choose Detect automatically, then set back {listed}"
            anchor = "mode-ModifyGlobalParameters" if self.mode != "ModifyGlobalParameters" else changes[0][3]
            bullets = [{"text": text, "anchor": anchor, "done": False, "restore": True}] + bullets
            met = False
        boxed = step.ring in dg.BOX_LESSONS
        return {"done": False, "number": self.step + 1, "total": len(self.steps), "key": step.key,
                "title": step.title, "text": step.text, "bullets": bullets, "met": met,
                "anchor": next((b["anchor"] for b in bullets if not b["done"]), ""),
                "hide_outlines": step.hide_outlines, "ring": dg.arrow(self.plate_info, step.ring) if step.ring else [],
                "ring_name": step.ring, "block_add": self._adding_blocked(),
                "dots": dg.corners(self.plate_info, step.ring) if boxed else [], "dots_capture": boxed,
                "arrow": dg.arrow(self.plate_info, step.ring) if step.ring and not boxed else []}

    def pass_step(self, open_sections=()) -> None:
        """The next step, once every task of this one is checked."""
        if self.which != "guided" or self.ways[self.which]["done"]:
            return
        if self.steps[self.step].met(self._facts(open_sections)) and self.step < len(self.steps) - 1:
            self.step += 1

    def skip_step(self) -> None:
        """Skip a step (automated checks only; the page offers no skip)."""
        if self.which == "guided" and self.step < len(self.steps) - 1:
            self.step += 1

    # ===== Finish image ===============================================================
    def finish_image(self) -> dict:
        """Guided, on the last step: the tutorial ends. Explore: the count. Nothing is saved."""
        count = len(self.session.colonies)
        if self.which == "guided" and not self.ways[self.which]["done"]:
            if self.steps[self.step].key != "finish":
                return {"done": False, "count": count, "early": True}
            self.ways[self.which]["done"] = True
            return {"done": True, "count": count, "finished": True}
        return {"done": True, "count": count}

    # ===== the second panel ===========================================================
    def density(self) -> dict:
        """Kernel density estimate of the accepted colonies' radii (µm), as the Stats density plots compute it
        (core/stats.py): Gaussian kernel, Freedman-Diaconis bandwidth floored at one pixel, grid from 0 to 1.1 x
        the largest radius (analyses/common.py density_grid). Drawn circles and region outlines not added yet
        are left out. With fewer than 3 colonies there is no curve, only the values; ids and values are in
        the same order, for the rug under the curve."""
        colonies = self.session.colonies
        px_per_mm = self.session.record.px_per_mm
        um_per_px = 1000.0 / px_per_mm if px_per_mm else 1.0
        values = np.asarray(colonies.radii, dtype=float) * um_per_px
        out = {"unit": "µm" if px_per_mm else "px", "n": int(values.size),
               "ids": [int(i) for i in colonies.ids], "values": values.round(2).tolist(),
               "grid": [], "density": [], "bandwidth": None, "peak": None, "median": None}
        if values.size:
            out["median"] = round(float(np.median(values)), 2)
        if values.size < 3:
            return out
        floor = st.bandwidth_floor(np.array([um_per_px]), normalized=False)
        h = st.bandwidth(values, floor)
        grid = np.linspace(min(0.0, float(values.min()) * 1.1), float(values.max()) * 1.1, GRID_POINTS)
        density = st.kde(values, grid, h)
        peak = int(np.argmax(density))
        out.update(grid=grid.round(3).tolist(), density=density.tolist(), bandwidth=round(float(h), 3),
                   peak=round(float(grid[peak]), 2))
        return out

    # ===== the page's first picture ====================================================
    def snapshot(self, which: str) -> dict:
        """Everything the page draws when the plate first opens this way, for the page to show before Python
        has loaded (tools/study/export_web.py writes it beside the page)."""
        self.open(which)
        return {"plate": self.plate(), "view": self.view(), "tutorial": self.tutorial([]),
                "density": self.density()}
