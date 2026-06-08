import { Router, type IRouter } from "express";
import {
  getCCAuthStatus, requestCCCode, verifyCCCode, importCCSession, logoutCC,
  getCCConfig, upsertCCConfig,
  getCCQueueStatus, enqueueAllBatches, enqueueSingleBatch, skipCCTimer, clearCCQueue,
  sendFileToCCBot, scanAfterSteps,
  type ActionStep,
} from "../lib/couponCheckService.js";

const router: IRouter = Router();

// ── Auth ──────────────────────────────────────────────────────────────────────

router.get("/coupon-check/auth/status", async (_req, res): Promise<void> => {
  res.json(await getCCAuthStatus());
});

router.post("/coupon-check/auth/request", async (req, res): Promise<void> => {
  const { phone } = req.body as { phone?: string };
  if (!phone) { res.status(400).json({ error: "phone is required" }); return; }
  try {
    res.json(await requestCCCode(phone));
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

router.post("/coupon-check/auth/verify", async (req, res): Promise<void> => {
  const { phone, phoneCodeHash, code, sessionId, password } = req.body as {
    phone?: string; phoneCodeHash?: string; code?: string; sessionId?: string; password?: string | null;
  };
  if (!phone || !phoneCodeHash || !code || !sessionId) {
    res.status(400).json({ error: "phone, phoneCodeHash, code, and sessionId are required" }); return;
  }
  try {
    res.json(await verifyCCCode(phone, phoneCodeHash, code, sessionId, password));
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

router.post("/coupon-check/auth/import", async (req, res): Promise<void> => {
  const { sessionString } = req.body as { sessionString?: string };
  if (!sessionString?.trim()) { res.status(400).json({ error: "sessionString is required" }); return; }
  try {
    res.json(await importCCSession(sessionString));
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

router.post("/coupon-check/auth/logout", async (_req, res): Promise<void> => {
  await logoutCC();
  res.json({ loggedIn: false });
});

// ── Config ────────────────────────────────────────────────────────────────────

router.get("/coupon-check/config", async (_req, res): Promise<void> => {
  const cfg = await getCCConfig();
  res.json(cfg ?? {
    couponCheckBot: "", actionSequence: "[]",
    couponsPerSec: 0.75, cooldownSec: 60,
  });
});

router.put("/coupon-check/config", async (req, res): Promise<void> => {
  const { couponCheckBot, actionSequence, couponsPerSec, cooldownSec } = req.body as {
    couponCheckBot?: string; actionSequence?: string;
    couponsPerSec?: number; cooldownSec?: number;
  };
  try {
    const cfg = await upsertCCConfig({ couponCheckBot, actionSequence, couponsPerSec, cooldownSec });
    res.json(cfg);
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

// ── Sequence step scan ────────────────────────────────────────────────────────
// Execute the given steps and return buttons from the bot's last response.
// Use this to discover button options at any point in the sequence.

router.post("/coupon-check/scan-step", async (req, res): Promise<void> => {
  const { steps } = req.body as { steps?: ActionStep[] };
  try {
    const result = await scanAfterSteps(steps ?? []);
    res.json(result);
  } catch (err) {
    req.log.error({ err }, "CC scan-step failed");
    res.status(400).json({ error: String(err) });
  }
});

// ── Queue ─────────────────────────────────────────────────────────────────────

router.get("/coupon-check/queue", async (_req, res): Promise<void> => {
  res.json(await getCCQueueStatus());
});

router.post("/coupon-check/queue/enqueue-all", async (_req, res): Promise<void> => {
  try {
    const result = await enqueueAllBatches();
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

router.post("/coupon-check/queue/enqueue-batch", async (req, res): Promise<void> => {
  const { batchId } = req.body as { batchId?: number };
  if (!batchId) { res.status(400).json({ error: "batchId is required" }); return; }
  try {
    await enqueueSingleBatch(batchId);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: String(err) });
  }
});

router.post("/coupon-check/queue/skip-timer", async (_req, res): Promise<void> => {
  await skipCCTimer();
  res.json({ ok: true });
});

router.post("/coupon-check/queue/clear", async (_req, res): Promise<void> => {
  await clearCCQueue();
  res.json({ ok: true });
});

// ── Manual send ───────────────────────────────────────────────────────────────

router.post("/coupon-check/send-file", async (req, res): Promise<void> => {
  const { batchId } = req.body as { batchId?: number };
  if (!batchId) { res.status(400).json({ error: "batchId is required" }); return; }
  try {
    await sendFileToCCBot(batchId);
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err }, "CC send-file failed");
    res.status(400).json({ error: String(err) });
  }
});

export default router;
