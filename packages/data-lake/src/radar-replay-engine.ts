import { analyzeRadar, MINUTE, type RadarCosts, type RadarIdea } from "@crypto-bot/trading";
import type { HistoricalKlineRecord } from "./types";

export function replayExit(t: RadarIdea, bars: HistoricalKlineRecord[]) {
  const d = t.side === "long" ? 1 : -1;
  const cost = t.entry * t.costs / 10000;
  for (let j = 0; j < t.horizon; j++) {
    const b = bars[j];
    if (!b || b.timestamp !== t.barEnd + j * MINUTE || ![b.open,b.close,b.high,b.low].every(v => Number.isFinite(v) && v > 0)
      || b.low > Math.min(b.open, b.close) || b.high < Math.max(b.open, b.close)) return null;
    const stopped = d === 1 ? b.low <= t.stop : b.high >= t.stop;
    const reached = d === 1 ? b.high >= t.target : b.low <= t.target;
    if (!stopped && !reached && j + 1 < t.horizon) continue;
    // If both barriers are inside a bar, give the stop priority. Include adverse opening gaps.
    const exit = stopped ? (d === 1 ? Math.min(t.stop, b.open) : Math.max(t.stop, b.open))
      : reached ? t.target : b.close;
    return { strategy: t.strategy, side: t.side, opened: t.barEnd, closed: b.timestamp + MINUTE,
      netR: (d * (exit - t.entry) - cost) / (Math.abs(t.stop - t.entry) + cost) };
  }
  return null;
}

export function replayRadar(records: HistoricalKlineRecord[], symbol: string, minutes: 2 | 3 | 5,
  spread: number, costs: RadarCosts, now = Date.now()) {
  const bars = records.filter(b => b.timestamp + MINUTE <= now).map(b => ({ ...b, time: b.timestamp }));
  const results: NonNullable<ReturnType<typeof replayExit>>[] = [];
  const next = new Map<string, number>();
  let turnover = 0, continuous = 0;
  for (let i = 1; i < bars.length; i++) {
    const bar = bars[i]!, prior = bars[i - 1]!;
    continuous = bar.time === prior.time + MINUTE ? continuous + 1 : 0;
    turnover += prior.turnover - (bars[i - 1441]?.turnover ?? 0);
    if (continuous < 1440 || turnover < 1e6) continue;
    // Only the next open is observable at entry. No future highs, lows, closes or volume.
    const setups = analyzeRadar({ symbol, price: bar.open, spread, turnover, oi: null,
      fundingPct: null, imbalance: null }, bars.slice(i - 329, i), bar.time, costs);
    for (const idea of setups) {
      if (idea.block || bar.time < (next.get(idea.strategy) ?? 0)) continue;
      if (idea.strategy === "imb") idea.horizon = minutes;
      const outcome = replayExit(idea, bars.slice(i, i + idea.horizon));
      if (!outcome) continue;
      next.set(idea.strategy, outcome.closed + MINUTE);
      results.push(outcome);
    }
  }
  return results;
}
