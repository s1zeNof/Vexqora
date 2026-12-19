import type { Kline } from "@crypto-bot/shared";
import { calculateWilderADX, calculateWilderATR } from "../adx";
import { calculateBollingerBands, calculateMACD } from "../feature-registry";
import { analyzeTimeframeStructure } from "../market-context";
import { MINUTE, radarSymbol, type RadarIdea, type RadarStrategy } from "./contracts";

export interface RadarQuote {
  symbol: string;
  price: number;
  spread: number; // basis points, full bid/ask width
  turnover: number;
  fundingPct: number | null;
  oi: number | null;
  imbalance: number | null;
}
export interface RadarCosts { feeBps: number; slippageBps: number }
export const defaultRadarCosts: RadarCosts = { feeBps: 5.5, slippageBps: 3 };
const high = (bars: Kline[]) => Math.max(...bars.map(k => k.high));
const low = (bars: Kline[]) => Math.min(...bars.map(k => k.low));
const change = (to: number, from: number) => (to / from - 1) * 100;
const mean = (v: number[]) => v.reduce((sum, value) => sum + value, 0) / v.length;

// UTC-aligned, complete blocks only. Never let an unfinished higher timeframe leak into the analysis.
export function aggregateRadarBars(bars: Kline[], minutes: number): Kline[] {
  const blocks: Kline[] = [];
  for (let i = 0; i + minutes <= bars.length; i++) {
    if (bars[i]!.time % (minutes * MINUTE)) continue;
    const block = bars.slice(i, i + minutes);
    blocks.push({ time: block[0]!.time, open: block[0]!.open, close: block.at(-1)!.close,
      low: low(block), high: high(block), volume: block.reduce((v, b) => v + b.volume, 0) });
    i += minutes - 1;
  }
  return blocks;
}

export function closedMinutes(input: Kline[], now: number): Kline[] {
  const bars = input.filter(b => b.time + MINUTE <= now);
  const end = bars.at(-1)?.time;
  if (end === undefined || end + MINUTE !== Math.floor(now / MINUTE) * MINUTE) return [];
  if (bars.some((b, i) => b.time !== end - (bars.length - i - 1) * MINUTE ||
    ![b.open, b.high, b.low, b.close, b.volume].every(Number.isFinite) ||
    b.low <= 0 || b.high < Math.max(b.open, b.close) || b.low > Math.min(b.open, b.close) || b.volume < 0)) return [];
  return bars;
}

interface Trigger {
  strategy: RadarStrategy;
  direction: 1 | -1;
  stop: number;
  target?: number;
  zone?: [number, number];
  move?: number;
  pending?: boolean;
  reason: string;
}

// A bullish displacement leaves demand below the pump. Trade the return TO the gap,
// not a continuation on the first touch. The bearish case is its mirror image.
function imbalance(bars: Kline[], atr: number): Trigger | null {
  const last = bars.at(-1)!;
  const prev = bars.at(-2)!;
  for (let i = bars.length - 1; i >= bars.length - 10; i--) {
    const a = bars[i - 2]!, b = bars[i - 1]!, c = bars[i]!;
    const pump = c.low > a.high && b.close > b.open;
    const dump = c.high < a.low && b.close < b.open;
    if (!pump && !dump) continue;
    const [lo, hi] = pump ? [a.high, c.low] : [c.high, a.low];
    if (hi - lo < atr * 0.2 || Math.abs(b.close - b.open) < atr * 0.8) continue;
    const after = bars.slice(i + 1);
    if (after.some(k => pump ? k.low <= hi : k.high >= lo)) continue;
    const run = bars.slice(i - 1);
    const base = bars.slice(i - 5, i - 1);
    const move = pump ? change(high(run), low(base)) : change(low(run), high(base));
    if (Math.abs(move) < 1.5) continue;
    const reversal = after.length > 0 && (pump
      ? last.close < last.open && last.close < prev.low
      : last.close > last.open && last.close > prev.high);
    return {
      strategy: "imb", direction: pump ? -1 : 1, move, zone: [lo, hi], pending: !reversal,
      stop: pump ? high(run) + atr * 0.12 : low(run) - atr * 0.12,
      target: pump ? hi : lo,
      reason: pump
        ? "Памп залишив незаповнений FVG знизу. Ціль — верхня межа зони."
        : "Дамп залишив незаповнений FVG зверху. Ціль — нижня межа зони."
    };
  }
  return null;
}

export function radarTechnical(bars: Kline[], now: number) {
  if (bars.length < 80) return null;
  const last = bars.at(-1)!;
  // The shared ATR helper rounds to six decimals. Scale low-priced markets first.
  const scale = 1 / last.close * 100;
  const atr = (calculateWilderATR(bars.map(k => ({
    ...k, high: k.high * scale, low: k.low * scale, close: k.close * scale
  }))) ?? 0) / scale;
  if (!atr || last.volume <= 0) return null;
  const closes = bars.map(b => b.close);
  const context = analyzeTimeframeStructure("1M", bars, now);
  const trend5 = analyzeTimeframeStructure("5M", aggregateRadarBars(bars, 5), now).trend;
  const trend15 = analyzeTimeframeStructure("15M", aggregateRadarBars(bars, 15), now).trend;
  const bands = calculateBollingerBands(closes);
  const range = bars.slice(-26, -1);
  const resistance = high(range), support = low(range);
  const recent = bars.slice(-60);
  const vwap = recent.reduce((v, b) => v + b.volume * (b.close + b.high + b.low) / 3, 0)
    / recent.reduce((v, b) => v + b.volume, 0);
  const baseline = mean(range.slice(-20).map(k => k.volume));
  if (!baseline) return null;
  const rvol = last.volume / baseline;
  const change5 = change(last.close, bars.at(-6)!.close);
  return {
    atr, rsi: context.rsi!, adx: calculateWilderADX(bars)?.adx ?? 0,
    macd: calculateMACD(closes).histogram.at(-1)!, ema20: context.ema20!, ema50: context.ema50!,
    upper: bands.upper.at(-1)!, lower: bands.lower.at(-1)!, vwap, rvol,
    support, resistance, trend1: context.trend, trend5, trend15, change5
  };
}

export function analyzeRadar(quote: RadarQuote, input: Kline[], now: number, costs = defaultRadarCosts): RadarIdea[] {
  const { price, symbol, spread, turnover } = quote;
  if (!radarSymbol.safeParse(symbol).success || !(price > 0 && turnover >= 1e6 && spread >= 0 && spread <= 15)
    || ![price, turnover, spread, costs.feeBps, costs.slippageBps].every(v => Number.isFinite(v) && v >= 0)) return [];
  const bars = closedMinutes(input, now);
  if (bars.length < 80) return [];
  const features = radarTechnical(bars, now);
  if (!features) return [];
  const { atr, resistance, support, rvol, change5, vwap, trend5 } = features;
  const metrics = { ...features, fundingPct: quote.fundingPct, oi: quote.oi, imbalance: quote.imbalance };
  const range = bars.slice(-26, -1);
  const last = bars.at(-1)!, previous = bars.at(-2)!;
  const triggers: Trigger[] = [];
  const gap = imbalance(bars, atr);
  if (gap) triggers.push(gap);
  for (const d of [1, -1] as const) {
    const up = d === 1;
    const edge = up ? resistance : support;
    const level = up ? support : resistance;
    const wick = up ? last.low : last.high;
    const beyond = (x: number, y: number) => d * (x - y) > 0;
    if (!beyond(last.close, last.open)) continue;
    const stop = wick - d * atr * 0.2;
    const swing = (up ? low(bars.slice(-4)) : high(bars.slice(-4))) - d * atr * 0.15;
    if (d * (last.close - edge) > atr * 0.1 && rvol >= 1.6) {
      triggers.push({ strategy: "breakout", direction: d, stop: edge - d * atr * 0.7,
        reason: "Закриття за екстремумом 25 свічок. Обсяг ≥1,6× середнього за 20 хв." });
    }
    if (d * (level - wick) > atr * 0.15 && beyond(last.close, level) && rvol >= 1.2) {
      triggers.push({ strategy: "sweep", direction: d, stop, target: edge,
        reason: "Прокол екстремуму, повернення в діапазон і підвищений обсяг." });
    }
    const touches = range.filter(k => Math.abs((up ? k.low : k.high) - level) <= atr * 0.25);
    if (touches.length >= 2 && Math.abs(wick - level) <= atr * 0.15 && d * (last.close - level) > atr * 0.5) {
      triggers.push({ strategy: "bounce", direction: d, stop: level - d * atr * 0.35, target: edge,
        reason: "Відбій від межі діапазону після щонайменше двох дотиків рівня." });
    }
    const trend = up ? "bullish" : "bearish";
    if (metrics.trend1 === trend && trend5 === trend && metrics.adx >= 20 &&
      Math.abs(wick - metrics.ema20) <= 0.35 * atr && beyond(last.close, previous.close)) {
      triggers.push({ strategy: "trend", direction: d, stop: swing,
        reason: "Тренд 1 хв і 5 хв збігається. Відкат до EMA20, ADX ≥20." });
    }
    if (beyond(last.close, vwap) && beyond(vwap, previous.close) && rvol >= 1.5) {
      triggers.push({ strategy: "vwap", direction: d, stop: swing,
        reason: "Ціна перетнула поточний VWAP за 60 хв з відносним обсягом ≥1,5×." });
    }
    const band = up ? metrics.lower : metrics.upper;
    if (beyond(band, wick) && beyond(last.close, band) && (up ? metrics.rsi < 35 : metrics.rsi > 65)) {
      triggers.push({ strategy: "bands", direction: d, stop, target: (metrics.upper + metrics.lower) / 2,
        reason: "Повернення всередину смуг Bollinger з екстремальним RSI. Ціль — середня смуга." });
    }
  }

  const barEnd = last.time + MINUTE;
  const costBps = 2 * (costs.feeBps + costs.slippageBps) + spread;
  const cost = price * costBps / 10_000;
  return triggers.flatMap(t => {
    const d = t.direction;
    const risk = d * (price - t.stop);
    const target = t.target ?? last.close + 2.5 * (last.close - t.stop);
    const reward = d * (target - price);
    if (reward <= 0 || risk <= 0 || t.stop <= 0 || target <= 0 || d * (last.close - t.stop) <= 0) return [];
    const rr = (reward - cost) / (risk + cost);
    const block = t.pending ? "Чекаємо закриття за екстремумом попередньої хвилини"
      : rr < 1 ? "R:R після витрат нижче 1"
      : Math.abs(price - last.close) > atr * 0.4 ? "Ціна відійшла від підтвердження"
      : now >= barEnd + 45_000 ? "Вікно входу минуло" : null;
    const side = d === 1 ? "long" : "short";
    return [{
      id: [symbol, t.strategy, side, barEnd].join("-"), symbol, side, strategy: t.strategy,
      entry: price, stop: t.stop, target, barEnd, horizon: t.strategy === "imb" ? 5 : 15,
      zone: t.zone ?? null, reason: t.reason, move: t.move ?? change5, turnover, spread,
      costs: costBps, rr, metrics, block
    } satisfies RadarIdea];
  });
}
