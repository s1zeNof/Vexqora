import {
  ACTIVE_LIMIT, FEED_TTL, HISTORY_LIMIT, MINUTE,
  type RadarIdea, type RadarResult, type RadarTrade
} from "./contracts";

export interface RadarBook {
  active: RadarTrade[];
  history: RadarResult[];
}

// This is a forward test sampled at quotes, separate from every account ledger.
// Do not infer a fill or a win when quotes were missing for too long.
export function updateRadarBook(
  book: RadarBook, ideas: RadarIdea[], prices: Map<string, number>, now: number
): RadarBook {
  const history = book.history.filter(r => r.end > now - 24 * 60 * MINUTE);
  const active: RadarTrade[] = [];
  for (const t of book.active) {
    if (t.started < now - 24 * 60 * MINUTE) continue;
    const price = prices.get(t.symbol);
    const d = t.side === "long" ? 1 : -1;
    const gap = now - t.lastSeen > FEED_TTL || t.lastSeen > now;
    if (!gap && (!price || price <= 0 || !Number.isFinite(price))) {
      active.push(t);
      continue;
    }
    const current = gap ? null : price!;
    const deadline = t.started + t.horizon * MINUTE;
    const outcome = current === null ? "gap"
      : now >= deadline ? "time"
      : d * (current - t.stop) <= 0 ? "sl"
      : d * (current - t.target) >= 0 ? "tp" : null;
    if (!outcome) {
      active.push({ ...t, lastSeen: now, current: current! });
      continue;
    }
    const exit = outcome === "tp" ? t.target : current;
    const cost = t.entry * t.costs / 10_000;
    const netR = exit === null ? null : (d * (exit - t.entry) - cost) / (Math.abs(t.stop - t.entry) + cost);
    const { id, symbol, strategy, side, started, entry, stop, target, costs, rr, move } = t;
    history.unshift({ id, symbol, strategy, side, started, entry, stop, target, costs, rr, move,
      end: now, exit, netR, outcome, review: t.review.status });
  }
  for (const idea of ideas) {
    if (active.length >= ACTIVE_LIMIT) break;
    // Keep capacity for the fast return-to-IMB strategy during breakout bursts.
    if (idea.strategy !== "imb" && active.filter(t => t.strategy !== "imb").length >= ACTIVE_LIMIT - 5) continue;
    if (idea.block || idea.barEnd > now || now >= idea.barEnd + 45_000 || idea.rr < 1 ||
      active.some(t => t.symbol === idea.symbol && t.strategy === idea.strategy) ||
      history.some(r => r.id === idea.id || (r.symbol === idea.symbol && r.strategy === idea.strategy && now - r.end < MINUTE))) continue;
    active.unshift({ ...idea, started: now, lastSeen: now, current: idea.entry, review: { status: "off" } });
  }
  return { active, history: history.slice(0, HISTORY_LIMIT) };
}
