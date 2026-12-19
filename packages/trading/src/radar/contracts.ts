import { z } from "zod";

export const MINUTE = 60_000;
export const FEED_TTL = 20_000;
export const HISTORY_LIMIT = 120;
export const ACTIVE_LIMIT = 20;
export const radarStrategies = {
  imb: "Повернення до IMB",
  breakout: "Пробій діапазону",
  bounce: "Відбій від рівня",
  sweep: "Збір ліквідності",
  trend: "Відкат за трендом",
  vwap: "Повернення за VWAP",
  bands: "Розворот Bollinger"
} as const;
const strategy = z.enum(["imb", "breakout", "bounce", "sweep", "trend", "vwap", "bands"]);
export type RadarStrategy = z.infer<typeof strategy>;
export const radarSymbol = z.string().regex(/^[A-Z0-9]{1,16}USDT$/);
const side = z.enum(["long", "short"]);
export const radarFilters = z.strictObject({
  strategy: z.union([strategy, z.literal("all")]),
  direction: z.enum(["both", "long", "short"]),
  impulse: z.enum(["both", "pump", "dump"]),
  horizon: z.union([z.literal(0), z.literal(5), z.literal(15)]),
  imbMinutes: z.union([z.literal(2), z.literal(3), z.literal(5)]).default(5),
  minRR: z.number().min(1).max(10),
  minTurnover: z.number().min(1).max(100000),
  minMove: z.number().min(0).max(100),
  maxSpread: z.number().positive().max(15),
  aiOnly: z.boolean(),
  favoritesOnly: z.boolean(),
  favorites: z.array(radarSymbol).max(8)
});
export type RadarFilters = z.infer<typeof radarFilters>;
export const defaultRadarFilters: RadarFilters = {
  strategy: "all", direction: "both", impulse: "both", horizon: 0, imbMinutes: 5, minRR: 1, minTurnover: 1,
  minMove: 0, maxSpread: 15, aiOnly: false, favoritesOnly: false, favorites: []
};
const trend = z.enum(["bullish", "bearish", "ranging", "unknown"]);
const metrics = z.object({
  atr: z.number().positive(), rsi: z.number(), adx: z.number(), macd: z.number(),
  ema20: z.number(), ema50: z.number(), vwap: z.number(), rvol: z.number(),
  upper: z.number(), lower: z.number(), support: z.number(), resistance: z.number(),
  trend1: trend, trend5: trend, trend15: trend, change5: z.number(),
  fundingPct: z.number().nullable(), imbalance: z.number().nullable(), oi: z.number().nullable()
});
export const radarTechnicalSchema = metrics.omit({ fundingPct: true, oi: true, imbalance: true });
export const radarVote = z.strictObject({
  decision: z.enum(["pass", "wait", "veto"]),
  reason: z.string().trim().min(1).max(240)
});
export type RadarVote = z.infer<typeof radarVote>;
const review = z.object({
  status: z.enum(["off", "pending", "skipped", "pass", "wait", "veto", "error"]),
  structure: radarVote.optional(), risk: radarVote.optional()
});
export type RadarReview = z.infer<typeof review>;
const idea = z.object({
  id: z.string().max(100), symbol: radarSymbol, strategy, side, barEnd: z.number(),
  entry: z.number().positive(), stop: z.number().positive(), target: z.number().positive(),
  horizon: z.union([z.literal(2), z.literal(3), z.literal(5), z.literal(15)]), move: z.number(),
  zone: z.tuple([z.number(), z.number()]).nullable(), reason: z.string().max(300),
  turnover: z.number(), spread: z.number(), costs: z.number(), rr: z.number(), metrics,
  block: z.string().max(150).nullable()
});
export type RadarIdea = z.infer<typeof idea>;
const tracked = idea.extend({
  started: z.number(), lastSeen: z.number(), current: z.number(), review
});
export type RadarTrade = z.infer<typeof tracked>;
const result = tracked.pick({
  id: true, symbol: true, strategy: true, side: true, started: true,
  entry: true, stop: true, target: true, costs: true, rr: true, move: true
}).extend({
  end: z.number(), exit: z.number().nullable(), netR: z.number().nullable(),
  outcome: z.enum(["tp", "sl", "time", "gap"]), review: review.shape.status
});
export type RadarResult = z.infer<typeof result>;
export const radarHistory = z.array(result).max(HISTORY_LIMIT);
const mover = z.object({
  symbol: radarSymbol, price: z.number(), turnover: z.number(), spread: z.number(),
  change1: z.number().nullable(), change5: z.number().nullable(), change24: z.number(),
  fundingPct: z.number().nullable()
});
export type RadarMover = z.infer<typeof mover>;
export const radarFeed = z.object({
  asOf: z.number(), total: z.number(), eligible: z.number(), analyzed: z.number(), errors: z.number(),
  aiEnabled: z.boolean(), movers: z.array(mover).max(32), active: z.array(tracked).max(ACTIVE_LIMIT),
  watching: z.array(idea).max(12)
});
export type RadarFeed = z.infer<typeof radarFeed>;
export const radarState = z.object({
  revision: z.number().int().nonnegative(), filters: radarFilters, feed: radarFeed.nullable(),
  history: radarHistory, serverTime: z.number()
});
export type RadarState = z.infer<typeof radarState>;

export function matchesRadar(row: RadarIdea, f: RadarFilters): boolean {
  return (f.strategy === "all" || f.strategy === row.strategy)
    && (f.direction === "both" || f.direction === row.side)
    && (!f.horizon || (f.horizon === 5 ? row.horizon <= 5 : row.horizon === 15))
    && (f.impulse === "both" || (f.impulse === "pump" ? row.move > 0 : row.move < 0))
    && Math.abs(row.move) >= f.minMove && row.spread <= f.maxSpread
    && row.turnover >= f.minTurnover * 1e6 && row.rr >= f.minRR
    && (!f.favoritesOnly || f.favorites.includes(row.symbol))
    && (!f.aiOnly || ("review" in row && (row as RadarTrade).review.status === "pass"));
}

export function radarEntryStatus(t: RadarTrade, now: number): string | null {
  if (now - t.lastSeen > FEED_TTL || now < t.lastSeen - 2000) return "Немає актуальної ціни";
  if (now >= t.barEnd + 45_000) return "Вікно входу минуло";
  if (t.review.status === "veto" || t.review.status === "wait") return "AI радить зачекати";
  if (Math.abs(t.current - t.entry) > 0.25 * Math.abs(t.stop - t.entry)) return "Ціна відійшла від входу";
  return t.block;
}

export function radarDraft(t: RadarTrade): string {
  const price = (v: number) => v.toLocaleString("en-US", { useGrouping: false, maximumFractionDigits: 16 });
  return [t.symbol + " " + t.side.toUpperCase(), "entry " + price(t.entry), "sl " + price(t.stop),
    "tp " + price(t.target) + " 100%"].join("\n");
}

export function radarSizing(idea: RadarIdea, budget: number) {
  const distance = Math.abs(idea.entry - idea.stop);
  const unitCost = idea.entry * idea.costs / 10_000;
  if (!(budget > 0 && Number.isFinite(budget) && distance > 0 && unitCost >= 0)) return null;
  const units = budget / (distance + unitCost);
  const notional = units * idea.entry;
  if (!Number.isFinite(notional)) return null;
  return { units, notional, fees: units * unitCost, net: units * (Math.abs(idea.target - idea.entry) - unitCost) };
}
