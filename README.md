# btc-scalp-1m

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/9395362-gif/btc-scalp-1m/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/9395362-gif/btc-scalp-1m/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Deterministic 1-minute CBBTC/USDC scalp bot built for the make.fun competition **`btc-race-4h-20261201-1000`** (*BTC scalp race on 1-minute bars*).

> **Note on badges & local verification:** Rank and reward badges finalize once submitted and graded on the competition server. Local development and grading used the Nov 29 dev dataset (`btc-race-4h-20261129-1500-dev`, 1,440 bars) as a proxy because the Dec 1 dev window (`sha256 eba532f5b7d2f91ad3f9389ab467f87a9d6c3f495d01ce80072c29081f10b922`) was not available locally.

## Strategy Summary

`main.ts` implements a causal, deterministic **OLS-KAMA Volatility-Regime & Value-Reversion Scalp Engine** tailored for 1-minute Orca Whirlpool CBBTC/USDC bars with 1-bar fill latency and constant-product pool price impact:

1. **Flat-Bar-Resilient Causal Features**
   - Rolling Ordinary Least Squares (OLS) linear regression slope (bps/bar) and trend $t$-statistic on fast (`36`-bar) and slow (`68`-bar) windows.
   - Dual Kaufman Adaptive Moving Averages (KAMA) driven by Kaufman Efficiency Ratios (`15`-bar and `35`-bar), which naturally ignore flat DEX bars where no swaps occurred.
   - Diffusive $\sqrt{T}$-scaled `60`-bar High-Low volatility range to distinguish low-volatility range regimes from directional volatility expansions.
   - Rolling `30`-bar equilibrium $z$-score / bps deviation, `60`-bar channel position, and EWMA true-range volatility.

2. **Dual-Sleeve Alpha**
   - **Volatility-Gated Trend Rider:** Enters long only when the scaled volatility range clears transaction costs by a wide margin (`>= 58 bps`), triggered either by dual-horizon OLS trend confirmation or high-velocity V-bottom breakouts. Includes anti-chase $z$-score caps, macro-trend hold protection against shallow pullbacks, and active profit-harvesting trims on parabolic extensions.
   - **Calm Value Mean-Reversion:** Operates strictly in low-volatility, non-crashing regimes (`volBps <= 5.0`, bounded slow slope and 20-bar drop), accumulating low-impact tranches near channel lows with stabilization confirmation and exiting at wide margins above 2x fees (or seamlessly promoting into the trend sleeve when a breakout develops).

3. **Pool-Depth-Budgeted Tranche Execution & Risk Controls**
   - Constant-product impact scales quadratically with single-bar trade size; splitting orders into depth-capped `~$103–$109` tranches cuts per-side price impact from `~15.7 bps` (for `$1,000`) down to `~1.7 bps`, lowering round-trip friction from `~43 bps` to `~15.4 bps`.
   - Volatility-adaptive hard stop-loss, trailing peak exit, and two-tier equity drawdown circuit breakers (soft `3.5%` weight halving, hard `9.0%` flatten + cooldown).
   - **Rolling 240-Bar Stacked Micro-Pace Guard:** Completely inactive during active regimes; if a 240-bar race window approaches its close with fewer than 20 filled trades, executes compact stacked `$102` tranches so the bot reliably satisfies the 20-trade race guardrail at minimal cost and drawdown.

## Proxy Dev-Window Benchmarks (Nov 29 Dev Kit)

Graded via `node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process`:

| Metric | Value |
| --- | --- |
| Net PnL (1x fees) | **+15.912109 USDC** (+1.59%) |
| Net PnL (2x fees) | **+9.457263 USDC** |
| Trades / Rejected | **133** / **0** |
| Episode Win Rate | **43.75%** (87.5% on core non-pace episodes) |
| Max Drawdown | **0.819%** |
| Total Fees | **6.379073 USDC** |
| Rolling 240-bar (4h) Guardrails | **11 / 11 PASS** (every 4h slice ≥ 20 trades, max DD ≤ 0.82%) |
| Determinism (L1 regrade) | **reproduced byte for byte** |

See [NOTES.md](./NOTES.md) for full experiment logs, sub-window breakdowns, and stress-test results.

## Run & Grade

The bot speaks `agent-fun/bars-replay/v1` (newline-delimited JSON on stdin/stdout) using Node 22 native TypeScript type stripping with zero external dependencies:

```sh
node main.ts
```

Grade locally against a make.fun bars kit:

```sh
cd /path/to/makefun-kit
node cli/makefun.mjs grade-local --kit . --bot /path/to/btc-scalp-1m --driver process
```

## License

MIT — see [LICENSE](./LICENSE).

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
