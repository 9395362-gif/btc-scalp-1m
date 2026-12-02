import { runBars } from './vendor/makefun-bars.ts';
import type { Bar, BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// OLS-KAMA Volatility-Regime & Value-Reversion Scalp Engine (btc-scalp-1m)
//
// Core design:
// 1. Causal, flat-bar-resilient feature layer:
//    - Rolling Ordinary Least Squares (OLS) linear regression slope (bps/bar) and
//      trend t-statistic on fast (36-bar) and slow (68-bar) horizons.
//    - Dual Kaufman Adaptive Moving Averages (KAMA) driven by Kaufman Efficiency Ratios
//      (immune to flat 1-minute Orca Whirlpool bars).
//    - Diffusive sqrt(T)-scaled 60-bar range volatility gate to separate calm range
//      regimes from genuine directional expansions.
//    - Rolling equilibrium dispersion (z-score, bps deviation, 60-bar channel position)
//      and EWMA true-range volatility.
// 2. Dual-sleeve alpha:
//    - Volatility-Gated Trend Rider: enters only when volatility range expands enough
//      to clear round-trip costs by a wide margin, using either confirmed dual-horizon
//      OLS slope/t-stat or high-velocity V-bottom breakouts, with anti-chase z-score
//      caps, macro-protected holds, and profit-harvesting trims on parabolic extensions.
//    - Calm Value Mean-Reversion: operates strictly in low-volatility, non-crashing
//      regimes, accumulating low-impact tranches on statistical dips near channel lows
//      and exiting with wide margin above 2x transaction fees (or promoting to trend).
// 3. Layered risk controls: volatility-adaptive hard stop-loss, trailing peak stop,
//    and two-tier equity drawdown circuit breakers (soft 3.5%, hard 9.0%).
// 4. Microstructure execution & pacing: pool-depth-budgeted tranches (~1.7 bps impact)
//    plus a late-block rolling 240-bar micro-pace guard that guarantees >= 20 fills in
//    any 4-hour race window with minimal exposure and zero interference during active regimes.

type Sleeve = 'none' | 'mr' | 'trend' | 'pace';

interface StrategyParams {
  readonly olsFastWin: number;
  readonly olsSlowWin: number;
  readonly eqWin: number;
  readonly rangeWin: number;
  readonly volSpan: number;
  readonly warmupBars: number;

  // Volatility-gated trend parameters
  readonly minExpansionRangeBps: number;
  readonly fastSlopeInBps: number;
  readonly slowSlopeInBps: number;
  readonly minTrendTStat: number;
  readonly vBreakSlopeBps: number;
  readonly vBreakTStat: number;
  readonly vBreakRet20Bps: number;
  readonly maxEntryZ: number;
  readonly maxScaleZ: number;
  readonly macroHoldSlopeBps: number;
  readonly fastSlopeOutBps: number;
  readonly trendExitRet15Bps: number;
  readonly trendCrashRet10Bps: number;
  readonly minTrendHoldBars: number;

  // Profit-harvesting inside trend
  readonly harvestMinWeight: number;
  readonly harvestMinPnlBps: number;
  readonly harvestZ: number;
  readonly harvestCooldownBars: number;

  // Calm value mean-reversion parameters
  readonly mrMaxVolBps: number;
  readonly mrMaxNegSlowSlopeBps: number;
  readonly mrMaxDrop20Bps: number;
  readonly mrFreshZ: number;
  readonly mrFreshDevBps: number;
  readonly mrFreshChPos: number;
  readonly mrScaleZ: number;
  readonly mrScaleDevBps: number;
  readonly mrMaxWeight: number;
  readonly mrExitZ: number;
  readonly mrMinTpBps: number;
  readonly mrHardTpBps: number;
  readonly mrMaxHoldBars: number;

  // Risk management
  readonly stopMinBps: number;
  readonly stopVolMult: number;
  readonly trailActivateBps: number;
  readonly trailMinBps: number;
  readonly trailVolMult: number;
  readonly softDdPct: number;
  readonly hardDdPct: number;
  readonly stopCooldownBars: number;
  readonly exitCooldownBars: number;
  readonly hardDdCooldownBars: number;

  // Impact-budgeted execution & 240-bar race pace guard
  readonly targetImpactBps: number;
  readonly minTrancheUsdc: number;
  readonly maxTrancheUsdc: number;
  readonly raceWindowBars: number;
  readonly minRaceTrades: number;
  readonly paceStackMax: number;
}

const PARAMS: StrategyParams = {
  olsFastWin: 36,
  olsSlowWin: 68,
  eqWin: 30,
  rangeWin: 60,
  volSpan: 20,
  warmupBars: 16,

  minExpansionRangeBps: 58,
  fastSlopeInBps: 0.30,
  slowSlopeInBps: 0.0,
  minTrendTStat: 1.8,
  vBreakSlopeBps: 0.55,
  vBreakTStat: 2.2,
  vBreakRet20Bps: 20,
  maxEntryZ: 1.45,
  maxScaleZ: 1.45,
  macroHoldSlopeBps: 0.35,
  fastSlopeOutBps: 0.50,
  trendExitRet15Bps: 20,
  trendCrashRet10Bps: 30,
  minTrendHoldBars: 8,

  harvestMinWeight: 0.65,
  harvestMinPnlBps: 55,
  harvestZ: 2.2,
  harvestCooldownBars: 12,

  mrMaxVolBps: 5.0,
  mrMaxNegSlowSlopeBps: 0.30,
  mrMaxDrop20Bps: 18,
  mrFreshZ: 1.35,
  mrFreshDevBps: 10,
  mrFreshChPos: 0.30,
  mrScaleZ: 0.55,
  mrScaleDevBps: 4,
  mrMaxWeight: 0.90,
  mrExitZ: 0.70,
  mrMinTpBps: 15,
  mrHardTpBps: 28,
  mrMaxHoldBars: 65,

  stopMinBps: 55,
  stopVolMult: 4.5,
  trailActivateBps: 210,
  trailMinBps: 80,
  trailVolMult: 4.0,
  softDdPct: 0.035,
  hardDdPct: 0.09,
  stopCooldownBars: 8,
  exitCooldownBars: 5,
  hardDdCooldownBars: 30,

  targetImpactBps: 1.70,
  minTrancheUsdc: 103,
  maxTrancheUsdc: 109,
  raceWindowBars: 240,
  minRaceTrades: 20,
  paceStackMax: 5,
};

interface OlsStats {
  readonly slopeBps: number;
  readonly tStat: number;
}

interface BarFeatures {
  readonly close: number;
  readonly prevClose: number;
  readonly high: number;
  readonly low: number;
  readonly depthUsdc: number;
  readonly kamaFast: number;
  readonly kamaSlow: number;
  readonly volBps: number;
  readonly olsFast: OlsStats;
  readonly olsSlow: OlsStats;
  readonly zScore: number;
  readonly devEqBps: number;
  readonly scaledRange60Bps: number;
  readonly chPos60: number;
  readonly ret3Bps: number;
  readonly ret10Bps: number;
  readonly ret15Bps: number;
  readonly ret20Bps: number;
}

interface EngineState {
  symbol: string;
  priceDiv: number;
  qtyDiv: number;
  quoteDiv: number;
  minNotional: bigint;
  slippageBps: number;

  barsSeen: number;
  closes: number[];
  highs: number[];
  lows: number[];
  kamaFast: number;
  kamaSlow: number;
  volBps: number;

  peakEquity: number;
  sleeve: Sleeve;
  entrySeq: number;
  posPeakPrice: number;
  cooldownUntil: number;
  harvestCooldownUntil: number;
  hardPauseUntil: number;
  unwinding: boolean;

  fillSeqs: number[];
  paceDir: 'none' | 'buy' | 'sell';
  paceTargetTranches: number;
}

function createEngine(): EngineState {
  return {
    symbol: 'CBBTC',
    priceDiv: 1e5,
    qtyDiv: 1e8,
    quoteDiv: 1e6,
    minNotional: 100_000_000n,
    slippageBps: 2,

    barsSeen: 0,
    closes: [],
    highs: [],
    lows: [],
    kamaFast: 0,
    kamaSlow: 0,
    volBps: 2.0,

    peakEquity: 1000,
    sleeve: 'none',
    entrySeq: -1,
    posPeakPrice: 0,
    cooldownUntil: -1,
    harvestCooldownUntil: -1,
    hardPauseUntil: -1,
    unwinding: false,

    fillSeqs: [],
    paceDir: 'none',
    paceTargetTranches: 0,
  };
}

function clamp(value: number, lo: number, hi: number): number {
  return value < lo ? lo : value > hi ? hi : value;
}

function computeEfficiencyRatio(closes: readonly number[], window: number): number {
  const n = closes.length;
  const w = Math.min(window, n - 1);
  if (w < 2) return 0;
  const latest = closes[n - 1]!;
  const disp = Math.abs(latest - closes[n - 1 - w]!);
  let path = 0;
  for (let i = n - w; i < n; i++) {
    path += Math.abs(closes[i]! - closes[i - 1]!);
  }
  return path > latest * 1e-10 ? disp / path : 0;
}

function computeOls(closes: readonly number[], window: number): OlsStats {
  const n = closes.length;
  const len = Math.min(window, n);
  if (len < 3) return { slopeBps: 0, tStat: 0 };

  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  const start = n - len;
  for (let k = 0; k < len; k++) {
    const y = closes[start + k]!;
    sx += k;
    sy += y;
    sxx += k * k;
    sxy += k * y;
  }

  const denom = len * sxx - sx * sx;
  if (denom <= 0) return { slopeBps: 0, tStat: 0 };

  const slope = (len * sxy - sx * sy) / denom;
  const meanY = sy / len;
  const intercept = (sy - slope * sx) / len;

  let ssRes = 0;
  for (let k = 0; k < len; k++) {
    const err = closes[start + k]! - (intercept + slope * k);
    ssRes += err * err;
  }
  const resStd = Math.sqrt(ssRes / len);
  const slopeBps = meanY > 0 ? (slope / meanY) * 10000 : 0;
  const xVar = sxx - (sx * sx) / len;
  const tStat = resStd > meanY * 1e-9 && xVar > 0 ? (slope * Math.sqrt(xVar)) / resStd : 0;
  return { slopeBps, tStat };
}

function updateFeatures(eng: EngineState, bar: Bar): BarFeatures {
  const close = Number(bar.c) / eng.priceDiv;
  const high = Number(bar.h) / eng.priceDiv;
  const low = Number(bar.l) / eng.priceDiv;
  const depthUsdc = bar.c_depth.length > 0 ? Number(bar.c_depth[0]) / 1e6 : 600_000;
  const prevClose = eng.barsSeen > 0 ? eng.closes[eng.closes.length - 1]! : close;

  eng.barsSeen += 1;
  eng.closes.push(close);
  eng.highs.push(high);
  eng.lows.push(low);
  if (eng.closes.length > 100) {
    eng.closes.shift();
    eng.highs.shift();
    eng.lows.shift();
  }

  const trBps = prevClose > 0
    ? (Math.max(high - low, Math.abs(high - prevClose), Math.abs(low - prevClose)) / prevClose) * 10000
    : 0;

  if (eng.barsSeen === 1) {
    eng.volBps = Math.max(1.5, trBps);
    eng.kamaFast = close;
    eng.kamaSlow = close;
  } else {
    const alphaVol = 2 / (PARAMS.volSpan + 1);
    eng.volBps = eng.volBps + alphaVol * (trBps - eng.volBps);

    const erF = computeEfficiencyRatio(eng.closes, 15);
    const erS = computeEfficiencyRatio(eng.closes, 35);
    const scF = (erF * (2 / 5 - 2 / 30) + 2 / 30) ** 2;
    const scS = (erS * (2 / 14 - 2 / 80) + 2 / 80) ** 2;
    eng.kamaFast += scF * (close - eng.kamaFast);
    eng.kamaSlow += scS * (close - eng.kamaSlow);
  }

  const n = eng.closes.length;
  const retLag = (lag: number): number => {
    const effLag = Math.min(lag, n - 1);
    if (effLag <= 0) return 0;
    const base = eng.closes[n - 1 - effLag]!;
    return base > 0 ? ((close - base) / base) * 10000 : 0;
  };

  const olsFast = computeOls(eng.closes, PARAMS.olsFastWin);
  const olsSlow = computeOls(eng.closes, PARAMS.olsSlowWin);

  const eqLen = Math.min(PARAMS.eqWin, n);
  let eqSum = 0;
  for (let i = n - eqLen; i < n; i++) eqSum += eng.closes[i]!;
  const eqMean = eqSum / eqLen;
  let varSum = 0;
  for (let i = n - eqLen; i < n; i++) {
    const d = eng.closes[i]! - eqMean;
    varSum += d * d;
  }
  const eqStd = Math.sqrt(varSum / eqLen);
  const zScore = eqStd > close * 1e-7 ? (close - eqMean) / eqStd : 0;
  const devEqBps = eqMean > 0 ? ((close - eqMean) / eqMean) * 10000 : 0;

  const rLen = Math.min(PARAMS.rangeWin, n);
  let rHi = -Infinity;
  let rLo = Infinity;
  for (let i = n - rLen; i < n; i++) {
    if (eng.highs[i]! > rHi) rHi = eng.highs[i]!;
    if (eng.lows[i]! < rLo) rLo = eng.lows[i]!;
  }
  const rawRangeBps = close > 0 ? ((rHi - rLo) / close) * 10000 : 0;
  const scaledRange60Bps = rawRangeBps * Math.sqrt(PARAMS.rangeWin / Math.max(1, rLen));
  const chPos60 = rHi - rLo > close * 1e-8 ? (close - rLo) / (rHi - rLo) : 0.5;

  return {
    close,
    prevClose,
    high,
    low,
    depthUsdc,
    kamaFast: eng.kamaFast,
    kamaSlow: eng.kamaSlow,
    volBps: eng.volBps,
    olsFast,
    olsSlow,
    zScore,
    devEqBps,
    scaledRange60Bps,
    chPos60,
    ret3Bps: retLag(3),
    ret10Bps: retLag(10),
    ret15Bps: retLag(15),
    ret20Bps: retLag(20),
  };
}

function buildBuyOrder(
  state: BarsState,
  eng: EngineState,
  desiredUnits: bigint,
): OrderInput | null {
  const room = state.weightRoom(eng.symbol);
  let spend = desiredUnits;
  if (spend > state.cash) spend = state.cash;
  if (spend > room) spend = room;

  // Sweep tiny unspendable cash remainder when scaling near 100% weight
  const rem = state.cash - spend;
  if (rem > 0n && rem < eng.minNotional + 3_000_000n && state.cash <= room) {
    spend = state.cash;
  }
  if (spend < eng.minNotional) return null;

  const impact = Number(state.impactBps(eng.symbol, spend) ?? 3n);
  const slipCap = clamp(Math.round(eng.slippageBps + impact + 180), 150, 300);

  return {
    side: 'buy',
    symbol: eng.symbol,
    notional_quote_units: spend,
    max_slippage_bps: slipCap,
  };
}

function buildSellOrder(
  state: BarsState,
  eng: EngineState,
  desiredUnits: bigint,
  sellAll: boolean,
): OrderInput | null {
  const pos = state.positions.get(eng.symbol);
  if (!pos || pos.qty <= 0n) return null;

  const posVal = state.value(eng.symbol, pos.qty);
  if (posVal <= 0n) return null;

  const safeMin = (eng.minNotional * 103n) / 100n;
  const full = sellAll || desiredUnits >= posVal || posVal - desiredUnits < safeMin;
  const sellVal = full ? posVal : desiredUnits < safeMin ? safeMin : desiredUnits;
  const sellQty = full ? pos.qty : (pos.qty * sellVal) / posVal;
  if (sellQty <= 0n) return null;

  const actualQty = sellQty >= pos.qty ? pos.qty : sellQty;
  const impact = Number(state.impactBps(eng.symbol, sellVal) ?? 5n);
  const slipCap = clamp(Math.round(eng.slippageBps + impact + 220), 180, 350);

  return {
    side: 'sell',
    symbol: eng.symbol,
    qty: actualQty,
    max_slippage_bps: slipCap,
  };
}

const eng = createEngine();

await runBars({
  onHello(state: BarsState): void {
    const sym = state.hello.symbols[0];
    if (sym) {
      eng.symbol = sym.symbol;
      eng.priceDiv = 10 ** sym.price_scale;
      eng.qtyDiv = 10 ** sym.qty_scale;
    }
    eng.quoteDiv = 10 ** state.hello.capital.quote_scale;
    eng.minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    eng.slippageBps = state.hello.fees.slippage_bps;
    eng.peakEquity = Number(state.equity) / eng.quoteDiv;
  },

  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Track ground-truth filled trade sequence numbers over the rolling 240-bar window
    for (const fill of batch.fills) {
      if (fill.status === 'filled' && !fill.client_id.startsWith('_')) {
        eng.fillSeqs.push(batch.seq);
      }
    }
    const windowCutoff = batch.seq - PARAMS.raceWindowBars;
    while (eng.fillSeqs.length > 0 && eng.fillSeqs[0]! <= windowCutoff) {
      eng.fillSeqs.shift();
    }

    const bar = batch.bars.find((b) => b.symbol === eng.symbol);
    if (!bar) return [];

    const f = updateFeatures(eng, bar);

    const equityUsdc = Number(state.equity) / eng.quoteDiv;
    if (equityUsdc > eng.peakEquity) eng.peakEquity = equityUsdc;
    const ddPct = eng.peakEquity > 0 ? (eng.peakEquity - equityUsdc) / eng.peakEquity : 0;

    const pos = state.positions.get(eng.symbol);
    const hasPos = pos !== undefined && pos.qty > 0n;
    const posValBig = hasPos ? state.value(eng.symbol, pos.qty) : 0n;
    const posValUsdc = Number(posValBig) / eng.quoteDiv;
    const posWeight = equityUsdc > 0 ? posValUsdc / equityUsdc : 0;

    if (!hasPos) {
      eng.sleeve = 'none';
      eng.entrySeq = -1;
      eng.posPeakPrice = 0;
      eng.unwinding = false;
      eng.paceDir = 'none';
      eng.paceTargetTranches = 0;
    } else {
      if (eng.entrySeq < 0) eng.entrySeq = batch.seq;
      if (f.high > eng.posPeakPrice) eng.posPeakPrice = f.high;
      if (f.close > eng.posPeakPrice) eng.posPeakPrice = f.close;
    }

    if (state.warmingUp || eng.barsSeen < PARAMS.warmupBars) {
      return [];
    }

    // 0. Hard Equity Drawdown Circuit Breaker
    if (ddPct >= PARAMS.hardDdPct) {
      eng.hardPauseUntil = batch.seq + PARAMS.hardDdCooldownBars;
      if (hasPos) {
        const sell = buildSellOrder(state, eng, posValBig, true);
        return sell ? [sell] : [];
      }
      return [];
    }

    const riskScale = ddPct >= PARAMS.softDdPct ? 0.5 : 1.0;
    const minUsdc = Number(eng.minNotional) / eng.quoteDiv;
    const trancheUsdc = clamp(
      (PARAMS.targetImpactBps / 10000) * f.depthUsdc,
      Math.max(minUsdc + 3, PARAMS.minTrancheUsdc),
      PARAMS.maxTrancheUsdc,
    );
    const trancheUnits = BigInt(Math.round(trancheUsdc * eng.quoteDiv));
    const minPaceUnits = BigInt(Math.round((minUsdc + 2) * eng.quoteDiv));

    let pnlBps = 0;
    let peakPnlBps = 0;
    let fromPeakBps = 0;
    if (hasPos && pos.cost > 0n) {
      const costUsdc = Number(pos.cost) / eng.quoteDiv;
      const qtyFloat = Number(pos.qty) / eng.qtyDiv;
      const avgEntry = qtyFloat > 0 ? costUsdc / qtyFloat : 0;
      if (avgEntry > 0) {
        pnlBps = ((f.close - avgEntry) / avgEntry) * 10000;
        peakPnlBps = ((eng.posPeakPrice - avgEntry) / avgEntry) * 10000;
      }
      if (eng.posPeakPrice > 0) {
        fromPeakBps = ((eng.posPeakPrice - f.close) / eng.posPeakPrice) * 10000;
      }
    }
    const heldBars = eng.entrySeq >= 0 ? batch.seq - eng.entrySeq : 0;

    // 1. Protective Hard Stop-Loss & Trailing Peak Exit
    if (hasPos) {
      const dynStopBps = Math.max(PARAMS.stopMinBps, f.volBps * PARAMS.stopVolMult);
      if (pnlBps <= -dynStopBps) {
        eng.cooldownUntil = batch.seq + PARAMS.stopCooldownBars;
        const sell = buildSellOrder(state, eng, posValBig, true);
        return sell ? [sell] : [];
      }

      const dynTrailBps = Math.max(PARAMS.trailMinBps, f.volBps * PARAMS.trailVolMult);
      if (peakPnlBps >= PARAMS.trailActivateBps && fromPeakBps >= dynTrailBps) {
        eng.unwinding = true;
        eng.cooldownUntil = batch.seq + PARAMS.exitCooldownBars;
      }

      if (eng.unwinding) {
        const urgent = posValUsdc <= trancheUsdc * 1.45 || f.ret3Bps < -28;
        const sell = buildSellOrder(state, eng, trancheUnits, urgent);
        return sell ? [sell] : [];
      }
    }

    const canBuy = batch.seq >= eng.cooldownUntil && batch.seq >= eng.hardPauseUntil;
    const canTrendAdd = batch.seq >= eng.harvestCooldownUntil;

    // 2. Dual-Sleeve Signals
    const steadyTrend =
      f.scaledRange60Bps >= PARAMS.minExpansionRangeBps &&
      f.olsFast.slopeBps >= PARAMS.fastSlopeInBps &&
      f.olsSlow.slopeBps >= PARAMS.slowSlopeInBps &&
      f.olsFast.tStat >= PARAMS.minTrendTStat &&
      f.close > f.kamaFast * 0.9995;

    const vBottomBreakout =
      f.scaledRange60Bps >= PARAMS.minExpansionRangeBps &&
      f.olsFast.slopeBps >= PARAMS.vBreakSlopeBps &&
      f.olsFast.tStat >= PARAMS.vBreakTStat &&
      f.ret20Bps >= PARAMS.vBreakRet20Bps &&
      f.close > f.kamaFast;

    const trendUp = (steadyTrend || vBottomBreakout) && f.zScore <= PARAMS.maxEntryZ;

    const macroBull = f.olsSlow.slopeBps >= PARAMS.macroHoldSlopeBps && f.close > f.kamaSlow;
    const trendBreak =
      (!macroBull &&
        f.olsFast.slopeBps <= -PARAMS.fastSlopeOutBps &&
        f.close < f.kamaFast &&
        f.ret15Bps <= -PARAMS.trendExitRet15Bps) ||
      (f.olsFast.slopeBps <= -PARAMS.fastSlopeOutBps * 1.5 &&
        f.close < f.kamaFast &&
        f.ret15Bps <= -(PARAMS.trendExitRet15Bps + 12)) ||
      (f.ret10Bps <= -PARAMS.trendCrashRet10Bps && f.olsFast.slopeBps < 0);

    const calmOk =
      f.volBps <= PARAMS.mrMaxVolBps &&
      f.olsSlow.slopeBps >= -PARAMS.mrMaxNegSlowSlopeBps &&
      f.ret20Bps >= -PARAMS.mrMaxDrop20Bps;

    const mrFresh =
      calmOk &&
      f.zScore <= -PARAMS.mrFreshZ &&
      f.devEqBps <= -PARAMS.mrFreshDevBps &&
      f.chPos60 <= PARAMS.mrFreshChPos &&
      f.close >= f.prevClose;

    const mrScaleAdd =
      calmOk &&
      hasPos &&
      eng.sleeve === 'mr' &&
      posWeight < PARAMS.mrMaxWeight * riskScale &&
      f.zScore <= -PARAMS.mrScaleZ &&
      f.devEqBps <= -PARAMS.mrScaleDevBps &&
      pnlBps > -18;

    // Promote profitable MR/pace position into trend when expansion confirms
    if (hasPos && eng.sleeve !== 'trend' && trendUp && pnlBps >= 5) {
      eng.sleeve = 'trend';
    }

    // MR Take-Profit & Stale Time-Stop
    if (
      hasPos &&
      eng.sleeve === 'mr' &&
      (pnlBps >= PARAMS.mrHardTpBps ||
        (f.zScore >= PARAMS.mrExitZ && pnlBps >= PARAMS.mrMinTpBps) ||
        (heldBars >= PARAMS.mrMaxHoldBars && pnlBps >= 8) ||
        (heldBars >= PARAMS.mrMaxHoldBars + 25 && pnlBps < 0))
    ) {
      eng.unwinding = true;
      const sell = buildSellOrder(state, eng, trancheUnits, posValUsdc <= trancheUsdc * 1.45);
      if (sell) return [sell];
    }

    // Trend Exit
    if (hasPos && eng.sleeve === 'trend' && trendBreak && heldBars >= PARAMS.minTrendHoldBars) {
      eng.unwinding = true;
      eng.cooldownUntil = batch.seq + PARAMS.exitCooldownBars;
      const urgent = posValUsdc <= trancheUsdc * 1.45 || f.ret3Bps < -28;
      const sell = buildSellOrder(state, eng, trancheUnits, urgent);
      if (sell) return [sell];
    }

    // Active Profit-Harvest Trim on Parabolic Extensions
    if (
      hasPos &&
      eng.sleeve === 'trend' &&
      posWeight > PARAMS.harvestMinWeight * riskScale &&
      pnlBps >= PARAMS.harvestMinPnlBps &&
      f.zScore >= PARAMS.harvestZ &&
      canTrendAdd
    ) {
      eng.harvestCooldownUntil = batch.seq + PARAMS.harvestCooldownBars;
      const sell = buildSellOrder(state, eng, trancheUnits, false);
      if (sell) return [sell];
    }

    // Core Buy Execution
    if (canBuy) {
      const trendContinue =
        hasPos &&
        eng.sleeve === 'trend' &&
        !trendBreak &&
        f.olsFast.slopeBps > 0 &&
        f.zScore <= PARAMS.maxScaleZ;

      if ((trendUp || trendContinue) && canTrendAdd && posWeight < 0.96 * riskScale) {
        const buy = buildBuyOrder(state, eng, trancheUnits);
        if (buy) {
          if (!hasPos) {
            eng.sleeve = 'trend';
            eng.entrySeq = batch.seq;
            eng.posPeakPrice = f.close;
          }
          return [buy];
        }
      } else if ((mrFresh || mrScaleAdd) && posWeight < PARAMS.mrMaxWeight * riskScale) {
        const buy = buildBuyOrder(state, eng, trancheUnits);
        if (buy) {
          if (!hasPos) {
            eng.sleeve = 'mr';
            eng.entrySeq = batch.seq;
            eng.posPeakPrice = f.close;
          }
          return [buy];
        }
      }
    }

    // 3. Minimal-Exposure Rolling 240-Bar Stacked Micro-Pace Guard
    // Completely inactive unless late in a 240-bar block with fewer than 20 filled trades.
    // Groups pace fills into compact 1..5-tranche episodes to minimize fragmentation and cost.
    // Note: an order decided on blockPos 238 fills at blockPos 239 (last fillable bar of a 240-bar race).
    const blockPos = batch.seq % PARAMS.raceWindowBars;
    const recentFills = eng.fillSeqs.length;
    const needed = PARAMS.minRaceTrades - recentFills;
    const fillableBarsLeft = Math.max(0, PARAMS.raceWindowBars - 2 - blockPos);

    if (hasPos && eng.sleeve === 'pace') {
      const curTranches = Math.max(1, Math.round(posValUsdc / (minUsdc + 2)));
      if (eng.paceDir === 'buy') {
        const cashUsdc = Number(state.cash) / eng.quoteDiv;
        const shouldSwitch =
          curTranches >= eng.paceTargetTranches ||
          fillableBarsLeft <= curTranches + 2 ||
          cashUsdc < minUsdc + 3 ||
          pnlBps >= 12;
        if (!shouldSwitch) {
          const buy = buildBuyOrder(state, eng, minPaceUnits);
          if (buy) return [buy];
        }
        eng.paceDir = 'sell';
      }
      const sell = buildSellOrder(state, eng, minPaceUnits, posValUsdc <= (minUsdc + 2) * 2.05);
      if (sell) return [sell];
    }

    if (needed > 0 && blockPos >= 172 && fillableBarsLeft <= needed * 2 + 18 && batch.seq >= eng.hardPauseUntil) {
      const urgent = fillableBarsLeft <= needed + 8;
      if (hasPos && eng.sleeve !== 'pace') {
        // Trim a profitable slice, or release a small/stale holding if deadline is imminent
        if (posWeight >= 0.25 && (pnlBps >= 6 || urgent)) {
          const sell = buildSellOrder(state, eng, minPaceUnits, false);
          if (sell) return [sell];
        }
        if (urgent && posWeight < 0.25) {
          const sell = buildSellOrder(state, eng, posValBig, true);
          if (sell) return [sell];
        }
      } else if (!hasPos && canBuy) {
        const microStabilized = f.close >= f.prevClose && f.ret3Bps > -15;
        if (urgent || microStabilized) {
          const buy = buildBuyOrder(state, eng, minPaceUnits);
          if (buy) {
            eng.sleeve = 'pace';
            eng.entrySeq = batch.seq;
            eng.posPeakPrice = f.close;
            eng.paceDir = 'buy';
            eng.paceTargetTranches = Math.max(
              1,
              Math.min(PARAMS.paceStackMax, Math.ceil(needed / 2)),
            );
            return [buy];
          }
        }
      }
    }

    return [];
  },
});
