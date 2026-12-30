<div align="center">

# CLAVISXRD

**A powder diffraction workspace for clathrate hydrates that runs in your browser.**<br>
Simulate, refine and compare patterns with an engine checked against GSAS-II 5.10.3.

[Open the app](https://clavisxrd.vercel.app) · [Quick start](#quick-start) · [What it does](#what-it-does) · [Agreement with GSAS-II](#agreement-with-gsas-ii-t3) · [Build and run](#build-and-run)

[![Licence: Apache-2.0](https://img.shields.io/badge/licence-Apache--2.0-7aa2f7?style=flat-square&labelColor=1a1b26)](LICENSE)
[![Engine: Rust to WebAssembly](https://img.shields.io/badge/engine-Rust%20%E2%86%92%20WebAssembly-7aa2f7?style=flat-square&labelColor=1a1b26)](#how-the-patterns-are-calculated)
[![Checked against GSAS-II 5.10.3](https://img.shields.io/badge/checked%20against-GSAS--II%205.10.3-7aa2f7?style=flat-square&labelColor=1a1b26)](#agreement-with-gsas-ii-t3)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/readme/workspace-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/readme/workspace-light.png">
  <img src="docs/readme/workspace-dark.png" alt="The CLAVISXRD workspace: project tree on the left, the observed and calculated pattern with reflection ticks in the centre, the fit recipes on the right and the results table below." width="100%">
</picture>

<sub>The workspace after the `quantify` routine on the simulated sI CH₄ + ice Ih test pattern in `fixtures/golden/robust/`.</sub>

</div>

CLAVISXRD is a workspace for powder X-ray and neutron diffraction (PXRD) of clathrate hydrates. You open a page, drop in a pattern, and simulate, refine (Rietveld) and compare it there. The engine behind the page is tested against GSAS-II 5.10.3, and it can link a pattern to a molecular dynamics run. It is the PXRD companion to ClavisCage. Changes are listed in [`CHANGELOG.md`](CHANGELOG.md).

**Privacy:** the page runs in your browser and reads your files with the File API; we run no server. The page's Content-Security-Policy allows requests to the page itself and to 127.0.0.1 only, and the page contacts no model provider. If you link an agent (see [Agent link](#agent-link-mcp)), what its commands return (names, parameters, results, the pattern when it asks) goes to that agent, and from there to wherever your agent sends it.

## What it does

| | | |
|---|---|---|
| 📈 **[Simulate](#how-the-patterns-are-calculated)**<br>Patterns from a CIF, built with the conventions of GSAS-II | 🎯 **[Refine](#refinement)**<br>A staged Rietveld recipe and [three routines](#refinement-routines-and-checks) that check every step | 🧊 **[Guests](#guest-models-and-start-positions)**<br>Rigid molecules in cages, started at the centre, by search or from MD |
| 📐 **[Instrument profile](#instrument-profile-from-a-standard)**<br>Zero and the peak widths from a standard such as LaB₆ | ⏱️ **[Series](#series)**<br>Many patterns of one run refined in sequence | 🧱 **[Builder](#building-a-phase)** and **[Sites](#sites)**<br>A hydrate phase from a framework, and where every atom sits |
| 🧬 **[MD link](#md-thermal-link)**<br>The pattern of a [`.gro` box](#md-structures-gro) and Uiso from a trajectory | 🗂️ **[Data in and out](#data-in-and-out)**<br>Detector images, time of flight, `.gpx`, CIF and CSV | 🤖 **[Agent link](#agent-link-mcp)**<br>Your own agent CLI runs the same commands as the buttons, over MCP |

## Quick start

1. Open [clavisxrd.vercel.app](https://clavisxrd.vercel.app). There is nothing to install.
2. Drop a pattern and an instrument file anywhere on the page. With no data at hand, File › Sample in the ribbon (or Ctrl+K / ⌘K) brings in a measured sII THF pattern, and Guide starts a tour of the page.
3. Add a phase, either one of the shipped references or your own CIF.
4. Press Run fit. The curves update after every stage, and you can stop the fit at any time.

To run the page on your own computer, see [Build and run](#build-and-run).

<details>
<summary><b>Contents</b></summary>

- [The workspace](#the-workspace)
- [Agent link (MCP)](#agent-link-mcp)
- [How the patterns are calculated](#how-the-patterns-are-calculated)
- [Agreement with GSAS-II (T3)](#agreement-with-gsas-ii-t3)
- [Refinement](#refinement)
- [Refinement routines and checks](#refinement-routines-and-checks)
- [Guest models and start positions](#guest-models-and-start-positions)
- [Instrument profile from a standard](#instrument-profile-from-a-standard)
- [Series](#series)
- [Building a phase](#building-a-phase)
- [Sites](#sites)
- [Data in and out](#data-in-and-out)
- [MD structures (.gro)](#md-structures-gro)
- [MD thermal link](#md-thermal-link)
- [Build and run](#build-and-run)
- [References](#references)
- [Licence](#licence)

</details>

## The workspace

| Panel | What it does |
|---|---|
| Project tree (left) | measured pattern, phases, references, CIF overlays, MD files, images and results; a tick draws an overlay; arrow keys move |
| Plot, Structure, Image, Settings (centre) | observed, calculated, background and difference with one row of reflection ticks per phase; 2θ, Q, d or time of flight; the atoms of a phase or overlay; detector image with integration |
| Inspector, Parameters, Fit, Agent link (right) | properties of the selected item, instrument, constraints and cages; every parameter by its GSAS-II name with value, σ and refine flag; recipe, progress and stop; the link to your agent CLI and its recent calls |
| Results, Covariance, Series, Poses, MD, Log (bottom) | Rwp, Rp, Rexp, χ² and GOF, the Rwp and GOF of every stage, θ ± σ, hydration number; the correlation matrix; patterns refined one after another; pose search; trajectory tools; every command that ran |

Open or drop files anywhere: `.xy`, `.xye`, `.dat`, `.csv` and `.txt` patterns, `.cif`, `.instprm`, `.gpx`, `.tif` with `.imctrl` and `.bmp`, GROMACS `.gro`, `.trr`, `.xtc` and `.tpr`, and saved projects (`.json`). The ribbon above the workspace holds the commands in the order of the work: File, Phases, Fit, Analyze, Export and View; clicking the chosen tab again folds it to its tabs, and the choice is kept in the browser. Open files, Undo, Redo, Run fit and Save stay at the right of the title row whatever the tab. Ctrl+K (⌘K) finds any command. You can undo an edit, a command that would lose work asks first, and the browser asks before you leave the page with changes that are not saved as a project.

**A fit:** load a pattern and an instrument file, add a phase (a reference or a CIF), then press Run fit. The fit runs in a worker, so the curves update after every stage and you can stop it. The cases below take up to some seconds each. A full-range synthetic time-of-flight pattern took about 6 minutes, so narrow the range first. Screens under 768 px show and compare patterns; fits and the Agent link need a wider screen.

**References:** each overlay is scaled to your pattern for display and has a lattice slider. For Kα1+Kα2, Q and the tick marks use Kα1. For hexagonal references the slider scales a and c together.

## Coming from GSAS-II or FullProf

The names you look for in the GSAS-II data tree are here under the same words.

| You look for | Here |
|---|---|
| Limits | select the pattern in the tree; the inspector's group **Limits** |
| Background | the group **Background** under it (number of Chebyshev terms) |
| Instrument Parameters | the group **Instrument Parameters**: radiation, wavelength, polarisation, profile source; `.instprm` files load and save |
| Sample Parameters | the group **Sample Parameters** (geometry) |
| Controls | the **Fit** panel: staged recipe, flagged parameters or a routine |
| Covariance | the bottom tab **Covariance**: the correlation matrix of the values of the last stage, its strongest pairs, and Save CSV |
| Sequential refinement | the bottom tab **Series** |
| Rp, Rwp, Rexp and χ² of a FullProf `.sum` | the first row of **Results**: Rwp, Rp, Rexp, χ² and GOF, each with its definition under the pointer or with the focus |

Here Rexp is Rwp / GOF and χ² is GOF², so χ² = (Rwp / Rexp)². The correlation matrix covers up to 200 values and says so when it was cut.

The plot takes single keys while it has the focus (click it first) and no field is being typed in. Settings lists them.

| Key | Plot |
|---|---|
| `n` | logarithmic intensity |
| `s` | square-root intensity |
| `q` | x axis in Q |
| `t` | x axis in d |
| `w` | difference divided by σ |
| `X` | cumulative χ² on a right axis, as a share of the whole |
| `b` | the background against the pattern |
| Shift + drag | move the shown range (a plain drag selects one) |

The readout under the plot gives x, observed, calculated and difference at the pointer, and over a tick its phase, hkl and d. A pattern without σ is weighted by √I for the weighted difference and the cumulative χ². On a square-root or logarithmic axis the difference is taken between the drawn curves.

Settings has two more colour sets for the plot: blue crosses, a green line, a red background and a cyan difference for people used to GSAS-II, and red points, a black line, a blue difference and green ticks for people used to FullProf. The figure export follows the chosen set and axis. Panel sizes and the chosen tabs come back on the next visit; "Reset layout" in Settings puts them back.

What works differently: every stage of a routine is a transaction. A gate (a limit on Uiso, an occupancy outside 0 to 1, a cage with more than one molecule, a negative width) undoes the stage and lists it as held, and the result is marked "stable candidate" or "needs review". What is absent: FullProf codewords and `.pcr` files, excluded regions, a tab set per phase and a menu bar.

## Agent link (MCP)

The agent you already use in a terminal (Claude Code, Codex CLI, Antigravity CLI, OpenCode, or any other MCP client) can run this page's commands. It works through the same commands as the buttons, so it can do what you can do on the page and no more: it adds a file of yours only when you allow it in the page, and the page asks you before anything is lost. Every call is in the page's log and under Agent link. The page has no chat of its own and contacts no model provider.

![An agent CLI links with the page and runs a fit](docs/readme/agent-link.gif)

The link is a small helper, `clavisxrd-bridge`, that your agent starts as an MCP server. It listens on 127.0.0.1 only, so the page and the agent must run on the same computer, with the page open in a browser.

1. Add CLAVISXRD to your agent once (Node 20 or newer; `npx` fetches the bridge when the agent starts it):

   ```bash
   claude mcp add clavisxrd -- npx -y clavisxrd-bridge mcp     # Claude Code
   codex mcp add clavisxrd -- npx -y clavisxrd-bridge mcp      # Codex CLI
   agy mcp add clavisxrd -- npx -y clavisxrd-bridge mcp        # Antigravity CLI
   ```

   OpenCode takes it in `opencode.json` in your project:

   ```json
   { "$schema": "https://opencode.ai/config.json", "mcp": { "clavisxrd": { "type": "local", "command": ["npx", "-y", "clavisxrd-bridge", "mcp"] } } }
   ```

   Other MCP clients take `"command": "npx", "args": ["-y", "clavisxrd-bridge", "mcp"]` in their JSON config. Each line was checked with that CLI (Claude Code 2.1.337, Codex CLI 0.174.0, Antigravity CLI 1.5.25, OpenCode 1.19.5).
2. Start the agent and ask it to link CLAVISXRD. It gives an eight-letter code (its `link_status` tool); open Agent link in the page, type the code and press Link. Chrome asks once whether the site may reach devices on your local network: allow it, as that is how the page reaches 127.0.0.1. The agent now sees the page's commands as its tools, and the list follows the page.
3. Ask in plain words, for example "Load the THF sample, add the sII THF hydrate as a phase and run a fit".

The agent can also add your own files, for example "Add pure_THF.dat and fit it". It takes them only from the folder you started the agent CLI in, and the page shows you the path and the size and asks before each file goes in. Hidden files, other folders and files over 256 MB are refused.

The Agent link tab shows the line for the CLI you choose and plays a demo of it; "How it works" opens a guide in five steps with the commands an agent may run. The demo is re-created from a real session: its commands, arguments and the page's answers are verbatim, and the agent's words are written for it.

A page served from another address, such as your own preview, needs `--allow-origin <its address>` after `mcp`; the panel adds it to the lines it shows. Unlink in the panel, closing the tab or stopping the agent ends the link. See [`bridge/README.md`](bridge/README.md) for the options and the routes.

## How the patterns are calculated

A Rust crate (`src/`, compiled to WebAssembly) builds each pattern in these steps:

- **Reflections:** from the reference CIF's cell and symmetry operators.
- **Structure factors:** Cromer–Mann form factors plus f′/f″ by the Cromer–Liberman method, at the chosen wavelength.
- **Intensity corrections:** multiplicity, Lorentz and polarisation.
- **Peak shape:** a Thompson–Cox–Hastings pseudo-Voigt with Finger–Cox–Jephcoat axial-divergence asymmetry, with Cu Kα1 or Kα1+Kα2 or any custom wavelength.

All of these follow the conventions of GSAS-II 5.10.3, so the numbers match GSAS-II. The match is tested, as the next section shows.

**Reference structures (guests included):** these are the refined models from the Rietveld_Automation examples (`1D/expected/final.gpx`), exported to CIF by `tools/golden/make_golden.py`:

- sI: CH4 in the small and large cages
- sII: THF in the large cage
- sH: Xe plus neohexane
- ice Ih

The instrument profile is a fixed synthetic one (U, V, W = 2, −2, 5; X, Y, Z = 0, 8, 0; SH/L = 0.002; polarisation 0.99). Sample broadening uses the GSAS-II defaults (1 µm size, 1000 microstrain).

## Agreement with GSAS-II (T3)

`tools/golden/make_golden.py` runs GSAS-II 5.10.3 (git e75dbcf) in a conda environment and writes the answer key in `fixtures/golden/`. `cargo test` compares against it:

- the hkl set and multiplicities: identical in every case
- d-spacing: within 1e-5 relative error (actual ≤ 4.5e-10)
- |F|² and Icorr: within 1e-3 relative error for every reflection with I/Imax ≥ 1e-4 (actual ≤ 4.6e-10)
- the full pattern: Rwp ≤ 1 % at the same absolute scale

| case | Rwp vs GSAS-II (%) |
|---|---|
| sI-CH4, Cu Kα1 | 0.0049 |
| sI-CH4, 0.65303 Å | 0.0106 |
| sI-CH4, Cu Kα1+Kα2 | 0.0045 |
| Ih, Cu Kα1 | 0.0032 |
| Ih, 0.65303 Å | 0.0101 |
| sII-THF, Cu Kα1 | 0.0067 |
| sII-THF, 0.65303 Å | 0.0248 |
| sH-Xe-NH, Cu Kα1 | 0.0076 |
| sH-Xe-NH, 0.65303 Å | 0.0147 |

Removing the CH4 guests from sI makes the |F|² comparison fail by a factor of about 20, so the guests really are part of the check. Single FCJ peaks agree with GSAS-II's Fortran routine to about 1e-4 of peak height. The remaining difference comes from GSAS-II's single-precision quadrature.

## Refinement

The engine refines a structure against a measured pattern (Rietveld). The Fit panel runs the refinement in a worker, and the same functions are in the Rust crate and the WebAssembly build.

**Recipe:** `hydrate_default` is one fixed list of stages, the same for every sample: background and histogram scale, phase scales, a scan of each lattice by ±2 %, Zero, the peak widths, cells, guest occupancy, guest Uiso, host oxygen positions and Uiso, then everything together until Rwp moves by less than 0.002 percentage points twice. Guest atoms of one molecule share one occupancy and hydrogens ride on their heavy atom. The report gives the cage occupancy θ ± σ, the hydration number and the weight fractions.

**Agreement with GSAS-II:** `tools/golden/make_golden_refine.py` runs GSAS-II 5.10.3 through the same stages from the same start model (`fixtures/golden/refine/`). The limits are 0.3 percentage points in Rwp, max(2σ, 0.02) in θ and 3σ in the cell, the same for every case.

| case | Rwp GSAS-II (%) | Rwp CLAVISXRD (%) | θ GSAS-II | θ CLAVISXRD |
|---|---|---|---|---|
| syn_si_ch4 (synthetic) | 4.7338 | 4.7338 | SC 0.8061 ± 0.0178, LC 0.9331 ± 0.0108 | SC 0.8060 ± 0.0178, LC 0.9331 ± 0.0108 |
| syn_two_phase (synthetic) | 5.3472 | 5.3455 | SC 0.8232 ± 0.0159, LC 0.9807 ± 0.0107 | SC 0.8231 ± 0.0159, LC 0.9805 ± 0.0106 |
| ra01_ch4 | 5.1732 | 5.1725 | SC 0.8820 ± 0.0090, LC 0.9960 ± 0.0071 | SC 0.8820 ± 0.0090, LC 0.9959 ± 0.0071 |
| ra02_thf | 6.1174 | 6.1158 | LC 1.0390 ± 0.0034 | LC 1.0391 ± 0.0034 |
| ra05_xe_nh_sh | 5.1182 | 5.0704 | SC 0.8878 ± 0.0084, MC 0.8936 ± 0.0093, LC 1.1026 ± 0.0190 | SC 0.8889 ± 0.0083, MC 0.8931 ± 0.0092, LC 1.1074 ± 0.0191 |
| tbpb_v1 | 3.0271 | 3.0272 | cation 0.9567 ± 0.0037 | cation 0.9567 ± 0.0037 |
| tbpb_v2 (from the image, pseudo atoms) | 2.1138 | 2.1138 | cation 0.9450 ± 0.0017 | cation 0.9450 ± 0.0017 |

Three further Rietveld_Automation cases have no usable golden with this recipe. ra06_ch4_mcp diverges in GSAS-II. In ra03_r22n2_si and ra04_r22n2_sii GSAS-II stops early at unphysical values (water Uiso below −1 Å², θ up to 404), where our fit ends elsewhere (Rwp 14.30 against 16.19, and 7.57 against 5.87). Their tests are ignored with that reason. In ra05_xe_nh_sh the GSAS-II run reaches the loop limit without settling. θ above 1 is a result of the fixed recipe, not a physical occupancy.

**Pseudo atoms:** `refine::pseudo` swaps CH4, H2O and CHn groups for the ACELAB pseudo atoms and fits both models. On the page, the inspector of a phase with cages swaps its guests, water or both, and the next fit is shown beside the one before. On ra01_ch4 the pseudo-atom model has θ lower by 0.050 (SC) and 0.064 (LC), and Rwp lower by 0.07 percentage points.

**WebAssembly:** `fit_create(project_json)` keeps a project whose `histogram.data.points` holds the pattern (`two_theta`, `intensity` and, if known, `sigma`) and returns a handle. `fit_run(handle, recipe_json, progress)` blocks until the run ends; `progress` may call `fit_cancel(handle)`. `fit_result(handle)` and `list_recipes()` complete the set. Measured with `tools/fit_bench.mjs` (release build, Node):

| case | points | `hydrate_default` |
|---|---|---|
| syn_si_ch4 | 3 251 | 0.5 s |
| ra01_ch4 | 2 489 | 0.5 s |

The measured patterns of these cases stay outside the repository (the one measured pattern in it is the tour's sample, `web/public/samples/pure_THF_0026.dat`). Tests that need one print `skipped: <path> not present` and pass; the synthetic cases always run.

## Refinement routines and checks

Besides the staged recipe there are three routines that check every step they take. They follow the lab's own GSAS-II driver script and were written anew for the engine (`src/refine/routines.rs`). In the page a fit runs `structure` unless another recipe is chosen, so the default goes through the whole sequence by itself and ends with a verdict; the staged recipe, the flagged parameters and the other routines are for setting the steps by hand. Where the guest sits (pose search, MD) stays the user's choice. Results on the lab's measured patterns are in [docs/validation.md](docs/validation.md).

| routine | what it does | what it reports |
|---|---|---|
| `identify` | sets the background, fits the phases you added with extracted intensities (Le Bail) | peaks the phases do not explain, with their size in σ |
| `quantify` | the same, then the scales with the structures as given; with two or more phases, size and microstrain once more against the structures | weight fractions |
| `structure` | the same, then guest occupancy, guest Uiso, host positions and Uiso, and a loop over all of them | θ per cage, hydration number, weight fractions |

**A stage is a transaction.** The values are saved, the least squares runs, and the result passes a list of gates or is undone. The gates: a finite Rwp and a unique solution; positive scales; a profile that is positive over the whole 2θ range; a cell within 5 % of the input; occupancies between 0 and 1, no cage filled past 1 and no Uiso below zero; host oxygens within 0.5 Å of where they started; and the limits of the project. An occupancy or a cage above 1, or a Uiso below zero, that the project had before the run may stay as it is but not get worse, and the result warns of such a Uiso. A stage is repeated until two calls in a row change nothing. A stage of several blocks that does not settle is split; a block that still fails is **held** at its last accepted value and named in the result with the gate that stopped it. No value is ever clipped to pass a gate. When no stage passes, the run ends with an error that names the gate that refused most of them.

**Limits** live in the project (`limits`) and are edited in the inspector or with `set_limit`. The defaults are those of the lab's script: guest Uiso at most 0.2 Å² (warning above 0.15), host oxygen Uiso warning above 0.1 Å², microstrain at most 30 000 (warning above 10 000), crystallite size between 0.0101 and 9.99 µm.

**Status.** A result is a `stable_candidate` when every block settled inside its limits with no warning, and `needs_review` otherwise. A stable candidate is a numerical statement. It does not prove that the structure is right or unique. On noisy patterns the loop usually ends because Rwp stops moving while small values still drift, and that alone gives `needs_review`.

**A cage above 1.** One cage holds at most one molecule, but a fit can end above that. The value is reported as refined, without a cap. When it is above 1 by more than its σ (by more than 0.002 when it has none), the result marks it (`above_one`), the Results tab says what to check, and a routine ends as `needs_review`.

**Background.** The routines start from a baseline of the pattern itself, fit it with up to 36 Chebyshev terms, and then correct it against the Le Bail model: points near a reflection count less, the rest is smoothed, and the new curve is taken only when it improves the fit and does not cut into the pattern. Broad humps become background peaks. The result says how much of the background lies above the pattern and whether it bulges under a reflection, and the plot has a background view for it.

**Profile.** With an instrument file the routines never refine U, V, W, X or Y. The staged recipe does, and it can leave widths that are not physical somewhere in the range. The routines `identify`, `quantify` and `structure` then take the widths from the sample, and the result names the profile source and the reason; in a series the table does not show it, the single patterns do. A profile calibrated on a standard is never replaced: with such widths the routine stops and says so. Without an instrument file, set the profile source to the sample yourself (`set_profile_source`); loading an instrument file sets it back. From the sample, the widths are seeded from single peaks, refined on a fixed schedule and fixed. Such a profile contains the sample's own broadening, so the result and the saved `.instprm` file both say that it is not a calibrated instrument profile.

**Choices of the routines.** Host hydrogens follow their oxygen by its shift; they are not rebuilt from the hydrogen-bond network. Guest molecules keep the orientation of the input unless the orientation switch is on. After the structure stages the routine refines Zero and the cells once more against the structure.

**Minor phases.** A phase with less than 3 % of the Bragg intensity keeps its size and microstrain fixed and is left out of the joint cell stages, and a phase with a weight fraction below 0.10 keeps its atoms fixed (`Options.minor_phase_share`, `min_weight_fraction`). Such a phase owns too little of the pattern to determine those values. Its cell is tried alone; where that does not settle, the cell stays at its last accepted value and the result carries a note in place of a held entry. The θ and hydration number of a phase whose atoms were kept fixed are the start values: they have no σ, the Results tab marks them as not refined, and a series leaves its θ out.

The structure routine takes 0.7 s natively on the simulated sI + ice pattern of the tests (3 251 points) and 1 to 2 s on each of the lab's in-situ patterns; the TBPB semiclathrate takes 11 s. As WebAssembly in Node the same simulated pattern takes 0.8 s for `identify`, 1.0 s for `quantify` and 2.2 s for `structure` (`tools/routine_bench.mjs`). The engine keeps the profile of a reflection, the term of an atom and the background for as long as the values they depend on are the same to the last bit, so the results are those of the plain calculation.

## Guest models and start positions

A guest is a molecule from the built-in list (CH₄, CO₂, N₂, THF, R22, EtOH, Xe, neohexane) or from a PDB file, placed in a cage of sI, sII or sH as one rigid body (`src/refine/guests.rs`). Two guests may share a cage: each has its own θ, the report adds the sum of the cage, and a sum above one molecule per cage is rejected. A placed guest brings its own hydrate constraints, so its atoms refine as one molecule. The templates `SC_only`, `SC_LC` and `pure` build the usual R22 + N₂ models. sH runs with its three cages.

Where a guest starts is a choice per guest:

| start | what it does | when it helps |
|---|---|---|
| cage centre | mass centre on the cage centre, orientation as given | small or freely rotating guests; the default |
| search | Monte Carlo with simulated annealing over offset (0.8 Å) and orientation, scored by Rwp with the scales solved at every pose (`src/refine/search.rs`) | one or two rigid guests whose orientation shows in the pattern |
| from MD | the most typical pose in a trajectory: the medoid of the molecule's poses in its cage, with their spread (`src/md_thermal/pose.rs`) | a guest that sits in a preferred pose in the simulation |
| search from here | the same search, but every restart begins at the pose the guest has now (from MD, from a search or after a fit) and moves at most the radius from it; no pose comes back worse than the start | checking or improving a pose that MD or a fit gave |

**Which start, and in what order.** MD and the search answer different questions. MD gives the pose the molecule takes in a simulation, independent of the pattern, and the same run gives the Uiso of the guest atoms (`md_uiso`). The search asks which pose fits the measured pattern best. A usual order is:

1. MD: load the trajectory, take the Uiso and the typical pose (`pose_from_md`, then `apply_pose` with `from: "md"`).
2. Refine with the structure routine. For most patterns the work ends here.
3. Search from here (`search_pose` with `start: "current"`) when the position should rest on the pattern as well: the search starts from the refined pose, and the routine is then run once more from the pose it finds.

Without a trajectory, use the search from the cage centre first and refine after it. The search scores Rwp with the profile, background and cells as they are and only the scales solved, so it does not replace the refinement that follows it.

The search is seeded (seed 1, four restarts of 300 moves), so a run repeats exactly, and it can be stopped with the best pose kept. It never accepts a pose with a guest atom within 2.0 Å of a host oxygen; a hydrogen bonded to O or N may come to 1.5 Å, since such a hydrogen can form a hydrogen bond with the host. The search finds a start; it does not prove a position. The result says how many restarts reached each pose, and a pose reached by one restart of four is weak evidence. The structure routine can then refine origin and orientation (`Options.refine_orientation`, off by default); a stage that moves a guest atom more than 1.0 Å or against the cage wall is undone.

On the lab's R22 + N₂ (sI, sII) and Xe + neohexane (sH) patterns the routine ends at Rwp 7.0, 3.9 and 6.1 %, with guest occupancies within 0.03 of the lab's reference refinements (the patterns stay outside the repository).

<details>
<summary><b>EtOH60 in detail: three starts, and why the routine ends near 5 %</b></summary>

**EtOH60, three starts** (`tests/guests_etoh60.rs`, the lab's CO₂ + EtOH sI model with its guests rebuilt as library molecules at the lab's θ: CO₂ in SC 0.734, CO₂ in LC 0.419, EtOH in LC 0.581). No target was set; the table is the record.

| start | Rwp (%) | θ CO₂ SC | θ CO₂ LC | θ EtOH LC | held | seconds (start + fit) |
|---|---|---|---|---|---|---|
| cage centre | 5.30 | 0.638 ± 0.011 | 0.336 ± 0.022 | 0.619 ± 0.025 | 1 | 0 + 124 |
| search, seed 1 | 5.05 | 0.660 ± 0.010 | 0.377 ± 0.012 | 0.594 ± 0.012 | 3 | 26 + 84 |
| MD pose | 5.26 | 0.642 ± 0.010 | 0.458 ± 0.013 | 0.541 ± 0.018 | 16 | 1 + 135 |

The searched start gives the lowest Rwp and the smallest σ; the MD start lies between it and the centre. θ of CO₂ in the large cage runs from 0.34 to 0.46 with the start, more than the σ of any one fit, so for this sample the start position is part of the answer. The search's best pose was reached by one restart of four: three guests at once are at the edge of the default search. In the MD runs CO₂ in the small cage sits 0.02 Å from the centre; EtOH has no preferred pose (11 % of its poses lie near the typical one) and the result says so.

**Why the routine ends near 5 % on EtOH60.** The lab's hand refinement of this pattern reaches 2.85 %. Exchanging one part at a time between the two results, with only the scales fitted, shows where the difference lies:

| part taken from the hand refinement | Rwp of the routine's result with it (%) | change |
|---|---|---|
| none | 5.30 | |
| background | 3.21 | −2.09 |
| guests | 5.07 | −0.23 |
| host atoms | 5.31 | +0.01 |
| size and microstrain | 5.33 | +0.03 |
| zero and cell | 5.30 | 0.00 |

The background accounts for about 2.1 of the 2.45 points: the routine estimates it under the Le Bail model and then keeps it, while the hand refinement fits the Chebyshev terms against the structure. The guests, which sit off the cage centre in the lab's model, account for 0.2 to 0.4. With the switch "Refine background with the structure" in the fit panel (`set_refine_background`, engine option `Options.refine_background`; off at first) the structure routine refines the background terms with the scales once before its loop and ends at 3.01 %, with θ moved by at most 0.015. It is off by default because a background fitted against the structure can absorb intensity the model lacks; the result still needs review in both runs. A run with the switch on says so in its notes. From the searched start (seed 1) the same pair of runs ends at 5.05 % with the background kept and at 2.60 % with its terms refined, 0.25 points under the hand refinement. θ is 0.660, 0.377 and 0.594 (CO₂ in SC, CO₂ in LC, EtOH in LC) in the first run and 0.666, 0.389 and 0.597 in the second, beside the lab's 0.734, 0.419 and 0.581. Both runs end as "needs review": the Uiso of the CO₂ carbon goes negative in some stages, and those stages are held (3 held entries with the background kept, 14 with it refined). With the switch "Hold a guest Uiso the fit puts below zero" on as well, the run with the background refined ends at 2.61 % with θ of 0.685, 0.415 and 0.581 and 1 held entry: the carbons of CO₂ in both cages keep their earlier Uiso (the fit asked for −0.021 ± 0.012 and −0.011 ± 0.016 Å²), and the result still needs review.

</details>

A guest that a fit moves off a special position is counted again at the end of the routine: its site count and occupancy are rewritten so that the pattern and θ stay the same, and the result names the atoms.

## Building a guest molecule

"Molecule builder" in the tree opens a panel where a guest molecule is drawn, optimized and saved into the project, so a guest no longer has to be built in another program and imported as a PDB (`src/molecule/`, `web/src/views/molecule.ts`). It is on wide screens only.

A molecule starts from a SMILES string, from one of the guests, empty, or from a `.pdb`, `.mol`, `.sdf` or `.xyz` file opened with "Open files". A file without bonds gets them from the distances, and the log says when the bond orders had to be guessed. The SMILES reader leaves out stereo marks (`/`, `\` and `@`) and says so in the log, so cis/trans and chirality are checked in the picture. The molecule a new one replaces stays in the undo history. In the picture, the draw tool adds an atom on empty space, a bonded atom by dragging from an atom, changes an atom's element by a click and a bond's order by a click on the bond; the select tool picks atoms, and two, three or four of them give a distance, an angle or a dihedral. "Add hydrogens" fills every open valence. Selected atoms can be deleted or frozen, and undo keeps the last 100 edits. The picture turns with a drag, moves with Shift and a drag, and zooms with the wheel.

A SMILES build shows the embedded 3D structure first; "Optimize" minimizes it under the chosen force field, by default the Universal Force Field (UFF; Rappé et al. 1992), with L-BFGS, up to 2000 steps, frozen atoms kept in place. The picture and an energy trace follow the run at a watchable pace, "Stop" ends it where it is, and "Auto-optimize" starts a run after every edit. The panel shows the energy in kJ/mol and kcal/mol. Atom types, energy and gradient equal those of RDKit 2026.03.1 on 23 guests and other small molecules within the tolerances of `tests/uff_golden.rs` (for PH₃ the types and energy only, since RDKit's own PH₃ gradient disagrees with its energy), and optimized geometries reach RDKit's minimum (`tests/molecule_optimize.rs`). UFF is a generic force field without electrostatics, so its geometries are good starting shapes for a guest and approximate structures: CO₂ comes out with C=O 1.24 Å against the experimental 1.16 Å. The energy is a force-field number, useful for comparing shapes of one molecule rather than as a binding or formation energy.

"Force field" above Optimize chooses UFF, MMFF94 (Halgren 1996) or MMFF94s (Halgren 1999, the variant with planar conjugated nitrogens). UFF stays the default. MMFF94 has charges and a buffered 14-7 van der Waals term and was parameterized on organic molecules (Halgren 1996), so it suits organic guests such as THF, alcohols, amines or ketones. Small inorganic molecules fare worse: under MMFF94, CO₂ comes out with C=O 1.405 Å and N₂ with N≡N 1.46 Å, against 1.24 Å and 1.12 Å under UFF and the experimental 1.16 Å and 1.10 Å. MMFF types H, C, N, O, F, Si, P, S, Cl, Br and I, and the ions MMFF94 defines: Li⁺, Na⁺, K⁺, Mg²⁺, Ca²⁺, Zn²⁺, Fe²⁺, Fe³⁺, Cu⁺, Cu²⁺, F⁻, Cl⁻ and Br⁻. An ion is an atom with no bonds and its charge, entered through SMILES (`[Na+].[Cl-]`, `[Mg+2].O.O`); a metal with bonds, or with another charge, is refused. As in RDKit, no term acts between separate fragments, so an ion gets a type and a charge but no energy, and Optimize leaves it where it is. A molecule with any other element, or with an atom no MMFF typing rule covers (an over-bonded atom, a charge the rules would drop), is refused with a message to use UFF. When no table row exists for a bond, angle, stretch-bend or torsion, MMFF fills it in from its empirical rules, and the panel then names the atoms of those terms and warns that the geometry may be off. This is a partial MMFF94 and MMFF94s implementation: it covers the organic atom types of those elements and refuses the rest (carbocations and carbanions, sulfonium, cyanide, H₂, HF). Atom types, charges, every term's parameters, energy and gradient equal those of RDKit 2026.03.1 on 57 molecules (charged, hypervalent, aromatic, fused and three- and four-membered rings, silanes, siloxanes and every ion among them; `tests/mmff_golden.rs`), and optimized geometries reach RDKit's MMFF minimum (`tests/molecule_optimize_mmff.rs`). Aryl halides, thioethers, esters, phosphorus(V), and silicon in a small ring, double-bonded or bonded to N or S have no golden yet, and on dense polycyclic cages the ring perception can find one ring more than RDKit, which may change an atom type there. SMILES embedding still uses UFF.

"Save as guest" stores the molecule in the project under a name of letters and digits that is not a built-in guest's name; saving under the same name again replaces it. A saved molecule is offered wherever a guest is chosen ("New hydrate phase", placing a guest) and travels in the project file under `molecules`. A project without saved molecules is written byte for byte as before. The molecule can also be exported as `.pdb`, `.mol` or `.xyz`.

## Instrument profile from a standard

The routine `irf` finds Zero, U, V, W, X and Y from the pattern of a line-profile standard such as LaB₆ (`src/refine/irf.rs`). LaB₆ with the cell of SRM 660c is one of the shipped references. In the fit panel choose "Instrument profile (standard)" and the phase that is the standard; that phase is fitted alone and the other phases of the project stay as they are. The panel then shows the width curve (FWHM over 2θ) and "Save .instprm".

The order is fixed: scale, extracted intensities, background, Zero, W, then U V W, X Y, a joint stage of all six, and SH/L only when it lowers Rwp by 1 %. Every stage is a transaction with the gates of the routines, among them a width that stays positive over the whole range. When every width stage was accepted, the profile source becomes `standard`, the project and the saved file carry the note "calibrated on LaB6, <date>", and `quantify` and `structure` hold the profile as they do with an instrument file. With a width stage held the result names that stage, and the source stays what it was. Loading another instrument file or setting a width by hand takes the note away.

Limits. The cell of the standard is fixed; a free cell is refused, and the wavelength can be refined in its place (`Options.free_wavelength`), never both, because they move every peak the same way; the wavelength needs a cubic standard, whose cell has one length. The engine has no sample-displacement term, so Zero is used in both geometries. A pattern with a single reflection holds the profile and says so.

On a simulated LaB₆ pattern the six values equal those of GSAS-II to 1e-4 (Rwp 5.029 against 5.029 %). On the lab's own LaB₆ patterns (`tests/irf_lab.rs`, the patterns stay outside the repository; 3 to 66.5°, seven reflections):

| pattern | Rwp (%) | the lab's Rwp (%) | status | FWHM against the lab's profile, largest gap |
|---|---|---|---|---|
| 2019 | 7.60 | none | needs review, 1 held | 33 % |
| 2022 | 7.09 | 7.03 | stable candidate | 1.6 % |
| 2025 | 8.07 | 7.76 | needs review, 1 held | 2.4 % |

2022 and 2025 give the widths the lab accepted. On the 2019 pattern the lab's own extraction failed, and here the joint stage is held because the Gaussian width would turn negative; that row records what happened and shows no agreement, and its profile is not marked as calibrated.

## Series

A series refines many patterns one after another on one project (`src/refine/series.rs`): its phases, instrument, limits and fit range, with the routine `quantify` or `structure`. In the page the bottom tab "Series" takes several pattern files at once and a pasted list of times, shows one row per pattern (queued, running, its status, or failed with the reason), draws one quantity over time (Rwp, GOF, a weight fraction, a cage occupancy, a cell length) and saves the summary as CSV (a pattern name that a spreadsheet would read as a formula is written with a leading apostrophe). A row shows that pattern's fit in the plot. A row whose peak widths were refined on its own pattern (see [Refinement routines](#refinement-routines-and-checks)) is marked "widths: sample", and the last CSV column, `profile_source`, says it too: such widths can differ from pattern to pattern, so read a trend with that in mind. The project itself is not changed.

`carry: template` starts every pattern from the project, so each row equals a single run of the routine on that pattern. `carry: previous` starts from the scales, cells, occupancies and Uiso of the last pattern in which no value was refused by a gate; a pattern whose stages only did not settle, or whose loop ran to its limit, still counts as such a start. A pattern with a refused value is not one: the pattern after it starts from the last one that was, or from the project while there is none yet. A pattern that cannot be refined is recorded as failed with its reason and the series goes on. A series can be stopped and resumed: the finished rows are kept, the pattern in work is refined again, and the resumed table equals an uninterrupted one. After a stop no further least-squares stage starts; the scale and the intensity extraction that open the next pattern may still report. A fit and a series do not run at the same time.

On a simulated ramp of five patterns (sI with 1.5 to 10 wt % ice) the sI fraction is found within 0.02 in both modes. On the lab's eight in-situ patterns of one formation run (`tests/series_lab.rs`, routine `structure`):

| time (min) | Rwp (%) | sI fraction | held | seconds |
|---|---|---|---|---|
| 0 | 4.13 | 0.045 | 7 | 2 |
| 20 | 5.84 | 0.226 | 21 | 2 |
| 30 | 5.34 | 0.362 | 18 | 1 |
| 48 | 5.14 | 0.553 | 18 | 1 |
| 128 | 2.58 | 0.976 | 15 | 2 |
| 134 | 4.44 | 0.947 | 15 | 1 |
| 152 | 2.45 | 0.988 | 10 | 1 |
| 160 | 1.00 | 0.660 | 12 | 2 |

These are the numbers of the eight single runs. `carry: previous` gives the same table here: every one of these patterns ends with at least one value refused by a gate, so none qualifies as a start for the next. All eight need review; the last pattern has little hydrate signal left and its fraction should be read with that in mind.

What the refusals say about these patterns, by code (116 held entries; 38 of them are stages that did not settle, which the carry rule passes):

- `cage_theta` (39 entries, 20 to 152 min): the large cage of sI asks for an occupancy of 1.00 to 1.04 in every pattern in which the sI atoms are refined. The data put the cage at full, and the fit has nothing that stops it there.
- `occupancy` (6, at 128 and 152 min): with Uiso free, the CO2 carbon of the large cage goes to 1.10 to 1.11.
- `uiso_negative` (13): the CO2 carbon of the small cage goes to −0.0001 to −0.13 Å² between 20 and 134 min, and the host oxygen O1 to −0.004 to −0.006 Å² at 160 min. The patterns do not hold enough to place a displacement on these sites.
- `profile` (4, at 0, 20 and 160 min): the Lorentzian fraction leaves 0 to 1 in the stage after a refused microstrain.
- `microstrain_max` (3, at 0, 20 and 160 min): sI microstrain of 57 000 to 256 000 against the limit of 30 000. With the limit raised to 100 000 or 300 000 the fit is never better and is worse in three of six runs (Rwp 4.13 to 4.22, 5.84 to 8.48, 1.00 to 1.54), so the limit stays.
- `guest_uiso_max` (8): the CO2 carbon of the large cage reaches 0.23 to 0.26 Å² against the limit of 0.2.
- `aborted` (5, at 20 to 48 min): a Lorentzian-fraction stage stopped without an accepted step; no value changed.

Three options answer three of these codes. All are off at first, and the table above is the result with all of them off; they are fields of the options a series or a routine takes (`SeriesOptions.carry_over_aborted`, `Options.full_cage_at_one`, `Options.hold_guest_uiso`). The second and the third have a switch in the fit panel, "Fix a full cage at 1" (`set_full_cage_at_one`) and "Hold a guest Uiso the fit puts below zero" (`set_hold_guest_uiso`), which the structure routine reads in a single fit and in a series; the first has no control in the page.

- `carry_over_aborted` lets `carry: previous` start from a pattern in which a stage stopped without an accepted step. On these eight patterns it changes nothing: every pattern with an `aborted` entry also holds a refused value.
- `full_cage_at_one` handles a cage of one guest that the fit puts above 1 while 1 lies within 3 σ of the fitted value. The stage is undone as before, the cage is then fixed at θ = 1 for the rest of the routine, the stage runs again, and the result carries a note with the value the fit asked for and its σ. A cage further above 1, or one shared by two guests, is refused as before. On the seven patterns in which sI is refined the large cage is fixed, asked for 1.007 ± 0.008 to 1.058 ± 0.035 in the single runs. Every `cage_theta`, `occupancy` and `guest_uiso_max` entry goes, the held entries fall from 116 to 52, Rwp moves by at most 0.03 points and the sI fraction by at most 0.003. One pattern, 152 min, is then left with no refused value, so `carry: previous` acts once: the pattern at 160 min starts from it and ends at Rwp 0.995 % with an sI fraction of 0.671 (0.998 % and 0.657 from the project), with 10 held entries where it had 13. The other patterns still hold the negative Uiso of the CO2 carbon in the small cage, which is the subject of the third option.
- `hold_guest_uiso` handles a guest atom whose Uiso the fit puts below zero while zero lies within 3 σ of the fitted value. The stage is undone as before, the atom then keeps the Uiso it had before that stage for the rest of the routine, together with the Uiso tied to it, the stage runs again, and the result carries a note with the value kept, the fitted value and its σ. A Uiso further below zero, and any negative Uiso of the host, are refused as before. A held Uiso is a value the pattern cannot place, not a measured one, and the note names it. With the full cage fixed as well, the CO2 carbon of the small cage is held on the patterns from 20 to 134 min (asked for −0.002 ± 0.020 to −0.158 ± 0.105 Å²) and its `uiso_negative` entries go; the held entries fall from 52 to 45, Rwp moves by at most 0.004 points and the sI fraction by at most 0.009. Three patterns (128, 134 and 152 min) are then left with no refused value, where one was. The patterns at 20, 30 and 48 min still hold an `aborted` stage, and the one at 160 min, where the fit asks for −19.8 ± 8.8 Å², still ends with a negative Uiso refused. `carry: previous` then starts three patterns from an earlier one (134 min from 128 min, 152 and 160 min from 134 min) and is not the better way here: the pattern at 152 min ends with 16 held entries where it has 1 from the project, and the series with 56 where it has 45.

Limits. One histogram per pattern, constant wavelength. Where two phases overlap strongly, `quantify` refines size and microstrain once more against the structures after the scales, because extracted intensities fit almost any peak width there. On simulated sI with 18, 27 and 37 wt % ice it then reads 0.832, 0.723 and 0.607 for 0.815, 0.725 and 0.622; without that step the last one came out as 0.426.

## Building a phase

"New hydrate phase" in the tree builds a phase from a framework (`src/refine/builder.rs`): sI, sII or sH with guests from the built-in list, each in a cage with its occupancy θ, or the R22 + N₂ templates; TBAB and TBPB are built as they are. The phase comes with its cage groups and the hydrate equations, so it can be fitted at once. Host atoms are those of the shipped reference; the cell may be given within 0.8 to 1.25 times the reference's, with its angles and equal axes kept. Without a pose a molecule sits on the cage centre in the first of 200 seeded orientations that keeps 2.0 Å to the host oxygens (1.5 Å for a hydrogen on O or N).

A request that cannot be built is refused with a sentence that names the reason, and the form shows it on the line it is about: guests of one cage adding up to more than one molecule, a cage the framework lacks, a molecule too large for its cage, a cell outside the range, a name the project already has. Built from the form, sH with Xe and neohexane is refined by `structure` to θ 0.852 and 0.919 on a simulated pattern with 0.85 and 0.92.

## Sites

"Sites" in the inspector of a phase lists where every atom sits (`src/refine/sites.rs`): the number of sites per cell at its position beside the number the project stores, the Wyckoff letter, the site symmetry and, for an atom of a guest, the nearest cage centre with its distance. When a count is not the expected one the table says why in a sentence: a stored count that differs from the position's, an atom a few hundredths of an ångström off a special position, or a molecule on a site of higher symmetry than its own, which means orientational disorder. After a fit, rows whose site changed are marked, for example a guest atom that left the cage centre (2a, 2 sites) for a general position (48l, 48 sites).

Multiplicity, site symmetry and Wyckoff letter equal those of GSAS-II on 113 points of the five space groups in use. Wyckoff letters are listed for those groups (P m -3 n, F d -3 m, P 6/m m m, P -4, P m m a); in another group the table gives the multiplicity and the point group without a letter. Site symmetry is written as a point group without the setting GSAS-II appends.

## Data in and out

These functions are in the Rust crate and the WebAssembly build, and behind the page's commands.

### Detector images

`integrate_image(tif, mask, controls)` turns a 2D detector image into 1D patterns, one per azimuth sector.

- **Image:** a one-channel uncompressed TIFF, in strips or tiles, with 8-, 16- or 32-bit integers or 32-bit floats. `parse_image` reports its size and range.
- **Controls:** a GSAS-II `.imctrl` file, read by `parse_imctrl` as plain values without evaluating anything. Keys the file lacks, such as the pixel size, come from the caller.
- **Mask:** a 1-, 8- or 24-bit `.bmp`, with the ACELAB convention that black pixels are excluded.
- **Method:** a port of GSAS-II's `ImageIntegrate`, with detector tilt and distance, the polarisation and oblique corrections, 2θ binning and interpolation over empty bins. Automatic pixel masking is not included.

Every bin of the synthetic and lab test images matches GSAS-II to 1e-3 or better. A 2880 × 2880 image takes 0.5 s in Node (`tools/image_bench.mjs`).

### Time-of-flight neutrons

`simulate_structure` takes `radiation: "tof"` with the text of a GSAS-II PNT instrument file, `tof_min`, `tof_max` (µs) and `step` (ΔT/T). The peak shape is GSAS-II's back-to-back exponentials with a pseudo-Voigt. A TOF project can also be refined (difC, difA, difB, Zero and the profile terms). Against GSAS-II the patterns of Ih and sI-CH4 differ by an Rwp of 0.0006 % and 0.0002 %. These goldens are synthetic; no measured TOF data was available.

### GSAS-II projects (.gpx)

`parse_gpx(bytes, histogram?)` reads a `.gpx` file and returns `{project, histograms, warnings}`. A `.gpx` is a Python pickle, which can hold code. The reader is a small decoder of its own that only rebuilds plain values and numpy arrays; a global outside GSAS-II's list of safe ones is an error, and nothing from the file is ever run. Parts with no place in the project model, such as background peaks, are left out and listed in `warnings`.

The warnings also name sites whose stored multiplicity differs from the symmetry. GSAS-II miscounts a site that sits 1e-10 from a cell edge, and its occupancies then refer to the wrong number of atoms.

### Exports

| function | result |
|---|---|
| `export_cif(project_json, phase)` | CIF with the standard uncertainties of the last fit |
| `export_csv(project_json)` | position, observed, calculated, background, difference, σ |
| `project_to_json`, `project_from_json` | the whole project, without loss |
| `export_bundle(project_json)` | zip with CIFs, pattern, instrument file, project JSON and `make_gpx.py` |

To get a `.gpx`, unpack the bundle and run `python make_gpx.py` with the Python of a GSAS-II 5 installation. The script sets every value, refine flag, constraint and rigid body, and stops with the name of any parameter GSAS-II does not have. `tools/golden/check_bundle.py` builds nine projects this way and compares Rwp at zero cycles: the largest difference is 0.012 percentage points.

GSAS-II gives all atoms of a rigid body one occupancy. A body whose atoms differ in occupancy, or whose occupancies are refined, is therefore left out of the `.gpx`; its atoms keep their positions and the script says so. Pseudo atoms work only in a process that registers them as the script does.

Standard uncertainties of the cell are written for cubic, tetragonal, orthorhombic and hexagonal cells; the others need covariances that the project does not keep.

## MD structures (.gro)

You can also drop a GROMACS `.gro` file, for example a hydrate box from an MD run. The page computes the PXRD pattern of one frame and adds it as an extra curve, so you can see by diffraction whether the simulated crystal is sI, sII or something else.

**Method:** the periodic box is treated as one large unit cell with no symmetry (a P1 supercell), and every atom becomes one site. The same engine that matches GSAS-II then computes the pattern. Rectangular boxes (3 box values) and triclinic boxes (9 values, such as an sH hexagonal box) are both read.

- **Atoms:** atom names map to H, C, N, O, Ar, Kr or Xe (`OW`, `HW1`, `OICE1`, `C`, `XE`, …). Massless virtual sites such as the TIP4P `MW` charge site are dropped and counted. Any other name is an error that lists the unknown names, so no atom is lost silently.
- **Hydrogens:** included by default, since the MD file has them. A checkbox leaves them out, giving an O-only water framework.
- **Displacement (Uiso):** 0 by default, because a snapshot already holds the atoms' thermal displacements. It can be set from 0 to 0.1 Å².
- **Frames:** one frame at a time, picked from a list when the file holds several.
- **Lattice slider:** scales the box (±3 %), like the reference sliders. A 2×2×2 supercell has its peaks at the same 2θ as the single cell, so you can line it up directly with a reference.
- **Intensity:** a supercell is brighter than one cell, by the number of cells it holds, but the display scaling removes that. Tick marks are drawn only for peaks at least 1/1000 of the strongest one.

**Speed:** the heavy step is the sum over atoms for every reflection. It is computed once per file, frame and hydrogen setting, then reused, so moving a slider only reweights it. The calculation runs in a background worker so the page stays responsive. Measured in the release WebAssembly build (Node, Cu Kα1, 2θ 5–80°):

| box | atoms | first calculation | slider step |
|---|---|---|---|
| sI 2×2×2 | 1 104 | 51 ms | 18 ms |
| sH 2×2×2 | 1 632 | 201 ms | 131 ms |
| sII 2×2×2 | 3 264 | 292 ms | 38 ms |
| sI 4×4×4 | 8 832 | 1.9 s | 76 ms |

A box is refused with a message if it holds more than 50 000 atoms, needs more than 2×10⁶ reflections, or needs more than 3×10⁹ atom-reflection terms (about 4 s, extrapolated from the 1.9 s case). The calculated range follows the loaded pattern, so the fix is a smaller box or a pattern file trimmed to a lower 2θ max. A `.gro` trajectory cut off mid-frame keeps its complete frames.

**Agreement with GSAS-II:** two GenIce sI 2×2×2 boxes were written as P1 CIFs and simulated by GSAS-II 5.10.3 at Cu Kα1, 2θ 5–60°, Uiso 0.01 (`tools/golden/make_golden_md.py`, `fixtures/golden/md/`):

| case | atoms | max d rel. error | max \|F\|² rel. error | Rwp vs GSAS-II (%) |
|---|---|---|---|---|
| sI, empty | 1 104 | 3.2e-10 | 4.6e-6 | 0.0080 |
| sI, CH₄ in all 64 cages | 1 424 | 3.1e-10 | 6.1e-6 | 0.0060 |

As a further check, the symmetric sI-CH4 reference expanded into a 2×2×2 P1 supercell gives exactly 8 times the symmetric pattern (Rwp 4e-12 %), so treating a box as P1 loses nothing.

**Not included:** Debye-equation scattering (amorphous or interface systems). Trajectories are in the next section.

The test structures in `fixtures/md/` come from ClavisCage (same authors) and from GenIce2; see `fixtures/md/PROVENANCE.md`.

## MD thermal link

The engine turns the thermal motion in an MD run into quantities you can compare with a powder pattern. The MD tab at the bottom of the page runs these functions.

**Input:** GROMACS `.trr`, `.xtc` or multi-frame `.gro` trajectories with a `.gro` or `.tpr` topology. Files stay on disk: `web/src/traj-worker.ts` reads an index from the frame headers, then the frames in slices of at most 8 MB. Several replicate files go into one result, with progress messages and cancel.

**Reference:** a project phase of the same framework. The box must be a whole multiple of its cell. The water oxygens give the origin and remove the drift. Guests are assigned to cages, and cage symmetry and molecular symmetry map them onto the guest sites of the phase.

**Method A, displacement parameters (`md_uiso`):** U<sub>ij</sub> is the mean product of displacements about the mean position at each site, over all equivalent cages. Uiso = trace/3 and B = 8π²Uiso. A guest that moves to another site inside its cage (0.6 Å over 20 ps) starts a new stretch, so a hop does not count as vibration. The table gives Uiso, U<sub>ij</sub>, B, the number of samples and the value of each replicate.

**Method B, averaged structure factors (`md_average_f`):** the pattern of |⟨F⟩|², which is what Bragg peaks measure, as opposed to ⟨|F|²⟩. It works in two ways. With a project, the MD guests are averaged and added to the fixed structure factor of the host. Without one, the whole box is averaged.

**In a fit (`apply_md_uiso`):** sets and holds the Uiso of the table. Hydrogens follow their heavy atom where the project ties them and that gives one value. Sites without a counterpart keep their value and are listed in a warning. A table of another framework is an error.

**Agreement with the lab's EtOH60 study** (sI with CO₂ and ethanol, 3×3×3 cells, three replicates of 1 601 frames; `fixtures/golden/md_thermal/`):

| quantity | lab | CLAVISXRD |
|---|---|---|
| Uiso, small-cage CO₂: C, O (Å²) | 0.0260, 0.0580 | 0.0262, 0.0582 |
| Uiso, large-cage CO₂: C, O (Å²) | 0.0720, 0.0990 | 0.0719, 0.0989 |
| Uiso, large-cage ethanol, mean of heavy atoms (Å²) | 0.0487 | 0.0482 |
| Uiso, ethanol CH₃, CH₂, O (Å²) | 0.0537, 0.0376, 0.0549 | 0.0542, 0.0367, 0.0536 |
| Rwp of the averaged pattern, full range (%) | 3.10969 | 3.10985 |
| Rwp, low-angle range (%) | 2.58487 | 2.58539 |
| Rwp, weak range (%) | 1.36879 | 1.36881 |
| Rwp of the off-center model with MD Uiso held (%) | 2.85 | 2.84 |

Each of the 73 values of |⟨F⟩|² agrees to 9e-7 relative. In the weak range, ⟨|F|²⟩ in place of |⟨F⟩|² gives an Rwp higher by 0.112 percentage points. Synthetic harmonic oscillators return their known Uiso to 0.04 %.

The CO₂ rows are independent checks. The ethanol rows are a calibration: the lab's rule for labelling ethanol sites is not documented, and the rule here was picked among 112 with the lab's values in view. It was then fixed and is the same for every case.

The last row refines the two parameters of the lab's own fit, the small-cage occupancy and the CO₂ to ethanol ratio of the large cage. The small-cage occupancy comes out at 0.725 and that of the large-cage CO₂ at 0.445. The lab has 0.734 and 0.466; our fit of its model with its own Uiso gives 0.740 and 0.462.

**Speed** (`tools/traj_bench.mjs`, release WebAssembly, Node 22 on one Mac): a 282 MB (296 million bytes) `.trr` of 6 150 atoms and 2 001 frames is indexed in 0.1 to 1.6 s. Method A on 1 601 of its frames takes 1.1 to 1.7 s with at most 7.9 MB of file data and 28 MB of WebAssembly memory. A cancelled run stops within milliseconds.

**Limits:** classical MD lacks zero-point motion, so it underestimates U at low temperature, and U depends on the box size; no correction is applied. Cages are known for sI, sII and sH in their standard settings; others need their centres given.

The EtOH60 trajectories stay outside the repository. Set `CLAVISXRD_ETOH60` to the package's `collaboration` folder to run the tests that need them; without it they are skipped.

## Build and run

You need Rust with the `wasm32-unknown-unknown` target, wasm-pack and Node.js 20 or later.

```sh
cargo test                                   # engine + golden tests
wasm-pack build --target web --release --out-dir web/pkg
node tools/wasm_smoke.mjs                    # prints "OK 7 references", "OK md" and PASS lines
node tools/md_bench.mjs                      # MD timing table
node tools/fit_bench.mjs                     # refinement timing
node tools/image_bench.mjs                   # image integration timing
node tools/traj_bench.mjs <project> <job.json> <run.trr> <topology.gro> [align.gro]  # trajectory timing
cd web && npm ci && npm test && npm run build
npx vite preview --host 127.0.0.1 --port 4317   # for the bridge, start it with --allow-origin http://127.0.0.1:4317
cd ../bridge && node --test                  # bridge tests, no packages needed
```

`web/pkg/` (the built engine) is checked in so that a host without Rust can build the page. After changing the Rust code, run `cd web && npm run wasm` and commit `web/pkg/` with it.

There is no `npm run dev`. The page's Content-Security-Policy blocks the `<style>` tags that Vite's dev server injects, so use the built page.

`expdata::tests::reads_ra_examples` reads three measured patterns from the local Rietveld_Automation examples in the git-ignored `2026-11-08_PXRD-GSAS-EXPANSION/` folder. On a fresh clone that folder is absent and the test prints a skip line.

`bash scripts/check.sh` runs every check in order: the Rust tests, the fixture check, the WASM smoke test, the web tests and build, and the bridge tests.

### Deploy on Vercel

Import the repository in Vercel and keep the project root at the repository root. `vercel.json` installs and builds inside `web/` and serves `web/dist`; no framework preset or extra setting is needed. The site is static: patterns and fits are computed in the visitor's browser.

The golden fixtures are checked in.

<details>
<summary><b>Regenerating the golden fixtures</b></summary>

You need a GSAS-II 5.10.3 build (see `tools/golden/env.md`) and these commands:

```sh
python tools/golden/make_golden.py
python tools/golden/make_fcj_fixture.py
python tools/golden/gen_tables.py               # needs the local ACELAB plugin installer for pseudo atoms
python tools/golden/make_golden_md.py
python tools/golden/make_golden_aniso.py       # anisotropic Uij (synthetic Pmma, P21/c)
python tools/golden/make_golden_neutron.py     # constant-wavelength neutron (Ih, sI-CH4)
python tools/golden/make_golden_refs.py        # TBAB, TBPB, dry ice
python tools/golden/make_golden_refine.py      # refinements (real cases need the local patterns)
python tools/golden/make_golden_image.py       # image integration (lab images stay local)
python tools/golden/make_golden_tof.py         # time-of-flight neutron
python tools/golden/make_golden_gpx.py         # .gpx reader (lab projects stay local)
python tools/golden/check_bundle.py            # export bundles rebuilt in GSAS-II
python tools/golden/make_golden_md_thermal.py   # MD thermal numbers (needs the local EtOH60 package)
python3 tools/golden/check_fixtures.py         # prints "FIXTURES_OK 33"
```

</details>

## References

- B. H. Toby & R. B. Von Dreele (2013), GSAS-II: the genesis of a modern open-source all purpose crystallography software package, *J. Appl. Cryst.* 46, 544–549. doi:10.1107/S0021889813003531
- D. T. Cromer & D. Liberman (1981), Anomalous dispersion calculations near to and on the long-wavelength side of an absorption edge, *Acta Cryst.* A37, 267–268. doi:10.1107/S0567739481000600
- P. Thompson, D. E. Cox & J. B. Hastings (1987), Rietveld refinement of Debye–Scherrer synchrotron X-ray data from Al2O3, *J. Appl. Cryst.* 20, 79–83. doi:10.1107/S0021889887087090
- L. W. Finger, D. E. Cox & A. P. Jephcoat (1994), A correction for powder diffraction peak asymmetry due to axial divergence, *J. Appl. Cryst.* 27, 892–900. doi:10.1107/S0021889894004218
- Hinuma (2025), *Acta Cryst.* A81, 279. doi:10.1107/S2053273325004620 (displacement parameters from MD)
- Wych et al. (2019), *Struct. Dyn.* 6, 064704. doi:10.1063/1.5132692 (Bragg and diffuse intensity from MD)
- *International Tables for Crystallography* Vol. C, Table 6.1.1.4: X-ray form-factor coefficients, as tabulated in GSAS-II.
- A. K. Rappé, C. J. Casewit, K. S. Colwell, W. A. Goddard III & W. M. Skiff (1992), UFF, a full periodic table force field for molecular mechanics and molecular dynamics simulations, *J. Am. Chem. Soc.* 114, 10024–10035. doi:10.1021/ja00051a040 (the molecule builder's default force field)
- T. A. Halgren (1996), Merck molecular force field. I. Basis, form, scope, parameterization, and performance of MMFF94; II. MMFF94 van der Waals and electrostatic interactions; III. Molecular geometries and vibrational frequencies for MMFF94; IV. Conformational energies and geometries for MMFF94; V. Extension of MMFF94 using experimental data, additional computational data, and empirical rules, *J. Comput. Chem.* 17, 490–519, 520–552, 553–586, 587–615, 616–641. doi:10.1002/(SICI)1096-987X(199604)17:5/6<490::AID-JCC1>3.0.CO;2-P
- T. A. Halgren (1999), MMFF VI. MMFF94s option for energy minimization studies, *J. Comput. Chem.* 20, 720–729. doi:10.1002/(SICI)1096-987X(199905)20:7<720::AID-JCC7>3.0.CO;2-X

## Licence

Apache-2.0 (see `LICENSE`). Ported GSAS-II code and generated GSAS-II data carry the GSAS-II notice. That notice and the provenance of each file are in `NOTICE`.

---

<div align="center">

[Back to top](#clavisxrd) · [Quick start](#quick-start) · [Build and run](#build-and-run) · [Changelog](CHANGELOG.md) · [Bridge](bridge/README.md) · [Licence](LICENSE) · [Notice](NOTICE)

</div>
