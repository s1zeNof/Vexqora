import { describe, expect, it } from "vitest";
import { defaultRadarCosts, MINUTE } from "@crypto-bot/trading";
import { replayRadar } from "./radar-replay-engine";

const start = Date.UTC(2026, 7, 1);
const fixture = () => {
  const rows = Array.from({ length: 1445 }, (_, i) => ({
    timestamp: start + i * MINUTE, open: 100, high: 100.2, low: 99.8, close: 100, volume: 100, turnover: 10000
  }));
  [[100, 105, 99.9, 104.8], [104.8, 106.2, 104.6, 106.15],
    [106.15, 106.4, 106.1, 106.3], [106.3, 106.35, 105.8, 105.9],
    [105.9, 106.1, 102, 104]
  ].forEach(([open, high, low, close], i) => Object.assign(rows[1436 + i]!, { open, high, low, close }));
  return rows;
};
const replay = (bars: ReturnType<typeof fixture>) => replayRadar(bars, "TESTUSDT", 3, 2, defaultRadarCosts,
  start + 1445 * MINUTE).find(t => t.strategy === "imb");

describe("historical radar replay", () => {
  it("uses the next open and only prior turnover for eligibility", () => {
    const rows = fixture();
    expect(replay(rows)?.netR).toBeGreaterThan(1);
    rows[1440]!.open = 104.1;
    expect(replay(rows)).toBeUndefined();
    const thin = fixture();
    for (const row of thin.slice(0, 1440)) row.turnover = 1;
    thin[1440]!.turnover = 2e6;
    expect(replay(thin)).toBeUndefined();
  });
  it("takes the stop first on ambiguous bars and never bridges a missing minute", () => {
    const rows = fixture();
    rows[1440]!.high = 108;
    expect(replay(rows)?.netR).toBeCloseTo(-1);
    rows.splice(1400, 1);
    expect(replay(rows)).toBeUndefined();
  });
});
