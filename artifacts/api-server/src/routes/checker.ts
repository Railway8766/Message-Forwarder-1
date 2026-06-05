import { Router, type IRouter } from "express";
import {
  getCheckerStatus,
  getCheckerSessions,
  queueBatchForChecking,
  queueLinesForChecking,
  stopSlot,
  updateSlotProxy,
  importProxies,
  getProxyPool,
  deleteProxy,
  resetProxyFailCount,
  parseProxyLine,
} from "../lib/checkerService.js";

const router: IRouter = Router();

// ── Status ─────────────────────────────────────────────────────────────────

router.get("/checker/status", (_req, res): void => {
  try { res.json(getCheckerStatus()); }
  catch (err) { res.status(500).json({ error: String(err) }); }
});

router.get("/checker/sessions", async (req, res): Promise<void> => {
  try {
    const limit = Math.min(Number(req.query.limit ?? 30), 100);
    res.json(await getCheckerSessions(limit));
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

// ── Queue ──────────────────────────────────────────────────────────────────

router.post("/checker/queue-batch/:batchId", async (req, res): Promise<void> => {
  try {
    const batchId = Number(req.params.batchId);
    await queueBatchForChecking(batchId);
    res.json({ ok: true, message: `Batch #${batchId} queued` });
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

router.post("/checker/queue-lines", async (req, res): Promise<void> => {
  try {
    const { lines } = req.body as { lines: string[] };
    if (!Array.isArray(lines) || lines.length === 0) {
      res.status(400).json({ error: "lines must be a non-empty array" }); return;
    }
    await queueLinesForChecking(lines.map(String));
    res.json({ ok: true, queued: lines.length });
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

// ── Slot control ───────────────────────────────────────────────────────────

router.post("/checker/slots/:id/stop", (req, res): void => {
  const slotId = Number(req.params.id);
  if (slotId < 1 || slotId > 4) { res.status(400).json({ error: "Slot 1–4 only" }); return; }
  stopSlot(slotId);
  res.json({ ok: true });
});

router.put("/checker/slots/:id/proxy", async (req, res): Promise<void> => {
  try {
    const slotId = Number(req.params.id);
    if (slotId < 1 || slotId > 4) { res.status(400).json({ error: "Slot 1–4 only" }); return; }
    const { proxyServer, proxyUsername, proxyPassword, name } = req.body as {
      proxyServer?: string | null; proxyUsername?: string | null; proxyPassword?: string | null; name?: string;
    };
    await updateSlotProxy(slotId, proxyServer ?? null, proxyUsername ?? null, proxyPassword ?? null, name);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

// ── Proxy pool ─────────────────────────────────────────────────────────────

router.get("/checker/proxies", async (_req, res): Promise<void> => {
  try { res.json(await getProxyPool()); }
  catch (err) { res.status(500).json({ error: String(err) }); }
});

router.post("/checker/proxies/import", async (req, res): Promise<void> => {
  try {
    const { raw } = req.body as { raw: string };
    if (!raw?.trim()) { res.status(400).json({ error: "raw must be a non-empty string" }); return; }
    const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
    const result = await importProxies(lines);
    res.json(result);
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

router.post("/checker/proxies/parse-preview", (req, res): void => {
  try {
    const { raw } = req.body as { raw: string };
    const lines = (raw ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    const preview = lines.map((l) => ({ raw: l, parsed: parseProxyLine(l) }));
    res.json(preview);
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

router.delete("/checker/proxies/:id", async (req, res): Promise<void> => {
  try {
    await deleteProxy(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

router.post("/checker/proxies/:id/reset-fails", async (req, res): Promise<void> => {
  try {
    await resetProxyFailCount(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

// ── Debug screenshots ─────────────────────────────────────────────────────
router.get("/checker/screenshots", (_req, res): void => {
  try {
    const dir = "/tmp/checker_ss";
    const fs = require("fs") as typeof import("fs");
    if (!fs.existsSync(dir)) { res.json([]); return; }
    const files = fs.readdirSync(dir)
      .filter((f: string) => f.endsWith(".png"))
      .sort()
      .reverse()
      .slice(0, 40)
      .map((f: string) => ({ name: f, url: `/api/checker/screenshots/${f}` }));
    res.json(files);
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

router.get("/checker/screenshots/:name", (req, res): void => {
  try {
    const fs = require("fs") as typeof import("fs");
    const p = require("path") as typeof import("path");
    const file = p.join("/tmp/checker_ss", req.params.name);
    if (!fs.existsSync(file)) { res.status(404).json({ error: "not found" }); return; }
    res.setHeader("Content-Type", "image/png");
    res.send(fs.readFileSync(file));
  } catch (err) { res.status(500).json({ error: String(err) }); }
});

export default router;
