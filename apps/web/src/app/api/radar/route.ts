import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getRadarMinutes } from "@crypto-bot/exchange";
import { closedMinutes, radarTechnical } from "@crypto-bot/trading";
import {
  defaultRadarFilters, radarFeed, radarFilters, radarHistory, radarSymbol
} from "@crypto-bot/trading/radar";
import { createSupabaseServerClient } from "../../../lib/supabase/server";

const reply = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

async function ownerClient() {
  const db = await createSupabaseServerClient();
  const { data: { user } } = await db.auth.getUser();
  return user && user.id === process.env.RADAR_OWNER_ID?.toLowerCase() ? { db, user } : null;
}
const row = z.object({
  revision: z.number().int(), filters: radarFilters.catch(defaultRadarFilters),
  feed: radarFeed.nullable(), history: radarHistory
});

export async function GET(request: NextRequest) {
  const owner = await ownerClient();
  if (!owner) return reply({ error: "Доступ лише для власника" }, 403);
  const symbol = request.nextUrl.searchParams.get("chart");
  if (symbol !== null) {
    if (!radarSymbol.safeParse(symbol).success) return reply({ error: "Невідома пара" }, 400);
    try {
      const bars = closedMinutes(await getRadarMinutes(symbol), Date.now());
      if (!bars.length) throw new Error("stale");
      return reply({ bars: bars.slice(-45), technical: radarTechnical(bars, Date.now()) });
    } catch {
      return reply({ error: "Немає свіжих свічок Bybit" }, 503);
    }
  }
  const { data, error } = await owner.db.from("radar_workspace")
    .select("filters, revision, feed, history").eq("owner_id", owner.user.id).maybeSingle();
  if (error) return reply({ error: "Перевір підключення та міграцію Supabase для радара" }, 503);
  if (!data) return reply({ error: "Запусти npm run radar з тим самим RADAR_OWNER_ID" }, 503);
  const parsed = row.safeParse(data);
  if (!parsed.success) return reply({ error: "Онови вебзастосунок та сканер до однієї версії" }, 503);
  const serverTime = Date.now();
  const cutoff = serverTime - 86_400_000;
  const { filters, revision, feed, history } = parsed.data;
  return reply({ filters, revision, serverTime, feed: feed && feed.asOf > cutoff ? feed : null,
    history: history.filter(t => t.end > cutoff) });
}

const update = z.strictObject({ revision: z.number().int().nonnegative(), filters: radarFilters });
export async function PUT(request: NextRequest) {
  const owner = await ownerClient();
  if (!owner) return reply({ error: "Доступ лише для власника" }, 403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reply({}, 415);
  const input = update.safeParse(await request.json().catch(() => null));
  if (!input.success) return reply({ error: "Перевір фільтри" }, 400);
  const response = await owner.db.rpc("radar_save_filters", {
    p_revision: input.data.revision, p_filters: input.data.filters
  });
  const data: unknown = response.data;
  if (response.error) return reply({ error: "Не вдалося зберегти фільтри" }, 503);
  if (typeof data !== "number") return reply({ error: "Фільтри змінилися на іншому ПК" }, 409);
  return reply({ revision: data });
}

const receipt = z.strictObject({
  client: z.string().uuid(), revision: z.number().int().nonnegative(), observed: z.number().int().nonnegative()
});
export async function POST(request: NextRequest) {
  const owner = await ownerClient();
  if (!owner) return reply({}, 403);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reply({}, 415);
  const input = receipt.safeParse(await request.json().catch(() => null));
  if (!input.success) return reply({}, 400);
  const response = await owner.db.rpc("radar_seen", {
    p_client: input.data.client, p_revision: input.data.revision, p_observed: input.data.observed
  });
  if (response.error) return reply({}, 503);
  return reply(response.data);
}
