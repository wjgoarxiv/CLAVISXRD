// SPDX-License-Identifier: Apache-2.0
// Copyright (c) 2026 Woojin Go, Junghoon Mok and Yongwon Seo
// `fprime` is a port of GSAS-II 5.10.3 `GSASIIElem.FPcalc` (UChicago Argonne, LLC; see NOTICE),
// changed from Python to Rust. Method: Cromer & Liberman (1981), Acta Cryst. A37, 267,
// doi:10.1107/S0567739481000600.

//! X-ray form factors f0 (Cromer–Mann) and anomalous dispersion f′, f″.

/// One atomic orbital's photo-absorption data, as `GSASIIElem.GetXsectionCoeff` prepares it.
#[derive(Debug)]
pub struct Orbital {
    pub if_be: u8,
    pub bind_en: f64,
    pub bb: f64,
    pub xsec_ip: [f64; 5],
    pub el_eterm: f64,
    pub sedge: f64,
    pub nval: usize,
    pub lener: [f64; 11],
    pub lxsect: [f64; 11],
}

/// One `atmdata.XrayFF` entry: an element (`O`) or an ion (`O-2`, `Li+1`). Ions share the
/// orbitals of their neutral element, as in GSAS-II.
#[derive(Debug)]
pub struct ElementData {
    pub symbol: &'static str,
    pub z: u8,
    pub fa: [f64; 4],
    pub fb: [f64; 4],
    pub fc: f64,
    pub orbitals: &'static [Orbital],
}

/// One `atmdata.AtmBlens` entry: `"O_"` is the natural element, `"H_2"` an isotope. Scattering
/// lengths are in the GSAS-II unit of 1e-12 cm. Resonant (`BW-LS`) entries are not evaluated.
#[derive(Debug)]
pub struct NeutronData {
    pub key: &'static str,
    pub mass: f64,
    pub b_re: f64,
    pub b_im: f64,
    pub resonant: bool,
}

/// An ACELAB pseudo atom: one spherical scatterer for a whole group such as H2O (`Wa`).
#[derive(Debug)]
pub struct PseudoData {
    pub symbol: &'static str,
    pub formula: &'static str,
    pub z: u8,
    pub fa: [f64; 4],
    pub fb: [f64; 4],
    pub fc: f64,
    pub constituents: &'static [(&'static str, u8)],
}

/// keV·Å, the constant in GSAS-II `GSASIImath.wavekE`.
const HC_KEV_A: f64 = 12.397639;

pub fn element(symbol: &str) -> Result<&'static ElementData, String> {
    crate::data::scatter_data::ELEMENTS
        .iter()
        .find(|e| e.symbol.eq_ignore_ascii_case(symbol))
        .ok_or_else(|| format!("no X-ray scattering data for element {symbol:?}"))
}

/// Largest sin θ / λ (Å⁻¹) for which the ACELAB pseudo-atom coefficients were fitted.
pub const PSEUDO_S_MAX: f64 = 0.40;

#[derive(Debug, Clone, Copy)]
enum Kind {
    Atom(&'static ElementData),
    Pseudo(&'static PseudoData),
}

/// What scatters at a site: an element or ion from `atmdata.XrayFF`, or an ACELAB pseudo atom,
/// plus the neutron table key (an isotope such as `H_2`, or the natural element `H_`).
#[derive(Debug, Clone, Copy)]
pub struct Species {
    /// The table key: `O`, `O-2`, `D`, `Wa`.
    pub symbol: &'static str,
    kind: Kind,
    neutron_key: Option<&'static str>,
}

impl PartialEq for Species {
    fn eq(&self, other: &Self) -> bool {
        self.symbol == other.symbol && self.neutron_key == other.neutron_key
    }
}

/// Case-normalised element letters, `BR` -> `Br`.
fn element_case(s: &str) -> String {
    s.chars().enumerate().map(|(i, c)| if i == 0 { c.to_ascii_uppercase() } else { c.to_ascii_lowercase() }).collect()
}

fn xray(symbol: &str) -> Option<&'static ElementData> {
    crate::data::scatter_data::ELEMENTS.iter().find(|e| e.symbol == symbol)
}

fn neutron_entry(key: &str) -> Option<&'static NeutronData> {
    crate::data::neutron_data::NEUTRON.iter().find(|n| n.key == key)
}

/// Split `O2-`, `O-2`, `Br-`, `Br1-` or `Li+1` into (element, signed charge).
fn split_ion(s: &str) -> Option<(String, i32)> {
    let letters: String = s.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    let rest = &s[letters.len()..];
    if letters.is_empty() || rest.is_empty() {
        return None;
    }
    let (digits, sign) = if let Some(d) = rest.strip_suffix(['+', '-']) {
        (d, &rest[rest.len() - 1..])
    } else {
        (&rest[1..], &rest[..1])
    };
    let n: i32 = if digits.is_empty() { 1 } else { digits.parse().ok()? };
    match sign {
        "+" => Some((letters, n)),
        "-" => Some((letters, -n)),
        _ => None,
    }
}

impl Species {
    /// Resolve a CIF type symbol or element name. The second value is a warning, set when an
    /// ion has no form factor of its own and the neutral atom is used instead.
    ///
    /// Order: ACELAB pseudo atom (case-sensitive), ion, isotope (`D`, `T`, `2H`, `13C`), element.
    pub fn resolve(symbol: &str) -> Result<(Species, Option<String>), String> {
        let s = symbol.trim();
        if let Some(p) = crate::data::pseudo_data::PSEUDO.iter().find(|p| p.symbol == s) {
            return Ok((Species { symbol: p.symbol, kind: Kind::Pseudo(p), neutron_key: None }, None));
        }
        let unknown = || format!("no scattering data for {symbol:?}");
        if let Some((el, charge)) = split_ion(s) {
            let el = element_case(&el);
            let neutral = xray(&el).ok_or_else(unknown)?;
            let key = format!("{el}{}{}", if charge > 0 { "+" } else { "-" }, charge.abs());
            return Ok(match xray(&key) {
                Some(e) => (Species { symbol: e.symbol, kind: Kind::Atom(e), neutron_key: None }, None),
                None => (
                    Species { symbol: neutral.symbol, kind: Kind::Atom(neutral), neutron_key: None },
                    Some(format!("{symbol}: no ion form factor, using neutral {el}")),
                ),
            });
        }
        let digits: String = s.chars().take_while(|c| c.is_ascii_digit()).collect();
        if !digits.is_empty() {
            let el = element_case(&s[digits.len()..]);
            let e = xray(&el).ok_or_else(unknown)?;
            let n = neutron_entry(&format!("{el}_{digits}")).ok_or_else(|| format!("no neutron data for isotope {symbol:?}"))?;
            return Ok((Species { symbol: e.symbol, kind: Kind::Atom(e), neutron_key: Some(n.key) }, None));
        }
        let e = xray(&element_case(s)).ok_or_else(unknown)?;
        Ok((Species { symbol: e.symbol, kind: Kind::Atom(e), neutron_key: None }, None))
    }

    /// A name that resolves back to this species: `O-2`, `Wa`, or `2H` for an isotope.
    pub fn name(&self) -> String {
        match self.neutron_key.and_then(|k| k.split_once('_')) {
            Some((el, mass)) if !mass.is_empty() => format!("{mass}{el}"),
            _ => self.symbol.to_string(),
        }
    }

    /// Atomic number of an element, ion or isotope (`O`, `O-2`, `2H` and `D` alike); none for a
    /// pseudo atom, which stands for a group.
    pub fn atomic_number(&self) -> Option<u8> {
        match self.kind {
            Kind::Atom(e) => Some(e.z),
            Kind::Pseudo(_) => None,
        }
    }

    /// Non-resonant X-ray form factor at `sq` = (sin θ / λ)², Å⁻².
    pub fn f0(&self, sq: f64) -> f64 {
        match self.kind {
            Kind::Atom(e) => e.f0(sq),
            Kind::Pseudo(p) => p.fa.iter().zip(&p.fb).map(|(a, b)| a * (-b * sq).exp()).sum::<f64>() + p.fc,
        }
    }

    /// (f′, f″) at `lambda` (Å). Zero for pseudo atoms, which have no cross-section data in
    /// GSAS-II or the ACELAB plugin.
    pub fn fprime(&self, lambda: f64) -> (f64, f64) {
        match self.kind {
            Kind::Atom(e) => e.fprime(lambda),
            Kind::Pseudo(_) => (0.0, 0.0),
        }
    }

    /// Atomic mass, g/mol; natural abundance unless an isotope. A pseudo atom gets the sum of its
    /// constituents.
    pub fn mass(&self) -> Result<f64, String> {
        let entry = |key: &str| neutron_entry(key).map(|n| n.mass).ok_or_else(|| format!("no atomic mass for {key}"));
        match self.kind {
            Kind::Pseudo(p) => p.constituents.iter().try_fold(0.0, |sum, (el, n)| Ok(sum + entry(&format!("{el}_"))? * *n as f64)),
            Kind::Atom(e) => match self.neutron_key {
                Some(key) => entry(key),
                None => entry(&format!("{}_", e.symbol.trim_end_matches(|c: char| !c.is_ascii_alphabetic()))),
            },
        }
    }

    /// Coherent neutron scattering length (real part, 1e-12 cm). A pseudo atom gets the sum of
    /// its constituents. Resonant isotopes are an error.
    pub fn b_neutron(&self) -> Result<f64, String> {
        self.b_neutron_complex().map(|b| b.0)
    }

    /// (real, imaginary) coherent scattering length, 1e-12 cm; see [`Species::b_neutron`].
    pub fn b_neutron_complex(&self) -> Result<(f64, f64), String> {
        let entry = |key: &str| -> Result<(f64, f64), String> {
            let n = neutron_entry(key).ok_or_else(|| format!("no neutron data for {key}"))?;
            if n.resonant {
                return Err(format!("{key}: resonant neutron scattering is not supported"));
            }
            Ok((n.b_re, n.b_im))
        };
        match self.kind {
            Kind::Pseudo(p) => p.constituents.iter().try_fold((0.0, 0.0), |acc, (el, n)| {
                let (re, im) = entry(&format!("{el}_"))?;
                Ok((acc.0 + re * *n as f64, acc.1 + im * *n as f64))
            }),
            Kind::Atom(e) => match self.neutron_key {
                Some(key) => entry(key),
                None => entry(&format!("{}_", e.symbol.trim_end_matches(|c: char| !c.is_ascii_alphabetic()))),
            },
        }
    }

    /// Largest valid sin θ / λ (Å⁻¹): [`PSEUDO_S_MAX`] for pseudo atoms, none for real atoms.
    pub fn valid_s_max(&self) -> Option<f64> {
        matches!(self.kind, Kind::Pseudo(_)).then_some(PSEUDO_S_MAX)
    }
}

impl ElementData {
    /// Non-resonant form factor at `sq` = (sin θ / λ)², Å⁻².
    pub fn f0(&self, sq: f64) -> f64 {
        self.fa.iter().zip(&self.fb).map(|(a, b)| a * (-b * sq).exp()).sum::<f64>() + self.fc
    }

    /// (f′, f″) at wavelength `lambda` (Å).
    pub fn fprime(&self, lambda: f64) -> (f64, f64) {
        fpcalc(self.orbitals, HC_KEV_A / lambda)
    }
}

/// Three-point Aitken interpolation of log cross section at log energy `lkev`.
fn aitken(o: &Orbital, lkev: f64) -> f64 {
    let n = o.nval;
    let mut j = n - 1;
    for i in 0..n {
        if o.lener[i] <= lkev {
            j = i;
        }
    }
    j = j.min(n - 3);
    let mut t = [0.0; 6];
    for i in 0..3 {
        t[i] = o.lxsect[i + j];
        t[i + 3] = o.lener[i + j] - lkev;
    }
    t[1] = (t[0] * t[4] - t[1] * t[3]) / (o.lener[j + 1] - o.lener[j]);
    t[2] = (t[0] * t[5] - t[2] * t[3]) / (o.lener[j + 2] - o.lener[j]);
    (t[1] * t[5] - t[2] * t[4]) / (o.lener[j + 2] - o.lener[j + 1])
}

/// Five-point Gauss–Legendre integral of the Kramers–Kronig integrand.
fn dgauss(o: &Orbital, cx: f64, rx: f64, isig: u8) -> f64 {
    const ALG: [f64; 5] = [0.11846344252810, 0.23931433524968, 0.284444444444, 0.23931433524968, 0.11846344252810];
    const XLG: [f64; 5] = [0.04691007703067, 0.23076534494716, 0.5, 0.76923465505284, 0.95308992296933];
    let bb = o.bb;
    let b2 = bb * bb;
    let r2 = rx * rx;
    let mut d = 0.0;
    for i in 0..5 {
        let x = XLG[i];
        let x2 = x * x;
        let xs = o.xsec_ip[i];
        let s = match isig {
            0 => bb * (xs * (b2 / x2) - cx * r2) / (r2 * x2 - b2),
            1 => 0.5 * bb * b2 * xs / (x.sqrt() * (r2 * x2 - x * b2)),
            2 => {
                let t = x * x2 * r2 - b2 / x;
                2.0 * bb * (xs * b2 / (t * x2 * x2) - (cx * r2 / t))
            }
            _ => bb * b2 * (xs - o.sedge * x2) / (r2 * x2 * x2 - x2 * b2),
        };
        d += ALG[i] * s;
    }
    d
}

fn fpcalc(orbitals: &[Orbital], kev: f64) -> (f64, f64) {
    const AU: f64 = 2.80022e7;
    const C1: f64 = 0.02721;
    const C: f64 = 137.0367;
    let lkev = kev.ln();
    let rx = kev / C1;
    let (mut fp, mut fpp) = (0.0, 0.0);
    // GSAS-II subtracts the energy term of the last orbital with IfBe != 0.
    let mut el_eterm = 0.0;
    for o in orbitals {
        let bb = o.bb;
        if o.if_be != 0 {
            el_eterm = o.el_eterm;
        }
        let mut cx = 0.0;
        if o.bind_en <= kev {
            cx = aitken(o, lkev).exp() / AU;
        }
        let mut corr = 0.0;
        let fpi = if o.if_be == 0 && o.bind_en >= kev {
            cx = 0.0;
            corr = 0.5 * o.sedge * bb * bb * ((rx - bb) / (-rx - bb)).ln() / rx;
            dgauss(o, cx, rx, 3)
        } else {
            if cx != 0.0 {
                corr = -0.5 * cx * rx * ((rx + bb) / (rx - bb)).ln();
            }
            dgauss(o, cx, rx, o.if_be)
        };
        fp += (fpi + corr) * C / (2.0 * std::f64::consts::PI.powi(2));
        fpp += C * cx * rx / (4.0 * std::f64::consts::PI);
    }
    if !orbitals.is_empty() {
        fp -= el_eterm;
    }
    (fp, fpp)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn f0_at_zero_is_close_to_electron_count() {
        assert!((element("O").unwrap().f0(0.0) - 8.0).abs() < 0.01);
        assert!((element("xe").unwrap().f0(0.0) - 54.0).abs() < 0.01);
    }

    fn species(s: &str) -> Species {
        Species::resolve(s).unwrap().0
    }

    #[test]
    fn species_ions_isotopes_and_pseudo_atoms() {
        assert_eq!(species("O2-").symbol, "O-2");
        assert_eq!(species("O-2").symbol, "O-2");
        assert_eq!(species("Br-").symbol, "Br-1");
        assert_eq!(species("Br1-").symbol, "Br-1");
        assert_eq!(species("Li+").symbol, "Li+1");
        let (n, warn) = Species::resolve("N3-").unwrap();
        assert_eq!(n.symbol, "N");
        assert!(warn.unwrap().contains("neutral N"));
        assert_eq!(species("BR").symbol, "Br");

        let d = species("D");
        assert!((d.f0(0.0) - species("H").f0(0.0)).abs() < 1e-3, "D scatters X-rays like H");
        assert!((d.b_neutron().unwrap() - 0.668).abs() < 2e-3, "D natural b {:?}", d.b_neutron());
        assert!((species("2H").b_neutron().unwrap() - 0.6681).abs() < 1e-4);
        assert!((species("H").b_neutron().unwrap() + 0.37395).abs() < 1e-6);
        assert_eq!(species("13C").symbol, "C");

        let wa = species("Wa");
        assert_eq!(wa.valid_s_max(), Some(PSEUDO_S_MAX));
        assert!((wa.f0(0.0) - 9.9992).abs() < 1e-3);
        assert_eq!(wa.fprime(1.5406), (0.0, 0.0));
        let water = 2.0 * species("H").b_neutron().unwrap() + species("O").b_neutron().unwrap();
        assert!((wa.b_neutron().unwrap() - water).abs() < 1e-12);
        assert!(species("Me").b_neutron().is_ok());
        assert!(species("O").valid_s_max().is_none());
        assert!(Species::resolve("wa").is_err(), "pseudo atoms are case-sensitive");
    }

    #[test]
    fn species_errors() {
        let e = Species::resolve("Qz").unwrap_err();
        assert!(e.contains("Qz"), "{e}");
        assert!(Species::resolve("").is_err());
        assert!(Species::resolve("99Xe").is_err());
        assert!(species("Sm").b_neutron().unwrap_err().contains("resonant"));
    }

    #[test]
    fn unknown_element_is_an_error() {
        assert!(element("Qq").is_err());
        assert!(element("").is_err());
    }
}
