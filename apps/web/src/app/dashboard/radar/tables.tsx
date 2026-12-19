"use client";

import { useState } from "react";
import {
  radarStrategies, type RadarFilters, type RadarMover, type RadarResult, type RadarStrategy
} from "@crypto-bot/trading/radar";
import { amount, clock, price, reviewName, signed } from "./detail";

export function MarketTable({ movers, filters, favorite, inspect }: {
  movers: RadarMover[]; filters: RadarFilters; favorite: (symbol: string) => void; inspect: (symbol: string) => void
}) {
  const [sort, setSort] = useState<"change1" | "change5" | "change24" | "turnover" | "spread">("change1");
  const [search, setSearch] = useState("");
  const [direction, setDirection] = useState(0);
  const [ascending, setAscending] = useState(false);
  const rows = movers.filter(t => t.symbol.includes(search.trim().toUpperCase())
    && (!filters.favoritesOnly || filters.favorites.includes(t.symbol))
    && t.spread <= filters.maxSpread && t.turnover >= filters.minTurnover * 1e6
    && (!direction || (t.change5 ?? t.change1 ?? t.change24) * direction > 0))
    .sort((a, b) => ((b[sort] ?? 0) - (a[sort] ?? 0)) * (ascending ? -1 : 1));
  const changeCell = (n: number | null) => <td className={n === null || n === 0 ? "" : n > 0 ? "rd-up" : "rd-down"}>{n === null ? "—" : signed(n) + "%"}</td>;
  const header = (field: typeof sort, label: string) => <th><button onClick={() => {
    setAscending(field === sort ? !ascending : field === "spread"); setSort(field);
  }}>{label}{field === sort && (ascending ? " ↑" : " ↓")}</button></th>;
  return <section className="rd-box">
    <div className="rd-row rd-bar">
      <h3>Лідери руху та обрані <small>До 32 пар · зміни за 1 та 5 хв з’являться після збору даних</small></h3>
      <div className="rd-tools"><input aria-label="Знайти серед лідерів" placeholder="Пошук у списку" value={search} onChange={e => setSearch(e.target.value)} />
        <select aria-label="Напрям руху" value={direction} onChange={e => setDirection(Number(e.target.value))}>
          <option value={0}>Усі рухи</option><option value={1}>Зростають</option><option value={-1}>Падають</option>
        </select></div>
    </div>
    <div className="rd-scroll"><table><thead><tr><th>Пара</th><th>Ціна</th>{header("change1", "1 хв")}{header("change5", "5 хв")}
      {header("change24", "24 год")}{header("turnover", "Обіг 24 год")}{header("spread", "Спред, б.п.")}<th>Фандинг</th></tr></thead>
      <tbody>{rows.map(q => {
        const pinned = filters.favorites.includes(q.symbol);
        return <tr key={q.symbol}>
          <td><button className={pinned ? "rd-amber" : "rd-muted"} aria-label={"Обрані " + q.symbol} aria-pressed={pinned}
            disabled={!pinned && filters.favorites.length >= 8} onClick={() => favorite(q.symbol)}>{pinned ? "★" : "☆"}</button>
            <button onClick={() => inspect(q.symbol)}>{q.symbol}</button></td>
          <td>{price(q.price)}</td>{changeCell(q.change1)}{changeCell(q.change5)}{changeCell(q.change24)}
          <td>{amount(q.turnover)}</td><td>{q.spread.toFixed(2)}</td><td>{q.fundingPct === null ? "—" : signed(q.fundingPct, 4) + "%"}</td>
        </tr>;
      })}</tbody></table></div>
    {!rows.length && <div className="rd-empty">Немає пар за заданими фільтрами</div>}
  </section>;
}

export function Results({ history, strategy }: { history: RadarResult[]; strategy: RadarFilters["strategy"] }) {
  const [aiOnly, setAiOnly] = useState(false);
  const recent = history.filter(t => (strategy === "all" || t.strategy === strategy) && (!aiOnly || t.review === "pass"));
  const valid = recent.filter(t => t.netR !== null);
  const average = (rows: RadarResult[]) => rows.reduce((s, t) => s + (t.netR ?? 0), 0) / rows.length;
  const percent = (rows: RadarResult[]) => Math.round(100 * rows.filter(t => t.netR! > 0).length / rows.length) + "%";
  const stats = (Object.keys(radarStrategies) as RadarStrategy[]).map(key => ({
    key, rows: valid.filter(t => t.strategy === key)
  })).filter(s => s.rows.length > 0);
  const outcome = { tp: "Ціль", sl: "Стоп", time: "Час", gap: "Розрив даних" };
  return <section className="rd-box">
    <div className="rd-row rd-bar"><h3>Перевірка на котируваннях<small>До 120 останніх результатів за 24 год · усі напрямки</small></h3>
      <button aria-pressed={aiOnly} onClick={() => setAiOnly(!aiOnly)}>Тільки згодні обидва AI</button></div>
    <div className="rd-totals">
      <span>Вибірка <b>{valid.length}</b></span>
      <span>У плюс <b>{valid.length ? percent(valid) : "—"}</b></span>
      <span>Середнє <b>{valid.length ? signed(average(valid)) + "R" : "—"}</b></span>
      <span>Пропуски <b>{recent.length - valid.length}</b></span>
    </div>
    {stats.length > 0 && <div className="rd-groups">{stats.map(({ key, rows }) =>
      <div key={key}><span>{radarStrategies[key]}</span><span>{rows.length} · {percent(rows)} · <b className={average(rows) < 0 ? "rd-down" : "rd-up"}>{signed(average(rows))}R</b></span></div>)}</div>}
    <p className="rd-note">Симуляція від першого спостереження сигналу, з оцінкою витрат. 1R — розрахований ризик до стопа з витратами. Між опитуваннями ціна могла торкнутися рівня. Розриви понад 20 с виключено з підсумків. Оцінка AI може надійти пізніше за сигнал.</p>
    {recent.length ? <div className="rd-scroll"><table><thead><tr><th>Пара</th><th>Сценарій</th><th>Старт</th><th>Тривалість</th><th>Вхід</th><th>Вихід</th><th>Причина</th><th>AI</th><th>Чистий R</th></tr></thead>
      <tbody>{recent.map(t => <tr key={t.id}><td>{t.symbol} <span className={"rd-badge " + t.side}>{t.side}</span></td>
        <td>{radarStrategies[t.strategy]}</td><td>{clock(t.started)}</td><td>{Math.round((t.end-t.started)/1000)} с</td>
        <td>{price(t.entry)}</td><td>{t.exit === null ? "—" : price(t.exit)}</td><td>{outcome[t.outcome]}</td>
        <td>{reviewName[t.review]}</td><td className={t.netR === null ? "" : t.netR > 0 ? "rd-up" : "rd-down"}>{t.netR === null ? "—" : signed(t.netR)}</td></tr>)}</tbody></table></div>
      : <div className="rd-empty">Ще немає завершених спостережень для цієї вибірки</div>}
  </section>;
}
