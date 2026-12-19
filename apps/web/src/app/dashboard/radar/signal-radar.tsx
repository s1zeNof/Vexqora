"use client";

import { useEffect, useRef, useState } from "react";
import {
  FEED_TTL, matchesRadar, radarEntryStatus, radarStrategies, radarSymbol, type RadarIdea, type RadarTrade
} from "@crypto-bot/trading/radar";
import { clock, IdeaDetail, price, RadarChart, reviewName, signed } from "./detail";
import { Filters } from "./filters";
import { MarketTable, Results } from "./tables";
import { useRadar } from "./use-radar";

function Alerts({ rows }: { rows: RadarTrade[] }) {
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState(false);
  const notified = useRef(new Set<string>());
  useEffect(() => {
    if (!enabled) return;
    for (const t of rows) {
      if (notified.current.has(t.id)) continue;
      notified.current.add(t.id);
      try {
        new Notification(t.symbol + " · " + t.side.toUpperCase(), {
          tag: t.id, body: radarStrategies[t.strategy] + " · R:R " + t.rr.toFixed(2) + " · " + reviewName[t.review.status]
        });
      } catch { setEnabled(false); setError(true); break; }
    }
    if (notified.current.size > 300) notified.current = new Set(rows.map(t => t.id));
  }, [enabled, rows]);
  const toggle = async () => {
    if (enabled) { setEnabled(false); return; }
    try {
      if (!("Notification" in window) || await Notification.requestPermission() !== "granted") throw new Error();
      notified.current = new Set(rows.map(t => t.id));
      setError(false);
      setEnabled(true);
    } catch { setError(true); }
  };
  return <button onClick={() => void toggle()} aria-pressed={enabled} title="Для нових сигналів, доки вкладку відкрито">
    {error ? "Сповіщення недоступні" : enabled ? "Сповіщення увімкнені" : "Увімкнути сповіщення"}</button>;
}

function Card({ t, selected, onClick, now }: {
  t: RadarIdea | RadarTrade; selected: boolean; onClick: () => void; now: number
}) {
  const active = "review" in t ? t : null;
  const blocked = active ? radarEntryStatus(active, now) : t.block;
  return <button onClick={onClick} className="rd-card" aria-pressed={selected}>
    <span className="rd-row"><strong>{t.symbol} <span className={"rd-badge " + t.side}>{t.side}</span></strong>
      <b className="mono">{price(active?.current ?? t.entry)}</b></span>
    <span className="rd-row"><span>{radarStrategies[t.strategy]}</span>
      <b className={t.move > 0 ? "rd-up" : "rd-down"}>{signed(t.move)}%</b></span>
    <span className="rd-row"><small className={blocked ? "" : "rd-up"}>{blocked ?? reviewName[active!.review.status] + " · " + Math.ceil((t.barEnd+45000-now)/1000) + " с"}</small>
      <small>1 : {t.rr.toFixed(2)}</small></span>
  </button>;
}

export function SignalRadar() {
  const radar = useRadar();
  const { data, error, peer, now, filters, change } = radar;
  const [view, setView] = useState<"signals" | "market" | "history">("signals");
  const [selected, setSelected] = useState("");
  const [symbol, setSymbol] = useState("");
  const [pair, setPair] = useState("");
  const [invalid, setInvalid] = useState(false);
  const feed = data?.feed;
  const age = feed ? now - feed.asOf : Infinity;
  const fresh = !error && age >= -2000 && age < FEED_TTL;
  const active = (feed?.active ?? []).filter(t => matchesRadar(t, filters));
  const ready = fresh ? active.filter(t => !radarEntryStatus(t, now)) : [];
  const tracking = active.filter(t => !ready.includes(t));
  const watching = fresh ? (feed?.watching ?? []).filter(t => now < t.barEnd + 60_000 && matchesRadar(t, filters)) : [];
  const visible = [...ready, ...watching, ...tracking];
  const chosen = visible.find(t => t.id === selected) ?? visible[0];
  const toggle = (s: string) => {
    const favorites = filters.favorites;
    if (!favorites.includes(s) && favorites.length >= 8) return;
    change({ favorites: favorites.includes(s) ? favorites.filter(i => i !== s) : [...favorites, s] });
  };
  const inspect = (s: string) => {
    const name = s.trim().toUpperCase();
    const parsed = radarSymbol.safeParse(name.endsWith("USDT") ? name : name + "USDT");
    setInvalid(!parsed.success);
    if (parsed.success) { setPair(parsed.data); setSymbol(parsed.data); setView("market"); }
  };
  const groups = [
    { title: "Вікно входу", rows: ready },
    { title: "Очікування", rows: watching },
    { title: "Відстеження", rows: tracking }
  ];
  return <div className="rd">
    <header className="rd-row rd-head">
      <div><div className="rd-eyebrow"><i className={fresh ? "rd-beacon" : ""}/> BYBIT · USDT PERPETUAL</div>
        <h1>Радар сигналів</h1></div>
      <div className="rd-tools"><div className="rd-sync">
        <b className={fresh ? "rd-up" : "rd-amber"}>{!data && !error ? "З’єднання…" : error ? "Немає синхронізації"
          : !feed ? "Очікуємо сканер" : fresh ? "Сканер онлайн" : "Дані застаріли"}</b>
        <small>{data && !error ? "Синхронізація " + clock(data.serverTime) + " · v" + data.revision : "—"}</small>
        {data && !error && <small title="Остання версія фільтрів та час котирувань, отриманих іншим браузером за 24 години">
          {peer === undefined ? "Статус іншого ПК невідомий" : !peer ? "Інший ПК ще не підключався" :
            "Інший ПК · " + (now - peer.at > 60000 ? "офлайн" : peer.revision === data.revision && now - peer.observed < 60000 ? "синхронно" : "очікуємо") +
              " · v" + peer.revision + " · " + (peer.observed ? clock(peer.observed) : "—")}
        </small>}
      </div>
      <Alerts rows={ready} /></div>
    </header>
    {error && <div role="alert" className="rd-warn">{error}</div>}
    {!error && data && !fresh && <div className="rd-warn">Нові входи призупинені. {feed ? "Останні котирування о " + clock(feed.asOf) + ". " : ""}Перевір процес npm run radar та доступ до Bybit.</div>}
    <div className="rd-strip">
      <div><small>Пари Bybit</small><b>{feed?.total ?? "—"}</b></div>
      <div><small>Ліквідні</small><b>{feed?.eligible ?? "—"}</b></div>
      <div><small>Аналіз цієї хвилини</small><b>{feed?.analyzed ?? "—"}</b>{!!feed?.errors && <small className="rd-amber">Збої циклу · {feed.errors}</small>}</div>
      <div><small>Ціна оновлена</small><b>{feed ? Math.max(0, Math.floor(age / 1000)) + " с тому" : "—"}</b></div>
      <div><small>AI · структура і ризик</small><b>{feed ? feed.aiEnabled ? "Увімкнено" : "Вимкнено" : "—"}</b></div>
    </div>
    <nav className="rd-tabs" aria-label="Розділи радара">
      <button aria-pressed={view === "signals"} onClick={() => setView("signals")}>Сигнали <span>{ready.length}</span></button>
      <button aria-pressed={view === "market"} onClick={() => setView("market")}>Скринер</button>
      <button aria-pressed={view === "history"} onClick={() => setView("history")}>Результати</button>
    </nav>
    {data && view !== "history" && <Filters radar={radar} toggle={toggle}/>}
    {view === "signals" && <>
      {filters.aiOnly && !feed?.aiEnabled && <div className="rd-warn">Фільтр потребує двох голосів AI. Наразі агенти вимкнені.</div>}
      <div className="rd-grid">
        <div className="rd-list">
          {groups.map(({ title, rows }, idx) => rows.length || !idx ? <section key={title}>
            <h3>{title} <span>{rows.length}</span></h3>
            {rows.map(t => <Card key={t.id} t={t} selected={chosen?.id === t.id} onClick={() => setSelected(t.id)} now={now}/>)}
            {!rows.length && <div className="rd-box rd-empty">{!fresh ? "Немає свіжих сигналів" : "Немає входів за цими умовами"}
              <small>{fresh ? "Перевіряємо закриті свічки 1 хв і витрати на угоду." : "Сигнали з’являться після оновлення котирувань."}</small>
              <button onClick={() => setView("market")}>Переглянути скринер →</button></div>}
          </section> : null)}
        </div>
        {chosen ? <IdeaDetail key={chosen.id} idea={chosen} now={now} current={fresh}/> :
          <section className="rd-box rd-detail">
            <div className="rd-row"><h3>У фокусі ринку</h3><small>Обрані та лідери</small></div>
            {feed?.movers.slice(0, 6).map(q => <button className="rd-row rd-focus" key={q.symbol} onClick={() => inspect(q.symbol)}>
              <b>{q.symbol}</b><span className="mono">{price(q.price)}</span>
              <span className={(q.change5 ?? q.change1 ?? q.change24) > 0 ? "rd-up" : "rd-down"}>{signed(q.change5 ?? q.change1 ?? q.change24)}% · {q.change5 !== null ? "5 хв" : q.change1 !== null ? "1 хв" : "24 год"}</span>
            </button>)}
            {!feed?.movers.length && <div className="rd-empty">Тут з’являться пари з найбільшим рухом ціни.</div>}
          </section>}
      </div>
    </>}
    {view === "market" && <>
      <form className="rd-tools" onSubmit={e => {e.preventDefault(); inspect(symbol);}}>
        <input aria-label="Аналіз пари" placeholder="Монета або пара USDT" value={symbol} onChange={e => setSymbol(e.target.value)} maxLength={20}/>
        <button className="rd-primary">Аналіз пари</button>
        {invalid && <span className="rd-amber">Введи назву пари, наприклад SOLUSDT</span>}
      </form>
      {pair && <section className="rd-box rd-detail rd-inspect"><div className="rd-row"><h3>{pair} · 1 хв</h3>
        <div className="rd-tools"><button onClick={() => toggle(pair)} aria-pressed={filters.favorites.includes(pair)}
          disabled={!filters.favorites.includes(pair) && filters.favorites.length >= 8}>★ Обрані</button>
          <button onClick={() => setPair("")}>Закрити</button></div></div>
        <RadarChart symbol={pair} minute={Math.floor(now / 60000)}/></section>}
      <MarketTable movers={feed?.movers ?? []} favorite={toggle} filters={filters} inspect={inspect}/>
    </>}
    {view === "history" && <>
      <div className="rd-tools"><select aria-label="Стратегія в результатах" value={filters.strategy}
        onChange={e => change({ strategy: e.target.value as typeof filters.strategy })}>
        <option value="all">Усі стратегії</option>{Object.entries(radarStrategies).map(([id,name]) => <option key={id} value={id}>{name}</option>)}
      </select>{radar.dirty && <button onClick={radar.discard}>Відновити збережені фільтри</button>}</div>
      <Results history={data?.history ?? []} strategy={filters.strategy}/>
    </>}
    <footer>Симуляція без автоматичного відкриття угод. Рівні розраховані для Bybit. Вікно входу — до 45 с після закриття свічки. Сповіщення працюють у відкритій вкладці.</footer>
  </div>;
}
