import { afterEach, describe, expect, it, vi } from "vitest";
import { getRadarTickers } from "@crypto-bot/exchange";
import { defaultRadarCosts, defaultRadarFilters, MINUTE, radarState, type RadarTrade } from "@crypto-bot/trading";
import { reviewRadar } from "./reviews";
import { RadarScanner } from "./scanner";

const now = Date.UTC(2026, 9, 20, 9, 0, 5);
const ai = { key: "fixture", structureModel: "structure", riskModel: "risk" };
const ticker = {
  symbol: "TESTUSDT", bid1Price: "105.89", ask1Price: "105.91", bid1Size: "2", ask1Size: "1",
  lastPrice: "105.9", price24hPcnt: "0.065", turnover24h: "12000000"
};
function fixture(tickers = [ticker]) {
  const transport = vi.fn<typeof fetch>(url => {
    const q = new URL(url instanceof Request ? url.url : url);
    const symbol = q.searchParams.get("symbol");
    const bars = Array.from({ length: 330 }, (_, i) => [
      String(now - 5000 - (330 - i) * MINUTE), "100", "100.2", "99.8", "100", "100"
    ]);
    [[100, 105, 99.9, 104.8], [104.8, 106.2, 104.6, 106.15],
      [106.15, 106.4, 106.1, 106.3], [106.3, 106.35, 105.8, 105.9]
    ].forEach((values, i) => bars.at(i-4)!.splice(1, 4, ...values.map(String)));
    return Promise.resolve(Response.json({ retCode: 0, time: Date.now(),
      result: { category: "linear", symbol: symbol ?? undefined, list: symbol ? bars.reverse() : tickers } }));
  });
  return transport;
}
async function firstSignal(): Promise<RadarTrade> {
  vi.setSystemTime(now);
  const scanner = new RadarScanner(defaultRadarCosts, undefined, fixture());
  const { feed } = await scanner.scan({ active: [], history: [] }, defaultRadarFilters);
  return feed.active[0]!;
}
afterEach(() => { vi.useRealTimers(); });

describe("private radar", () => {
  it("publishes a validated state and samples each closed bar once", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const fetcher = fixture();
    const scanner = new RadarScanner(defaultRadarCosts, undefined, fetcher);
    const first = await scanner.scan({ active: [], history: [] }, { ...defaultRadarFilters, imbMinutes: 3 });
    expect(first.feed.active[0]).toMatchObject({ side: "short", horizon: 3, review: { status: "off" } });
    expect(first.feed.active[0]?.metrics.fundingPct).toBeNull();
    expect(first.feed.active[0]?.metrics.imbalance).toBeCloseTo(100/3);
    expect(radarState.safeParse({ ...first, revision: 2, filters: defaultRadarFilters, serverTime: now }).success).toBe(true);
    vi.setSystemTime(now + 6000);
    const second = await scanner.scan({ active: first.feed.active, history: [] }, defaultRadarFilters);
    expect(second.feed.active).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("limits detail requests, pins favorites and rotates other symbols", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const transport = fixture(Array.from({ length: 150 }, (_, i) => ({ ...ticker, symbol: "PAIR" + i + "USDT" })));
    const scanner = new RadarScanner(defaultRadarCosts, undefined, transport);
    const prefs = { ...defaultRadarFilters, favorites: ["PAIR149USDT"] };
    const first = await scanner.scan({ active: [], history: [] }, prefs);
    expect(transport).toHaveBeenCalledTimes(13);
    expect(first.feed.movers[0]?.symbol).toBe("PAIR149USDT");
    vi.setSystemTime(now + 6000);
    const next = await scanner.scan({ active: first.feed.active, history: [] }, prefs);
    expect(next.feed.analyzed).toBe(24);
    expect(next.feed.active).toHaveLength(20);
  });
  it("never silently switches venues for a rejected or stale quote", async () => {
    const unavailable = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 403 })));
    await expect(getRadarTickers(unavailable)).rejects.toMatchObject({ status: 403 });
    expect(unavailable).toHaveBeenCalledOnce();
    await expect(getRadarTickers(() => Promise.resolve(Response.json({
      retCode: 0, time: Date.now() - 60000, result: { category: "linear", list: [ticker] }
    })))).rejects.toMatchObject({ status: 408 });
  });
  it("requires both structured approvals and preserves a veto", async () => {
    vi.useFakeTimers();
    const signal = await firstSignal();
    const review = async (second: unknown) => {
      let count = 0;
      const mock = vi.fn<typeof fetch>((_, init) => {
        const payload = typeof init?.body === "string" ? init.body : "";
        expect(payload).not.toContain(signal.id);
        const vote = count++ === 0 ? { decision: "pass", reason: "ok" } : second;
        return Promise.resolve(Response.json({ choices: [{ message: { content: JSON.stringify(vote) } }] }));
      });
      const result = await reviewRadar(signal, ai, mock);
      expect(mock).toHaveBeenCalledTimes(2);
      return result.status;
    };
    expect(await review({ decision: "pass", reason: "ok" })).toBe("pass");
    expect(await review({ decision: "veto", reason: "bad" })).toBe("veto");
    expect(await review({ decision: "pass", reason: "ok", target: 500 })).toBe("error");
    expect(await review("corrupt")).toBe("error");
  });
});
