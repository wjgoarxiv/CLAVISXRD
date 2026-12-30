// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! A guest is placed in a void of the host and clear of its oxygens: a structure in another origin
//! setting, a molecule too large for its cage and a pose against the cage wall are named, not
//! accepted in silence.

mod common;

use clavisxrd::refine::builder::{build, BuildRequest};
use clavisxrd::refine::gates::CONTACT_HEAVY;
use clavisxrd::refine::guests::{
    apply_pose, centres, clearance, contact_message, guest_clearance, guest_contact, library, place_guest, Molecule, Pose,
};
use clavisxrd::refine::model::Project;

fn empty() -> Project {
    let text = std::fs::read_to_string(common::root().join("fixtures/golden/refine/syn_si_ch4/start.json")).unwrap();
    let mut p = Project::from_json(&text).unwrap();
    (p.phases, p.cages, p.constraints) = (Vec::new(), Vec::new(), Vec::new());
    p
}

fn host(framework: &str) -> Project {
    let mut p = empty();
    build(&mut p, &BuildRequest { framework: framework.into(), ..Default::default() }, &[]).unwrap();
    p
}

fn molecule(name: &str) -> Molecule {
    library().into_iter().find(|m| m.name == name).unwrap()
}

/// sI in the other published origin choice: every atom moved by (½, ½, ½), which puts the large
/// cages on 6c and framework oxygens on the tabulated 6d centres.
fn other_setting(p: &Project) -> Project {
    let mut q = p.clone();
    for a in &mut q.phases[0].atoms {
        a.xyz = a.xyz.map(|x| (x + 0.5) - (x + 0.5).floor());
    }
    q
}

#[test]
fn every_tabulated_centre_of_the_references_is_a_void() {
    for framework in ["sI", "sII", "sH"] {
        for (cage, _) in centres(framework).unwrap() {
            let mut p = host(framework);
            let labels = place_guest(&mut p, framework, cage, &molecule("Xe"), 1.0, &Pose::default(), true).unwrap();
            let c = clearance(&p, framework, &labels).unwrap();
            let (atom, d) = c.heavy.clone().unwrap();
            println!("{framework} {cage}: {atom} {d:.2} Å from the nearest host O");
            // From 3.6 Å (the 4³5⁶6³ cage of sH) to 4.9 Å (its 5¹²6⁸ cage).
            assert!((3.5..5.0).contains(&d) && c.contact.is_none(), "{framework} {cage}: {c:?}");
            assert_eq!(guest_clearance(&p, framework, "Xe", cage).unwrap(), c);
        }
    }
}

#[test]
fn a_host_in_the_other_origin_setting_is_refused_by_name() {
    let reference = host("sI");
    let shifted = other_setting(&reference);
    let xe = molecule("Xe");
    let mut p = shifted.clone();
    let e = place_guest(&mut p, "sI", "LC", &xe, 1.0, &Pose::default(), false).unwrap_err();
    println!("{e}");
    assert!(e.contains("LC") && e.contains("not in the standard setting of sI") && e.contains("framework oxygen") && e.contains("0.00 Å"), "{e}");
    assert_eq!(p, shifted, "a refused placement leaves the project as it was");
    // The small cages are on 2a, which the shift maps onto itself: they are voids in both settings.
    place_guest(&mut p, "sI", "SC", &xe, 1.0, &Pose::default(), false).unwrap();

    // A guest that was there before the host moved cannot be given a pose either.
    let mut placed = reference.clone();
    place_guest(&mut placed, "sI", "LC", &xe, 1.0, &Pose::default(), false).unwrap();
    let mut moved = other_setting(&placed);
    let before = moved.clone();
    let e = apply_pose(&mut moved, "sI", "Xe", "LC", &Pose { offset: [0.2, 0.0, 0.0], ..Pose::default() }).unwrap_err();
    assert!(e.contains("standard setting"), "{e}");
    assert_eq!(moved, before);
}

#[test]
fn a_molecule_too_large_for_its_cage_is_placed_with_a_warning_that_names_the_distance() {
    let start = host("sI");
    let nh = molecule("NH");
    // As before: the unchecked placement goes through, for the builder to try orientations with.
    let mut loose = start.clone();
    let labels = place_guest(&mut loose, "sI", "SC", &nh, 1.0, &Pose::default(), false).unwrap();
    let c = clearance(&loose, "sI", &labels).unwrap();
    let (atom, d) = c.heavy.clone().unwrap();
    println!("neohexane in 5¹²: heavy atom {atom} {d:.2} Å, wall {:?}", c.contact);
    assert!(d < CONTACT_HEAVY && c.contact.as_ref().is_some_and(|w| w.distance <= d && w.distance < w.limit));
    let said = contact_message(&loose, "sI", "NH", "SC", &labels).unwrap().expect("a contact");
    let wall = c.contact.clone().unwrap();
    assert!(said.contains(&wall.atom) && said.contains(&format!("{:.2} Å", wall.distance)), "{said}");

    assert!(said.contains("NH in cage SC") && said.contains("nearer than") && said.contains("pose search"), "{said}");
    assert_eq!(guest_contact(&loose, "sI", "NH", "SC").unwrap(), Some(said));

    // Guests that fit give no warning.
    for (name, cage) in [("CH4", "SC"), ("Xe", "SC"), ("CO2", "LC"), ("THF", "LC"), ("R22", "LC")] {
        let mut a = start.clone();
        place_guest(&mut a, "sI", cage, &molecule(name), 0.9, &Pose::default(), false).unwrap();
        assert_eq!(guest_contact(&a, "sI", name, cage).unwrap(), None, "{name} in {cage}");
    }
}

#[test]
fn a_pose_against_the_cage_wall_is_applied_with_a_warning_and_one_inside_without() {
    let mut p = host("sI");
    place_guest(&mut p, "sI", "LC", &molecule("R22"), 0.9, &Pose::default(), false).unwrap();
    // The large cage of sI is about 4.3 Å to its oxygens: 2.6 Å off the centre touches them.
    let mut at_wall = p.clone();
    apply_pose(&mut at_wall, "sI", "R22", "LC", &Pose { offset: [2.6, 0.0, 0.0], ..Pose::default() }).unwrap();
    assert!(guest_clearance(&at_wall, "sI", "R22", "LC").unwrap().heavy.unwrap().1 < CONTACT_HEAVY);
    let said = guest_contact(&at_wall, "sI", "R22", "LC").unwrap().expect("a warning");
    println!("{said}");
    assert!(said.contains("R22 in cage LC") && said.contains("nearer than 2 Å") && said.contains("R22_LC_"), "{said}");

    apply_pose(&mut p, "sI", "R22", "LC", &Pose { offset: [0.3, 0.1, -0.2], quaternion: [0.5, 0.5, 0.5, 0.5] }).unwrap();
    assert!(guest_clearance(&p, "sI", "R22", "LC").unwrap().heavy.unwrap().1 > CONTACT_HEAVY);
    assert_eq!(guest_contact(&p, "sI", "R22", "LC").unwrap(), None);
}

/// The distance counts symmetry copies and neighbouring cells: an atom moved by a lattice vector,
/// or to a symmetry copy of its place, is as near to the host as before.
#[test]
fn the_clearance_counts_symmetry_copies_and_lattice_translations() {
    let mut p = host("sI");
    let labels = place_guest(&mut p, "sI", "LC", &molecule("Xe"), 1.0, &Pose { offset: [1.0, 0.4, 0.0], ..Pose::default() }, false).unwrap();
    let d = clearance(&p, "sI", &labels).unwrap().heavy.unwrap().1;
    let k = p.phases[0].atoms.iter().position(|a| a.label == labels[0]).unwrap();
    let at = p.phases[0].atoms[k].xyz;
    let ops = clavisxrd::symmetry::space_group(&p.phases[0].space_group).unwrap().full_ops();
    for image in [[at[0] + 1.0, at[1] - 2.0, at[2] + 3.0], ops[5].apply(at), ops[17].apply(at)] {
        p.phases[0].atoms[k].xyz = image;
        let moved = clearance(&p, "sI", &labels).unwrap().heavy.unwrap().1;
        assert!((moved - d).abs() < 1e-9, "{image:?}: {moved} vs {d}");
    }
}
