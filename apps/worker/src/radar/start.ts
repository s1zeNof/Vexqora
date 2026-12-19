import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { RadarMarketError } from "@crypto-bot/exchange";
import {
  defaultRadarCosts, defaultRadarFilters, radarFeed, radarFilters, radarHistory, type RadarBook
} from "@crypto-bot/trading";
import "../config";
import { logger } from "../logger";
import { RadarScanner } from "./scanner";

// Separate, read-only market process. No exchange key, encryption master key or order queue.
const config = z.object({
  RADAR_OWNER_ID: z.string().uuid(), SUPABASE_URL: z.string().url(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
  RADAR_FEE_BPS: z.coerce.number().min(0).max(200).default(defaultRadarCosts.feeBps),
  RADAR_SLIPPAGE_BPS: z.coerce.number().min(0).max(200).default(defaultRadarCosts.slippageBps),
  RADAR_AI_MODEL: z.string().trim().optional(), RADAR_AI_RISK_MODEL: z.string().trim().optional(),
  OPENROUTER_API_KEY: z.string().optional()
}).safeParse({ ...process.env, SUPABASE_URL: process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL });
if (!config.success || (config.data.RADAR_AI_MODEL && !config.data.OPENROUTER_API_KEY)) {
  logger.error("Check RADAR_OWNER_ID, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, costs and optional AI configuration");
  process.exit(1);
}
const env = config.data;
const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(6000) }) }
});
const identity = { p_holder: randomUUID(), p_owner: env.RADAR_OWNER_ID.toLowerCase() };
const ai = env.RADAR_AI_MODEL && env.OPENROUTER_API_KEY ? {
  key: env.OPENROUTER_API_KEY, structureModel: env.RADAR_AI_MODEL,
  riskModel: env.RADAR_AI_RISK_MODEL || env.RADAR_AI_MODEL
} : undefined;
const scanner = new RadarScanner({ feeBps: env.RADAR_FEE_BPS, slippageBps: env.RADAR_SLIPPAGE_BPS }, ai);

let book: RadarBook | null = null;
let prefs = defaultRadarFilters;
const filters = z.object({ filters: radarFilters.catch(defaultRadarFilters) });
const saved = filters.extend({ history: radarHistory, feed: radarFeed.nullable() });
const controller = new AbortController();
process.once("SIGTERM", () => controller.abort());
process.once("SIGINT", () => controller.abort());

async function tick(): Promise<void> {
  if (!book) {
    const claim = await db.rpc("radar_claim", identity);
    if (claim.error) throw new Error("claim");
    if (!claim.data) return; // Hot standby while another machine holds the lease.
    const state = saved.parse(claim.data);
    prefs = state.filters;
    book = { active: state.feed?.active ?? [], history: state.history };
    logger.info({ ai: !!ai }, "Private radar active");
  }
  const { feed, history } = await scanner.scan(book, prefs);
  const changed = history.length !== book.history.length || history[0]?.id !== book.history[0]?.id;
  const published = await db.rpc("radar_publish", {
    ...identity, p_feed: feed, p_history: changed ? history : null
  });
  if (published.error || !published.data) throw new Error("publish");
  prefs = filters.parse(published.data).filters;
  book = { active: feed.active, history };
}

logger.info("Starting radar. Only the lease holder will scan.");
let failures = 0;
while (!controller.signal.aborted) {
  const start = Date.now();
  let delay = 6000;
  try {
    await tick();
    failures = 0;
  } catch (cause) {
    book = null;
    failures++;
    const status = cause instanceof RadarMarketError ? cause.status : null;
    delay = status === 403 ? 610_000 : Math.min(60_000, 6000 * 2 ** Math.min(failures, 4));
    logger.warn({ status, delay }, "Radar paused. Check Bybit availability, clock and Supabase migration/configuration.");
  }
  await sleep(Math.max(500, delay - (Date.now() - start)), undefined, { signal: controller.signal }).catch(() => undefined);
}
