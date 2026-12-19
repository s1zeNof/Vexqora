import { z } from "zod";
import type { Kline } from "@crypto-bot/shared";

const envelope = z.object({
  retCode: z.literal(0),
  time: z.number().positive(),
  result: z.object({ category: z.literal("linear"), symbol: z.string().optional(), list: z.array(z.unknown()).min(1) })
});

export class RadarMarketError extends Error {
  constructor(readonly status: number) { super("Bybit radar data unavailable"); }
}

// Use one venue only. A spot fallback would change the price levels of the signal.
async function request(path: string, transport: typeof fetch) {
  const response = await transport("https://api.bybit.com/v5/market/" + path, {
    cache: "no-store", signal: AbortSignal.timeout(4000)
  });
  if (!response.ok) throw new RadarMarketError(response.status);
  const value = envelope.parse(await response.json());
  if (Math.abs(Date.now() - value.time) > 12_000) throw new RadarMarketError(408);
  return value;
}

const positive = z.coerce.number().positive();
const optional = z.preprocess(v => v == null || v === "" ? null : v, z.coerce.number().nullable());
const ticker = z.object({
  symbol: z.string().regex(/^[A-Z0-9]{1,16}USDT$/), lastPrice: positive, turnover24h: positive,
  bid1Price: positive, ask1Price: positive, price24hPcnt: z.coerce.number(),
  bid1Size: optional, ask1Size: optional, fundingRate: optional, openInterestValue: optional
});
export async function getRadarTickers(transport = fetch) {
  const { result, time } = await request("tickers?category=linear", transport);
  const quotes = result.list.flatMap(item => {
    const parsed = ticker.safeParse(item);
    if (!parsed.success) return [];
    const q = parsed.data;
    if (q.ask1Price < q.bid1Price) return [];
    const bid = q.bid1Size, ask = q.ask1Size;
    return [{
      symbol: q.symbol, price: q.lastPrice, turnover: q.turnover24h,
      spread: (q.ask1Price - q.bid1Price) * 20_000 / (q.ask1Price + q.bid1Price),
      imbalance: bid && ask && bid > 0 && ask > 0 ? (bid - ask) / (bid + ask) * 100 : null,
      oi: q.openInterestValue, change24: q.price24hPcnt * 100,
      fundingPct: q.fundingRate === null ? null : q.fundingRate * 100
    }];
  });
  if (!quotes.length) throw new RadarMarketError(422);
  return { quotes, time };
}
export type RadarTicker = Awaited<ReturnType<typeof getRadarTickers>>["quotes"][number];

const row = z.tuple([positive, positive, positive, positive, positive, z.coerce.number().nonnegative()]).rest(z.unknown());
export async function getRadarMinutes(symbol: string, transport = fetch, limit = 330): Promise<Kline[]> {
  if (!/^[A-Z0-9]{1,16}USDT$/.test(symbol)) throw new RadarMarketError(400);
  const { result } = await request("kline?category=linear&symbol=" + symbol + "&interval=1&limit=" + limit, transport);
  if (result.symbol !== symbol) throw new RadarMarketError(422);
  return result.list.map(item => {
    const [time, open, high, low, close, volume] = row.parse(item);
    return { time, open, high, low, close, volume };
  }).reverse();
}
