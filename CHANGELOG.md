# Changelog

## Unreleased

`web/pkg` is rebuilt for this change with wasm-bindgen 0.2.130 and a standard library compiled from source, because
the build host could not download the wasm32 target; `cd web && npm run wasm` on a normal toolchain replaces it.

- Guests: the built-in list has 199 molecules (8 before): gases and the liquid sII and sH formers, each a rigid
  molecule with its formula and the source of its geometry (`docs/guest-library.md`). The list only saves building a
  common guest by hand; it does not say where a guest belongs, and any molecule goes into any cage. The first eight
  are unchanged. The page lists them with a field to find one by name, title or formula, and `list_guests` returns
  them. A project's own molecule under the name of a built-in one now opens, stands for it and is named in the log.
- Web: a fit runs the checked routine `structure` unless another recipe is chosen ("Automatic: structure, checked",
  first in the list): background and profile, phase fractions, then occupancies, Uiso and host positions, each step
  kept only inside its limits, with a verdict. Before, the staged recipe was the default, which has no verdict. The
  other recipes are there for setting the steps by hand. A time-of-flight pattern still starts with the staged recipe.
- Engine and web: `export_powder_cif` saves the refinement as one powder CIF: the measured, calculated and background
  pattern with Rp, Rwp, Rexp and GOF, and per phase the structure with uncertainties, weight fraction, Bragg R factors
  and reflections (data names as in GSAS-II's CIF export). `export_reflections` saves the reflections with observed
  and calculated |F|² as CSV. The results file has RF and RF² per phase, as GSAS-II defines them.
- Tools and docs: `tools/lab_data.py` puts the lab's measured patterns where the tests read them and checks their
  hashes; `docs/validation.md` has the comparison with the lab's script and manual refinements on them.
- Engine: host water is found by element, not by the literal type strings `O`, `H` and `D`. A CIF that types its
  atoms `O2-`, `O-2`, `OW`, `H1+` or `2H` now gives the same host, hydration number, weight fractions and search wall.
  Before, such a file gave 0 host oxygens and a hydration number of -0.0 with no warning. A hydrate phase with no
  host water now warns and has no hydration row. The web side reads type symbols the same way.
- Engine: `place_guest` and `apply_pose` stop when the tabulated cage centre is within 3.0 Å of a framework oxygen (a
  host in another origin setting; an oxygen counts as framework when it has two or more oxygens at 2.4 to 3.1 Å, so
  the oxygen of a guest that a CIF brought along does not). Before, Xe went onto a host oxygen of such a host with no
  error.
- Engine and web: a guest that touches the host is placed all the same and the log warns, naming the atom and the
  distance; `guest_contact` gives the sentence and `guest_clearance` the distances. This also holds for a new hydrate
  phase: a molecule too large for its cage was refused before and is now built in the orientation that comes nearest
  to fitting. Where a guest goes is the user's choice. The pose search still needs a start that keeps clear.
- Engine: when a fit moved a guest Uiso above its limit and the block ended held or tied, the result names the cage
  and the limit and says that θ of that cage is not reliable. The default limit and the tie between cages are as
  before.
- Engine and web: `apply_md_uiso` takes a mode. `hold` (the default, as before) fixes the guest Uiso at the MD
  values, so that the occupancy is refined against them. `limit` refines each within a window around its MD value
  (±50 % unless `width` says otherwise). `start` only sets the values. The MD panel has the choice beside "Apply";
  only held values are marked "MD" in the results file. `release_md_uiso` takes an application back.
- Engine: a result warns that σ may be too small when the joint Hessian failed or left values out.
- Web: `export_results` saves the results as CSV, JSON or Markdown: R factors, cells, weight fractions, θ ± σ, Uiso
  with its source, hydration numbers, the verdict, every held gate, and what the fit was run with (version, routine,
  switches, limits, pose-search seed, wavelength, range, file). `get_results` returns the same report.
- Web: a series runs with the same switches as a single fit. Before, it dropped "orientation" and "refine
  background". `series_run` takes `carry_over_aborted`.
- Web: command arguments honour `exclusiveMinimum` and `exclusiveMaximum`.

## 0.1.18 (2026-12-26)

- Engine and web: a series row says when its peak widths came from its own pattern and not from an instrument file. The
  Series tab marks the row and says what to check, `series_run` returns `profile_source` per row, and the CSV has it as
  its last column.
- Web: a stage that was undone reads "undone" in the progress line and has a dash for its Rwp and GOF in the stage
  tables. Before, all of them showed NaN.

## 0.1.17 (2026-12-25)

- Engine: `identify`, `quantify` and `structure` no longer stop when a default fit left the instrument widths below
  zero. They take the widths from the sample, as the error used to ask for by hand, and say so in the result; the
  project's profile source then reads "This sample". Loading an instrument file sets it back to the file. A profile
  calibrated on a standard is still never replaced.
- Engine: a routine that starts with the histogram scale at its floor gives the result it gives from an ordinary
  scale. Before, `identify` stopped and `quantify` could end far off: Rwp 19.9 % in place of 7.0 % on a synthetic
  pattern.
- Web: a sample chosen while the engine is still loading opens as soon as it is ready, and the empty plot says so.
  Before, the button did nothing.

## 0.1.16 (2026-12-24)

- Engine: fits are faster with the same results. As WebAssembly in Node the staged recipe takes 0.5 s on the synthetic
  sI pattern (1.5 s before), and on the simulated sI + ice pattern `identify` takes 0.8 s, `quantify` 1.0 s and
  `structure` 2.2 s (6.7, 8.1 and 11.3 s before).
- Engine: `identify`, `quantify` and `structure` can follow a fit that ended with a cage slightly above 1 or a negative
  Uiso. The gates now ask whether the run made such a value worse; before, every stage was refused with "nothing could
  be refined". When no stage passes, the error names the gate that refused most of them and what to do. A fit that
  left the instrument widths below zero is still refused: set the profile source to the sample, or load a calibrated
  instrument file.
- Engine and web: a new phase starts with a Gaussian microstrain. The Lorentzian one drove the instrument's own width
  below zero, and a LaB₆ standard added on the page could not be calibrated. The cages of a built-in reference start
  at 1 at most; rounding had put some at 1.0008. A fit can settle elsewhere from the new start, mostly where a phase is
  present only in traces: on one lab pattern with 0.4 wt % ice the staged recipe ends at Rwp 5.10 % (4.87 % before).
- Engine: a placed guest brings its own hydrate constraints, so it refines as one molecule, and a guest that would
  bring a cage above one molecule is refused with the way out.
- Engine and web: a cage that ends above 1 by more than its σ is marked, the Results tab says what to check, and a
  routine ends as `needs_review`. The value is shown as refined.
- Engine and web: the θ and hydration number of a phase whose atoms were kept fixed are shown as not refined, without
  a σ, and a series leaves its θ out.
- Web: placing a guest with replace says how many atoms it took out, and warns when it found none while other guest
  atoms are left. The box starts ticked when the cages already hold something.
- Web: the browser asks before you leave the page with changes that are not saved as a project.

## 0.1.15 (2026-12-11)

- Engine and web: the pose search can start from the pose a guest has now (`SearchOptions.start`, `search_pose` with
  `start: "current"`, "Search from here" in the Inspector, a Start choice in the Poses tab). Every restart begins at
  that pose, the radius is the largest move from it, and no pose comes back worse than it, so a pose from MD or a
  fit can be checked against the pattern. The search from the cage centre is unchanged and stays the default. The
  README says when to use MD, the search, or both, and in what order.
- Web: the tour has a stop for it after the fit. One button puts THF into the large cages of the sII THF sample, fits
  and searches from there; the poses show in the Poses tab.
- Engine: placing a guest with `replace` also takes out the guest a built-in reference brought into that cage, such
  as the disordered THF ring of sII THF, which sits around the cage centre rather than on it. Before, the new THF
  went in beside it, and a fit drove its θ far above 1.

## 0.1.14 (2026-12-08)

- Web: the Agent link tab offers Claude Code, Codex CLI, Antigravity CLI and OpenCode with their logos, the line (or
  `opencode.json`) that adds CLAVISXRD to the one chosen, each checked with that CLI, and a demo of it linking with
  the page and running a fit. The demo is re-created from a real session: the commands, arguments and the page's
  answers are verbatim and the screens are the page's own; the agent's words are written for it, and it says so.
  "How it works" opens a guide in five steps: how the parts connect, adding, linking (with Chrome's local-network
  prompt), the session's calls word for word, and every command an agent may or may not run. A failed pairing is
  explained in the panel. The times of recent calls follow the page's language.
- Bridge 0.2.2: `add_file {path}` lets the agent add one of your files to the page: from the folder the agent CLI
  was started in, never a hidden file, another folder, a type the page cannot open or a file over 256 MB. The page
  shows the path and the size and asks before each file; the file is fetched once from `GET /file/<id>` and goes to
  the page's files, from which the agent opens it. `/pair` answers `files: true`, and a page linked to an older
  bridge does not offer the command.
- Bridge 0.2.1: `--help` and the README give the Antigravity CLI and OpenCode lines.
- Web: a molecule builder for guests. Start from SMILES, a guest, an empty molecule or a `.pdb`, `.mol`,
  `.sdf` or `.xyz` file; draw and edit atoms and bonds in a turnable picture, measure distances, angles and
  dihedrals, add hydrogens, freeze atoms, and optimize the geometry under UFF (checked against RDKit
  2026.03.1), with Stop and Auto-optimize. "Save as guest" keeps the molecule in the project, where the phase
  builder and guest placement offer it; it exports as `.pdb`, `.mol` or `.xyz`. Wide screens only.
- Engine: `src/molecule/` (bonded structures, bond perception, file readers and writers, a SMILES reader,
  UFF and L-BFGS) and project field `molecules`. A project without saved molecules is byte-identical to
  0.1.13.
- Molecule builder: a force-field choice, UFF (default), MMFF94 or MMFF94s, for Optimize and the energy
  readout. MMFF94 and MMFF94s are a partial implementation: the organic atom types of H, C, N, O, F, Si, P,
  S, Cl, Br and I, and the ions MMFF94 defines (Li⁺, Na⁺, K⁺, Mg²⁺, Ca²⁺, Zn²⁺, Fe²⁺, Fe³⁺, Cu⁺, Cu²⁺, F⁻,
  Cl⁻, Br⁻), checked against RDKit 2026.03.1 on 57 molecules; other elements, and atoms no MMFF rule
  covers, are refused with a pointer to UFF. Terms whose parameters come from MMFF's empirical rules are
  named in a warning. As in RDKit, no term acts between separate fragments, so an ion carries no energy.
  SMILES embedding stays UFF. Agent commands: `molecule_force_field {force_field}`, and
  `molecule_optimize` takes `force_field` and returns `force_field` and `estimated`.
- Web: a ribbon above the workspace with the commands in tabs that follow the work (File, Phases, Fit, Analyze,
  Export, View), built from the same commands as the palette; the chosen tab folds to its tabs and is kept with the
  layout. The workspace now ends within the window below whatever stands above it. Agent command `show_view` takes
  `ribbon` and `ribbonOpen`.
- Molecule builder: the builder knows Li, Na, K, Mg, Ca, Fe, Cu and Zn. SMILES such as `[Na+].[Cl-]` read,
  UFF takes them, and they take no bond: bond perception leaves them out and the editor refuses one.

- Web: Agent link replaces the in-page agent. The agent CLI you already use (`claude`, `codex` or any MCP
  client) runs the page's commands over MCP through `clavisxrd-bridge mcp`, paired with a code; the page lists
  its recent calls. The in-page chat, API keys, sign-ins and provider hosts are removed, and the page's CSP now
  allows only the page and 127.0.0.1.
- Web: the ribbon buttons are outlined, the first step of each tab is drawn larger, Fit starts with Run fit,
  View with Reset zoom, and the empty plot and results offer their next action.
- Bridge 0.2.0: the `mcp` subcommand, an MCP server on stdio linked to the page on 127.0.0.1; the chat mode
  (`/chat`, `--agent`, `--command`) is removed.

## 0.1.13 (2026-12-01)

- Web, series: "Add patterns" takes the files it can read and names the others in the series panel and in the
  log, where one unreadable file used to refuse the whole selection. A file that is in the series already is
  left out the same way. With nothing readable, or with a list of times to match, it is still an error.
- Web: a file that cannot be opened is written to the log once, not twice.

## 0.1.12 (2026-12-01)

- Engine: `Options.hold_guest_uiso`, off at first, so that every result with it off is byte-identical to
  0.1.11. When a fit puts the Uiso of a guest atom below zero and zero lies within 3 σ of the fitted value,
  the stage is undone, the atom keeps the Uiso it had before that stage for the rest of the routine, with the
  Uiso tied to it, the stage runs again, and the result carries a note with the value kept, the fitted value
  and its σ. A Uiso further below zero and any negative Uiso of the host are refused as before. On the lab's
  eight in-situ patterns, with the full cage fixed as well, the held entries go from 52 to 45 and three
  patterns end without a refused value where one did; `carry: previous` then starts three patterns from an
  earlier one and is still not the better way (56 held entries). On EtOH60 from the searched start with the
  background refined the held entries go from 14 to 1. The README has the numbers. A held Uiso has no σ in
  the result and takes no part in the σ of the other values.
- Web, fit panel: the switch "Hold a guest Uiso the fit puts below zero" (`set_hold_guest_uiso`, off at first)
  sets that option for the structure routine, in a single fit and in a series; changing it starts a series
  anew.
- Tests: a retry of a stage that is refused again leaves nothing of the cage fix or of the Uiso hold; a stage
  that has nothing left to refine after a cage was fixed keeps the fix.
- Documents: the bridge is on npm; the README, the bridge's README and the Agent panel start it with
  `npx clavisxrd-bridge`.

## 0.1.11 (2026-11-30)

- Engine, series: two options, both off at first, so that every result with them off is byte-identical to 0.1.10.
  `Options.full_cage_at_one` fixes a cage of one guest at θ = 1 when the fit asks for more and 1 lies within
  3 σ of the asked value, runs the stage again and leaves a note with the asked value; a cage further above 1
  is refused as before. `SeriesOptions.carry_over_aborted` lets `carry: previous` start from a pattern in which
  a stage stopped without an accepted step. On the lab's eight in-situ patterns the first option takes the held
  entries from 116 to 52 and lets the carry act once (160 min starts from 152 min); the second changes nothing
  there. The README has the numbers.
- Web, fit panel: the switch "Fix a full cage at 1" (`set_full_cage_at_one`, off at first) sets that option for
  the structure routine, in a single fit and in a series; changing it starts a series anew.
- Tests: EtOH60 from the searched start ends at 5.05 % with the background kept and at 2.60 % with its terms
  refined, beside the hand refinement's 2.85 %; both runs need review.
- Web: a disabled control points to its reason with `aria-describedby`. The toolbar shows the reason of
  "Run fit" as text on screens of 1440 px and wider, and the plot head says why the scale is fixed in the
  background view. The plot keeps its place when the line appears.
- Bridge: the package carries its `LICENSE`, and `repository`, `homepage` and `bugs` in its manifest. The only
  page that may connect by default is `https://clavisxrd.vercel.app`; a local preview needs
  `--allow-origin http://127.0.0.1:4317`.

## 0.1.10 (2026-11-30)

- Engine, speed: the profile of a reflection, the structure-factor term of an atom and the background are kept
  between two pattern calculations while the values they depend on are the same to the last bit. Every result
  is byte-identical to 0.1.9. On the simulated sI + ice pattern the routines take 6.5 s (`identify`), 7.8 s
  (`quantify`) and 10.9 s (`structure`) as WebAssembly in Node, where 0.1.9 took 14.8, 17.1 and 55.0 s; natively
  the structure routine takes 3.9 s (19.8 s before) and about 19 s on the lab's TBPB case (213.5 s before).
- Engine, series: the cell of a phase with a few percent of the Bragg intensity that does not settle on its own
  leaves a note and no held entry; its values are the last accepted ones, as before. Of the 117 held entries of
  the lab's eight in-situ patterns this ends one. The others are values the data refuse (a large cage of sI
  asked past full, a negative Uiso, a microstrain past its limit), described in the README; every pattern still
  needs review and `carry: previous` still acts on none of them.
- Web, plot: a logarithmic axis has ticks at 1, 2 and 5 times each power of ten and labels only where the pattern
  has intensities; the cumulative χ² axis runs from 0 to 1. The keys `w`, `X` and `b` do nothing before a fit.
  In the background view the scale control is shown as linear and cannot be changed. Shift-drag stops at the
  ends of the data and ends when the button is released outside the window.
- Web, covariance: at most 60 values are drawn, with a line that says how many are left to the CSV, which keeps
  all of them.
- Web, layout: nothing is stored from a screen narrower than 768 px, and a wide screen gets its own tabs back
  after a phone-sized visit; the splitters report their size after `reset_layout`.

## 0.1.9 (2026-11-30)

- Engine: the width stages that `quantify` runs against the structures (`R03_…`) leave out a phase with a few
  percent of the intensity also when the profile is taken from the sample. A size these stages cannot settle
  is noted and no longer held, as in the Le Bail part, and a stage that settles in the second round ends what
  the first round held of it. No refined value changes; a result that was "needs review" for these entries
  alone is now a stable candidate, and such a pattern can be carried from in a series.

## 0.1.8 (2026-11-30)

- Engine: `quantify` refines size and microstrain once more against the structures when the project has two or
  more phases (stages `R03_…`). Extracted intensities accept almost any peak width where phases overlap; on
  simulated sI with 18, 27 and 37 wt % ice the fractions are now within 0.02 (the last read 0.426 for 0.622).
  Series and single runs of `quantify` on two-phase patterns give other numbers than 0.1.7 for this reason.
- Engine: a series with `carry: previous` also starts from a pattern whose loop ran to its limit; a block the
  loop settles ends its held entries from before the loop. A value refused by a gate still blocks the carry, and
  the lab's eight in-situ patterns still give the same table under both carries.
- Engine: a background update that is reverted is logged as not adopted. The time left of a routine counts its
  parts.
- WASM: the fit result carries `r_exp` (Rwp / GOF), `chi2` (GOF²) and `correlation` (names, values, σ and the
  matrix of the last stage, up to 200 values).
- Web: plot with a linear, square-root or logarithmic intensity axis, the difference as obs − calc or divided by
  σ, the cumulative χ², a readout at the pointer with hkl and d over a tick, shift-drag to move the range, the
  single keys `n s q t w X b`, and two more colour sets (`set_plot_scale`, `set_plot_diff`,
  `toggle_cumulative_chi2`, `set_plot_preset`).
- Web: Results open with Rwp, Rp, Rexp, χ² and GOF and their definitions; the bottom tab Covariance shows the
  correlation matrix with Save CSV (`show_covariance`, `export_covariance`); the pattern's inspector is grouped
  as Limits, Background, Instrument Parameters and Sample Parameters; held, gate and the two statuses are
  explained where they appear.
- Web: panel sizes and the chosen tabs are kept between visits (`reset_layout`).

## 0.1.7 (2026-11-29)

- Web: the switch "Refine background with the structure" in the fit panel for the structure routine
  (`set_refine_background`), off at first; the result notes that the background was refined.
- The working name of the lab's driver script left tests, fixtures, tools and two strings that reached the page
  (`tests/robust_lab.rs`, `tests/guests_lab.rs`, `fixtures/golden/lab/`).

## 0.1.6 (2026-11-29)

- Engine: the instrument profile from a standard (`refine::irf`, routine `irf`). Zero, U, V, W, X and Y from the
  pattern of LaB6 or another standard as the only phase, in a fixed order of checked stages; the profile is then
  marked `standard` with a note "calibrated on LaB6, <date>" that the `.instprm` file carries, and the other
  routines hold it. The wavelength may be refined in place of the cell. LaB6 (SRM 660c cell) is a shipped reference.
- Engine: series (`refine::series`). Patterns refined one after another on one template with `quantify` or
  `structure`, starting each from the template or from the last pattern without a refused value; a pattern that
  fails is recorded and the series goes on; the state can be saved and resumed with the same rows; a CSV summary
  whose text cells cannot be read as formulas. A profile is marked as calibrated only when no width stage was held.
- Engine: phase builder (`refine::builder`). sI, sII or sH with guests per cage and θ, or the R22 + N2 templates,
  and the semiclathrates as they are, with cage groups and equations; refusals name their reason.
- Engine: site table (`refine::sites`). Sites per cell, Wyckoff letter and site symmetry of every atom, the cause
  when a count is not the expected one, the nearest cage centre of a guest atom, and what a fit changed.
- Engine: a hydrogen bonded to O or N may come within 1.5 Å of a host oxygen (2.0 Å for every other atom), in the
  pose search and in the contact gate alike. A guest moved off a special position by the orientation stages is
  counted again at the end of the routine, with the pattern and θ unchanged.
- Engine: `Options.refine_background` (off by default) lets the structure routine refine the background terms
  with the scales once before its loop.
- WASM: `series_create`, `series_resume`, `series_run` (one pattern per call), `series_cancel`,
  `series_stamp`, `series_state`, `series_csv`, `build_structure`, `site_report`, `profile_widths`. The fit
  worker runs a series, stamps every stage with the time so far and the time left, and refuses a second job.
- Page: a bottom tab "Series" (several pattern files at once, pasted times, run, stop and resume, a row per
  pattern, one quantity over time, CSV, a row's fit in the plot); the routine "Instrument profile (standard)" in
  the fit panel with the width curve and "Save .instprm"; a progress line with the stage, Rwp, GOF, time so far
  and time left; "New hydrate phase" in the tree with a form whose refusals stand on their line; a "Sites" table
  in the inspector of a phase. None of this is offered on phones.
- Lab record (README): the profiles of the lab's 2022 and 2025 LaB6 patterns agree with the ones the lab accepted
  (FWHM within 2.4 %); the eight in-situ patterns of one run keep their single-run numbers in a series; the
  5 % of the routine on EtOH60 against 2.85 % by hand is the background (about 2.1 points) and the guest
  positions (0.2 to 0.4).

## 0.1.5 (2026-11-29)

- The tour goes all the way to a finished fit: it loads the sample pattern, adds sII THF as a phase and runs the
  staged recipe, each with one button, and the results stop shows that fit.
- Engine: guest molecules (`refine::guests`). A molecule from PDB text or the built-in list (CH4, CO2, N2, THF, R22,
  EtOH, Xe, neohexane) is placed at a cage centre of sI, sII or sH as one rigid body with occupancy θ·cages/m, moved
  to another pose, or taken out again. Cage groups may name their guest.
- Engine: two guests may share a cage. `guests::hypothesis` builds the `SC_only`, `SC_LC` and `pure` models;
  a cage marked full gets the equation Σθ = 1, and the occupancy report adds the cage sum with its σ. A free sum that
  passes one molecule per cage is rejected as `cage_sum`, naming the cage and both guests. Blocks may name one guest
  (`guest_occ@0/LC/N2`), and a guest Uiso limit is judged on the atoms of the block's cage and guest only. The checked
  routines no longer refuse such a project; they take the shared cage one guest at a time.
- Engine: structure H with its three cages runs through the checked routines. A cage marked full with one guest
  alone in it (neohexane in the large cage) keeps θ = 1 and gets no occupancy stage.
- Engine: pose search (`refine::search`). Monte Carlo with simulated annealing over the offset from the cage centre
  and the orientation of a guest, scored by Rwp with the scales solved at every pose; seeded, so a run repeats; a
  stopped run keeps its best pose; symmetry-equivalent poses are listed once; no pose brings a guest atom within
  2.0 Å of a host oxygen. A list of orientations can be scored instead.
- Engine: the structure routine can refine the origin and the orientation of guest molecules
  (`Options.refine_orientation`, off by default; blocks `guest_origin`, `guest_rot`). A stage that moves a guest atom
  more than `guest_shift_max` (1.0 Å) from its start or within 2.0 Å of a host oxygen is undone and held.
- MD: the typical pose of a guest in its cage from a trajectory (`md_thermal::pose`): the medoid of the molecule's
  poses, with their spread and the share that lies near it; a guest without a preferred pose is said to rotate freely.
- WASM: `guest_molecules`, `guest_from_pdb`, `place_guest`, `remove_guest`, `guest_hypothesis`, `guest_pose`,
  `apply_pose`, the pose search as a session (`guest_search_create`, `_run` in chunks, `_cancel`, `_result`) and
  `md_pose`. The page runs the search in a worker of its own, ten moves at a time, so a stop is seen at once.
- Page: a "Guests" block in the inspector of a phase with a framework. Add a molecule to a cage with its θ, take one
  out, or build the R22 + N2 models; choose where each guest starts (cage centre, search, or from the MD
  trajectories). A new bottom tab "Poses" shows the search with its seed, progress and stop, the ranked poses and
  the MD poses, each with "Use this pose"; a search leaves the project as it is and undo takes a used pose back. The
  structure routine has a switch "Refine guest orientation", and the limits table a row for the guest atom shift.
  Results name the guest of each cage and the sum of a shared cage. None of this is offered on phones.
- Lab record (README, "Guest models and start positions"): on the lab's EtOH60 model the searched start ends at Rwp
  5.05 %, the MD start at 5.26 % and the cage centre at 5.30 %, with occupancies that differ by more than their σ.
- Fixed before release: a pose applied to a guest now updates the occupancy tie rows to the new site
  multiplicities; a guest left alone in a cage it shared is free to refine; a PDB reads the element from the name
  columns, stops at the first model and takes at most 200 atoms.
- README: the rule for minor phases (cell, size and microstrain fixed below 3 % of the Bragg intensity; atoms fixed
  below a weight fraction of 0.10).

## 0.1.4 (2026-11-29)

Refinement that checks itself, after the lab's own GSAS-II driver script.

- Three checked routines beside the staged recipe: **identify** (Le Bail fit, peaks the phases do not explain),
  **quantify** (weight fractions) and **structure** (guest occupancy, Uiso and host positions too). Each stage is kept
  only when it passes its gates; otherwise it is undone and its block is held with the reason.
- Limits for guest Uiso, host Uiso, microstrain, crystallite size and host shift, kept in the project and editable.
  No value is clipped to pass a limit.
- A status with every routine result: `stable_candidate` or `needs_review`, with held blocks, warnings and notes.
- Background set from the pattern (Bragg-aware, with broad humps as background peaks) and checked against the fitted
  model; a background-check plot beside the fit plot.
- Le Bail intensity extraction, a non-negative least-squares start for the phase scales, crystallite size,
  microstrain and their Lorentzian fractions as refinable blocks.
- A profile derived from the sample when no instrument calibration exists, marked as not transferable; the
  instrument values can be saved as a GSAS-II `.instprm` file.
- Progress by part with the time left; a stopped routine keeps what it had accepted.
- `.gpx` projects: background peaks and the size and microstrain mixing flags are read and written.

## 0.1.3 (2026-11-26)

- A B (Å²) column, B = 8π²·Uiso, beside Uiso in the parameter, structure and MD tables; with σ after a fit.

## 0.1.2 (2026-11-26)

- Agent panel: ChatGPT through the local bridge, which runs your own `codex` (signed in with `codex login`) with
  only the page's commands: `clavisxrd-bridge --agent codex`.
- Bridge: `--agent` and `--command`; a command given by a relative path now starts.
- A smaller footer, and no "files stay in this browser" line in the status bar or the tour.

## 0.1.1 (2026-11-26)

- Agent panel: nine more APIs with your own key (Google Gemini, OpenRouter, Hugging Face, Mistral, DeepSeek, Groq,
  Together AI, Fireworks AI, Moonshot), sign-in with OpenRouter or Hugging Face, the sign-ins of your own `opencode`
  (ChatGPT, GitHub Copilot, xAI and others), and a model server on your computer.
- Keeping a key until the tab is closed is now a choice per provider.

## 0.1.0 (2026-11-26)

First release: a powder-diffraction engine matched to GSAS-II 5.10.3, and a browser workspace around it.

### Engine (Rust and WebAssembly)

- Patterns of clathrate hydrates and any CIF: X-ray (Cu Kα1, Kα1+Kα2, any wavelength), constant-wavelength and
  time-of-flight neutrons, isotropic and anisotropic displacement parameters.
- Seven references: sI CH4, sII THF, sH Xe + neohexane, ice Ih, TBAB and TBPB semiclathrates, dry ice.
- Rietveld refinement: GSAS-II least squares, constraints, rigid bodies, pseudo atoms, the staged `hydrate_default`
  recipe, cage occupancy θ ± σ, hydration number and weight fractions.
- Detector images: TIFF, `.imctrl`, `.bmp` masks, integration by azimuth sector.
- GSAS-II projects: a safe `.gpx` reader, and an export bundle that rebuilds a `.gpx` with GSAS-II.
- Exports: CIF with uncertainties, CSV, project JSON (`clavisxrd.project/v1`).
- MD: `.gro` boxes as P1 supercells, `.trr`, `.xtc` and `.gro` trajectories, Uiso and U<sub>ij</sub> per site,
  frame-averaged structure factors, MD Uiso held in a fit.

### Workspace (web)

- Project tree, plot with difference and reflection rows, inspector, parameter table, fit panel, results and log.
- One typed command list behind the buttons, the Ctrl+K palette and the agent; undo and redo; a question before
  anything is lost.
- Fits run in a worker with live curves and cancel; full-atom and pseudo-atom models are compared side by side.
- Agent panel: Anthropic, OpenAI or xAI with your own key, your own `claude` through the local bridge, or
  `opencode serve`.
- English and Korean, day and night, phone view for looking and comparing, guided tour, figure export.

### Bridge (`bridge/`)

- `clavisxrd-bridge`: pairing code, Origin and Host checks, 127.0.0.1 only, no dependencies. Not published to npm yet.
