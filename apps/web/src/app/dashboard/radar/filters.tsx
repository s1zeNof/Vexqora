"use client";

import { useState } from "react";
import { defaultRadarFilters, radarStrategies, radarSymbol, type RadarFilters } from "@crypto-bot/trading/radar";
import type { useRadar } from "./use-radar";

export function Filters({ radar, toggle }: { radar: ReturnType<typeof useRadar>; toggle: (s: string) => void }) {
  const { filters: f, change, dirty, conflict, discard, saving, save, notice } = radar;
  const [expanded, setExpanded] = useState(false);
  const [symbol, setSymbol] = useState("");
  const [invalid, setInvalid] = useState(false);
  const reset = { ...defaultRadarFilters, favorites: f.favorites, imbMinutes: f.imbMinutes };
  return <div className="rd-filters">
    <div className="rd-tools">
      <button className="rd-preset" aria-pressed={f.strategy === "imb" && f.impulse === "pump" && f.direction === "short"}
        onClick={() => change({ ...reset, strategy: "imb", direction: "short", impulse: "pump", horizon: 5 })}>IMB · памп → Short</button>
      <select aria-label="Стратегія" value={f.strategy} onChange={e => change({ strategy: e.target.value as RadarFilters["strategy"],
        ...((f.strategy === "imb" && f.horizon === 5) ? { horizon: 0, impulse: "both", direction: "both" } as const : {}) })}>
        <option value="all">Усі стратегії</option>
        {Object.entries(radarStrategies).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Напрям угоди" value={f.direction} onChange={e => change({ direction: e.target.value as RadarFilters["direction"] })}>
        <option value="both">Long і Short</option><option value="long">Long</option><option value="short">Short</option>
      </select>
      <select aria-label="Імпульс до входу" value={f.impulse} onChange={e => change({ impulse: e.target.value as RadarFilters["impulse"] })}>
        <option value="both">Усі імпульси</option><option value="pump">Памп</option><option value="dump">Дамп</option>
      </select>
      <button aria-pressed={f.aiOnly} onClick={() => change({ aiOnly: !f.aiOnly })}>AI · 2 з 2</button>
      <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>Фільтри {expanded ? "−" : "+"}</button>
      <button className="rd-muted" onClick={() => change(reset)}>Скинути</button>
    </div>
    {expanded && <div className="rd-box rd-extra">
      <div className="rd-tools">
        <label>Горизонт<select value={f.horizon} onChange={e => change({ horizon: +e.target.value as RadarFilters["horizon"] })}>
          <option value={0}>Усі</option><option value={5}>До 5 хв</option><option value={15}>15 хв</option></select></label>
        <label>Час IMB<select value={f.imbMinutes} onChange={e => change({ imbMinutes: +e.target.value as RadarFilters["imbMinutes"] })}>
          {[2, 3, 5].map(m => <option key={m} value={m}>{m} хв</option>)}</select></label>
        {([["minRR", "Мін. чистий R:R", 1, 10, 0.1], ["minMove", "Мін. імпульс, %", 0, 100, 0.1],
          ["minTurnover", "Обіг від, млн $", 1, 100000, 1], ["maxSpread", "Спред до, б.п.", 0.1, 15, 0.1]] as const).map(([key, name, min, max, step]) =>
          <label key={key}>{name}<input type="number" min={min} max={max} step={step} value={f[key] || ""}
            placeholder={String(min)} onChange={e => change({ [key]: Number(e.target.value) })} /></label>)}
      </div>
      <small>IMB вимірює рух до екстремуму, інші стратегії — зміну за 5 хв. Новий час IMB застосовується до наступних сигналів після збереження.</small>
      <div className="rd-tools">
        <button aria-pressed={f.favoritesOnly} onClick={() => change({ favoritesOnly: !f.favoritesOnly })}>★ Лише обрані</button>
        {f.favorites.map(s => <button key={s} onClick={() => toggle(s)}>{s} ×</button>)}
        <form className="rd-tools" onSubmit={e => {
          e.preventDefault();
          const name = symbol.trim().toUpperCase();
          const parsed = radarSymbol.safeParse(name.endsWith("USDT") ? name : name + "USDT");
          if (!parsed.success || f.favorites.includes(parsed.data)) { setInvalid(true); return; }
          toggle(parsed.data); setSymbol(""); setInvalid(false);
        }}>
          <input aria-label="Обрана монета" placeholder="Напр. SOL" maxLength={20} value={symbol} onChange={e => setSymbol(e.target.value)} />
          <button disabled={f.favorites.length >= 8}>Додати · {f.favorites.length}/8</button>
        </form>
        {invalid && <small>Введи іншу пару USDT</small>}
      </div>
    </div>}
    {dirty && <div className="rd-save rd-row"><span>{conflict ? "На іншому ПК фільтри вже змінилися. Завантаж актуальні." : notice || "Зміни діють у цій вкладці"}</span>
      <div className="rd-tools"><button disabled={saving} onClick={discard}>{conflict ? "Оновити з сервера" : "Скасувати"}</button>
        {!conflict && <button className="rd-primary" disabled={saving} onClick={() => void save()}>{saving ? "Зберігаємо…" : "Зберегти для обох ПК"}</button>}</div>
    </div>}
  </div>;
}
