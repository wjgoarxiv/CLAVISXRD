// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo

//! Host water is told by its element, not by how a CIF spells it: an oxygen typed `O2-` and a
//! hydrogen typed `2H` or `D` count wherever the engine looks for the water framework.

mod common;

use clavisxrd::expdata;
use clavisxrd::md_thermal::Reference;
use clavisxrd::refine::builder::{build, BuildRequest, GuestRequest};
use clavisxrd::refine::cages::{atomic_number, host, hydrate_constraints, occupancy};
use clavisxrd::refine::gates::HostReference;
use clavisxrd::refine::guests::Pose;
use clavisxrd::refine::lsq::Observed;
use clavisxrd::refine::model::Project;
use clavisxrd::refine::quant::weight_fractions;
use clavisxrd::refine::recipe::vary_list;
use clavisxrd::refine::riding::Riding;
use clavisxrd::refine::search::{Search, SearchOptions, Target};

/// sI with CH4 at θ 0.9 in the small and 0.95 in the large cage, from the builder.
fn si_ch4() -> Project {
    let text = std::fs::read_to_string(common::root().join("fixtures/golden/refine/syn_si_ch4/start.json")).unwrap();
    let mut p = Project::from_json(&text).unwrap();
    (p.phases, p.cages, p.constraints) = (Vec::new(), Vec::new(), Vec::new());
    let g = |cage: &str, theta: f64| GuestRequest { molecule: "CH4".into(), cage: cage.into(), theta, pose: None, full: false };
    build(&mut p, &BuildRequest { framework: "sI".into(), guests: vec![g("SC", 0.9), g("LC", 0.95)], ..Default::default() }, &[]).unwrap();
    p
}

/// The same model with the host atoms `from` typed `to`; guest atoms keep their names.
fn retyped(p: &Project, from: &str, to: &str) -> Project {
    let mut q = p.clone();
    let (o, h) = host(p, 0).unwrap();
    for i in o.into_iter().chain(h) {
        if q.phases[0].atoms[i].element == from {
            q.phases[0].atoms[i].element = to.into();
        }
    }
    q
}

#[test]
fn an_element_is_known_by_any_spelling() {
    for (name, z) in [("O", 8), ("O2-", 8), ("O-2", 8), ("O1-", 8), ("OW", 8), ("OW1", 8), ("H", 1), ("D", 1), ("T", 1), ("2H", 1), ("H1+", 1), ("H+1", 1), ("H1-", 1), ("HW2", 1), ("C", 6), ("Xe", 54), ("Br1-", 35)] {
        assert_eq!(atomic_number(name), Some(z), "{name}");
    }
    // A pseudo atom stands for a group (Xb, CH2, has eight electrons); a name of no element is none.
    for name in ["Wa", "Xb", "Me", "Qq", ""] {
        assert_eq!(atomic_number(name), None, "{name}");
    }
}

#[test]
fn host_water_typed_as_ions_or_isotopes_is_the_same_water() {
    let p = si_ch4();
    let (o, h) = host(&p, 0).unwrap();
    assert!(o.len() == 3 && !h.is_empty(), "{o:?} {h:?}");
    let want = occupancy(&p, None).unwrap();
    // 46 waters over 2·0.9 + 6·0.95 molecules.
    assert!((want.hydration[0].number - 46.0 / 7.5).abs() < 1e-9, "{:?}", want.hydration);
    let blocks = ["host_o@0".to_string(), "guest_uiso@0".to_string(), "guest_occ@0".to_string()];
    for (from, to) in [("O", "O2-"), ("O", "O-2"), ("H", "2H"), ("H", "D"), ("H", "H1+")] {
        let q = retyped(&p, from, to);
        assert_eq!(host(&q, 0).unwrap(), (o.clone(), h.clone()), "{to}");
        let got = occupancy(&q, None).unwrap();
        assert!(got.warnings.is_empty(), "{to}: {:?}", got.warnings);
        assert_eq!(got.hydration[0].number, want.hydration[0].number, "{to}");
        assert_eq!(got.hydration[0].waters_per_cell, 46.0, "{to}");
        assert_eq!(hydrate_constraints(&q).unwrap(), hydrate_constraints(&p).unwrap(), "{to}: host O share one Uiso and host H ride on it");
        assert_eq!(vary_list(&q, &blocks).unwrap(), vary_list(&p, &blocks).unwrap(), "{to}: the same values are refined");
        let (a, b) = (Riding::of(&q).unwrap(), Riding::of(&p).unwrap());
        assert!(a.unpaired.is_empty() && a.pairs[0].len() == b.pairs[0].len() && !a.pairs[0].is_empty(), "{to}: the hydrogens ride on their oxygens");
        HostReference::of(&q).unwrap();
        let (w, v) = (weight_fractions(&q, None).unwrap(), weight_fractions(&p, None).unwrap());
        assert!((w[0].fraction - v[0].fraction).abs() < 1e-12, "{to}");
        Reference::new(&q.phases[0], &q.cages, None).unwrap_or_else(|e| panic!("{to}: the MD reference finds its water: {e}"));
    }
    // Both at once, as a neutron CIF of a D2O host with oxidation states has them.
    let q = retyped(&retyped(&p, "O", "O2-"), "H", "2H");
    assert_eq!(occupancy(&q, None).unwrap().hydration[0].number, want.hydration[0].number);
}

#[test]
fn a_hydrate_without_host_water_is_a_warning_not_a_number() {
    let p = retyped(&si_ch4(), "O", "S");
    assert!(host(&p, 0).unwrap().0.is_empty());
    let got = occupancy(&p, None).unwrap();
    println!("{:?}", got.warnings);
    assert!(got.hydration.is_empty(), "no hydration number: {:?}", got.hydration);
    assert!(got.warnings.iter().any(|w| w.contains("sI") && w.contains("no host water") && w.contains("no hydration number")), "{:?}", got.warnings);
    assert_eq!(got.cages.len(), 2, "the cage occupancies are still reported");
}

/// The pose search keeps its wall when the host oxygens carry a charge.
#[test]
fn the_search_wall_stands_before_charged_host_oxygens() {
    let text = |name: &str| std::fs::read_to_string(common::root().join("fixtures/golden/guests").join(name)).unwrap();
    let p = Project::from_json(&text("a_truth.json")).unwrap();
    let d = expdata::parse(&text("a_data.csv")).unwrap();
    let obs = Observed::from_sigma(d.two_theta, d.intensity, &d.sigma.unwrap());
    let target = [Target { phase: "sI".into(), guest: "R22".into(), cage: "LC".into() }];
    // The large cage of sI is about 4.3 Å to its oxygens: 2.6 Å off the centre touches them.
    let against = [Pose { offset: [2.6, 0.0, 0.0], ..Pose::default() }];
    let plain = Search::new(&p, &obs, &target, SearchOptions::default()).unwrap();
    let charged = Search::new(&retyped(&p, "O", "O2-"), &obs, &target, SearchOptions::default()).unwrap();
    assert!(plain.touches_host(&against).unwrap() && charged.touches_host(&against).unwrap());
    let (a, b) = (plain.host_clearance(&against).unwrap(), charged.host_clearance(&against).unwrap());
    assert!(a < 2.0 && (a - b).abs() < 1e-12, "{a} {b}");
}
