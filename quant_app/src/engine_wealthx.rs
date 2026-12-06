use std::collections::{BTreeMap, HashMap};
#[cfg(not(target_arch = "wasm32"))]
use std::path::Path;

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

use crate::common::{
    calc_cagr, calc_capital_plan, calc_yearly_rows, compute_sma, downsample_curve, BenchmarkRow,
    CapitalCalc, CurvePoint, DailyBar, TargetAllocation, YearlyRow,
};
#[cfg(not(target_arch = "wasm32"))]
use crate::hive_csv::load_daily_bars;

pub const WEALTHX_TICKERS: [&str; 8] = ["IVV", "QQQM", "VT", "GLDM", "SHLD", "SMH", "SGOV", "THB=X"];
const CORE_MASTERS: [&str; 6] = ["IVV", "QQQM", "VT", "GLDM", "SMH", "SGOV"];
const ALL_MASTERS: [&str; 7] = ["IVV", "QQQM", "VT", "GLDM", "SHLD", "SMH", "SGOV"];
const LOOKBACKS: [usize; 3] = [21, 63, 126];

#[derive(Copy, Clone, Eq, PartialEq)]
enum FundTier {
    SeriesX,
    WarTheme,
    Semi,
    Gov,
    Mmf,
}

struct FundMeta {
    code: &'static str,
    rmf: &'static str,
    master: &'static str,
    role: &'static str,
    tier: FundTier,
    defensive: bool,
}

const RISK_FUNDS: [FundMeta; 6] = [
    FundMeta {
        code: "TLUS500-UH-X",
        rmf: "TLUS500RMF",
        master: "IVV",
        role: "หุ้นใหญ่สหรัฐฯ (S&P 500)",
        tier: FundTier::SeriesX,
        defensive: false,
    },
    FundMeta {
        code: "TLUSNDQ-UH-X",
        rmf: "TLUSNDQRMF",
        master: "QQQM",
        role: "หุ้นเทคสหรัฐฯ (Nasdaq-100)",
        tier: FundTier::SeriesX,
        defensive: false,
    },
    FundMeta {
        code: "TLWORLD-X",
        rmf: "TLWORLDRMF",
        master: "VT",
        role: "หุ้นโลก (Total World)",
        tier: FundTier::SeriesX,
        defensive: false,
    },
    FundMeta {
        code: "ONE-GOLD-X-UH",
        rmf: "ONE-GOLD-X-UH",
        master: "GLDM",
        role: "ทองคำแท่ง 100% (GLDM)",
        tier: FundTier::SeriesX,
        defensive: true,
    },
    FundMeta {
        code: "TLDEFENSE",
        rmf: "TLDEFENSERMF",
        master: "SHLD",
        role: "อาวุธ/กลาโหมโลก UH (SHLD)",
        tier: FundTier::WarTheme,
        defensive: true,
    },
    FundMeta {
        code: "SCBSEMI(A)",
        rmf: "SCBSEMI(RMF)",
        master: "SMH",
        role: "หุ้นชิป/เซมิคอนดักเตอร์ (SMH)",
        tier: FundTier::Semi,
        defensive: false,
    },
];

fn find_fund(code: &str) -> Option<&'static FundMeta> {
    RISK_FUNDS.iter().find(|f| f.code == code)
}

#[derive(Debug, Deserialize)]
pub struct WealthxQuery {
    pub capital: Option<f64>,
    pub top_k: Option<usize>,
    pub buy_fee: Option<f64>,
    pub sell_fee: Option<f64>,
    pub mgmt_fee_yr: Option<f64>,
    pub mmf_yield_yr: Option<f64>,
    pub target_daily: Option<f64>,
    pub cash_fund: Option<String>,
    pub rmf: Option<bool>,
    pub start_date: Option<String>,
    pub fresh: Option<bool>,
}

#[derive(Clone, Debug, Serialize)]
pub struct WealthxScoreRow {
    pub code: String,
    pub master: String,
    pub role: String,
    pub ret_21d: f64,
    pub ret_63d: f64,
    pub ret_126d: f64,
    pub avg_score: f64,
    pub selected: bool,
}

#[derive(Debug, Serialize)]
pub struct WealthxResponse {
    pub strategy_name: String,
    pub capital_thb: f64,
    pub top_k: usize,
    pub cash_fund: String,
    pub rmf_mode: bool,
    pub start_date: String,
    pub end_date: String,
    pub days: f64,
    pub final_equity_thb: f64,
    pub roi_pct: f64,
    pub cagr_pct: f64,
    pub max_dd_pct: f64,
    pub switches: usize,
    pub total_fees_thb: f64,
    pub benchmarks: Vec<BenchmarkRow>,
    pub yearly: Vec<YearlyRow>,
    pub curve: Vec<CurvePoint>,
    pub capital_calc: CapitalCalc,
    pub last_updated: String,
    pub usd_thb: f64,
    pub ivv_price: f64,
    pub ivv_sma200: f64,
    pub ivv_bull: bool,
    pub regime_text: String,
    pub action_summary: String,
    pub scores: Vec<WealthxScoreRow>,
    pub targets: Vec<TargetAllocation>,
}

fn calc_master_scores(
    adj_maps: &HashMap<String, HashMap<String, f64>>,
    dates: &[String],
    idx: usize,
) -> (HashMap<String, f64>, HashMap<String, [f64; 3]>) {
    let mut scores = HashMap::new();
    let mut details = HashMap::new();
    let d_now = &dates[idx];
    for &m in &ALL_MASTERS {
        let Some(mp) = adj_maps.get(m) else {
            continue;
        };
        let Some(&p_now) = mp.get(d_now) else {
            continue;
        };
        let mut rets = [0.0; 3];
        let mut ok = true;
        for (j, &lb) in LOOKBACKS.iter().enumerate() {
            let d_prev = &dates[idx - lb];
            if let Some(&p_prev) = mp.get(d_prev) {
                rets[j] = (p_now / p_prev) - 1.0;
            } else {
                ok = false;
                break;
            }
        }
        if !ok {
            continue;
        }
        scores.insert(m.to_string(), (rets[0] + rets[1] + rets[2]) / 3.0);
        details.insert(m.to_string(), rets);
    }
    (scores, details)
}

fn select_weights(
    scores: &HashMap<String, f64>,
    bull: bool,
    top_k: usize,
    cash_fund: &str,
) -> HashMap<String, f64> {
    let hurdle = scores.get("SGOV").copied().unwrap_or(0.0);
    let mut cands: Vec<(&str, f64)> = RISK_FUNDS
        .iter()
        .filter_map(|f| {
            let sc = *scores.get(f.master)?;
            if sc > hurdle && sc > 0.0 && (bull || f.defensive) {
                Some((f.code, sc))
            } else {
                None
            }
        })
        .collect();
    cands.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let mut weights = HashMap::new();
    let slot_w = 1.0 / top_k.max(1) as f64;
    for (code, _) in cands.into_iter().take(top_k) {
        weights.insert(code.to_string(), slot_w);
    }
    let rem = 1.0 - weights.values().sum::<f64>();
    if rem > 1e-6 {
        weights.insert(cash_fund.to_string(), rem);
    }
    weights
}

fn eval_thb_bh(
    nav_map: &HashMap<String, f64>,
    eval_dates: &[String],
    capital: f64,
    buy_fee: f64,
) -> Option<(f64, f64, f64, f64, String)> {
    let sub: Vec<&String> = eval_dates.iter().filter(|d| nav_map.contains_key(*d)).collect();
    if sub.len() < 2 {
        return None;
    }
    let d0 = sub[0];
    let u = (capital * (1.0 - buy_fee)) / nav_map[d0];
    let mut peak = capital;
    let mut mdd = 0.0_f64;
    let mut final_eq = capital;
    for &d in &sub {
        let eq = u * nav_map[d];
        peak = peak.max(eq);
        mdd = mdd.max((peak - eq) / peak * 100.0);
        final_eq = eq;
    }
    let first_dt = NaiveDate::parse_from_str(d0, "%Y-%m-%d").ok()?;
    let last_dt = NaiveDate::parse_from_str(sub.last().unwrap(), "%Y-%m-%d").ok()?;
    let days = ((last_dt - first_dt).num_days().max(1)) as f64;
    Some((
        final_eq,
        (final_eq - capital) / capital * 100.0,
        calc_cagr(final_eq, capital, days),
        mdd,
        d0.clone(),
    ))
}

#[cfg(not(target_arch = "wasm32"))]
pub fn run_wealthx(data_dir: &Path, q: &WealthxQuery) -> Result<WealthxResponse, String> {
    let bars = load_daily_bars(data_dir, "wealthx")?;
    run_wealthx_bars(bars, q)
}

pub fn run_wealthx_bars(bars: Vec<DailyBar>, q: &WealthxQuery) -> Result<WealthxResponse, String> {
    let capital = q.capital.unwrap_or(35000.0).max(100.0);
    let top_k = q.top_k.unwrap_or(1).clamp(1, RISK_FUNDS.len());
    let buy_fee = q.buy_fee.unwrap_or(0.001).max(0.0);
    let sell_fee = q.sell_fee.unwrap_or(0.003).max(0.0);
    let mgmt_fee_yr = q.mgmt_fee_yr.unwrap_or(0.001).max(0.0);
    let mmf_yield_yr = q.mmf_yield_yr.unwrap_or(0.018).max(0.0);
    let target_daily = q.target_daily.unwrap_or(1000.0).max(1.0);
    let rmf_mode = q.rmf.unwrap_or(false);
    let cash_fund = match q.cash_fund.as_deref() {
        Some("TLMMF-A") => "TLMMF-A".to_string(),
        _ => "TLUSGOV".to_string(),
    };
    let start_date = q.start_date.clone().unwrap_or_else(|| "2022-01-01".to_string());
    let mut adj_maps: HashMap<String, HashMap<String, f64>> = HashMap::new();
    for &m in &ALL_MASTERS {
        adj_maps.insert(m.to_string(), HashMap::new());
    }
    let mut core_counts: BTreeMap<String, usize> = BTreeMap::new();
    let mut fx_raw: BTreeMap<String, f64> = BTreeMap::new();

    for b in bars {
        if b.symbol == "THB=X" {
            fx_raw.insert(b.date_utc, b.close);
        } else if let Some(mp) = adj_maps.get_mut(&b.symbol) {
            if mp.insert(b.date_utc.clone(), b.adj_close).is_none()
                && CORE_MASTERS.contains(&b.symbol.as_str())
            {
                *core_counts.entry(b.date_utc).or_insert(0) += 1;
            }
        }
    }

    let dates: Vec<String> = core_counts
        .into_iter()
        .filter(|&(_, c)| c == CORE_MASTERS.len())
        .map(|(d, _)| d)
        .collect();
    if fx_raw.is_empty() || dates.len() <= 210 {
        return Err("Insufficient WealthX data in data lake".to_string());
    }

    let fx_keys: Vec<String> = fx_raw.keys().cloned().collect();
    let mut fx_map: HashMap<String, f64> = HashMap::new();
    for d in &dates {
        let pos = fx_keys.partition_point(|k| k <= d);
        let chosen = if pos == 0 { &fx_keys[0] } else { &fx_keys[pos - 1] };
        fx_map.insert(d.clone(), fx_raw[chosen]);
    }

    let d0 = NaiveDate::parse_from_str(&dates[0], "%Y-%m-%d")
        .map_err(|e| format!("date parse: {e}"))?;
    let mut thb_nav: HashMap<String, HashMap<String, f64>> = HashMap::new();
    for f in &RISK_FUNDS {
        thb_nav.insert(f.code.to_string(), HashMap::new());
    }
    thb_nav.insert("TLUSGOV".to_string(), HashMap::new());
    thb_nav.insert("TLMMF-A".to_string(), HashMap::new());

    for d in &dates {
        let dt = NaiveDate::parse_from_str(d, "%Y-%m-%d").unwrap_or(d0);
        let yrs = ((dt - d0).num_days().max(0) as f64) / 365.25;
        let fx = fx_map[d];
        for f in &RISK_FUNDS {
            if let Some(&px) = adj_maps[f.master].get(d) {
                let drag_yr = match f.tier {
                    FundTier::SeriesX => mgmt_fee_yr,
                    FundTier::WarTheme => 0.005,
                    FundTier::Semi => 0.0116,
                    FundTier::Gov | FundTier::Mmf => 0.0015,
                };
                let v = px * fx * (1.0 - drag_yr).powf(yrs);
                thb_nav.get_mut(f.code).unwrap().insert(d.clone(), v);
            }
        }
        let usgov_v = adj_maps["SGOV"][d] * fx * (1.0 - 0.0015_f64).powf(yrs);
        thb_nav.get_mut("TLUSGOV").unwrap().insert(d.clone(), usgov_v);
        thb_nav
            .get_mut("TLMMF-A")
            .unwrap()
            .insert(d.clone(), 10.0 * (1.0 + mmf_yield_yr).powf(yrs));
    }

    let ivv_series: Vec<f64> = dates.iter().map(|d| adj_maps["IVV"][d]).collect();
    let regime_sma = compute_sma(&ivv_series, 200);
    let warmup = LOOKBACKS[2].max(200);

    let eval_indices: Vec<usize> = (warmup..dates.len())
        .filter(|&i| dates[i] >= start_date)
        .collect();
    if eval_indices.is_empty() {
        return Err(format!("No dates >= {start_date} after warmup"));
    }

    let eval_dates: Vec<String> = eval_indices.iter().map(|&i| dates[i].clone()).collect();
    let mut rebal_dates = HashMap::new();
    let mut prev_ym = String::new();
    for d in &eval_dates {
        let ym = &d[..7];
        if ym != prev_ym {
            rebal_dates.insert(d.clone(), ());
            prev_ym = ym.to_string();
        }
    }

    let mut cash = capital;
    let mut units: HashMap<String, f64> = HashMap::new();
    let mut peak = capital;
    let mut max_dd_pct = 0.0_f64;
    let mut switches = 0_usize;
    let mut total_fees_thb = 0.0_f64;
    let mut eq_series: Vec<(String, f64)> = Vec::with_capacity(eval_indices.len());

    let tier_of = |code: &str| {
        if code == "TLMMF-A" {
            FundTier::Mmf
        } else if code == "TLUSGOV" {
            FundTier::Gov
        } else {
            find_fund(code).map(|f| f.tier).unwrap_or(FundTier::SeriesX)
        }
    };
    let f_buy = |code: &str| match tier_of(code) {
        FundTier::Mmf | FundTier::Gov => 0.0,
        FundTier::WarTheme => 0.005,
        FundTier::Semi => 0.0107,
        FundTier::SeriesX => buy_fee,
    };
    let f_sell = |code: &str| match tier_of(code) {
        FundTier::Mmf | FundTier::Gov | FundTier::WarTheme | FundTier::Semi => 0.0,
        FundTier::SeriesX => sell_fee,
    };

    for &i in &eval_indices {
        let d = &dates[i];
        let mut cur_eq = cash
            + units
                .iter()
                .map(|(c, &u)| u * thb_nav[c][d])
                .sum::<f64>();

        if rebal_dates.contains_key(d) {
            let (scores, _) = calc_master_scores(&adj_maps, &dates, i);
            let bull = adj_maps["IVV"][d] > regime_sma[i].unwrap_or(f64::MAX);
            let weights = select_weights(&scores, bull, top_k, &cash_fund);

            let held: Vec<String> = units.keys().cloned().collect();
            for code in held {
                if !weights.contains_key(&code) {
                    let u = units.remove(&code).unwrap_or(0.0);
                    let gross = u * thb_nav[&code][d];
                    let fee_amt = gross * f_sell(&code);
                    cash += gross - fee_amt;
                    total_fees_thb += fee_amt;
                    switches += 1;
                }
            }

            cur_eq = cash
                + units
                    .iter()
                    .map(|(c, &u)| u * thb_nav[c][d])
                    .sum::<f64>();
            for (code, &w) in &weights {
                let nav_px = thb_nav[code][d];
                let have = units.get(code).copied().unwrap_or(0.0) * nav_px;
                let diff = cur_eq * w - have;
                if diff < -50.0 {
                    let su = (-diff) / nav_px;
                    let gross = su * nav_px;
                    let fee_amt = gross * f_sell(code);
                    *units.entry(code.clone()).or_insert(0.0) -= su;
                    cash += gross - fee_amt;
                    total_fees_thb += fee_amt;
                    switches += 1;
                }
            }

            cur_eq = cash
                + units
                    .iter()
                    .map(|(c, &u)| u * thb_nav[c][d])
                    .sum::<f64>();
            for (code, &w) in &weights {
                let nav_px = thb_nav[code][d];
                let have = units.get(code).copied().unwrap_or(0.0) * nav_px;
                let diff = cur_eq * w - have;
                if diff > 50.0 && cash > 50.0 {
                    let buy_gross = cash.min(diff);
                    let fee_amt = buy_gross * f_buy(code);
                    *units.entry(code.clone()).or_insert(0.0) += (buy_gross - fee_amt) / nav_px;
                    cash -= buy_gross;
                    total_fees_thb += fee_amt;
                    switches += 1;
                }
            }

            cur_eq = cash
                + units
                    .iter()
                    .map(|(c, &u)| u * thb_nav[c][d])
                    .sum::<f64>();
        }

        peak = peak.max(cur_eq);
        max_dd_pct = max_dd_pct.max((peak - cur_eq) / peak * 100.0);
        eq_series.push((d.clone(), cur_eq));
    }

    let first_dt = NaiveDate::parse_from_str(&eval_dates[0], "%Y-%m-%d").unwrap_or(d0);
    let last_dt = NaiveDate::parse_from_str(eval_dates.last().unwrap(), "%Y-%m-%d").unwrap_or(d0);
    let days = ((last_dt - first_dt).num_days().max(1)) as f64;
    let final_eq = eq_series.last().map(|x| x.1).unwrap_or(capital);
    let roi_pct = (final_eq - capital) / capital * 100.0;
    let cagr_pct = calc_cagr(final_eq, capital, days);

    let yearly_input: Vec<(i32, f64)> = eq_series
        .iter()
        .map(|(d, eq)| (d[..4].parse::<i32>().unwrap_or(2026), *eq))
        .collect();
    let yearly = calc_yearly_rows(&yearly_input, capital);

    let ivv_u = (capital * (1.0 - buy_fee)) / thb_nav["TLUS500-UH-X"][&eval_dates[0]];
    let raw_curve: Vec<CurvePoint> = eq_series
        .iter()
        .map(|(d, eq)| CurvePoint {
            label: d.clone(),
            strategy: (*eq * 100.0).round() / 100.0,
            benchmark: (ivv_u * thb_nav["TLUS500-UH-X"][d] * 100.0).round() / 100.0,
        })
        .collect();
    let curve = downsample_curve(raw_curve, 180);

    let mut benchmarks = vec![BenchmarkRow {
        name: format!("WealthX Rotation Top-{top_k} ({cash_fund})"),
        final_eq,
        roi_pct,
        cagr_pct,
        max_dd_pct,
        note: format!("สลับ {switches} ครั้ง (ค่าธรรมเนียม {total_fees_thb:.0} บ.)"),
    }];
    for (name, key, bf, note) in [
        ("Hold SCBSEMI(A) (SMH)", "SCBSEMI(A)", 0.0107, "หุ้นชิป/เซมิคอนดักเตอร์"),
        ("Hold ONE-GOLD-X-UH (GLDM)", "ONE-GOLD-X-UH", buy_fee, "ทองคำแท่ง 100%"),
        ("Hold TLUSNDQ-UH-X (QQQM)", "TLUSNDQ-UH-X", buy_fee, "Nasdaq-100 Unhedged"),
        ("Hold TLUS500-UH-X (IVV)", "TLUS500-UH-X", buy_fee, "S&P 500 Unhedged"),
        ("Hold TLWORLD-X (VT)", "TLWORLD-X", buy_fee, "หุ้นโลก Unhedged"),
        ("Hold TLDEFENSE (SHLD*)", "TLDEFENSE", 0.005, "อาวุธ/กลาโหมโลก UH"),
        ("Hold TLUSGOV (SGOV UH)", "TLUSGOV", 0.0, "US T-Bill ดอลลาร์ UH"),
        ("Hold TLMMF-A (ตลาดเงิน)", "TLMMF-A", 0.0, "1.8%/ปี นิ่งปลอดภัย"),
    ] {
        if let Some((fe, r, c, m, st_d)) = eval_thb_bh(&thb_nav[key], &eval_dates, capital, bf) {
            let full_note = if st_d != eval_dates[0] {
                format!("{note} (เริ่ม {st_d})")
            } else {
                note.to_string()
            };
            benchmarks.push(BenchmarkRow {
                name: name.to_string(),
                final_eq: fe,
                roi_pct: r,
                cagr_pct: c,
                max_dd_pct: m,
                note: full_note,
            });
        }
    }

    let last_idx = dates.len() - 1;
    let last_d = &dates[last_idx];
    let usd_thb = fx_map[last_d];
    let ivv_price = adj_maps["IVV"][last_d];
    let ivv_sma200 = regime_sma[last_idx].unwrap_or(0.0);
    let ivv_bull = ivv_price > ivv_sma200;
    let (live_scores, live_details) = calc_master_scores(&adj_maps, &dates, last_idx);
    let live_weights = select_weights(&live_scores, ivv_bull, top_k, &cash_fund);

    let mut score_rows: Vec<WealthxScoreRow> = RISK_FUNDS
        .iter()
        .filter_map(|f| {
            let d = live_details.get(f.master)?;
            let avg = *live_scores.get(f.master)?;
            let display_code = if rmf_mode { f.rmf } else { f.code };
            Some(WealthxScoreRow {
                code: display_code.to_string(),
                master: f.master.to_string(),
                role: f.role.to_string(),
                ret_21d: d[0] * 100.0,
                ret_63d: d[1] * 100.0,
                ret_126d: d[2] * 100.0,
                avg_score: avg * 100.0,
                selected: live_weights.contains_key(f.code),
            })
        })
        .collect();
    score_rows.sort_by(|a, b| {
        b.avg_score
            .partial_cmp(&a.avg_score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let sgov_d = live_details["SGOV"];
    score_rows.push(WealthxScoreRow {
        code: "(เกณฑ์วัด SGOV)".to_string(),
        master: "SGOV".to_string(),
        role: "เกณฑ์ขั้นต่ำที่ต้องเอาชนะ".to_string(),
        ret_21d: sgov_d[0] * 100.0,
        ret_63d: sgov_d[1] * 100.0,
        ret_126d: sgov_d[2] * 100.0,
        avg_score: live_scores["SGOV"] * 100.0,
        selected: false,
    });

    let mut target_allocs: Vec<TargetAllocation> = live_weights
        .iter()
        .map(|(code, &w)| {
            let show_code = if rmf_mode {
                find_fund(code)
                    .map(|f| f.rmf)
                    .unwrap_or(if code == "TLMMF-A" { "TLMMRMF" } else { code })
            } else {
                code.as_str()
            };
            let note = if code == "TLMMF-A" {
                "พักเงินบาทนิ่ง ปลอดภัย ค่าสับ 0%".to_string()
            } else if code == "TLUSGOV" {
                "พักเป็น USD T-Bill หนีบาทอ่อน ค่าสับ 0%".to_string()
            } else if code == "ONE-GOLD-X-UH" {
                "บลจ.วรรณ (ข้ามค่ายจาก TL* ให้กดขายคืน -> ซื้อใหม่)".to_string()
            } else if code == "SCBSEMI(A)" {
                "บลจ.ไทยพาณิชย์ (ข้ามค่ายให้กดขายคืน -> ซื้อใหม่)".to_string()
            } else {
                "สับเปลี่ยนในแอป WealthX ก่อน 15:30 น.".to_string()
            };
            TargetAllocation {
                code: show_code.to_string(),
                pct: w * 100.0,
                amount: capital * w,
                qty: None,
                note,
            }
        })
        .collect();
    target_allocs.sort_by(|a, b| b.pct.partial_cmp(&a.pct).unwrap_or(std::cmp::Ordering::Equal));

    let action_summary = target_allocs
        .iter()
        .map(|t| format!("{} {:.0}% ({:.0} บ.)", t.code, t.pct, t.amount))
        .collect::<Vec<_>>()
        .join(" + ");

    let regime_text = if ivv_bull {
        format!("ขาขึ้น (S&P500 > SMA200 -> ถือ Top-{top_k} กองที่ชนะ SGOV)")
    } else {
        format!(
            "ขาลง/ป้องกันตัว (S&P500 <= SMA200 -> ถือได้เฉพาะ ONE-GOLD-X-UH / TLDEFENSE หรือพักใน {cash_fund})"
        )
    };

    Ok(WealthxResponse {
        strategy_name: format!("WealthX + Wartime UH Top-{top_k} ({cash_fund})"),
        capital_thb: capital,
        top_k,
        cash_fund,
        rmf_mode,
        start_date: eval_dates[0].clone(),
        end_date: eval_dates.last().unwrap().clone(),
        days,
        final_equity_thb: final_eq,
        roi_pct,
        cagr_pct,
        max_dd_pct,
        switches,
        total_fees_thb,
        benchmarks,
        yearly,
        curve,
        capital_calc: calc_capital_plan(cagr_pct, target_daily),
        last_updated: last_d.clone(),
        usd_thb,
        ivv_price,
        ivv_sma200,
        ivv_bull,
        regime_text,
        action_summary,
        scores: score_rows,
        targets: target_allocs,
    })
}
