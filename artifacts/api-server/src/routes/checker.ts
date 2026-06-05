import { Router, type IRouter } from "express";
import {
  getCheckerStatus,
  getCheckerSessions,
  queueBatchForChecking,
  queueLinesForChecking,
  stopSlot,
  updateSlotProxy,
} from "../lib/checkerService.js";

const router: IRouter = Router();

// ── Status ────────────────────────────────────────────────────────────────

router.get("/checker/status", (_req, res): void => {
  try {
    res.json(getCheckerStatus());
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.get("/checker/sessions", async (_req, res): Promise<void> => {
  try {
    const limit = Number(_req.query.limit ?? 20);
    const sessions = await getCheckerSessions(limit);
    res.json(sessions);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// ── Queue management ──────────────────────────────────────────────────────

router.post("/checker/queue-batch/:batchId", async (req, res): Promise<void> => {
  try {
    const batchId = Number(req.params.batchId);
    await queueBatchForChecking(batchId);
    res.json({ ok: true, message: `Batch #${batchId} queued for checking` });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.post("/checker/queue-lines", async (req, res): Promise<void> => {
  try {
    const { lines } = req.body as { lines: string[] };
    if (!Array.isArray(lines) || lines.length === 0) {
      res.status(400).json({ error: "lines must be a non-empty array" });
      return;
    }
    await queueLinesForChecking(lines.map(String));
    res.json({ ok: true, queued: lines.length });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// ── Slot control ──────────────────────────────────────────────────────────

router.post("/checker/slots/:id/stop", (req, res): void => {
  try {
    const slotId = Number(req.params.id);
    if (slotId < 1 || slotId > 4) { res.status(400).json({ error: "Slot 1–4 only" }); return; }
    stopSlot(slotId);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.put("/checker/slots/:id/proxy", async (req, res): Promise<void> => {
  try {
    const slotId = Number(req.params.id);
    if (slotId < 1 || slotId > 4) { res.status(400).json({ error: "Slot 1–4 only" }); return; }

    const { proxyServer, proxyUsername, proxyPassword, name } = req.body as {
      proxyServer?: string | null;
      proxyUsername?: string | null;
      proxyPassword?: string | null;
      name?: string;
    };

    await updateSlotProxy(
      slotId,
      proxyServer ?? null,
      proxyUsername ?? null,
      proxyPassword ?? null,
      name,
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

export default router;
