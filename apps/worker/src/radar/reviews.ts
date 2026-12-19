import { z } from "zod";
import { radarVote, type RadarReview, type RadarTrade, type RadarVote } from "@crypto-bot/trading/radar";

export interface RadarAi {
  key: string;
  structureModel: string;
  riskModel: string;
}
const verdict = z.object({ choices: z.array(z.object({ message: z.object({ content: z.string().max(1600) }) })).min(1) });
const roles = {
  structure: "Перевір тригер, зону, напрямок і суперечності між 1, 5 та 15 хв. Особливо шукай хибний розворот.",
  risk: "Незалежно перевір запас ходу, стоп, ліквідність, витрати, волатильність і небезпеку запізнілого входу."
};

export async function reviewRadar(t: RadarTrade, config: RadarAi, transport = fetch): Promise<RadarReview> {
  const { symbol, strategy, side, entry, stop, target, zone, horizon, move, metrics, rr, costs, turnover, spread } = t;
  // Whitelist public observations only. No account context, positions, identifiers or free-form user input.
  const content = JSON.stringify({ symbol, strategy, side, entry, stop, target, zone, horizonMinutes: horizon,
    movePct: move, metrics, netRewardRisk: rr, roundTripBps: costs, turnoverUSDT: turnover, spreadBps: spread });
  async function ask(role: keyof typeof roles, model: string): Promise<RadarVote | undefined> {
    try {
      const response = await transport("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST", headers: { Authorization: "Bearer " + config.key, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(8500),
        body: JSON.stringify({
          model, temperature: 0, max_tokens: 250, response_format: { type: "json_object" },
          messages: [
            { role: "system", content: roles[role] + " Оцінюй тільки передані спостереження. Не вигадуй даних, імовірностей чи нових рівнів. Якщо бракує даних, обери wait. Відповідай одним JSON-об’єктом з полями decision (pass, wait чи veto) і reason (українською, до 200 символів)." },
            { role: "user", content }
          ]
        })
      });
      if (!response.ok) return undefined;
      const parsed = verdict.parse(await response.json());
      return radarVote.parse(JSON.parse(parsed.choices[0]!.message.content));
    } catch { return undefined; }
  }
  const [structure, risk] = await Promise.all([ask("structure", config.structureModel), ask("risk", config.riskModel)]);
  const votes = [structure?.decision, risk?.decision];
  const status = votes.includes("veto") ? "veto" : votes.includes("wait") ? "wait"
    : !structure || !risk ? "error" : "pass";
  return { status, ...(structure && { structure }), ...(risk && { risk }) };
}

// Reviews run outside the quote loop. A delayed reply can only annotate its original signal.
export class RadarReviewQueue {
  private readonly completed = new Map<string, RadarReview>();
  private readonly pending = new Set<string>();
  private calls: number[] = [];
  constructor(private config?: RadarAi, private transport = fetch) {}

  update(rows: RadarTrade[], now: number, priority: (row: RadarTrade) => boolean) {
    this.calls = this.calls.filter(time => time > now - 3_600_000);
    for (const t of rows) {
      const reply = this.completed.get(t.id);
      if (reply) t.review = reply;
      else if (t.review.status === "pending" && !this.pending.has(t.id)) t.review = { status: "error" };
      else if (t.review.status === "off" && this.config) t.review = { status: "skipped" };
    }
    this.completed.clear();
    if (!this.config || this.pending.size || this.calls.length >= 30 || now - (this.calls.at(-1) ?? 0) < 30_000) return;
    const candidate = rows.filter(t => t.review.status === "skipped" && now < t.barEnd + 30_000)
      .sort((a, b) => Number(priority(b)) - Number(priority(a)) || Number(b.strategy === "imb") - Number(a.strategy === "imb") || b.rr - a.rr)[0];
    if (!candidate) return;
    this.calls.push(now);
    candidate.review = { status: "pending" };
    this.pending.add(candidate.id);
    void reviewRadar(candidate, this.config, this.transport).then(reply => {
      this.completed.set(candidate.id, reply);
      this.pending.delete(candidate.id);
    });
  }
}
