import { describe, expect, it } from "vitest";
import type { Kline } from "@crypto-bot/shared";
import { parseSignalText } from "../parser";
import { updateRadarBook } from "./book";
import { analyzeRadar, aggregateRadarBars, type RadarQuote } from "./engine";
import {
  defaultRadarFilters, matchesRadar, MINUTE, radarDraft, radarEntryStatus, radarSizing, type RadarTrade
} from "./contracts";

const now = Date.UTC(2026, 8, 1, 12);
const quote: RadarQuote = {
  symbol: "TESTUSDT", price: 105.9, turnover: 20e6, spread: 2, fundingPct: null, imbalance: null, oi: null
};
const base = (): Kline[] => Array.from({ length: 330 }, (_, i) => ({
  time: now - (330 - i) * MINUTE, open: 100, close: 100, low: 99.8, high: 100.2, volume: 100
}));
function pump() {
  const bars = base();
  [
    [100, 105, 99.9, 104.8], [104.8, 106.2, 104.6, 106.15],
    [106.15, 106.4, 106.1, 106.3], [106.3, 106.35, 105.8, 105.9]
  ].forEach(([open, high, low, close], i) => Object.assign(bars.at(i - 4)!, { open, high, low, close }));
  return bars;
}
const imb = (bars = pump(), q = quote) => analyzeRadar(q, bars, now).find(t => t.strategy === "imb");
const empty = { active: [], history: [] };
const prices = (p: number) => new Map([[quote.symbol, p]]);
const trade = (): RadarTrade => updateRadarBook(empty, [imb()!], prices(quote.price), now).active[0]!;

describe("return to a fresh imbalance", () => {
  it("targets the near edge below a pump, with stop above the swing", () => {
    const t = trade();
    expect(t).toMatchObject({ side: "short", zone: [100.2, 104.6], target: 104.6, horizon: 5, block: null });
    expect(t.stop).toBeGreaterThan(106.4);
    expect(t.metrics.trend15).toBe("bullish");
    expect(t.rr).toBeGreaterThan(1);
    expect(parseSignalText(radarDraft(t)).takeProfits).toEqual([{ price: 104.6, sharePct: 100 }]);
  });
  it("inverts the direction and target after a dump", () => {
    const bars = pump().map(b => ({ ...b, open: 200 - b.open, close: 200 - b.close, high: 200 - b.low, low: 200 - b.high }));
    const signal = imb(bars, { ...quote, price: 94.1 })!;
    expect(signal.side).toBe("long");
    expect(signal.target).toBeCloseTo(95.4);
    expect(signal.move).toBeLessThan(-1.5);
    expect(signal.block).toBeNull();
  });
  it("waits for reversal and rejects gaps already touched by a wick", () => {
    const waiting = pump();
    waiting.at(-1)!.close = 106.2;
    expect(imb(waiting)?.block).toMatch(/Чекаємо/);
    const touched = pump();
    touched.at(-1)!.low = 104.6;
    expect(imb(touched)).toBeUndefined();
  });
  it("never acts on an unfinished candle, old data, a broken sequence or malformed prices", () => {
    const bars = pump();
    expect(imb([...bars, { ...bars.at(-1)!, time: now, low: 50 }])).toEqual(imb());
    expect(imb(bars.slice(0, -1))).toBeUndefined();
    expect(imb(bars.filter((_, i) => i !== 111))).toBeUndefined();
    bars[5]!.high = NaN;
    expect(imb(bars)).toBeUndefined();
    expect(aggregateRadarBars(base().slice(1, -1), 15)).toHaveLength(20);
  });
  it("excludes illiquid pairs, late entries and uneconomic setups", () => {
    expect(imb(pump(), { ...quote, spread: 16 })).toBeUndefined();
    expect(imb(pump(), { ...quote, turnover: 999_999 })).toBeUndefined();
    expect(analyzeRadar(quote, pump(), now + 46_000).every(t => !!t.block)).toBe(true);
    const costly = analyzeRadar(quote, pump(), now, { feeBps: 40, slippageBps: 4 });
    expect(costly.find(t => t.strategy === "imb")?.block).toContain("R:R");
    expect(updateRadarBook(empty, costly, prices(quote.price), now).active).toEqual([]);
  });
  it("keeps tiny quoted prices and distinguishes the impulse from trade direction", () => {
    const s = 1e-8;
    const bars = pump().map(b => ({ ...b, low: b.low*s, high: b.high*s, open: b.open*s, close: b.close*s }));
    const t = imb(bars, { ...quote, price: quote.price*s })!;
    expect(t.rr).toBeCloseTo(imb()!.rr);
    expect(matchesRadar(t, { ...defaultRadarFilters, strategy: "imb", direction: "short", impulse: "pump" })).toBe(true);
    expect(matchesRadar(t, { ...defaultRadarFilters, impulse: "dump" })).toBe(false);
    expect(matchesRadar(t, { ...defaultRadarFilters, aiOnly: true })).toBe(false);
  });
});

describe("other strategies and paper observations", () => {
  it("requires volume for a confirmed breakout and distinguishes sweep and bounce", () => {
    const bars = base();
    const setups = (price: number) => analyzeRadar({ ...quote, price }, bars, now).map(i => i.strategy);
    Object.assign(bars.at(-1)!, { high: 101.3, close: 101.1 });
    expect(setups(101.1)).not.toContain("breakout");
    bars.at(-1)!.volume = 180;
    expect(setups(101.1)).toContain("breakout");
    Object.assign(bars.at(-1)!, { high: 100.15, low: 99.5, close: 100.1 });
    expect(setups(100.1)).toContain("sweep");
    bars.at(-1)!.low = 99.8;
    expect(setups(100.1)).toContain("bounce");
  });
  it("sizes to the stop including the estimated two-sided costs", () => {
    const t = trade();
    const size = radarSizing(t, 2)!;
    expect(size.units * (t.stop - t.entry) + size.fees).toBeCloseTo(2);
    expect(size.net).toBeCloseTo(t.rr * 2);
    expect(radarSizing(t, -1)).toBeNull();
  });
  it("deduplicates and scores sampled exits after costs, with no assumed fill across a gap", () => {
    const t = trade();
    const book = { active: [t], history: [] };
    expect(updateRadarBook(book, [imb()!], prices(t.entry), now + 6000).active).toHaveLength(1);
    const win = updateRadarBook(book, [imb()!], prices(t.target - 1), now + 6000);
    expect(win.active).toHaveLength(0);
    expect(win.history[0]?.netR).toBeCloseTo(t.rr);
    const loss = updateRadarBook(book, [], prices(t.stop + 0.1), now + 6000);
    expect(loss.history[0]?.netR).toBeLessThan(-1);
    expect(updateRadarBook(book, [], prices(t.target), now + MINUTE).history[0]).toMatchObject({ outcome: "gap", netR: null });
    expect(updateRadarBook(win, [], new Map(), now + 90_000_000).history).toHaveLength(0);
  });
  it("expires at the time boundary and rejects a stale or drifting entry", () => {
    const t = trade();
    expect(radarEntryStatus(t, now)).toBeNull();
    expect(radarEntryStatus({ ...t, current: t.entry + 1 }, now)).toContain("відійшла");
    expect(radarEntryStatus({ ...t, lastSeen: now + 44_000 }, now + 45_000)).toContain("минуло");
    const end = now + 5 * MINUTE;
    const result = updateRadarBook({ active: [{ ...t, lastSeen: end - 5000 }], history: [] }, [], prices(t.entry), end);
    expect(result.history[0]?.outcome).toBe("time");
    expect(result.history[0]?.netR).toBeLessThan(0);
  });
});
