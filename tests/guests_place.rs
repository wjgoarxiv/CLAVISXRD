// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! P3-B Todo 2: guest molecules placed at cage centres against GSAS-II
//! (`fixtures/golden/guests/a_*`), the lab script's occupancy rule and the cage centres.

mod common;

use clavisxrd::refine::forward::Forward;
use clavisxrd::refine::guests::{apply_pose, centre, library, place_guest, pose_of, remove_guest, remove_placeholders, Molecule, Pose};
use clavisxrd::refine::model::Project;
use clavisxrd::symmetry::{expand_site, space_group};
use serde_json::Value;

fn text(name: &str) -> String {
    std::fs::read_to_string(common::root().join("fixtures/golden/guests").join(name)).unwrap()
}

fn json(name: &str) -> Value {
    serde_json::from_str(&text(name)).unwrap()
}

fn floats<const N: usize>(v: &Value) -> [f64; N] {
    let v: Vec<f64> = v.as_array().unwrap().iter().map(|x| x.as_f64().unwrap()).collect();
    v.try_into().unwrap()
}

/// A molecule of the goldens, as GSAS-II had it.
fn golden_molecule(name: &str) -> Molecule {
    let m = &json("molecules.json")["molecules"][name];
    let elements = m["elements"].as_array().unwrap().iter().map(|e| e.as_str().unwrap().to_string()).collect();
    let xyz = m["xyz"].as_array().unwrap().iter().map(floats::<3>).collect();
    Molecule::new(name, elements, xyz).unwrap()
}

/// The golden with its guests taken out again: the water framework alone.
fn framework(truth: &Project, record: &Value) -> Project {
    let mut p = truth.clone();
    let phase = p.phases[0].name.clone();
    for g in record["guests"].as_array().unwrap() {
        remove_guest(&mut p, &phase, g["guest"].as_str().unwrap(), g["cage"].as_str().unwrap()).unwrap();
    }
    p
}

#[test]
fn golden_a_rebuilt_from_the_framework_matches_gsas() {
    let record = json("a_truth.json");
    let truth = Project::from_json(&text("a_truth.json")).unwrap();
    let mut p = framework(&truth, &record);
    assert!(p.phases[0].bodies.is_empty() && p.cages.is_empty());
    assert!(p.phases[0].atoms.iter().all(|a| a.element == "O" || a.element == "H"), "only water is left");

    for g in record["guests"].as_array().unwrap() {
        let pose = Pose { offset: floats(&g["offset"]), quaternion: floats(&g["orient"]) };
        let (guest, cage) = (g["guest"].as_str().unwrap(), g["cage"].as_str().unwrap());
        place_guest(&mut p, "sI", cage, &golden_molecule(guest), g["theta"].as_f64().unwrap(), &pose, false).unwrap();
    }
    assert_eq!(p.phases[0].atoms.len(), truth.phases[0].atoms.len());
    let mut worst: f64 = 0.0;
    // The coordinates GSAS-II wrote, not the ones the reader recomputes from the bodies.
    let stored = record["phases"][0]["atoms"].as_array().unwrap();
    for ((a, b), raw) in p.phases[0].atoms.iter().zip(&truth.phases[0].atoms).zip(stored) {
        assert_eq!((&a.label, &a.element, a.mult, a.uiso), (&b.label, &b.element, b.mult, b.uiso));
        assert!((a.occ - b.occ).abs() < 1e-12, "{}: occupancy {} vs {}", a.label, a.occ, b.occ);
        worst = a.xyz.iter().zip(floats::<3>(&raw["xyz"])).map(|(x, y)| (x - y).abs()).fold(worst, f64::max);
    }
    assert!(worst < 1e-9, "atom positions differ from GSAS-II by {worst}");
    assert_eq!(p.cages, truth.cages);

    let [lo, hi] = p.histogram.limits;
    let rows: Vec<Vec<f64>> = common::csv("guests/a_forward.csv").into_iter().filter(|r| r[0] >= lo && r[0] <= hi).collect();
    let gsas: Vec<f64> = rows.iter().map(|r| r[1]).collect();
    let calc = Forward::new(&p, rows.iter().map(|r| r[0]).collect()).unwrap().calc(&p).unwrap();
    let rwp = common::pattern_rwp(&calc.ycalc, &gsas);
    println!("golden a rebuilt: positions within {worst:.1e}, Rwp(rust, gsas) = {:.5} %", 100.0 * rwp);
    assert!(rwp < 5e-4, "forward pattern is {:.4} % from GSAS-II", 100.0 * rwp);
}

#[test]
fn occupancy_is_theta_times_cages_over_multiplicity() {
    let truth = Project::from_json(&text("a_truth.json")).unwrap();
    let host = framework(&truth, &json("a_truth.json"));
    let ops = space_group(&host.phases[0].space_group).unwrap().full_ops();
    println!("| guest | cage | theta | atom | m | occupancy |");
    for molecule in library() {
        for (cage, cages) in [("SC", 2.0), ("LC", 6.0)] {
            for theta in [0.0, 0.37, 1.0] {
                let mut p = host.clone();
                let labels = place_guest(&mut p, "sI", cage, &molecule, theta, &Pose::default(), false).unwrap();
                assert_eq!(labels.len(), molecule.elements.len());
                for (label, element) in labels.iter().zip(&molecule.elements) {
                    let a = p.phases[0].atoms.iter().find(|a| a.label == *label).unwrap();
                    let m = expand_site(&ops, a.xyz, 1e-4).len();
                    assert_eq!(a.mult as usize, m, "{label}");
                    assert!((a.occ - theta * cages / m as f64).abs() < 1e-12, "{label}: {} for θ {theta}", a.occ);
                    assert_eq!(a.uiso, Some(if element == "H" { 0.045 } else { 0.03 }), "{label}");
                    if theta == 0.37 && label == &labels[0] {
                        println!("| {} | {cage} | {theta} | {label} | {m} | {:.5} |", molecule.name, a.occ);
                    }
                }
                let group = p.cages.last().unwrap();
                assert_eq!((group.guest.as_deref(), group.cage.as_str(), group.cages_per_cell), (Some(molecule.name.as_str()), cage, cages));
                assert_eq!(p.phases[0].bodies.len(), usize::from(labels.len() > 1), "one body for a molecule, none for an atom");
            }
        }
    }
}

/// Centroid of the `n` host oxygens nearest to a cage centre, and the distance gap after them.
fn cage_centroid(reference: &str, at: [f64; 3], n: usize) -> ([f64; 3], f64) {
    let s = common::structure(reference);
    let ops = space_group(s.space_group.as_deref().unwrap()).unwrap().full_ops();
    let vectors = s.cell.vectors();
    let mut near: Vec<(f64, [f64; 3])> = Vec::new();
    for site in s.sites.iter().filter(|x| x.element == "O" && !x.label.starts_with("Rb")) {
        for image in expand_site(&ops, site.frac, 1e-4) {
            for shift in 0..27 {
                let d: [f64; 3] = std::array::from_fn(|k| image[k] + [-1.0, 0.0, 1.0][(shift / 3usize.pow(k as u32)) % 3] - at[k]);
                let cart: [f64; 3] = std::array::from_fn(|k| (0..3).map(|i| d[i] * vectors[i][k]).sum());
                near.push((cart.iter().map(|x| x * x).sum::<f64>().sqrt(), d));
            }
        }
    }
    near.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mean: [f64; 3] = std::array::from_fn(|k| at[k] + near[..n].iter().map(|x| x.1[k]).sum::<f64>() / n as f64);
    (mean, near[n].0 - near[n - 1].0)
}

#[test]
fn cage_centres_are_the_centroids_of_their_oxygens() {
    println!("| framework | cage | oxygens | centre | centroid | off |");
    for (reference, framework, cage, n) in [
        ("sI-CH4", "sI", "SC", 20),
        ("sI-CH4", "sI", "LC", 24),
        ("sII-THF", "sII", "SC", 20),
        ("sII-THF", "sII", "LC", 28),
        ("sH-Xe-NH", "sH", "SC", 20),
        ("sH-Xe-NH", "sH", "MC", 20),
        ("sH-Xe-NH", "sH", "LC", 36),
    ] {
        let c = centre(framework, cage).unwrap();
        let (centroid, gap) = cage_centroid(reference, c, n);
        let off = c.iter().zip(&centroid).map(|(a, b)| (a - b).abs()).fold(0.0, f64::max);
        println!("| {framework} | {cage} | {n} | {c:.4?} | {centroid:.4?} | {off:.1e} |");
        assert!(gap > 0.5, "{framework}/{cage}: the {n} oxygens are not a separate shell (gap {gap:.3} Å)");
        assert!(off < 1e-3, "{framework}/{cage}: constant {c:?}, centroid {centroid:?}");
    }
    assert!(centre("sI", "MC").unwrap_err().contains("MC"));
    assert!(centre("TBAB", "cation").is_err());
}

#[test]
fn bad_input_is_refused_by_name_and_changes_nothing() {
    let one = "HETATM    1  C1  UNL     1       0.000   0.000   0.000  1.00  0.00           C\n";
    println!("one atom: {}", Molecule::from_pdb("X", one).unwrap_err());
    assert!(Molecule::from_pdb("X", one).unwrap_err().contains("at least two atoms"));

    let unknown = format!("{one}HETATM    2  Q1  UNL     1       1.000   0.000   0.000  1.00  0.00          Qq\n");
    println!("unknown element: {}", Molecule::from_pdb("X", &unknown).unwrap_err());
    assert!(Molecule::from_pdb("X", &unknown).unwrap_err().contains("Qq"));

    let truth = Project::from_json(&text("a_truth.json")).unwrap();
    let host = framework(&truth, &json("a_truth.json"));
    let mut p = host.clone();
    let r22 = golden_molecule("R22");
    for (theta, cage, want) in [(1.2, "LC", "between 0 and 1"), (0.5, "MC", "MC"), (f64::NAN, "LC", "between 0 and 1")] {
        let e = place_guest(&mut p, "sI", cage, &r22, theta, &Pose::default(), false).unwrap_err();
        println!("θ {theta} in {cage}: {e}");
        assert!(e.contains(want), "{e}");
        assert_eq!(p, host, "a refused placement leaves the project as it was");
    }
    place_guest(&mut p, "sI", "LC", &r22, 0.5, &Pose::default(), false).unwrap();
    let again = place_guest(&mut p, "sI", "LC", &r22, 0.5, &Pose::default(), false).unwrap_err();
    println!("placed twice: {again}");
    assert!(again.contains("R22") && again.contains("LC"));
    assert!(remove_guest(&mut p, "sI", "N2", "LC").unwrap_err().contains("N2"));
}

#[test]
fn pdb_text_is_read_and_mass_centred() {
    let pdb = "\u{feff}REMARK two atoms\n\
               ATOM      1  N1  N2  A   1       1.000   2.000   3.000  1.00  0.00           N\n\
               ATOM      2  N2  N2  A   1       1.000   2.000   4.100  1.00  0.00\n\
               CONECT    1    2\nEND\n";
    let m = Molecule::from_pdb("N2", pdb).unwrap();
    assert_eq!(m.elements, ["N", "N"]);
    assert!((m.xyz[0][2] + 0.55).abs() < 1e-12 && (m.xyz[1][2] - 0.55).abs() < 1e-12 && m.xyz[0][0].abs() < 1e-12);
    let names: Vec<String> = library().into_iter().map(|m| m.name).collect();
    // The first eight keep their names and their order; the catalogue of hydrate formers follows them.
    assert_eq!(names[..8], ["CH4", "CO2", "N2", "THF", "R22", "EtOH", "Xe", "NH"]);
    for (k, n) in names.iter().enumerate() {
        assert!(!n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric()), "{n}");
        assert!(!names[..k].contains(n), "{n} is in the list twice");
    }
    for n in ["C2H6", "C3H8", "iC4H10", "H2S", "Ar", "O2", "SF6", "R134a", "CP", "CH", "Acetone", "Dioxane14", "THP", "MCH", "MCP", "TBME", "Adamantane", "Pinacolone"] {
        assert!(names.iter().any(|m| m == n), "{n} is missing from the built-in guests");
    }
}

/// The tie rows carry site multiplicities, and a pose changes them: CO2 at the centre of the small
/// cage has its C on 2 sites, off the centre on 48.
#[test]
fn the_tie_rows_follow_a_new_pose_and_a_removed_partner() {
    use clavisxrd::refine::cages::hydrate_constraints;
    use clavisxrd::refine::guests::hypothesis;
    let record = json("a_truth.json");
    let host = framework(&Project::from_json(&text("a_truth.json")).unwrap(), &record);
    let co2 = library().into_iter().find(|m| m.name == "CO2").unwrap();
    let mut p = host.clone();
    place_guest(&mut p, "sI", "SC", &co2, 0.7, &Pose::default(), false).unwrap();
    p.constraints = hydrate_constraints(&p).unwrap();
    let own = clavisxrd::refine::model::Constraint { kind: "hold".into(), vars: vec!["0::AUiso:0".into()], mults: vec![1.0], total: None };
    p.constraints.push(own.clone());
    let before = p.constraints.clone();
    apply_pose(&mut p, "sI", "CO2", "SC", &Pose { offset: [0.3, 0.1, -0.2], quaternion: [0.5, 0.5, 0.5, 0.5] }).unwrap();
    assert_ne!(p.constraints, before, "the multiplicities changed, the rows did not");
    let mut fresh = hydrate_constraints(&p).unwrap();
    fresh.push(own);
    assert_eq!(p.constraints.len(), fresh.len());
    assert!(fresh.iter().all(|r| p.constraints.contains(r)), "{:#?}", p.constraints);

    // One guest left alone in a cage that was full with two is free again.
    let (r22, n2) = (golden_molecule("R22"), library().into_iter().find(|m| m.name == "N2").unwrap());
    let mut p = host.clone();
    hypothesis(&mut p, "sI", "SC_LC", &[r22, n2]).unwrap();
    remove_guest(&mut p, "sI", "N2", "LC").unwrap();
    let left = p.cages.iter().find(|g| g.cage == "LC").unwrap();
    assert!(!left.full, "R22 alone in LC would be held at its start θ");

    // A group that names no atom is an error, no panic.
    let mut p = host.clone();
    place_guest(&mut p, "sI", "SC", &golden_molecule("Xe"), 0.8, &Pose::default(), false).unwrap();
    p.cages[0].atoms = vec!["nope".into()];
    assert!(apply_pose(&mut p, "sI", "Xe", "SC", &Pose::default()).is_err());
}

#[test]
fn pdb_elements_come_from_the_name_columns_and_the_first_model() {
    let line = |name: &str, x: f64| format!("HETATM    1 {name} MOL     1    {x:8.3}{:8.3}{:8.3}", 0.0, 0.0);
    let m = Molecule::from_pdb("X", &[line(" CA ", 0.0), line(" HG ", 1.1), "ENDMDL".into(), line(" CB ", 5.0)].join("\n")).unwrap();
    assert_eq!(m.elements, ["C", "H"]);
    let many: Vec<String> = (0..201).map(|i| line(" C  ", i as f64)).collect();
    assert!(Molecule::from_pdb("X", &many.join("\n")).unwrap_err().contains("200"));
}

#[test]
fn a_pose_applied_later_equals_a_placement_at_that_pose() {
    let record = json("a_truth.json");
    let host = framework(&Project::from_json(&text("a_truth.json")).unwrap(), &record);
    let g = &record["guests"][0];
    let pose = Pose { offset: floats(&g["offset"]), quaternion: floats(&g["orient"]) };
    let (r22, xe) = (golden_molecule("R22"), golden_molecule("Xe"));

    let mut direct = host.clone();
    place_guest(&mut direct, "sI", "LC", &r22, 0.9, &pose, false).unwrap();
    let mut moved = host.clone();
    place_guest(&mut moved, "sI", "LC", &r22, 0.9, &Pose::default(), false).unwrap();
    moved.phases[0].bodies[0].rotation = [3.0, -2.0, 1.0];
    apply_pose(&mut moved, "sI", "R22", "LC", &pose).unwrap();
    assert_eq!(moved, direct);
    let back = pose_of(&moved, "sI", "R22", "LC").unwrap();
    assert!(back.offset.iter().zip(&pose.offset).all(|(a, b)| (a - b).abs() < 1e-12) && back.quaternion == direct.phases[0].bodies[0].orient);

    // A single atom leaves the centre for a general site: 2 sites become 48, θ stays.
    place_guest(&mut moved, "sI", "SC", &xe, 0.8, &Pose::default(), false).unwrap();
    apply_pose(&mut moved, "sI", "Xe", "SC", &Pose { offset: [0.3, 0.1, -0.2], ..Pose::default() }).unwrap();
    let a = moved.phases[0].atoms.last().unwrap();
    assert_eq!(a.mult, 48);
    assert!((a.mult as f64 * a.occ / 2.0 - 0.8).abs() < 1e-12, "θ {}", a.mult as f64 * a.occ / 2.0);
    let zero = Pose { quaternion: [0.0; 4], ..Pose::default() };
    assert!(apply_pose(&mut moved, "sI", "R22", "LC", &zero).unwrap_err().contains("quaternion"));
}

#[test]
fn placeholders_at_the_cage_centre_are_replaced_when_asked() {
    let truth = Project::from_json(&text("a_truth.json")).unwrap();
    let mut p = framework(&truth, &json("a_truth.json"));
    let xe = library().into_iter().find(|m| m.name == "Xe").unwrap();
    place_guest(&mut p, "sI", "LC", &xe, 1.0, &Pose::default(), false).unwrap();
    place_guest(&mut p, "sI", "SC", &xe, 1.0, &Pose::default(), false).unwrap();
    p.refine = vec!["0::Afrac:0".into(), format!("0::Afrac:{}", p.phases[0].atoms.len() - 2), format!("0::AUiso:{}", p.phases[0].atoms.len() - 1)];
    let n = p.phases[0].atoms.len();

    let labels = place_guest(&mut p, "sI", "LC", &golden_molecule("R22"), 0.9, &Pose::default(), true).unwrap();
    assert_eq!(p.phases[0].atoms.len(), n - 1 + labels.len(), "the LC placeholder went, the SC one stayed");
    assert!(p.phases[0].atoms.iter().any(|a| a.label == "Xe_SC") && p.phases[0].atoms.iter().all(|a| a.label != "Xe_LC"));
    assert_eq!(p.refine, ["0::Afrac:0".to_string(), format!("0::AUiso:{}", n - 2)], "names follow the atoms that moved up");
    assert_eq!(remove_placeholders(&mut p, "sI", "SC").unwrap(), ["Xe_SC"]);
    assert_eq!(p.cages.len(), 1);
}

#[test]
fn a_reference_guest_of_the_cage_is_replaced_too_even_off_its_centre() {
    // The built-in references list their own guest in a cage group without a name (sII THF: the
    // disordered ring around the large cage centre). Replacing it leaves one guest in the cage.
    let truth = Project::from_json(&text("a_truth.json")).unwrap();
    let mut p = framework(&truth, &json("a_truth.json"));
    let xe = library().into_iter().find(|m| m.name == "Xe").unwrap();
    place_guest(&mut p, "sI", "LC", &xe, 1.0, &Pose::default(), false).unwrap();
    place_guest(&mut p, "sI", "SC", &xe, 1.0, &Pose::default(), false).unwrap();
    let lc = p.phases[0].atoms.iter().position(|a| a.label == "Xe_LC").unwrap();
    p.phases[0].atoms[lc].xyz[0] += 0.05;
    p.cages.iter_mut().find(|g| g.cage == "LC").unwrap().guest = None;
    let n = p.phases[0].atoms.len();

    let labels = place_guest(&mut p, "sI", "LC", &golden_molecule("R22"), 1.0, &Pose::default(), true).unwrap();
    assert_eq!(p.phases[0].atoms.len(), n - 1 + labels.len(), "the reference guest of LC went, Xe in SC stayed");
    assert!(p.phases[0].atoms.iter().all(|a| a.label != "Xe_LC") && p.phases[0].atoms.iter().any(|a| a.label == "Xe_SC"));
    assert_eq!(p.cages.iter().filter(|g| g.cage == "LC").map(|g| g.guest.as_deref()).collect::<Vec<_>>(), [Some("R22")]);
}

#[test]
fn custom_molecules_round_trip_and_a_project_without_them_is_unchanged() {
    use clavisxrd::io::export::to_json;
    // Bytes of the project JSON of this golden as v0.1.13 wrote it (`project_to_json` of the WASM build).
    let before = to_json(&Project::from_json(&text("a_truth.json")).unwrap()).unwrap();
    assert_eq!(before.len(), 8590);
    assert!(!before.contains("\"molecules\""));

    let mut p = Project::from_json(&before).unwrap();
    let mut own = golden_molecule("R22");
    own.name = "R22b".into();
    own.title = "R22 from the builder".into();
    p.molecules.push(own.clone());
    let saved = to_json(&p).unwrap();
    let back = Project::from_json(&saved).unwrap();
    assert_eq!(back.molecules, [own.clone()]);
    assert_eq!(to_json(&back).unwrap(), saved);

    // A project molecule is placed like a built-in one.
    let mut placed = framework(&back, &json("a_truth.json"));
    let labels = place_guest(&mut placed, "sI", "LC", &back.molecules[0], 1.0, &Pose::default(), false).unwrap();
    assert_eq!(labels.len(), own.elements.len());
    assert!(placed.cages.iter().any(|g| g.guest.as_deref() == Some("R22b")));
}

#[test]
fn malformed_or_clashing_project_molecules_are_refused() {
    let base: Value = json("a_truth.json");
    let with = |molecules: Value| {
        let mut v = base.clone();
        v["molecules"] = molecules;
        Project::from_json(&v.to_string())
    };
    let m = |name: &str| serde_json::json!({"name": name, "elements": ["C", "O"], "xyz": [[0.0, 0.0, -0.6], [0.0, 0.0, 0.6]]});
    assert!(with(serde_json::json!([m("COb")])).is_ok());
    // A molecule under the name of a built-in one is no clash any more: the built-in list grows, and
    // a project written before must still open. It opens with a note (`tests/guests_library.rs`).
    let shadow = with(serde_json::json!([m("CO2")])).unwrap();
    assert!(shadow.warnings.len() == 1 && shadow.warnings[0].contains("CO2") && shadow.warnings[0].contains("built-in"), "{:?}", shadow.warnings);
    let twice = with(serde_json::json!([m("COb"), m("COb")])).unwrap_err();
    assert!(twice.contains("molecules[1]") && twice.contains("already"), "{twice}");
    let named = with(serde_json::json!([m("CO-b")])).unwrap_err();
    assert!(named.contains("letters and digits"), "{named}");
    let short = with(serde_json::json!([{"name": "X1", "elements": ["C", "O"], "xyz": [[0.0, 0.0, 0.0]]}])).unwrap_err();
    assert!(short.contains("2 elements for 1 positions"), "{short}");
    let shape = with(serde_json::json!([{"name": "X2"}])).unwrap_err();
    assert!(shape.contains("project JSON"), "{shape}");
}

/// Labels and equations of the guests alone: what `place_guest` has to add by itself.
fn rows_naming(p: &Project, first_atom: usize) -> Vec<clavisxrd::refine::model::Constraint> {
    use clavisxrd::refine::cages::hydrate_constraints;
    use clavisxrd::refine::params::ParamId;
    let own: Vec<String> =
        (first_atom..p.phases[0].atoms.len()).flat_map(|i| [ParamId::Frac(0, i).name(), ParamId::Uiso(0, i).name()]).collect();
    hydrate_constraints(p).unwrap().into_iter().filter(|r| r.vars.iter().any(|v| own.contains(v))).collect()
}

#[test]
fn a_placed_guest_brings_the_equations_that_keep_it_one_molecule() {
    use clavisxrd::refine::cages::hydrate_constraints;
    use clavisxrd::refine::guests::hypothesis;
    let truth = Project::from_json(&text("a_truth.json")).unwrap();
    let mut host = framework(&truth, &json("a_truth.json"));
    let own = clavisxrd::refine::model::Constraint { kind: "hold".into(), vars: vec!["0::AUiso:0".into()], mults: vec![1.0], total: None };
    host.constraints = vec![own.clone()];
    let thf = library().into_iter().find(|m| m.name == "THF").unwrap();

    let mut p = host.clone();
    let n = p.phases[0].atoms.len();
    place_guest(&mut p, "sI", "LC", &thf, 0.9, &Pose::default(), false).unwrap();
    let want = rows_naming(&p, n);
    // One occupancy and one Uiso for the 13 atoms of THF.
    assert_eq!(want.len(), 24);
    assert_eq!(p.constraints[0], own, "a row of the user stays");
    assert_eq!(p.constraints[1..], want[..], "the rows of the new guest and no row of the host");

    // A template and the hydrate step on top of it add nothing twice.
    let mut p = host.clone();
    p.constraints.clear();
    hypothesis(&mut p, "sI", "SC_LC", &[golden_molecule("R22"), golden_molecule("N2")]).unwrap();
    assert_eq!(p.constraints, hydrate_constraints(&p).unwrap());
}

#[test]
fn a_cage_holds_at_most_one_molecule() {
    let truth = Project::from_json(&text("a_truth.json")).unwrap();
    let mut p = framework(&truth, &json("a_truth.json"));
    p.constraints.clear();
    let (r22, n2, xe) = (golden_molecule("R22"), golden_molecule("N2"), golden_molecule("Xe"));
    let put = |p: &mut Project, m: &Molecule, theta: f64| place_guest(p, "sI", "LC", m, theta, &Pose::default(), false);
    let sums = |p: &Project| p.constraints.iter().filter(|c| c.total.is_some_and(|t| t > 0.0)).cloned().collect::<Vec<_>>();
    put(&mut p, &r22, 0.8).unwrap();
    let before = p.clone();
    let e = put(&mut p, &n2, 0.6).unwrap_err();
    println!("0.8 + 0.6: {e}");
    assert!(e.contains("R22 0.8") && e.contains("N2 0.6") && e.contains("1.4") && e.contains("LC"), "{e}");
    assert_eq!(p, before, "a refused placement leaves the project as it was");
    put(&mut p, &n2, 0.2).unwrap();
    assert!(sums(&p).is_empty(), "the cage is not marked full");

    // A cage marked full stays full with the guest that joins it.
    let mut p = before.clone();
    p.cages[0].full = true;
    let e = put(&mut p, &n2, 0.1).unwrap_err();
    println!("full, 0.8 + 0.1: {e}");
    assert!(e.contains("full") && e.contains("0.9"), "{e}");
    put(&mut p, &n2, 0.2).unwrap();
    assert!(p.cages.iter().all(|g| g.full));
    assert_eq!(sums(&p).len(), 1);
    // A third guest at θ 0 changes the sum to one over three guests.
    put(&mut p, &xe, 0.0).unwrap();
    assert_eq!(sums(&p).iter().map(|c| c.vars.len()).collect::<Vec<_>>(), [3], "{:#?}", sums(&p));
    assert!(put(&mut p, &library().into_iter().find(|m| m.name == "CH4").unwrap(), 0.1).unwrap_err().contains("more than one molecule"));
}

/// Every built-in molecule is a sound rigid body: centred on its mass centre, no two atoms on top
/// of each other, every atom bonded to another, and small enough for the largest cage (sH LC).
#[test]
fn every_built_in_molecule_is_a_sound_rigid_body() {
    use clavisxrd::scatter::Species;
    for m in library() {
        let again = Molecule::new(&m.name, m.elements.clone(), m.xyz.clone()).unwrap_or_else(|e| panic!("{}: {e}", m.name));
        assert_eq!(again.elements.len(), m.xyz.len(), "{}", m.name);
        let mass: Vec<f64> = m.elements.iter().map(|e| Species::resolve(e).and_then(|(s, _)| s.mass()).unwrap()).collect();
        let total: f64 = mass.iter().sum();
        for k in 0..3 {
            let c: f64 = m.xyz.iter().zip(&mass).map(|(x, w)| x[k] * w).sum::<f64>() / total;
            // The script centres with RDKit's atomic weights, the engine has its own table: allow for the difference.
            assert!(c.abs() < 1e-3, "{}: mass centre {c} along {k}", m.name);
        }
        let d = |i: usize, j: usize| (0..3).map(|k| (m.xyz[i][k] - m.xyz[j][k]).powi(2)).sum::<f64>().sqrt();
        for i in 0..m.xyz.len() {
            let nearest = (0..m.xyz.len()).filter(|&j| j != i).map(|j| d(i, j)).fold(f64::INFINITY, f64::min);
            if m.xyz.len() > 1 {
                assert!(nearest > 0.7 && nearest < 2.3, "{}: atom {i} has its nearest atom at {nearest:.3} Å", m.name);
            }
            let from_centre = m.xyz[i].iter().map(|v| v * v).sum::<f64>().sqrt();
            assert!(from_centre < 5.0, "{}: atom {i} is {from_centre:.2} Å from the mass centre", m.name);
        }
    }
}
