"""The website's Colony Detection demo in a browser (Pyodide): the study's engine without the study.

A visitor opens one of two plates and measures it with Colony Detection's own rules (study/web.py, which
follows gui/controller.py):

    guided    the practice plate with the training guide (study/guide.py), ending in the training check
    explore   a real plate (EXPLORE) with every setting and tool open and no guide

Nothing leaves the browser: the project lives in Pyodide's memory and Finish image saves nothing. Each
plate keeps its own session, so switching between the two keeps the work on both; Reset starts the
shown plate over. The page's second panel draws density(): the kernel density
estimate of the detected colonies' radii, computed as the Stats module's density plots compute it.

    WebDemo.open(which)    'guided' or 'explore': the plate as it was left
    WebDemo.reset()        the shown plate from its start (guided: the guide from step 1)
    WebDemo.finish_image   guided: the training check; explore: the count, nothing saved
    WebDemo.density        the curve for the second panel
"""

from __future__ import annotations

import numpy as np

from ..core import stats as st
from ..core.session import DetectionSession, session_from_packet
from . import guide as gd
from . import model as sm
from . import project as sp
from .web import WebStudy

EXPLORE = "study_05"                 # the moderately crowded real plate (Double_P2V2_6Days_Low_RepA, a region)
GRID_POINTS = 200
DEMO_VISITOR = sm.Participant("Website demo", {})


class WebDemo(WebStudy):
    def __init__(self, bundle_dir: str, work_dir: str):
        super().__init__(bundle_dir, work_dir)
        self.manager = sp.open_manager(sp.work_folder(self.work))
        self.order = [EXPLORE]
        sp.create_project(self.manager, self.bundle, DEMO_VISITOR, self.order, 0)
        self.which = ""
        self.sessions: dict = {}                 # 'guided' / 'explore' -> its DetectionSession

    # ===== opening a plate ============================================================
    def open(self, which: str) -> dict:
        """A plate as it was left, or from its start the first time. 'guided': the practice plate from the
        guide's poorly tuned settings, the guide at step 1. 'explore': the real plate from the settings
        estimated on it, as a new image starts in a new project."""
        self.which = "guided" if which == "guided" else "explore"
        session = self.sessions.get(self.which)
        if session is None:
            session = self.sessions[self.which] = self._fresh(self.which)
        self._bind(session)
        return self.plate()

    def reset(self) -> dict:
        """The shown plate from its start."""
        self.sessions.pop(self.which, None)
        return self.open(self.which)

    def _fresh(self, which: str):
        value = sm.PRACTICE if which == "guided" else EXPLORE
        index_id = next(i for i, v, _ in self._ordered_indices() if v == value)
        packet = self.manager.checkout_image(index_id)
        if which == "explore":
            return session_from_packet(packet)
        self.load_practice(self.bundle)                 # the guide from step 1
        session = DetectionSession(packet.record, gd.POOR)
        session.start_source = "tutorial"
        session.initialize_detection()
        return session

    def plate(self) -> dict:
        return dict(super().plate(), guided=self.which == "guided")

    def tutorial(self, open_sections) -> dict:
        """The guide on the guided plate; on the explore plate, a plain 'done' (no steps)."""
        if self.which != "guided":
            return {"done": True, "goal": sm.GOAL, "colors": gd.COLORS, "tasks": [], "explore": True}
        return super().tutorial(open_sections)

    # ===== Finish image ===============================================================
    def finish_image(self) -> dict:
        """Guided: the training check (study/score.py); a pass ends the guide. Explore: the count.
        Nothing is saved in either case."""
        if self.which == "guided" and not self.practice_done and self.truth:
            check = self._training_check()
            if check["passed"]:
                self.practice_done = True
            return {"done": check["passed"], "training": check}
        return {"done": True, "count": len(self.session.colonies)}

    # ===== the second panel ===========================================================
    def density(self) -> dict:
        """Kernel density estimate of the colony radii (µm), as the Stats density plots compute it
        (core/stats.py): Gaussian kernel, Freedman-Diaconis bandwidth floored at one pixel, grid from 0 to
        1.1 x the largest radius (analyses/common.py density_grid). With fewer than 3 colonies there is no
        curve, only the values. ids and values are in the same order, for the rug under the curve."""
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
