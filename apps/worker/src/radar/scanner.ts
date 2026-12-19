import {
  getRadarMinutes, getRadarTickers, RadarMarketError, type RadarTicker
} from "@crypto-bot/exchange";
import {
  MINUTE, analyzeRadar, closedMinutes, matchesRadar, radarFeed, updateRadarBook,
  type RadarBook, type RadarCosts, type RadarFilters, type RadarIdea, type RadarMover
} from "@crypto-bot/trading";
import { RadarReviewQueue, type RadarAi } from "./reviews";

type Sample = { at: number; prices: Map<string, number> };
const delta = (q: RadarTicker, sample?: Sample) => {
  const old = sample?.prices.get(q.symbol);
  return old ? 100 * (q.price / old - 1) : null;
};
const velocity = (q: RadarMover) => Math.max(Math.abs(q.change1 ?? 0), Math.abs(q.change5 ?? 0) * 0.6);

export class RadarScanner {
  private samples: Sample[] = [];
  private readonly recent = new Map<string, { minute: number; ideas: RadarIdea[] }>();
  private readonly reviewed: RadarReviewQueue;
  private cursor = 0;
  constructor(
    private costs: RadarCosts, private ai?: RadarAi, private transport = fetch
  ) {
    this.reviewed = new RadarReviewQueue(ai, transport);
  }

  async scan(book: RadarBook, prefs: RadarFilters) {
    const { quotes, time } = await getRadarTickers(this.transport);
    if (time <= (this.samples.at(-1)?.at ?? 0)) throw new RadarMarketError(408);
    const prices = new Map(quotes.map(q => [q.symbol, q.price]));
    this.samples = this.samples.filter(s => s.at >= time - 320_000);
    const prior = (ms: number) => this.samples.slice().reverse().find(s => s.at <= time - ms && s.at >= time - ms - 15_000);
    const one = prior(MINUTE), five = prior(5 * MINUTE);
    this.samples.push({ at: time, prices });
    const eligible = quotes.filter(q => q.turnover >= 1e6 && q.spread <= 15);
    const ranked = eligible.map(q => ({ ...q, change1: delta(q, one), change5: delta(q, five) }))
      .sort((a, b) => velocity(b) - velocity(a) || Math.abs(b.change24) - Math.abs(a.change24));
    const minute = Math.floor(time / MINUTE);
    const target = (q: RadarMover) => prefs.favorites.includes(q.symbol);
    const pinned = ranked.filter(target);
    const leaders = [...pinned, ...ranked.filter(q => !target(q))];
    const movers = leaders.slice(0, 32);
    // Rotate a portion of the request budget through quieter pairs even during an impulse.
    const rotation = [...eligible].sort((a, b) => a.symbol.localeCompare(b.symbol));
    const requested = new Map<string, RadarTicker>();
    const add = (q: RadarTicker) => {
      if (this.recent.get(q.symbol)?.minute !== minute) requested.set(q.symbol, q);
    };
    for (const q of leaders) {
      add(q);
      if (requested.size >= 8) break;
    }
    for (let i = 0; i < rotation.length && requested.size < 12; i++) {
      this.cursor %= rotation.length;
      add(rotation[this.cursor++]!);
    }
    let errors = 0;
    await Promise.all(Array.from(requested.values()).map(async q => {
      try {
        const bars = await getRadarMinutes(q.symbol, this.transport);
        if (closedMinutes(bars, time).length < 80) throw new RadarMarketError(422);
        // A forming bar may invalidate a setup that fired earlier in this minute.
        // It must never confirm one. This is particularly important for an already touched IMB.
        const partial = bars.find(b => b.time === minute * MINUTE);
        const ideas = analyzeRadar(q, bars, time, this.costs).filter(t => !partial ||
          (t.side === "long" ? partial.low > t.stop && partial.high < t.target
            : partial.high < t.stop && partial.low > t.target));
        for (const idea of ideas) if (idea.strategy === "imb") idea.horizon = prefs.imbMinutes;
        this.recent.set(q.symbol, { minute, ideas });
      } catch (error) {
        if (error instanceof RadarMarketError && [403, 429].includes(error.status)) throw error;
        errors++;
      }
    }));
    if (Date.now() - time >= 15_000) throw new RadarMarketError(408);
    const all: RadarIdea[] = [];
    for (const [symbol, value] of this.recent) {
      if (value.minute !== minute) this.recent.delete(symbol);
      else all.push(...value.ideas);
    }
    const priority = (row: RadarIdea) => matchesRadar(row, { ...prefs, aiOnly: false });
    all.sort((a, b) => Number(priority(b)) - Number(priority(a)) ||
      Number(b.strategy === "imb") - Number(a.strategy === "imb") || b.rr - a.rr);
    const fresh = all.filter(t => requested.has(t.symbol) && !t.block);
    const next = updateRadarBook(book, fresh, prices, time);
    const bySymbol = new Map(quotes.map(q => [q.symbol, q]));
    for (const t of next.active) {
      const q = bySymbol.get(t.symbol);
      t.block = !q || q.spread > 15 || q.turnover < 1e6 ? "Ліквідність або спред поза лімітом" : null;
    }
    this.reviewed.update(next.active, time, priority);
    const feed = radarFeed.parse({
      asOf: time, total: quotes.length, eligible: eligible.length, analyzed: this.recent.size,
      errors, aiEnabled: Boolean(this.ai), movers, active: next.active,
      watching: all.filter(t => t.block && !next.active.some(a => a.symbol === t.symbol && a.strategy === t.strategy)).slice(0, 12)
    });
    return { feed, history: next.history };
  }
}
