"use client";

import { useEffect, useState } from "react";
import { z } from "zod";
import { radarSizing, radarTechnicalSchema, radarDraft, radarEntryStatus, radarStrategies, type RadarIdea, type RadarTrade, type RadarReview } from "@crypto-bot/trading/radar";
import type { Kline } from "@crypto-bot/shared";

export const price = (n: number) => n.toLocaleString("en-US", { maximumSignificantDigits: 8 });
export const amount = (n: number) => n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const signed = (n: number, digits = 2) => (n > 0 ? "+" : "") + n.toFixed(digits);
export const clock = (ms: number) => new Date(ms).toLocaleTimeString("uk-UA", { hour12: false });
export const reviewName: Record<RadarReview["status"], string> = {
  off: "AI вимкнено", pass: "AI · 2 з 2", veto: "AI · проти", wait: "AI · чекати",
  pending: "AI · аналіз", error: "AI недоступний", skipped: "Без оцінки AI"
};
const bias = { bullish: "Вгору", bearish: "Вниз", ranging: "Флет", unknown: "—" };
const candles = z.object({ technical: radarTechnicalSchema.nullable(), bars: z.array(z.object({ open: z.number(), high: z.number(), low: z.number(),
  close: z.number(), time: z.number(), volume: z.number() })).min(1) });

export function RadarChart({ idea, symbol, minute }: { idea?: RadarIdea; symbol: string; minute: number }) {
  const [chart, setChart] = useState<{ technical: z.infer<typeof radarTechnicalSchema> | null; bars: Kline[]; symbol: string; minute: number }>();
  const [failure, setFailure] = useState(false);
  const zone = idea?.zone;
  useEffect(() => {
    let ignore = false;
    setFailure(false);
    void (async () => {
      try {
        const response = await fetch("/api/radar?chart=" + symbol, { cache: "no-store", signal: AbortSignal.timeout(5500) });
        const { bars, technical } = candles.parse(await response.json());
        if (!ignore) setChart({ bars, symbol, minute, technical });
      } catch { if (!ignore) setFailure(true); }
    })();
    return () => { ignore = true; };
  }, [symbol, minute]);
  if (!chart || chart.symbol !== symbol || chart.minute !== minute) {
    return <div className="rd-plot rd-center">{failure ? "Свічки Bybit недоступні" : "Завантажуємо свічки…"}</div>;
  }
  const { bars, technical: m } = chart;
  const entry = idea?.entry ?? bars.at(-1)!.close;
  const target = idea?.target ?? entry, stop = idea?.stop ?? entry;
  const max = Math.max(entry, target, stop, ...bars.map(b => b.high));
  const min = Math.min(entry, target, stop, ...bars.map(b => b.low));
  const y = (p: number) => 12 + 172 * (max - p) / (max - min || 1);
  const step = 524 / bars.length;
  const levels = [["SL", stop, "var(--loss)"], ["Вхід", entry, "#ccd4ed"], ["TP", target, "var(--primary)"]] as const;
  const labelY = (p: number) => p === entry ? y(entry) : p > entry
    ? Math.max(10, Math.min(y(p), y(entry)-14)) : Math.min(191, Math.max(y(p), y(entry)+14));
  return <><svg className="rd-plot" role="img" aria-label={symbol + " · хвилинні свічки"} viewBox="0 0 584 218">
    {Array.from({ length: 5 }, (_, n) => <path key={n} d={"M0 " + (n*42+12) + "h530"} stroke="var(--line)" />)}
    {zone && <rect x="0" y={y(zone[1])} width="530" height={Math.max(1, y(zone[0]) - y(zone[1]))} fill="#c1a5ff" opacity=".16" />}
    {bars.map((b, i) => {
      const x = (i + 0.5) * step;
      const color = b.close > b.open ? "var(--primary)" : b.close < b.open ? "var(--loss)" : "#a0a0a0";
      return <g key={b.time} fill={color}>
        <title>{clock(b.time)} · O {price(b.open)} H {price(b.high)} L {price(b.low)} C {price(b.close)}</title>
        <path d={"M" + x + " " + y(b.low) + "V" + y(b.high)} stroke={color}/>
        <rect x={x-step*0.32} width={step*0.64} y={y(Math.max(b.open, b.close))} height={Math.max(1, Math.abs(y(b.open) - y(b.close)))} />
      </g>;
    })}
    {idea && levels.map(([label, p, color]) => <g key={label}>
      <line x1="0" x2="534" y1={y(p)} y2={y(p)} stroke={color} strokeDasharray="4 4" opacity=".8" />
      <text x="542" y={labelY(p)+4} fontSize="13" fill={color}>{label}</text>
    </g>)}
    {[0, Math.floor(bars.length/2), bars.length-1].map((i, n) =>
      <text key={n} fill="#a6a6a6" fontSize="12" y="211" x={n*264} textAnchor={n === 0 ? "start" : n === 1 ? "middle" : "end"}>{clock(bars[i]!.time).slice(0, 5)}</text>)}
  </svg>
    {!idea && m && <>
      <div className="rd-bias">{([m.trend1, m.trend5, m.trend15] as const).map((v, i) =>
        <span key={i}>{[1, 5, 15][i]} хв <b className={v === "bullish" ? "rd-up" : v === "bearish" ? "rd-down" : ""}>{bias[v]}</b></span>)}</div>
      <div className="rd-metrics">{[["Закриття", price(entry)], ["Підтримка", price(m.support)], ["Опір", price(m.resistance)],
        ["ATR 14", price(m.atr)], ["VWAP", price(m.vwap)], ["RSI 14", m.rsi.toFixed(1)], ["ADX 14", m.adx.toFixed(1)], ["Обсяг", m.rvol.toFixed(2)+"×"]].map(([key,v]) =>
        <div key={key}><small>{key}</small><b className="mono">{v}</b></div>)}</div>
    </>}
  </>;
}

export function IdeaDetail({ idea, now, current }: { idea: RadarIdea | RadarTrade; now: number; current: boolean }) {
  const [copied, setCopied] = useState("");
  const [budget, setBudget] = useState("");
  const sizing = radarSizing(idea, Number(budget));
  const live = "review" in idea ? idea : null;
  const m = idea.metrics;
  const review = live?.review;
  const disabled = !current ? "Потрібне свіже оновлення" : live ? radarEntryStatus(live, now) : idea.block;
  const copy = async () => {
    if (!live || disabled) return;
    try { await navigator.clipboard.writeText(radarDraft(live)); setCopied("Рівні скопійовано"); }
    catch { setCopied("Буфер обміну недоступний"); }
    setTimeout(() => setCopied(""), 2200);
  };
  const indicators = [
    ["RSI 14", m.rsi.toFixed(1)], ["ATR 14", price(m.atr)], ["ADX 14", m.adx.toFixed(1)], ["Обсяг / 20 хв", m.rvol.toFixed(2) + "×"],
    ["EMA 20", price(m.ema20)], ["EMA 50", price(m.ema50)], ["VWAP 60 хв", price(m.vwap)], ["MACD гіст.", price(m.macd)],
    ["Опір", price(m.resistance)], ["Підтримка", price(m.support)], ["BB верх", price(m.upper)], ["BB низ", price(m.lower)],
    ["Спред", idea.spread.toFixed(1) + " б.п."], ["Фандинг", m.fundingPct === null ? "—" : signed(m.fundingPct, 4) + "%"],
    ["Відкритий інтерес", m.oi === null ? "—" : "$" + amount(m.oi)], ["Баланс bid/ask", m.imbalance === null ? "—" : signed(m.imbalance, 1) + "%"]
  ];
  return <section className="rd-box rd-detail">
    <div className="rd-row">
      <div><h2>{idea.symbol} <span className={"rd-badge " + idea.side}>{idea.side}</span></h2>
        <small>{radarStrategies[idea.strategy]} · {clock(idea.barEnd)} · 1 хв</small></div>
      <div className="rd-right"><strong className="mono">{price(live?.current ?? idea.entry)}</strong><small>Bybit · USDT</small></div>
    </div>
    <div className="rd-levels">
      {[["Вхід", price(idea.entry)], ["Стоп", price(idea.stop)], ["Ціль", price(idea.target)], ["Чистий R:R", "1 : " + idea.rr.toFixed(2)]].map(([name, value]) =>
        <div key={name}><small>{name}</small><b className="mono">{value}</b></div>)}
    </div>
    <RadarChart symbol={idea.symbol} idea={idea} minute={Math.floor(now / 60000)}/>
    <div className="rd-row rd-action"><div>
      <strong className={disabled ? "rd-amber" : "rd-up"}>{disabled ?? "Вікно входу · " + Math.ceil((idea.barEnd + 45000 - now)/1000) + " с"}</strong>
      <small>Горизонт {idea.horizon} хв · витрати ≈ {idea.costs.toFixed(1)} б.п.</small></div>
      <div className="rd-tools">
        <button className="rd-primary" disabled={!!disabled || !live} onClick={() => void copy()}>{copied || "Копіювати рівні"}</button>
        <a className="rd-link" href={"https://www.bybit.com/trade/usdt/" + idea.symbol} target="_blank" rel="noopener noreferrer">Bybit ↗</a>
      </div>
    </div>
    {live && <details><summary>Розмір позиції за лімітом ризику</summary>
      <div className="rd-metrics">
        <label><small>Ризик, USDT</small><input aria-label="Ліміт ризику в USDT" type="number" inputMode="decimal" min="0" step="any"
          value={budget} placeholder="0.00" onChange={e => setBudget(e.target.value)}/></label>
        <div><small>Обсяг, USDT</small><b>{sizing ? price(sizing.notional) : "—"}</b></div>
        <div><small>Витрати, USDT</small><b>{sizing ? price(sizing.fees) : "—"}</b></div>
        <div><small>До цілі, USDT</small><b>{sizing ? price(sizing.net) : "—"}</b></div>
      </div>
      <small>Оцінка за ціною сигналу з комісією, спредом і прослизанням. Обсяг позиції вказано до врахування маржі, кроку лота та лімітів біржі. Фактичний збиток може бути більшим.</small>
    </details>}
    <p>{idea.reason} {idea.zone && <b className="rd-zone">IMB {price(idea.zone[0])} – {price(idea.zone[1])}</b>}</p>
    <div className="rd-bias">{([m.trend1, m.trend5, m.trend15] as const).map((v, i) =>
      <span key={i}>{[1, 5, 15][i]} хв <b className={v === "bullish" ? "rd-up" : v === "bearish" ? "rd-down" : ""}>{bias[v]}</b></span>)}</div>
    {review && <div className="rd-review"><div className="rd-row"><strong>Перевірка AI</strong><span>{reviewName[review.status]}</span></div>
      {(["structure", "risk"] as const).map(key => {
        const v = review[key];
        return v && <p key={key}><b>{key === "structure" ? "Структура" : "Ризик"} · {v.decision.toUpperCase()}</b> {v.reason}</p>;
      })}
      {!review.structure && !review.risk && <small>Оцінки агентів немає. Показано алгоритмічний сценарій.</small>}
    </div>}
    <details><summary>Технічні показники на момент сигналу</summary>
      <div className="rd-metrics">{indicators.map(([key, value]) => <div key={key}><small>{key}</small><b className="mono">{value}</b></div>)}</div>
    </details>
  </section>;
}
