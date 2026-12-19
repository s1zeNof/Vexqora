import { z } from "zod";
import { defaultRadarCosts, radarSymbol } from "@crypto-bot/trading";
import { loadHistoricalKlines } from "./storage";
import { replayRadar } from "./radar-replay-engine";

const symbol = radarSymbol.parse(process.argv[2]?.toUpperCase());
const minutes = z.coerce.number().pipe(z.union([z.literal(2), z.literal(3), z.literal(5)])).parse(process.argv[3] ?? 5);
const bps = z.coerce.number().min(0).max(200);
const spread = bps.parse(process.argv[4] ?? 3);
const costs = { feeBps: bps.parse(process.env.RADAR_FEE_BPS ?? defaultRadarCosts.feeBps),
  slippageBps: bps.parse(process.env.RADAR_SLIPPAGE_BPS ?? defaultRadarCosts.slippageBps) };
const records = await loadHistoricalKlines(symbol, "1m");
if (records.length < 1441) {
  console.error("Потрібно понад 24 години історії. npm run data:download -- --symbol=" + symbol + " --timeframe=1m --days=7");
  process.exitCode = 1;
} else {
  const results = replayRadar(records, symbol, minutes, spread, costs);
  const groups = new Map<string, number[]>();
  for (const r of results) {
    const key = r.strategy + " " + r.side;
    const group = groups.get(key) ?? [];
    group.push(r.netR);
    groups.set(key, group);
  }
  console.log({ symbol, imbMinutes: minutes, spreadBps: spread, ...costs,
    from: new Date(records[0]!.timestamp).toISOString(), to: new Date(records.at(-1)!.timestamp).toISOString() });
  console.table([...groups].map(([strategy, values]) => {
    let equity = 0, peak = 0, drawdown = 0;
    for (const r of values) {
      equity += r;
      peak = Math.max(peak, equity);
      drawdown = Math.max(drawdown, peak - equity);
    }
    return { strategy, n: values.length, positivePct: (100 * values.filter(r => r > 0).length / values.length).toFixed(1),
      meanR: (equity / values.length).toFixed(3), sumR: equity.toFixed(2), maxDrawdownR: drawdown.toFixed(2) };
  }));
  console.log("Спостережень", results.length, "· Симуляція 1 хв, без AI. Неоднозначні свічки враховано як стоп.");
}
