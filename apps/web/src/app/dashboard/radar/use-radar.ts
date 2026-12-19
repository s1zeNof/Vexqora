"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import {
  defaultRadarFilters, radarFilters, radarState, type RadarFilters, type RadarState
} from "@crypto-bot/trading/radar";

const peerReceipt = z.object({ at: z.number(), observed: z.number(), revision: z.number() }).nullable();
type Peer = z.infer<typeof peerReceipt>;

function useOtherDevice(data: RadarState | null) {
  const [peer, setPeer] = useState<Peer>();
  const lastSent = useRef({ at: 0, revision: -1 });
  useEffect(() => {
    if (!data || (data.revision === lastSent.current.revision && data.serverTime - lastSent.current.at < 25000)) return;
    lastSent.current = { at: data.serverTime, revision: data.revision };
    const revision = data.revision;
    void (async () => {
      try {
        const key = "vexqora.radar.browser";
        const client = localStorage.getItem(key) || crypto.randomUUID();
        localStorage.setItem(key, client);
        const res = await fetch("/api/radar", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ client, revision, observed: data.feed?.asOf ?? 0 }), signal: AbortSignal.timeout(5000) });
        if (!res.ok) throw new Error();
        const value = peerReceipt.parse(await res.json());
        if (lastSent.current.revision === revision) setPeer(value);
      } catch { setPeer(undefined); }
    })();
  }, [data]);
  return peer;
}

export function useRadar() {
  const [data, setData] = useState<RadarState | null>(null);
  const peer = useOtherDevice(data);
  const [error, setError] = useState("");
  const [now, setNow] = useState(0);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [draft, setDraft] = useState<{ filters: RadarFilters; revision: number } | null>(null);
  const offset = useRef(0);
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++sequence.current;
    try {
      const response = await fetch("/api/radar", { cache: "no-store", signal: AbortSignal.timeout(6000) });
      const json: unknown = await response.json();
      if (!response.ok) {
        if (id !== sequence.current) return;
        if (response.status === 401 || response.status === 403) { setData(null); setDraft(null); }
        setError(z.object({ error: z.string() }).safeParse(json).data?.error ?? "Помилка синхронізації");
        return;
      }
      const value = radarState.parse(json);
      if (id !== sequence.current) return;
      offset.current = value.serverTime - Date.now();
      setNow(value.serverTime);
      setData(previous => previous && previous.revision > value.revision ? { ...value,
        revision: previous.revision, filters: previous.filters } : value);
      setError("");
    } catch {
      if (id === sequence.current) setError("Зв’язок перервано. Повторюємо синхронізацію…");
    }
  }, []);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => setNow(Date.now() + offset.current), 1000);
    const poll = window.setInterval(() => void refresh(), 6500);
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => {
      sequence.current++;
      window.clearInterval(timer);
      window.clearInterval(poll);
      window.removeEventListener("focus", onFocus);
    };
  }, [refresh]);

  const filters = draft?.filters ?? data?.filters ?? defaultRadarFilters;
  const change = (patch: Partial<RadarFilters>) => {
    if (!data || saving) return;
    setNotice("");
    setDraft(prev => ({
      filters: { ...(prev?.filters ?? data.filters), ...patch }, revision: prev?.revision ?? data.revision
    }));
  };
  const conflict = !!draft && data?.revision !== draft.revision;
  const save = async () => {
    if (!draft || conflict || saving) return;
    if (!radarFilters.safeParse(draft.filters).success) {
      setNotice("Перевір діапазони фільтрів і назви пар");
      return;
    }
    setSaving(true);
    try {
      const response = await fetch("/api/radar", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft), signal: AbortSignal.timeout(6000) });
      if (response.status === 409) { await refresh(); return; }
      if (!response.ok) throw new Error("save");
      const { revision } = z.object({ revision: z.number() }).parse(await response.json());
      setData(old => old && old.revision < revision ? { ...old, revision, filters: draft.filters } : old);
      setDraft(null);
      setNotice("");
    } catch { setNotice("Не вдалося синхронізувати зміни. Спробуй ще раз."); }
    finally { setSaving(false); }
  };
  return { data, error, peer, now, filters, change, save, conflict, saving, dirty: !!draft, notice,
    discard: () => { setDraft(null); setNotice(""); } };
}
