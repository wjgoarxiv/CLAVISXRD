#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
# Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo
"""The built-in guest molecules of ``src/refine/guests.rs``: ``fixtures/structures/guests.json``.

Each molecule is a list of elements and mass-centred Cartesian coordinates (Å). Where they come
from:

- CH4, THF: one molecule of the committed reference structures (cubic cells, so Cartesian is the
  cell edge times the fractional coordinate);
- CO2: linear with C=O 1.16 Å, along z;
- neohexane, Xe: ``fixtures/golden/guests/molecules.json`` (neohexane of the sH reference);
- R22, N2: the molecules the lab's GSAS-II driver script 0.2.0 places in its examples 03 and 04, as recorded in
  ``fixtures/golden/lab/validation.json``; N2 is laid along z;
- EtOH: the anti conformer built here from standard bond lengths and angles;
- every other molecule: ``tools/golden/guest_catalogue.json``, the common hydrate guests (gases and
  the liquid sII and sH formers). A molecule there is built from experimental gas-phase bond
  lengths and angles (``"geometry": "analytic"``) or from its SMILES with RDKit
  (``"geometry": "rdkit"``: ETKDGv3 with seed 7, 30 conformers, MMFF94 or, where MMFF94 has no
  parameters, UFF, the conformer of lowest energy; ``"conformer": "gauche"`` takes the lowest one
  whose first heavy-atom dihedral is below 90 degrees; ``"experimental"`` pins bond lengths and
  angles to measured values).

The list only saves building a common guest by hand. An entry is a rigid molecule: name, title,
formula, coordinates and where the coordinates come from. Which structure and cage a guest goes
into is the user's choice and is not written here.

Run with ``python make_guest_library.py`` (needs numpy, and RDKit for the catalogue; without RDKit
the catalogue molecules already in guests.json are kept as they are).
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(os.environ["GUESTS_OUT"]) if os.environ.get("GUESTS_OUT") else ROOT / "fixtures/structures/guests.json"
CATALOGUE = Path(__file__).resolve().parent / "guest_catalogue.json"
MASS = {"C": 12.011, "F": 18.998403, "H": 1.00794, "Cl": 35.453, "N": 14.0067, "O": 15.999, "Xe": 131.293}
# Masses the catalogue needs beside the first eight; kept apart so that "mass" of guests.json stays as it was.
MORE_MASS = {"S": 32.065, "Ar": 39.948, "Kr": 83.798, "Si": 28.0855}
SEED, CONFORMERS = 7, 30


def centred(elements: list[str], xyz) -> list[list[float]]:
    xyz = np.asarray(xyz, float)
    xyz = xyz - np.average(xyz, axis=0, weights=[(MASS | MORE_MASS)[e] for e in elements])
    return [[round(float(v), 6) for v in row] for row in xyz]


def cif_molecule(name: str, labels: list[str]) -> tuple[list[str], np.ndarray]:
    """Elements and Cartesian coordinates of the named atoms of a cubic reference structure."""
    text = (ROOT / "fixtures/structures" / name).read_text(encoding="utf-8")
    edge = next(float(line.split()[1]) for line in text.splitlines() if line.startswith("_cell_length_a"))
    rows = {}
    for line in text.splitlines():
        part = line.split()
        if len(part) >= 5 and part[0] in labels:
            rows[part[0]] = (part[1], [edge * float(v) for v in part[2:5]])
    missing = [label for label in labels if label not in rows]
    if missing:
        raise SystemExit(f"{name}: no atom {missing}")
    return [rows[label][0] for label in labels], np.array([rows[label][1] for label in labels])


def bonded(a, b, c, length: float, angle: float, dihedral: float) -> np.ndarray:
    """The position bonded to ``c`` at ``length``, with angle b-c-new and dihedral a-b-c-new (degrees)."""
    a, b, c = (np.asarray(v, float) for v in (a, b, c))
    bc = (c - b) / np.linalg.norm(c - b)
    n = np.cross(b - a, bc)
    n /= np.linalg.norm(n)
    m = np.cross(n, bc)
    t, p = np.radians(angle), np.radians(dihedral)
    local = np.array([-length * np.cos(t), length * np.sin(t) * np.cos(p), length * np.sin(t) * np.sin(p)])
    return c + local[0] * bc + local[1] * m + local[2] * n


def ethanol() -> tuple[list[str], np.ndarray]:
    c1 = np.zeros(3)
    c2 = np.array([1.512, 0.0, 0.0])
    o = bonded([0.0, 1.0, 0.0], c1, c2, 1.431, 107.8, 180.0)
    ho = bonded(c1, c2, o, 0.971, 108.0, 180.0)
    methyl = [bonded(o, c2, c1, 1.094, 110.5, d) for d in (180.0, 60.0, -60.0)]
    methylene = [bonded(ho, o, c2, 1.094, 110.0, d) for d in (60.0, -60.0)]
    return ["C", "C", "O", "H", "H", "H", "H", "H", "H"], np.array([c1, c2, o, ho, *methyl, *methylene])


def analytic(build: dict) -> tuple[list[str], np.ndarray]:
    """A small molecule from experimental bond lengths (Å) and angles (degrees), or from coordinates
    worked out from them (``xyz``)."""
    el, kind = build["elements"], build["kind"]
    r = build.get("r", 0.0)
    if kind == "atom":
        xyz = [[0, 0, 0]]
    elif kind == "diatomic":
        xyz = [[0, 0, 0], [0, 0, r]]
    elif kind == "linear":
        xyz = [[0, 0, z] for z in build["z"]]
    elif kind == "bent":
        half = np.radians(build["angle"]) / 2
        xyz = [[0, 0, 0], [r * np.sin(half), 0, r * np.cos(half)], [-r * np.sin(half), 0, r * np.cos(half)]]
    elif kind == "tetrahedral":
        t = r / np.sqrt(3)
        xyz = [[0, 0, 0], [t, t, t], [t, -t, -t], [-t, t, -t], [-t, -t, t]]
    elif kind == "octahedral":
        xyz = [[0, 0, 0], [r, 0, 0], [-r, 0, 0], [0, r, 0], [0, -r, 0], [0, 0, r], [0, 0, -r]]
    elif kind == "xyz":
        xyz = build["xyz"]
    else:
        raise SystemExit(f"unknown build {kind!r}")
    return el, np.array(xyz, float)


def from_smiles(entry: dict) -> tuple[list[str], np.ndarray, str]:
    """The force-field conformer of lowest energy of a SMILES, and how it was made.

    MMFF94 where it has parameters, else UFF. ``experimental`` pins heavy-atom bond lengths and angles
    (SMARTS patterns) to measured gas-phase values while the rest relaxes."""
    from rdkit import Chem
    from rdkit.Chem import AllChem, rdMolTransforms
    from rdkit.Chem import rdForceFieldHelpers as FF

    mol = Chem.AddHs(Chem.MolFromSmiles(entry["smiles"]))
    params = AllChem.ETKDGv3()
    params.randomSeed = SEED
    ids = list(AllChem.EmbedMultipleConfs(mol, CONFORMERS, params))
    if not ids:
        raise SystemExit(f"{entry['name']}: no conformer")
    mmff = FF.MMFFHasAllMoleculeParams(mol)
    props = FF.MMFFGetMoleculeProperties(mol, mmffVariant="MMFF94") if mmff else None

    def field(conf):
        return FF.MMFFGetMoleculeForceField(mol, props, confId=conf) if mmff else FF.UFFGetMoleculeForceField(mol, confId=conf)

    pins = entry.get("experimental") or {}
    energy = {}
    for i in ids:
        ff = field(i)
        for smarts, r in pins.get("bonds", []):
            for x, y in mol.GetSubstructMatches(Chem.MolFromSmarts(smarts)):
                (ff.MMFFAddDistanceConstraint if mmff else ff.UFFAddDistanceConstraint)(x, y, False, r, r, 1.0e5)
        for smarts, deg in pins.get("angles", []):
            for x, y, z in mol.GetSubstructMatches(Chem.MolFromSmarts(smarts)):
                (ff.MMFFAddAngleConstraint if mmff else ff.UFFAddAngleConstraint)(x, y, z, False, deg, deg, 1.0e4)
        if ff.Minimize(maxIts=20000) != 0:
            raise SystemExit(f"{entry['name']}: the force field did not converge")
        energy[i] = field(i).CalcEnergy()
    order = sorted(ids, key=lambda i: energy[i])
    if entry.get("conformer") == "gauche":
        order = [i for i in order if abs(rdMolTransforms.GetDihedralDeg(mol.GetConformer(i), 0, 1, 2, 3)) < 90]
        if not order:
            raise SystemExit(f"{entry['name']}: no gauche conformer among {CONFORMERS}")
    conf = mol.GetConformer(order[0])
    for smarts, r in pins.get("bonds", []):
        hits = mol.GetSubstructMatches(Chem.MolFromSmarts(smarts))
        if not hits:
            raise SystemExit(f"{entry['name']}: {smarts} matches nothing")
        for x, y in hits:
            if abs(rdMolTransforms.GetBondLength(conf, x, y) - r) > 0.004:
                raise SystemExit(f"{entry['name']}: {smarts} is {rdMolTransforms.GetBondLength(conf, x, y):.4f}, not {r}")
    how = f"RDKit ETKDGv3 seed {SEED}, {CONFORMERS} conformers, {'MMFF94' if mmff else 'UFF (MMFF94 has no parameters)'}, lowest energy"
    how += ", gauche" if entry.get("conformer") == "gauche" else ""
    how += "; heavy-atom bond lengths and angles pinned to experiment" if pins else ""
    return [a.GetSymbol() for a in mol.GetAtoms()], np.array(conf.GetPositions(), float), how + f"; SMILES {entry['smiles']}"


FORMULA = {"CH4": "CH4", "CO2": "CO2", "N2": "N2", "THF": "C4H8O", "R22": "CHClF2", "EtOH": "C2H6O", "Xe": "Xe", "NH": "C6H14"}


def mass_centred(elements: list[str], xyz) -> list[list[float]]:
    from rdkit import Chem

    table = Chem.GetPeriodicTable()
    xyz = np.asarray(xyz, float)
    xyz = xyz - np.average(xyz, axis=0, weights=[table.GetAtomicWeight(e) for e in elements])
    return [[round(float(v), 6) for v in row] for row in xyz]


def catalogue(kept: dict) -> list[dict]:
    """The catalogue molecules as rows of guests.json.

    Without RDKit the rows already written are kept."""
    try:
        import rdkit  # noqa: F401
        have = True
    except ImportError:
        have = False
    data = json.loads(CATALOGUE.read_text(encoding="utf-8"))
    rows = []
    for e in data["molecules"]:
        if not have:
            if e["name"] not in kept:
                raise SystemExit(f"{e['name']}: RDKit is needed to build it")
            rows.append(kept[e["name"]])
            continue
        if e["geometry"] == "analytic":
            el, xyz = analytic(e["build"])
            source = "experimental gas-phase geometry: " + e.get("geometry_source", "tools/golden/guest_catalogue.json")
        else:
            el, xyz, source = from_smiles(e)
            if e.get("experimental", {}).get("source"):
                source += "; experiment: " + e["experimental"]["source"]
        rows.append({"name": e["name"], "title": e["title"], "elements": list(el), "xyz": mass_centred(el, xyz), "source": source, "formula": e["formula"]})
    return rows


def main() -> int:
    golden = json.loads((ROOT / "fixtures/golden/guests/molecules.json").read_text())["molecules"]
    lab = json.loads((ROOT / "fixtures/golden/lab/validation.json").read_text())["molecules"]
    thf = ["RbO11", "RbC12", "RbC13", "RbC14", "RbC17", "RbH15", "RbH16", "RbH18", "RbH19", "RbH20", "RbH21", "RbH22", "RbH23"]
    n2 = float(np.linalg.norm(np.subtract(*lab["N2"]["xyz"])))
    rows = [
        ("CH4", "methane", *cif_molecule("sI-CH4.cif", ["LMC", "LMH1", "LMH2", "LMH3", "LMH4"]), "fixtures/structures/sI-CH4.cif"),
        ("CO2", "carbon dioxide", ["C", "O", "O"], np.array([[0, 0, 0], [0, 0, 1.16], [0, 0, -1.16]]), "linear, C=O 1.16 A, along z"),
        ("N2", "nitrogen", ["N", "N"], np.array([[0, 0, n2 / 2], [0, 0, -n2 / 2]]), "The lab's GSAS-II driver script 0.2.0 N2.pdb, along z"),
        ("THF", "tetrahydrofuran", *cif_molecule("sII-THF.cif", thf), "fixtures/structures/sII-THF.cif"),
        ("R22", "chlorodifluoromethane", lab["R22"]["elements"], np.array(lab["R22"]["xyz"]), "The lab's GSAS-II driver script 0.2.0 R22.pdb"),
        ("EtOH", "ethanol", *ethanol(), "anti conformer from standard bond lengths and angles"),
        ("Xe", "xenon", ["Xe"], np.zeros((1, 3)), "single atom"),
        ("NH", "neohexane", golden["NH"]["elements"], np.array(golden["NH"]["xyz"]), "fixtures/structures/sH-Xe-NH.cif"),
    ]
    out = {"mass": MASS, "molecules": [{"name": name, "title": title, "elements": list(el), "xyz": centred(el, xyz), "source": source}
                                       for name, title, el, xyz, source in rows]}
    kept = {m["name"]: m for m in json.loads(OUT.read_text(encoding="utf-8"))["molecules"]} if OUT.exists() else {}
    for m in out["molecules"]:
        m["formula"] = FORMULA[m["name"]]
    out["molecules"] += catalogue(kept)
    OUT.write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
    for m in out["molecules"]:
        xyz = np.array(m["xyz"])
        bonds = sorted(float(np.linalg.norm(xyz[i] - xyz[j])) for i in range(len(xyz)) for j in range(i))
        print(f"{m['name']:5} {len(xyz):2} atoms, shortest distances {[round(b, 3) for b in bonds[:4]]}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
