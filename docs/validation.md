# Validation on measured patterns

The engine is compared with two references on the lab's own measured patterns: the lab's GSAS-II driver script
(automatic, GSAS-II 5.10.3) and, where there is one, the lab's manual GSAS-II refinement. The patterns are not in the
repository. `python tools/lab_data.py /path/to/examples` puts them where the tests read them and checks each against
the SHA-256 recorded in its start project; without them the tests skip and say so.

The numbers below are from the native build of this change (`cargo test --release --test robust_lab --test guests_lab
-- --nocapture`), Cu Kα, checked routine `structure`. "Script" is the lab's driver script and "lab" the manual
refinement. A fraction is the weight fraction of the hydrate phase; the rest is ice Ih or, in 05, the other phases of
the sample.

## One pattern per structure type

| Case | Structure | Rwp (%) | Script Rwp (%) | Hydrate fraction | Script |
|---|---|---|---|---|---|
| 01 CH4 | sI | 4.21 | 4.70 | 0.880 | 0.878 |
| 02 THF | sII | 5.89 | 7.25 | 0.995 | 0.995 |
| 07 TBPB·38H2O, 100 K | semiclathrate, Pmma | 3.45 | 3.05 | 0.991 | 0.991 |

## Mixed guests and guest poses

| Case | Start of the guests | Rwp (%) | Script, lab Rwp (%) | Hydrate fraction (script, lab) | Cage occupancy (script, lab) |
|---|---|---|---|---|---|
| 03 R22 + N2, sI | cage centre, best of three orientations | 7.57 | 11.42, 8.63 | 0.386 (0.434, 0.392) | N2 in SC 0.234 ± 0.025 (0.415, 0.290) |
| 03 R22 + N2, sI | pose search, seed 1 | 7.00 | 11.42, 8.63 | 0.385 (0.434, 0.392) | N2 in SC 0.313 ± 0.022 (0.415, 0.290) |
| 04 R22 + N2, sII | cage centre, best of three orientations | 4.40 | 3.84, 3.93 | 0.381 (0.371, 0.376) | N2 in SC 0.796 ± 0.008 (0.787, 0.797) |
| 04 R22 + N2, sII | pose search, seed 1 | 3.91 | 3.84, 3.93 | 0.387 (0.371, 0.376) | N2 in SC 0.800 ± 0.007 (0.787, 0.797) |
| 05 Xe + neohexane, sH | model as given | 6.09 | 6.23, 7.00 | 0.178 (0.175, 0.175) | Xe in MC 0.902 ± 0.011 (0.913, 0.922); Xe in SC 0.877 ± 0.010 (0.892, 0.902) |

R22 in the large cage is held at 1 in all three programs. In case 03 the three programs differ most: the occupancy
of N2 in the small cage depends on where R22 sits, and the search lowers Rwp from 7.57 to 7.00 % and brings that
occupancy from 0.234 to 0.313, near the manual 0.290.

## In-situ series: ice to CO2 hydrate at 200 K

| Frame | Rwp (%) | Script Rwp (%) | sI fraction | Script |
|---|---|---|---|---|
| 0 min | 4.13 | 4.50 | 0.045 | 0.041 |
| 20 min | 5.84 | 9.49 | 0.226 | 0.008 |
| 30 min | 5.34 | 6.77 | 0.362 | 0.263 |
| 48 min | 5.14 | 5.38 | 0.553 | 0.539 |
| 128 min | 2.58 | 2.93 | 0.976 | 0.976 |
| 134 min | 4.44 | 4.73 | 0.947 | 0.948 |
| 152 min | 2.45 | 2.81 | 0.988 | 0.985 |
| 160 min | 1.00 | 1.16 | 0.660 | 0.494 |

Three frames differ from the script by more than the tests' tolerance and are recorded as such in
`tests/robust_lab.rs`. At 20 and 30 min the first sI peaks are very broad; the script keeps a narrow profile for them
and reports less sI at a higher Rwp, while here the fraction rises steadily from frame to frame. At 160 min, after
dissociation, the pattern is weak and the two programs share the little intensity left differently. Which is right is
not decided by these data.

## What this does and does not show

- Every status above is `needs_review`: at least one block was held at a limit in each fit. The agreement is in Rwp,
  phase fractions and occupancies, not in a clean verdict.
- One semiclathrate was measured (TBPB). TBAB is built from its published structure and has no measured pattern here.
- A semiclathrate is refined with its cation as part of the framework. Gas guests in its empty cages, and a cage
  occupancy or hydration number for it, are not modelled.
- The built-in guest molecules beyond those of these cases are checked on synthetic patterns only
  (`tests/guests_library_fit.rs`), which tests the engine's handling of each molecule and says nothing about a real
  hydrate.
- Agreement with GSAS-II on the same model and stages is tested separately on the golden data (`fixtures/golden`).
