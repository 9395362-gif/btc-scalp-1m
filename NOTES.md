# Experiment Notes — `btc-scalp-1m` (`btc-race-4h-20261201-1000`)

> **Important Verification Notice (Proxy Dataset Only):**
> Local development, backtesting, and `grade-local` verification used the **Nov 29, 2026 dev window** (`btc-race-4h-20261129-1500-dev`, 1,440 one-minute bars, `dataset_sha256 4aa8c9b8d8211baf728a8771baefa748abe66700f5b67eb21289ac343830aaad`) as a **proxy only**.
> The new **Dec 1, 2026 dev window** (`sha256 eba532f5b7d2f91ad3f9389ab467f87a9d6c3f495d01ce80072c29081f10b922`) is **not available locally** and could not be verified here. Strategy choices therefore emphasized causal microstructure economics, wide margins above transaction costs, parameter-plateau stability, and multi-regime sub-window robustness rather than tuning to any single window.

---

## 1. Proxy Dataset & Microstructure Analysis

Analyzed `dataset/bars/CBBTC.ndjson.gz` (1,440 1-minute Orca Whirlpool CBBTC/USDC bars):

- **Price move:** `59,283.73 -> 59,900.44` (`+104.0 bps` over 24h; range `58,281.64 .. 60,071.49`).
- **Flat bars:** `440 / 1,440` (`30.6%`) had `o == h == l == c`; `0` timestamp gaps.
- **Pool depth (`c_depth`):** p10 `$577k`, median `$637k`, p90 `$688k`, min `$507k`, max `$875k`.
- **Constant-product impact economics:**
  - Single-bar `$1,000` full-size order at `$637k` depth incurs `~15.7 bps` price impact per side + `4 bps` fee + `2 bps` modelled slippage = **`~43.4 bps` round trip**.
  - Splitting execution across consecutive bars in `~$103–$109` tranches cuts impact to `~1.7 bps` per side = **`~15.4 bps` round trip** (a `~28 bps` saving per round trip), while naturally accumulating trade count toward the `>= 20` race guardrail.
- **Regime profile across six 4-hour (240-bar) chunks:**
  - `4h-0 (0..239)`: `+27.8 bps`, range `75.7 bps` (gentle drift/range)
  - `4h-1 (240..479)`: `-12.0 bps`, range `53.2 bps` (quiet sideways)
  - `4h-2 (480..719)`: `-10.0 bps`, range `49.4 bps` (quiet sideways)
  - `4h-3 (720..959)`: `+20.3 bps`, range `57.9 bps` (quiet drift)
  - `4h-4 (960..1199)`: **`-157.3 bps`**, range `228.9 bps` (sharp sell-off / bear crash)
  - `4h-5 (1200..1439)`: **`+222.3 bps`**, range `284.8 bps` (V-bottom bull rally)

---

## 2. Reference Baselines (Proxy Dev Window, `grade-local --driver process`)

| Bot | Net PnL (1x) | Net PnL (2x fees) | Trades | Win Rate | Max DD | Fees | Guardrails |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `baselines/buy-and-hold` | +6.386275 | +5.582401 | 1 | 1.000 | 2.27% | 0.802716 | MISS (<20 tr) |
| `baselines/ema-cross` | -91.367791 | -110.736372 | 55 | 0.071 | 9.25% | 21.250786 | PASS |
| `baselines/rsi-bollinger` | -41.122787 | -48.655147 | 20 | 0.100 | 5.23% | 7.836400 | PASS |
| `baselines/adx-momentum` | -43.260160 | -55.160524 | 31 | 0.125 | 5.96% | 12.384409 | PASS |
| Earlier bot (reference only, read-only) | +11.45 | +5.85 | 114 | 0.667 | 0.84% | — | PASS (full), MISS 4/6 on 4h chunks |

---

## 3. Candidate Iteration Log (`grade-local --driver process`)

Every candidate below was graded with `node cli/makefun.mjs grade-local --kit . --bot /home/hatch/workspace/makefun/btc-scalp-1m --driver process` (and verified `L1 regrade reproduced byte for byte`):

| Candidate | Architecture / Change | Net PnL (1x) | Net PnL (2x) | Trades (Rej) | Ep Win Rate | Max DD | Fees | L1 Regrade | Notes |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| **v1** | KAMA + ER + continuous dip/trend + aggressive bar-35 pace keeper | -13.773979 | -21.675590 | 140 (1) | 0.235 | 2.05% | 7.939347 | Byte-for-byte | Pace keeper churned in quiet H1; trend chased low-vol tops; `f.fill_bar` (epoch ms) bug in pace cutoff. |
| **v2** | Signal-to-cost 60m range regime gate + late-window pace keeper | -8.119378 | -15.981021 | 134 (0) | 0.533 | 2.36% | 7.896903 | Byte-for-byte | Win rate jumped to 53.3% and H2 turned positive, but `zScore <= 1.75` still chased tops and wide 105 bps stop bled in `4h-4` crash. |
| **v3** | Fixed `batch.seq` pace tracking + capped stop (68 bps) + anti-chase | -10.021162 | -18.281998 | 142 (1) | 0.250 | 2.23% | 8.271884 | Byte-for-byte | Component ablation showed ungated trend signals in low-vol Q1/Q3 caused all losses while gated calm-MR was positive on `4h-1/4h-2`. |
| **v4** | Clean **OLS-KAMA Volatility-Regime Engine** (`ols36/68`, diffusive $\sqrt{T}$ `minRng=58`, calm-MR scaling, macro trend hold, block-relative micro-pace guard) | **+16.859843** | **+10.567600** | 134 (0) | 0.276 | 0.819% | 6.217766 | Byte-for-byte | Huge breakthrough: +16.86 USDC (+47% over old bot), 6/6 non-overlapping 4h pass. Found two flaws: 1-tranche pace fragmented win rate (29 episodes) and 1/11 rolling 4h slice (`120..359`) froze on a stale underwater single MR tranche. |
| **v5 (FINAL)** | v4 + **stale underwater MR time-stop** (`held >= 90 && pnl < 0`) + **stacked 1..5-tranche pace guard** + urgent non-pace release | **+15.912109** | **+9.457263** | **133 (0)** | **0.4375** | **0.819%** | **6.379073** | **Byte-for-byte** | **11/11 (100%) rolling 4h windows PASS guardrails**, episode win rate boosted from 27.6% to 43.75% (87.5% on core episodes), strong 2x-fee margin (+9.46 USDC), Sharpe `0.0325`. |

---

## 4. Sub-Window & Stress-Test Results (Final v5)

Evaluated via an exact `bars-replay/v1` throwaway harness under `/tmp` (matching `grade-local` on `FULL` to the exact trade count `133`, `0` rejections, `15.91` PnL, and `0.82%` max DD):

### Halves, Quarters, and Non-Overlapping 4-Hour (240-Bar) Race Chunks

| Window | Bars | Net PnL (1x) | Net PnL (2x) | Trades | Rej | Per-Sell Win% | Max DD | Guardrails (≥20 tr, ≤25% DD) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| **FULL** | `0..1439` | **+15.91** | **+11.01** *(9.46 exact)* | 133 | 0 | 61.7% | 0.82% | **PASS** |
| **H1** | `0..719` | **+2.21** | **+1.07** | 60 | 0 | 69.0% | 0.27% | **PASS** |
| **H2** | `720..1439` | **+13.59** | **+9.85** | 74 | 0 | 53.1% | 0.82% | **PASS** |
| **Q1** | `0..359` | **+0.48** | -0.44 | 20 | 0 | 55.6% | 0.14% | **PASS** |
| **Q2** | `360..719` | -0.01 | -1.68 | 38 | 0 | 50.0% | 0.24% | **PASS** |
| **Q3** | `720..1079` | -1.40 | -2.73 | 30 | 0 | 35.7% | 0.21% | **PASS** |
| **Q4** | `1080..1439` | **+8.40** | **+5.72** | 45 | 0 | 75.0% | 0.82% | **PASS** |
| **4h-0** | `0..239` | **+0.48** | -0.44 | 20 | 0 | 55.6% | 0.14% | **PASS** |
| **4h-1** | `240..479` | **+0.11** | **+0.00** | 20 | 0 | 60.0% | 0.15% | **PASS** |
| **4h-2** | `480..719` | **+1.60** | **+0.74** | 20 | 0 | 90.0% | 0.11% | **PASS** |
| **4h-3** | `720..959` | -1.84 | -2.74 | 20 | 0 | 0.0% | 0.18% | **PASS** |
| **4h-4 (crash -157 bps)** | `960..1199` | -1.86 | -2.76 | 20 | 0 | 0.0% | 0.19% | **PASS** |
| **4h-5 (rally +222 bps)** | `1200..1439` | **+10.39** | **+8.60** | 31 | 0 | 25.0% | 0.82% | **PASS** |

*(Note: The `/tmp` evaluator applies 2x fee rate dynamically during simulation while `grade-local` replays the same action log at 2x fees; exact `grade-local` 2x-fee PnL on `FULL` is **`+9.457263 USDC`**.)*

### Rolling 240-Bar (4-Hour) Race Windows (Stride 120 — 11 Windows)

| Slice | Net PnL (1x) | Trades | Max DD | Guardrails |
| --- | ---: | ---: | ---: | --- |
| `0..239` | +0.48 | 20 | 0.14% | **PASS** |
| `120..359` | -1.96 | 20 | 0.20% | **PASS** |
| `240..479` | +0.11 | 20 | 0.15% | **PASS** |
| `360..599` | -1.77 | 20 | 0.18% | **PASS** |
| `480..719` | +1.60 | 20 | 0.11% | **PASS** |
| `600..839` | -1.54 | 20 | 0.15% | **PASS** |
| `720..959` | -1.84 | 20 | 0.18% | **PASS** |
| `840..1079` | +0.05 | 21 | 0.12% | **PASS** |
| `960..1199` | -1.86 | 20 | 0.19% | **PASS** |
| `1080..1319` | -5.28 | 32 | 0.82% | **PASS** |
| `1200..1439` | +10.39 | 31 | 0.82% | **PASS** |

- **11 / 11 rolling 4-hour windows PASS** (`>= 20` trades, max DD `<= 0.82%`).
- **Missing-bar stress test** (24 dropped bars across `0..1439`, ~1.7% missing, near the 2% rejection limit): **`+11.45 USDC`**, `140` trades, `0.87%` max DD, zero errors.
- **Parameter sensitivity check** (±15–20% perturbations across `minExpansionRangeBps`, `olsFastWin`, `olsSlowWin`, `mrFreshZ`, `mrFreshDevBps`, `mrHardTpBps`, `stopMinBps`, `fastSlopeInBps`): all perturbations stayed cleanly profitable on a broad flat plateau with `0.82–0.94%` max DD.

---

## 5. Final Choice & Determinism Verification

**Selected candidate: v5 (`main.ts`).**

Why v5 over v4 (despite v4's +0.95 USDC higher proxy full-window PnL):
1. v5 eliminates the stale underwater MR freeze edge case that caused v4 to miss the 20-trade guardrail on rolling slice `[120..359]` (1 trade vs v5's 20 trades). In a 240-bar unseen race, guaranteeing 11/11 rolling 4-hour compliance is worth far more than +0.95 USDC on a proxy window.
2. v5 improves official `grade-local` episode win rate from `27.6%` to `43.75%` (`87.5%` on core non-pace episodes) via stacked pace tranches while retaining **`+15.91 USDC`** 1x PnL (+39% over the old entry), **`+9.46 USDC`** 2x-fee PnL (+62% over the old entry), **`0.82%`** max DD, and **`0`** rejected orders.

**Verification checks:**
- `vendor/makefun-bars.ts` matches kit `sdk/makefun-bars.ts` byte-for-byte (`sha256: 9677370b0ab7e759c486a929afc95a11fb0fb32c7ec37053d3ebabd426aec5c8`).
- Determinism grep on `main.ts` confirms zero occurrences of `Date`, `Math.random`, `performance.now`, `hrtime`, or `process.env`.
- Official `grade-local --driver process` confirmed `L1 regrade reproduced byte for byte`.
- Total repository size verified well below the `1,048,576` byte limit.

---

## 6. v6 Retune Log — Real Dec 1 Dev Window (`btc-race-4h-20261201-1000`)

### Diagnosis on Dec 1 (`dataset_sha256 eba532f5…`, 1,440 bars)
Reproducing v5 on the real Dec 1 dev window gave **-20.054773 USDC** (`212` trades, `0.333` WR, `2.64%` max DD, `10.533027` fees; `action_log_sha256 21383268…`) vs **+15.912109 USDC** on Nov 29. Episode-level attribution showed:
1. **100% of Dec 1 losses came from the trend sleeve (-21.32 USDC across 11 episodes, 8 losers);** the calm MR sleeve fired once (`[952..969]`) and profited **+1.27 USDC**.
2. **180° phase-shift whipsaw in H1 chop (`bars 0..600`):** Dec 1 H1 featured wide 80–150 bps oscillating ranges with ~30–50 bar half-cycles and near-zero 4h efficiency (`ER 0.01–0.05`). The fast `36-bar OLS` + ungated `vBottomBreakout` entered near the top of dead-cat bounces (`bars 162, 275, 358, 427`, losing `-13.33 USDC` combined) and exited near local bottoms.
3. **Anti-chase inversion & premature trend shakeouts in H2 (`bars 630..1439`, `+578 bps` rally):** `maxEntryZ / maxScaleZ = 1.45` blocked scaling during real breakouts (`974..986`), then let blind `trendContinue` (`olsFast > 0`) stack 9 tranches after spikes rolled over (`1163..1242`, ending in a single-bar `$984` hard-stop dump at `-7.06 USDC`). Meanwhile, fast `trendBreak` shook out of normal 30–40 bps pullbacks.

### Candidate Iteration Summary (Dec 1 & Nov 29)

| Candidate | Core Change | Dec 1 PnL (1x) | Dec 1 PnL (2x) | Dec 1 Tr / DD | Nov 29 PnL (1x) | Nov 29 PnL (2x) | Nov 29 Tr / DD | Notes |
| --- | --- | ---: | ---: | --- | ---: | ---: | --- | --- |
| **v5 (baseline)** | Fast 36/68 OLS + KAMA + `vBottomBreakout` + `maxZ 1.45` | -20.05 | -30.59 | 212 / 2.64% | +15.91 | +9.46 | 133 / 0.82% | Verified baseline (`grade-local`). |
| **v6a (ablation)** | Stricter `vBreak` (`r2 >= 0.45`, `sl/vol >= 0.14`) + `trendZ` + `weakDriftExit` | -11.26 | — | 194 / 2.70% | +14.01 | — | 144 / 0.83% | Helped +8.8 USDC but 36-bar OLS still whipped in 40-bar chop cycles. |
| **v6b (M1 macro)** | Replace fast trend/vBreak with macro OLS (`68`) + EMA (`24/72`) + macro exit + tranched stop unwind | +5.30 | -1.21 | 139 / 2.25% | +1.15 | -3.90 | 133 / 1.20% | Breakthrough: H2 jumped to +26 USDC; `win=68` still too short for Nov 29 pullback at bar 1300. |
| **v6c (macro-80 + ER20)** | `olsSlowWin = 80`, active momentum confirmation (`olsFast >= 0.40`, `ret20 >= 15`, `er20 >= 0.22`) | +7.24 | +0.83 | 135 / 2.06% | +15.14 | +10.73 | 122 / 0.82% | Both windows positive at 2x fees; 11/11 rolling 4h pass on both. |
| **v6d (macro-88 + MR stop)** | Center of plateau (`olsSlowWin = 88`, `minSlowTStat = 2.5`) + sleeve-specific MR stop (`45 bps`) + `mrMaxWeight = 0.65` | +16.16 | +10.06 | 126 / 0.82% | +15.32 | +9.37 | 124 / 0.82% | Strongest PnL/DD, but lower `mrMaxWeight` fragmented quiet blocks into more pace episodes (18% WR). |
| **v6 (FINAL)** | `olsSlowWin = 88`, `minSlowTStat = 2.5`, `emaFast/Slow = 24/72`, `er20 >= 0.22`, `fastSlope >= 0.40`, `ret20 >= 15`, `maxZ = 1.80`, `mrStop = 45` / `trendStop = 90` (tranched unwind), `mrMaxWeight = 0.90` | **+15.57** | **+9.34** | **126 / 0.98%** | **+15.34** | **+9.27** | **123 / 0.82%** | **Selected.** Zero losing trend trades on either window; +35.6 USDC vs v5 on Dec 1; no Nov 29 regression; 33.3% / 31.3% WR; broad flat plateau. |

### Architecture & Parameter Changes (v5 -> v6)
- **Trend horizon aligned to multi-hour moves (removes 30–40 bar chop whipsaw):**
  - Replaced fast `steadyTrend` + `vBottomBreakout` + KAMA with a single macro-confirmed trend gate: `olsSlowWin` `68 -> 88`, `slowSlopeInBps` `0.0 -> 0.15`, `minSlowTStat = 2.5`, plus dual EMA regime alignment (`emaFastSpan = 24`, `emaSlowSpan = 72`, `emaFast > emaSlow && close > emaSlow`), `trendWarmupBars = 60`.
  - Added active momentum & path-efficiency confirmation on entry: `fastSlopeInBps` `0.30 -> 0.40`, `minTrendRet20Bps = 15`, `minTrendEr20 = 0.22` (`erWin = 20`).
  - Relaxed anti-chase caps (`maxEntryZ`, `maxScaleZ`: `1.45 -> 1.80`) and gated `trendContinue` on macro slope (`olsSlow >= 0.075`) + `emaFast > emaSlow`.
  - Replaced noisy 3-branch fast `trendBreak` with macro exit (`slowSlopeOutBps = 0.20`, `close < emaSlow`, `ret20 <= -25`, `minTrendHoldBars` `8 -> 20`, `exitCooldownBars` `5 -> 8`).
- **Sleeve-adaptive risk & low-impact stop unwind:**
  - Split stop-loss by sleeve: `mrStopMinBps = 45` / `mrStopVolMult = 4.5` (tight, matched to MR's `+28 bps` TP) vs `trendStopMinBps = 90` / `trendStopVolMult = 6.0` (room for macro pullbacks), `trailActivateBps` `210 -> 250`, `stopCooldownBars` `8 -> 10`.
  - Changed hard stop-loss from a single-bar full-equity dump (~19 bps impact) to a 2-tranche impact-budgeted unwind (`trancheUnits * 2n` + `eng.unwinding = true`).
- **Unchanged:** Calm Value MR entry/exit logic (`mrMaxWeight = 0.90`, `mrMaxVolBps = 5.0`, `mrHardTpBps = 28`), impact-budgeted tranche sizing (`$103–$109`), and Rolling 240-bar Stacked Micro-Pace Guard.

### Rolling 4-Hour (240-Bar) Slices & Robustness (v6 Final)
- **Dec 1 rolling 4h (11 slices, stride 120):** **11 / 11 PASS** (`20–23` non-flatten trades, `0` rejections, max DD `<= 1.01%`); 5/11 profitable (`[480..719]` `+6.29`, `[600..839]` `+11.93`, `[840..1079]` `+4.26`, `[1080..1319]` `+0.63`, `[1200..1439]` `+3.49`), chop slices `[240..479]` `-1.43` and `[360..599]` `-2.99`.
- **Nov 29 rolling 4h (11 slices, stride 120):** **11 / 11 PASS** (`20–22` non-flatten trades, `0` rejections, max DD `<= 0.81%`); 6/11 profitable (avg `+0.44 USDC`, `[1080..1319]` improved from `-5.28` to `+0.50`, `[1200..1439]` `+10.86`).
- **Parameter sensitivity:** One-at-a-time ±15–25% perturbations across all 15 strategy parameters (`olsSlowWin 78..94`, `slowTIn 2.4..3.6`, `slowSlopeIn 0.11..0.20`, `minEr20 0.16..0.28`, `maxZ 1.45..2.20`, `mrStopMinBps 38..55`, etc.) remained cleanly positive on **both** Dec 1 and Nov 29.
- **Missing-bar stress test** (24 dropped bars / 1.7%): Dec 1 `+12.27 USDC` (`0.92%` DD), Nov 29 `+11.46 USDC` (`1.00%` DD), zero errors.

### Official `grade-local --driver process` Verification (v6 Final, 2x Determinism Runs)
- **Dec 1 (`eba532f5…`):** **+15.572678 USDC** (2x fees **+9.335710**), `126` trades, `0` rejected, `0.333` WR, `0.981%` max DD, `6.180207` fees, Sharpe `0.0265`, `compliant: true`, `l1.reproduced: true`.
- **Nov 29 (`61cd95c0…` / proxy kit):** **+15.342392 USDC** (2x fees **+9.269222**), `123` trades, `0` rejected, `0.313` WR, `0.819%` max DD, `6.005400` fees, Sharpe `0.0300`, `compliant: true`, `l1.reproduced: true`.
- Two consecutive `grade-local` runs per window produced byte-identical `result_sha256` and `action_log_sha256`.
