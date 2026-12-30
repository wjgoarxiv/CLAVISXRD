# Built-in guest molecules

The engine places a guest as a rigid molecule: a list of elements and Cartesian coordinates about the centre of mass. The built-in list holds 199 such molecules so that a common guest does not have to be built by hand. It is a convenience and nothing more:

- An entry has a name, a title, a sum formula, the coordinates, and a line on where the coordinates come from. It does not say which structure or cage the molecule forms or occupies. That is the user's choice, and any molecule can be placed in any cage of sI, sII or sH.
- A molecule that is not listed is made in the molecule builder from a SMILES string or a structure file and saved in the project. It is then used exactly like a built-in one.
- A project's own molecule under the name of a built-in one stands for it, so a project keeps its geometry when the list grows.
- Lattice constants do not come from the list. A phase starts from the cell of its framework's reference structure (or the cell the user gives), and the fit scans and refines it.

A guest starts on the cage centre in the orientation of the list. The position and orientation can then be refined, searched (Monte Carlo pose search) or taken from an MD trajectory.

## Where the geometries come from

- The first eight (CH4, CO2, N2, THF, R22, EtOH, Xe, NH) are as they were: from the reference structures, the lab's files, or built by hand. Their coordinates are unchanged.
- 22 small molecules are built from experimental gas-phase bond lengths and angles (NIST CCCBDB and WebBook); the source is in each entry.
- 169 molecules are built from their SMILES with RDKit: ETKDGv3 with seed 7, 30 conformers, MMFF94 (UFF where MMFF94 has no parameters), the conformer of lowest energy. For 8 of them the heavy-atom bond lengths and angles are pinned to measured values.

The file is `fixtures/structures/guests.json`, written by `tools/golden/make_guest_library.py` from `tools/golden/guest_catalogue.json`. To add a molecule, add a line to the catalogue (name, title, formula, SMILES) and run the script.

What to keep in mind:

- A flexible molecule is listed in one conformer, the one of lowest force-field energy in the gas phase. In a cage it may take another. Build the conformer you want in the molecule builder when that matters.
- The RDKit geometries are force-field geometries. Bond lengths are typically within 0.01 to 0.02 Å of experiment, which is below what a powder pattern resolves for a guest.
- The coordinates of N2, CH4 and R22 are those of the first version of the list and differ slightly from gas-phase experiment; they were left as they are so that existing projects and tests give the same numbers.

## Tests

- `tests/guests_place.rs`: every molecule is a sound rigid body (bonded distances, centre of mass, size).
- `tests/guests_library.rs`: the file holds molecules with formula and source and no other key; a project molecule under a built-in name comes first.
- `tests/guests_library_fit.rs`: a synthetic fit per molecule (the hydrate from the builder, a noisy pattern from the forward model, the `structure` routine from a displaced occupancy). The framework used there is the first of sI, sII, sH whose large cage takes the molecule; that is a choice of the test and no statement about the real hydrate.

## The list

| Name | Title | Formula | Atoms | Geometry |
|---|---|---|---|---|
| CH4 | methane | CH4 | 5 | as before (reference structure, lab file or built by hand) |
| CO2 | carbon dioxide | CO2 | 3 | as before (reference structure, lab file or built by hand) |
| N2 | nitrogen | N2 | 2 | as before (reference structure, lab file or built by hand) |
| THF | tetrahydrofuran | C4H8O | 13 | as before (reference structure, lab file or built by hand) |
| R22 | chlorodifluoromethane | CHClF2 | 5 | as before (reference structure, lab file or built by hand) |
| EtOH | ethanol | C2H6O | 9 | as before (reference structure, lab file or built by hand) |
| Xe | xenon | Xe | 1 | as before (reference structure, lab file or built by hand) |
| NH | neohexane | C6H14 | 20 | as before (reference structure, lab file or built by hand) |
| H2 | hydrogen | H2 | 2 | experimental gas-phase geometry |
| Ar | argon | Ar | 1 | experimental gas-phase geometry |
| H2S | hydrogen sulfide | H2S | 3 | experimental gas-phase geometry |
| Kr | krypton | Kr | 1 | experimental gas-phase geometry |
| Ne | neon | Ne | 1 | experimental gas-phase geometry |
| BrCl | bromine chloride | BrCl | 2 | experimental gas-phase geometry |
| C2H2 | acetylene (ethyne) | C2H2 | 4 | experimental gas-phase geometry |
| C2H4 | ethylene | C2H4 | 6 | RDKit conformer |
| C2H6 | ethane | C2H6 | 8 | RDKit conformer, heavy-atom bonds and angles pinned to experiment |
| CH3Br | bromomethane (methyl bromide) | CH3Br | 5 | experimental gas-phase geometry |
| CH3Cl | chloromethane (methyl chloride) | CH3Cl | 5 | experimental gas-phase geometry |
| CH3F | fluoromethane (methyl fluoride, HFC-41) | CH3F | 5 | experimental gas-phase geometry |
| CH3I | iodomethane | CH3I | 5 | experimental gas-phase geometry |
| CH3SH | methanethiol (methyl mercaptan) | CH4S | 6 | experimental gas-phase geometry |
| Cl2 | chlorine | Cl2 | 2 | experimental gas-phase geometry |
| CO | carbon monoxide | CO | 2 | experimental gas-phase geometry |
| NO | nitric oxide | NO | 2 | experimental gas-phase geometry |
| O2 | oxygen | O2 | 2 | experimental gas-phase geometry |
| Allene | allene (propadiene) | C3H4 | 7 | RDKit conformer |
| C2H5Br | bromoethane | C2H5Br | 8 | RDKit conformer |
| C2H5Cl | chloroethane (ethyl chloride) | C2H5Cl | 8 | RDKit conformer |
| C3H6 | propylene (propene) | C3H6 | 9 | RDKit conformer |
| C3H8 | propane | C3H8 | 11 | RDKit conformer |
| cC3H6 | cyclopropane | C3H6 | 9 | RDKit conformer |
| CH2Cl2 | dichloromethane | CH2Cl2 | 5 | RDKit conformer |
| COS | carbonyl sulfide | COS | 3 | experimental gas-phase geometry |
| CS2 | carbon disulfide | CS2 | 3 | experimental gas-phase geometry |
| DME | dimethyl ether | C2H6O | 9 | RDKit conformer |
| DMS | dimethyl sulfide | C2H6S | 9 | RDKit conformer |
| EO | ethylene oxide | C2H4O | 7 | RDKit conformer, heavy-atom bonds and angles pinned to experiment |
| MeCHO | acetaldehyde | C2H4O | 7 | RDKit conformer |
| MeCN | acetonitrile | C2H3N | 6 | RDKit conformer |
| N2O | nitrous oxide | N2O | 3 | experimental gas-phase geometry |
| R32 | difluoromethane (R32, HFC-32) | CH2F2 | 5 | RDKit conformer |
| SO2 | sulfur dioxide | SO2 | 3 | experimental gas-phase geometry |
| VinylF | vinyl fluoride | C2H3F | 6 | RDKit conformer |
| Acetone | acetone | C3H6O | 10 | RDKit conformer |
| c2C4H8 | cis-2-butene | C4H8 | 12 | RDKit conformer, heavy-atom bonds and angles pinned to experiment |
| cDFE12 | cis-1,2-difluoroethene | C2H2F2 | 6 | RDKit conformer |
| CHCl3 | chloroform | CHCl3 | 5 | RDKit conformer |
| DCE11 | 1,1-dichloroethane | C2H4Cl2 | 8 | RDKit conformer |
| DCE12 | 1,2-dichloroethane | C2H4Cl2 | 8 | RDKit conformer |
| EtCHO | propionaldehyde | C3H6O | 10 | RDKit conformer |
| iC3H7F | 2-fluoropropane | C3H7F | 11 | RDKit conformer |
| iC4H10 | isobutane | C4H10 | 14 | RDKit conformer |
| iC4H8 | isobutylene | C4H8 | 12 | RDKit conformer |
| iPrOH | 2-propanol | C3H8O | 12 | RDKit conformer |
| MeFormate | methyl formate | C2H4O2 | 8 | RDKit conformer, heavy-atom bonds and angles pinned to experiment |
| nC3H7Br | 1-bromopropane | C3H7Br | 11 | RDKit conformer |
| nC4H10 | n-butane | C4H10 | 14 | RDKit conformer, gauche |
| NF3 | nitrogen trifluoride | NF3 | 4 | experimental gas-phase geometry |
| nPrOH | 1-propanol | C3H8O | 12 | RDKit conformer |
| PO | propylene oxide | C3H6O | 10 | RDKit conformer |
| R152a | 1,1-difluoroethane (R152a, HFC-152a) | C2H4F2 | 8 | RDKit conformer |
| R21 | dichlorofluoromethane (R21) | CHCl2F | 5 | RDKit conformer |
| R23 | trifluoromethane (R23, HFC-23) | CHF3 | 5 | RDKit conformer, heavy-atom bonds and angles pinned to experiment |
| TMO | trimethylene oxide (oxetane) | C3H6O | 10 | RDKit conformer |
| VDF | vinylidene fluoride (1,1-difluoroethene) | C2H2F2 | 6 | RDKit conformer |
| CB | cyclobutanone | C4H6O | 11 | RDKit conformer |
| cC5H8 | cyclopentene | C5H8 | 13 | RDKit conformer |
| CCl3Br | bromotrichloromethane | CBrCl3 | 5 | RDKit conformer |
| CCl4 | carbon tetrachloride | CCl4 | 5 | RDKit conformer |
| cEB23 | cis-2,3-epoxybutane | C4H8O | 13 | RDKit conformer |
| CF4 | tetrafluoromethane (R14) | CF4 | 5 | RDKit conformer |
| CP | cyclopentane | C5H10 | 15 | RDKit conformer, heavy-atom bonds and angles pinned to experiment |
| cPrCHO | cyclopropanecarboxaldehyde | C4H6O | 11 | RDKit conformer |
| DEA | diethylamine | C4H11N | 16 | RDKit conformer |
| DHF | 2,5-dihydrofuran | C4H6O | 11 | RDKit conformer, heavy-atom bonds and angles pinned to experiment |
| DHF23 | 2,3-dihydrofuran | C4H6O | 11 | RDKit conformer |
| Dioxolane | 1,3-dioxolane | C3H6O2 | 11 | RDKit conformer |
| EB12 | 1,2-epoxybutane | C4H8O | 13 | RDKit conformer |
| EiB | epoxyisobutane (2,2-dimethyloxirane) | C4H8O | 13 | RDKit conformer |
| Furan | furan | C4H4O | 9 | RDKit conformer |
| iC5H12 | isopentane (2-methylbutane) | C5H12 | 17 | RDKit conformer |
| iPrCHO | isobutyraldehyde | C4H8O | 13 | RDKit conformer |
| nC5H12 | n-pentane | C5H12 | 17 | RDKit conformer |
| neoC5H12 | neopentane | C5H12 | 17 | RDKit conformer |
| Pyrrole | pyrrole | C4H5N | 10 | RDKit conformer |
| Pyrrolidine | pyrrolidine | C4H9N | 14 | RDKit conformer |
| R11 | trichlorofluoromethane (R11) | CCl3F | 5 | RDKit conformer |
| R12 | dichlorodifluoromethane (R12) | CCl2F2 | 5 | RDKit conformer |
| R141b | 1,1-dichloro-1-fluoroethane (R141b) | C2H3Cl2F | 8 | RDKit conformer |
| R142b | 1-chloro-1,1-difluoroethane (R142b) | C2H3ClF2 | 8 | RDKit conformer |
| R143 | 1,1,2-trifluoroethane (R143) | C2H3F3 | 8 | RDKit conformer |
| R143a | 1,1,1-trifluoroethane (R143a) | C2H3F3 | 8 | RDKit conformer |
| tBuF | tert-butyl fluoride | C4H9F | 14 | RDKit conformer |
| tBuNH2 | tert-butylamine | C4H11N | 16 | RDKit conformer |
| tBuOH | tert-butyl alcohol | C4H10O | 15 | RDKit conformer |
| TCA111 | 1,1,1-trichloroethane | C2H3Cl3 | 8 | RDKit conformer |
| Thiophene | thiophene | C4H4S | 9 | RDKit conformer |
| THT | tetrahydrothiophene | C4H8S | 13 | RDKit conformer |
| TMS | tetramethylsilane | C4H12Si | 17 | RDKit conformer |
| BrCP | bromocyclopentane | C5H9Br | 15 | RDKit conformer |
| Bz | benzene | C6H6 | 12 | RDKit conformer |
| CBMeOH | cyclobutanemethanol | C5H10O | 16 | RDKit conformer |
| CH | cyclohexane | C6H12 | 18 | RDKit conformer |
| ClCP | chlorocyclopentane | C5H9Cl | 15 | RDKit conformer |
| CPamine | cyclopentylamine | C5H11N | 17 | RDKit conformer |
| CPone | cyclopentanone | C5H8O | 14 | RDKit conformer |
| Dioxane13 | 1,3-dioxane | C4H8O2 | 14 | RDKit conformer |
| Dioxane14 | 1,4-dioxane | C4H8O2 | 14 | RDKit conformer |
| DMB23 | 2,3-dimethylbutane | C6H14 | 20 | RDKit conformer |
| DMB23ene1 | 2,3-dimethyl-1-butene | C6H12 | 18 | RDKit conformer |
| DMB23ene2 | 2,3-dimethyl-2-butene | C6H12 | 18 | RDKit conformer |
| DMB33ene1 | 3,3-dimethyl-1-butene | C6H12 | 18 | RDKit conformer |
| DMB33yne1 | 3,3-dimethyl-1-butyne | C6H10 | 16 | RDKit conformer |
| ECP12 | 1,2-epoxycyclopentane (cyclopentene oxide) | C5H8O | 14 | RDKit conformer |
| ETHF | 3,6-dioxabicyclo[3.1.0]hexane (3,4-epoxytetrahydrofuran) | C4H6O2 | 12 | RDKit conformer |
| FCP | fluorocyclopentane | C5H9F | 15 | RDKit conformer |
| GBL | gamma-butyrolactone | C4H6O2 | 12 | RDKit conformer |
| iAmylOH | 3-methyl-1-butanol (isoamyl alcohol) | C5H12O | 18 | RDKit conformer |
| ICP | iodocyclopentane | C5H9I | 15 | RDKit conformer |
| MB3ol2 | 3-methyl-2-butanol | C5H12O | 18 | RDKit conformer |
| MCP | methylcyclopentane | C6H12 | 18 | RDKit conformer |
| MeDioxolan4 | 4-methyl-1,3-dioxolane | C4H8O2 | 14 | RDKit conformer |
| MeTHF2 | 2-methyltetrahydrofuran | C5H10O | 16 | RDKit conformer |
| MeTHF3 | 3-methyltetrahydrofuran | C5H10O | 16 | RDKit conformer |
| Morpholine | morpholine | C4H9NO | 15 | RDKit conformer |
| MP2 | 2-methylpentane | C6H14 | 20 | RDKit conformer |
| MP3 | 3-methylpentane | C6H14 | 20 | RDKit conformer |
| nC6H14 | n-hexane | C6H14 | 20 | RDKit conformer |
| Piperidine | piperidine | C5H11N | 17 | RDKit conformer |
| Pyridine | pyridine | C5H5N | 11 | RDKit conformer |
| R134a | 1,1,1,2-tetrafluoroethane (R134a, HFC-134a) | C2H2F4 | 8 | RDKit conformer |
| tAmylOH | 2-methyl-2-butanol (tert-amyl alcohol) | C5H12O | 18 | RDKit conformer |
| TBME | tert-butyl methyl ether (MTBE) | C5H12O | 18 | RDKit conformer |
| Thiane | thiane (tetrahydrothiopyran) | C5H10S | 16 | RDKit conformer |
| THP | tetrahydropyran | C5H10O | 16 | RDKit conformer |
| BrCH | bromocyclohexane | C6H11Br | 18 | RDKit conformer |
| cC7H12 | cycloheptene | C7H12 | 19 | RDKit conformer |
| cC7H14 | cycloheptane | C7H14 | 21 | RDKit conformer |
| CHamine | cyclohexylamine | C6H13N | 20 | RDKit conformer |
| Chloropicrin | chloropicrin | CCl3NO2 | 7 | RDKit conformer |
| CHO | cyclohexene oxide (7-oxabicyclo[4.1.0]heptane) | C6H10O | 17 | RDKit conformer |
| CHol | cyclohexanol | C6H12O | 19 | RDKit conformer |
| CHone | cyclohexanone | C6H10O | 17 | RDKit conformer |
| ClCH | chlorocyclohexane | C6H11Cl | 18 | RDKit conformer |
| DIPA | diisopropylamine | C6H15N | 22 | RDKit conformer |
| DMEB33 | 3,3-dimethyl-1,2-epoxybutane | C6H12O | 19 | RDKit conformer |
| DMP22 | 2,2-dimethylpentane | C7H16 | 23 | RDKit conformer |
| DMP33 | 3,3-dimethylpentane | C7H16 | 23 | RDKit conformer |
| DMTHF25 | 2,5-dimethyltetrahydrofuran | C6H12O | 19 | RDKit conformer |
| ECH14 | 1,4-epoxycyclohexane (7-oxabicyclo[2.2.1]heptane) | C6H10O | 17 | RDKit conformer |
| ECP | ethylcyclopentane | C7H14 | 21 | RDKit conformer |
| HMI | hexamethyleneimine (azepane) | C6H13N | 20 | RDKit conformer |
| ICH | iodocyclohexane | C6H11I | 18 | RDKit conformer |
| MCH | methylcyclohexane | C7H14 | 21 | RDKit conformer |
| MeDioxane4 | 4-methyl-1,3-dioxane | C5H10O2 | 17 | RDKit conformer |
| MeMorph4 | 4-methylmorpholine | C5H11NO | 18 | RDKit conformer |
| MePip1 | 1-methylpiperidine (N-methylpiperidine) | C6H13N | 20 | RDKit conformer |
| MePip2 | 2-methylpiperidine | C6H13N | 20 | RDKit conformer |
| MePip3 | 3-methylpiperidine | C6H13N | 20 | RDKit conformer |
| MePip4 | 4-methylpiperidine | C6H13N | 20 | RDKit conformer |
| MeTHP3 | 3-methyltetrahydropyran | C6H12O | 19 | RDKit conformer |
| Norbornadien | norbornadiene (bicyclo[2.2.1]hepta-2,5-diene) | C7H8 | 15 | RDKit conformer |
| Norbornane | norbornane | C7H12 | 19 | RDKit conformer, heavy-atom bonds and angles pinned to experiment |
| Oxepane | oxepane (oxacycloheptane, hexamethylene oxide) | C6H12O | 19 | RDKit conformer |
| Pinacolone | pinacolone (3,3-dimethyl-2-butanone) | C6H12O | 19 | RDKit conformer |
| PinacolylOH | pinacolyl alcohol (3,3-dimethyl-2-butanol) | C6H14O | 21 | RDKit conformer |
| R1234yf | 2,3,3,3-tetrafluoropropene (HFO-1234yf) | C3H2F4 | 9 | RDKit conformer |
| R1234zeE | trans-1,3,3,3-tetrafluoropropene (HFO-1234ze(E)) | C3H2F4 | 9 | RDKit conformer |
| R124 | 2-chloro-1,1,1,2-tetrafluoroethane (R124) | C2HClF4 | 8 | RDKit conformer |
| R125 | pentafluoroethane (R125, HFC-125; called HFC-125a by some authors) | C2HF5 | 8 | RDKit conformer |
| SF6 | sulfur hexafluoride | SF6 | 7 | experimental gas-phase geometry |
| tBuONO | tert-butyl nitrite | C4H9NO2 | 16 | RDKit conformer |
| TMB223 | 2,2,3-trimethylbutane (triptane) | C7H16 | 23 | RDKit conformer |
| BCO2ene | bicyclo[2.2.2]oct-2-ene | C8H12 | 20 | RDKit conformer |
| BrC7 | bromocycloheptane | C7H13Br | 21 | RDKit conformer |
| C2Cl6 | hexachloroethane | C2Cl6 | 8 | RDKit conformer |
| cC7one | cycloheptanone | C7H12O | 20 | RDKit conformer |
| cC8H14 | cis-cyclooctene | C8H14 | 22 | RDKit conformer |
| cC8H16 | cyclooctane | C8H16 | 24 | RDKit conformer |
| cDMCH12 | cis-1,2-dimethylcyclohexane | C8H16 | 24 | RDKit conformer |
| cDMCH14 | cis-1,4-dimethylcyclohexane | C8H16 | 24 | RDKit conformer |
| CHMeOH | cyclohexanemethanol | C7H14O | 22 | RDKit conformer |
| ClC7 | chlorocycloheptane | C7H13Cl | 21 | RDKit conformer |
| DMCH11 | 1,1-dimethylcyclohexane | C8H16 | 24 | RDKit conformer |
| ECH | ethylcyclohexane | C8H16 | 24 | RDKit conformer |
| HME | hexamethylethane (2,2,3,3-tetramethylbutane) | C8H18 | 26 | RDKit conformer |
| MCHone2 | 2-methylcyclohexanone | C7H12O | 20 | RDKit conformer |
| MCHone4 | 4-methylcyclohexanone | C7H12O | 20 | RDKit conformer |
| R116 | hexafluoroethane (R116) | C2F6 | 8 | RDKit conformer |
| R245cb | 1,1,1,2,2-pentafluoropropane (R245cb) | C3H3F5 | 11 | RDKit conformer |
| R245fa | 1,1,1,3,3-pentafluoropropane (HFC-245fa) | C3H3F5 | 11 | RDKit conformer |
| tDCCH14 | trans-1,4-dichlorocyclohexane | C6H10Cl2 | 18 | RDKit conformer |
| ECO12 | 1,2-epoxycyclooctane (cyclooctene oxide) | C8H14O | 23 | RDKit conformer |
| Adamantane | adamantane | C10H16 | 26 | RDKit conformer |
| DECO | 1,2,5,6-diepoxycyclooctane | C8H12O2 | 22 | RDKit conformer |
| Adamantanone | 2-adamantanone | C10H14O | 25 | RDKit conformer |
| cC4F8 | octafluorocyclobutane (c-C4F8, RC318) | C4F8 | 12 | RDKit conformer |
| HFCP | 1,1,2,2,3,3,4-heptafluorocyclopentane | C5H3F7 | 15 | RDKit conformer |
