import { describe, expect, it, vi } from "vitest";
import { processJob, type ExecutionJobData } from "./runner";
import { encryptSecret, PaperExchangeClient } from "@crypto-bot/exchange";
import type { SupabaseClient } from "@supabase/supabase-js";

const masterKey = Buffer.alloc(32, 7).toString("base64");

describe("processJob", () => {
  it("rejects execution immediately if Emergency Kill Switch is active", async () => {
    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === "risk_settings") {
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({
              data: { kill_switch: true, max_open_positions: 3, risk_per_trade_pct: 1 },
              error: null
            })
          };
        }
        return {};
      })
    };

    const job: ExecutionJobData = {
      job_id: "job-1",
      account_id: "acc-1",
      signal_id: "sig-1",
      attempt_count: 0,
      signal_parsed: {
        symbol: "BTCUSDT",
        side: "long",
        entry: { type: "market" },
        stopLoss: 64000,
        takeProfits: [{ price: 67000, sharePct: 100 }],
        source: "chat"
      },
      signal_raw: "BTCUSDT LONG market",
      exchange_kind: "bybit",
      exchange_env: "demo",
      api_key_enc: encryptSecret("mock-key-12345", masterKey),
      api_secret_enc: encryptSecret("mock-secret-12345", masterKey)
    };

    await expect(
      processJob(mockSupabase as unknown as SupabaseClient, job, masterKey)
    ).rejects.toThrow("Emergency Kill Switch is ACTIVE");
  });

  it("rejects execution if max open positions limit is reached", async () => {
    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === "risk_settings") {
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({
              data: { kill_switch: false, max_open_positions: 2, risk_per_trade_pct: 1 },
              error: null
            })
          };
        }
        if (table === "trades") {
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            then: (resolve: (val: unknown) => void) => {
              resolve({ count: 2, error: null });
            }
          };
        }
        return {};
      })
    };

    const job: ExecutionJobData = {
      job_id: "job-2",
      account_id: "acc-1",
      signal_id: "sig-2",
      attempt_count: 0,
      signal_parsed: {
        symbol: "ETHUSDT",
        side: "short",
        entry: { type: "market" },
        stopLoss: 3500,
        takeProfits: [{ price: 3200, sharePct: 100 }],
        source: "chat"
      },
      signal_raw: "ETHUSDT SHORT market",
      exchange_kind: "bybit",
      exchange_env: "demo",
      api_key_enc: encryptSecret("mock-key-12345", masterKey),
      api_secret_enc: encryptSecret("mock-secret-12345", masterKey)
    };

    await expect(
      processJob(mockSupabase as unknown as SupabaseClient, job, masterKey)
    ).rejects.toThrow("Open positions limit");
  });

  it("rejects execution if max daily loss limit is reached", async () => {
    const mockSupabase = {
      from: vi.fn((table: string) => {
        if (table === "risk_settings") {
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            single: vi.fn().mockResolvedValue({
              data: { kill_switch: false, max_open_positions: 5, risk_per_trade_pct: 1, max_daily_loss_pct: 5 },
              error: null
            })
          };
        }
        if (table === "trades") {
          return {
            select: vi.fn().mockReturnThis(),
            eq: vi.fn().mockReturnThis(),
            gte: vi.fn().mockResolvedValue({
              data: [{ realized_pnl: -60 }],
              error: null
            }),
            then: (resolve: (val: unknown) => void) => {
              resolve({ count: 0, error: null });
            }
          };
        }
        return {};
      })
    };

    const job: ExecutionJobData = {
      job_id: "job-3",
      account_id: "acc-1",
      signal_id: "sig-3",
      attempt_count: 0,
      signal_parsed: {
        symbol: "BTCUSDT",
        side: "long",
        entry: { type: "market" },
        stopLoss: 64000,
        takeProfits: [{ price: 67000, sharePct: 100 }],
        source: "chat"
      },
      signal_raw: "BTCUSDT LONG market",
      exchange_kind: "paper",
      exchange_env: "demo",
      api_key_enc: null,
      api_secret_enc: null,
      paper_balance: 1000
    };

    const ticker = vi.spyOn(PaperExchangeClient.prototype, "getTicker").mockResolvedValue({ symbol: "BTCUSDT", lastPrice: 65000 });
    const instrument = vi.spyOn(PaperExchangeClient.prototype, "getInstrument").mockResolvedValue({
      symbol: "BTCUSDT", tickSize: 0.1, qtyStep: 0.001, minQty: 0.001, minNotional: 5, maxLeverage: 100
    });
    try {
      await expect(
        processJob(mockSupabase as unknown as SupabaseClient, job, masterKey)
      ).rejects.toThrow("Maximum daily loss reached");
    } finally {
      ticker.mockRestore();
      instrument.mockRestore();
    }
  });
});

