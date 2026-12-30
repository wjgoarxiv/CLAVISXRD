#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo
"""Put the lab's measured patterns where the tests look for them.

The measured data are not in the repository. The tests on them (``tests/robust_lab.rs``,
``guests_lab.rs``, ``series_lab.rs``, ``refine_ra.rs``) read prepared files and skip, with a line
that says so, when a file is absent. This script makes those files from the ``examples`` folder of
the lab's Rietveld automation (the folders ``01_CH4`` to ``08_insitu_ice_to_CO2_hydrate``):

    python tools/lab_data.py /path/to/examples

Each pattern is cut to the range of its ``1D/analysis.json`` and written as position, intensity
and sigma, as ``tools/golden/make_golden_robust.py`` writes it, and its SHA-256 is compared with
the one recorded in the start project of its case. Needs numpy.
"""
from __future__ import annotations

import hashlib
import json
import shutil
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
CASES = {
    "cr03_r22n2_si": "03_R22_N2_sI",
    "cr04_r22n2_sii": "04_R22_N2_sII",
    "cr05_xe_nh_sh": "05_Xe_NH_sH",
    "cr07_tbpb": "07_TBPB_semiclathrate",
    "cr08_insitu": "08_insitu_ice_to_CO2_hydrate",
}
# Patterns the tests read as they are, under the path the fixtures name.
AS_THEY_ARE = "2026-11-08_PXRD-GSAS-EXPANSION/03_Rietveld-script/Rietveld_Automation/examples"
COPIED = ["01_CH4", "02_THF", "03_R22_N2_sI", "04_R22_N2_sII", "05_Xe_NH_sH", "06_CH4_MCP_noIRF"]


def recorded(node, found: dict) -> dict:
    """Every ``{"path", "sha256"}`` of a start project."""
    if isinstance(node, dict):
        if "path" in node and "sha256" in node:
            found[node["path"]] = node["sha256"]
        for v in node.values():
            recorded(v, found)
    elif isinstance(node, list):
        for v in node:
            recorded(v, found)
    return found


def main() -> int:
    if len(sys.argv) != 2:
        print(__doc__)
        return 2
    examples = Path(sys.argv[1])
    wrong = 0
    for case, folder in CASES.items():
        inp = json.loads((examples / folder / "1D/analysis.json").read_text())["input"]
        start = json.loads((ROOT / "fixtures/golden/lab" / case / "start.json").read_text())
        for path, sha in recorded(start, {}).items():
            source = examples / folder / "raw_1D_Cuka" / (Path(path).stem + ".dat")
            if not source.exists():
                print(f"missing  {source}")
                wrong += 1
                continue
            a = np.loadtxt(source)
            x, y = a[:, inp["columns"][0] - 1], a[:, inp["columns"][1] - 1]
            w = 1.0 / a[:, inp["columns"][2] - 1] ** 2 if inp["weight_mode"] == "sigma" else 1.0 / np.maximum(y, 1.0)
            lo, hi = inp.get("two_theta") or (float(x[0]), float(x[-1]))
            use = (x >= lo) & (x <= hi) & (w > 0)
            out = ROOT / path
            out.parent.mkdir(parents=True, exist_ok=True)
            np.savetxt(out, np.column_stack([x[use], y[use], 1 / np.sqrt(w[use])]), fmt="%.10g")
            same = hashlib.sha256(out.read_bytes()).hexdigest() == sha
            wrong += not same
            print(f"{'ok      ' if same else 'DIFFERS '} {path} ({int(use.sum())} points)")
    for folder in COPIED:
        source = examples / folder / "raw_1D_Cuka"
        if not source.is_dir():
            print(f"missing  {source}")
            continue
        dest = ROOT / AS_THEY_ARE / folder / "raw_1D_Cuka"
        dest.mkdir(parents=True, exist_ok=True)
        for f in source.iterdir():
            if f.suffix in (".dat", ".xye"):
                shutil.copy(f, dest / f.name)
        print(f"copied   {folder}/raw_1D_Cuka")
    (ROOT / ".litclaude/.gitignore").write_text("*\n", encoding="utf-8")
    return 1 if wrong else 0


if __name__ == "__main__":
    raise SystemExit(main())
