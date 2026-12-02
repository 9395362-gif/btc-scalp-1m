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
