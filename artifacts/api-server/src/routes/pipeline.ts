import { Router, type IRouter } from "express";
import { eq, desc, inArray } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  pipelineConfigsTable,
  batchesTable,
  batchLinesTable,
  activityLogTable,
  sourceChannelsTable,
  usedPrefixesTable,
  processedMessagesTable,
  pausedPrefixesTable,
} from "@workspace/db";
import {
  startPipeline,
  stopPipeline,
  getPipelineStatus,
  clearBuffer,
  manualSendBatch,
  navigateBotMenu,
  scanBotMenu,
  getSessionQueueStatus,
  skipSessionTimer,
  clearSessionQueue,
  updateSessionConfig,
  getHits,
  dismissHit,
  getRecaptureKeywords,
  setRecaptureKeywords,
  scanHistoricalBotFiles,
} from "../lib/pipelineService.js";
import { hitsTable } from "@workspace/db";

const router: IRouter = Router();

router.get("/pipeline/status", (_req, res): void => {
  res.json(getPipelineStatus());
});

router.post("/pipeline/start", async (req, res): Promise<void> => {
  try {
    await startPipeline();
    res.json(getPipelineStatus());
  } catch (err) {
    req.log.error({ err }, "Failed to start pipeline");
    res.status(400).json({ error: String(err) });
  }
});

router.post("/pipeline/stop", async (_req, res): Promise<void> => {
  await stopPipeline();
  res.json(getPipelineStatus());
});

router.post("/pipeline/buffer/clear", async (_req, res): Promise<void> => {
  await clearBuffer();
  res.json(getPipelineStatus());
});

// ── Source Channels ──────────────────────────────────────────────────────────

router.get("/pipeline/channels", async (_req, res): Promise<void> => {
  const channels = await db
    .select()
    .from(sourceChannelsTable)
    .orderBy(sourceChannelsTable.createdAt);
  res.json(
    channels.map((c) => ({ ...c, createdAt: c.createdAt.toISOString() })),
  );
});

router.post("/pipeline/channels", async (req, res): Promise<void> => {
  const { channelId, label } = req.body as {
    channelId?: string;
    label?: string;
  };

  if (!channelId || !channelId.trim()) {
    res.status(400).json({ error: "channelId is required" });
    return;
  }

  try {
    const [created] = await db
      .insert(sourceChannelsTable)
      .values({ channelId: channelId.trim(), label: label?.trim() ?? null })
      .returning();
    res.json({ ...created, createdAt: created.createdAt.toISOString() });
  } catch (err: any) {
    if (err?.code === "23505") {
      res
        .status(400)
        .json({ error: `Channel "${channelId}" is already in the list` });
    } else {
      res.status(400).json({ error: String(err) });
    }
  }
});

router.delete("/pipeline/channels/:id", async (req, res): Promise<void> => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);
  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid channel id" });
    return;
  }

  const [deleted] = await db
    .delete(sourceChannelsTable)
    .where(eq(sourceChannelsTable.id, id))
    .returning();

  if (!deleted) {
    res.status(404).json({ error: "Channel not found" });
    return;
  }

  res.json({ ok: true });
});

// ── Config ───────────────────────────────────────────────────────────────────

router.get("/pipeline/config", async (_req, res): Promise<void> => {
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);

  if (!config) {
    const [created] = await db
      .insert(pipelineConfigsTable)
      .values({
        generatorBot: "@Zenithv1Bot",
        destinationBot: "",
        batchSize: 400,
      })
      .returning();
    res.json({
      id: created.id,
      generatorBot: created.generatorBot,
      destinationBot: created.destinationBot,
      batchSize: created.batchSize,
      lineFilter: created.lineFilter,
      genDelaySec: created.genDelaySec,
      updatedAt: created.updatedAt.toISOString(),
    });
    return;
  }

  res.json({
    id: config.id,
    generatorBot: config.generatorBot,
    destinationBot: config.destinationBot,
    batchSize: config.batchSize,
    lineFilter: config.lineFilter,
    genDelaySec: config.genDelaySec,
    sendBatchToBot: config.sendBatchToBot ?? true,
    autoQueueChecker: config.autoQueueChecker ?? true,
    validatorBot: config.validatorBot ?? "",
    validatorPrefix: config.validatorPrefix ?? "",
    validatorDelaySec: config.validatorDelaySec ?? 5,
    recheckBot: config.recheckBot ?? "",
    recheckDelaySec: config.recheckDelaySec ?? 10,
    updatedAt: config.updatedAt.toISOString(),
  });
});

router.put("/pipeline/config", async (req, res): Promise<void> => {
  const { generatorBot, destinationBot, batchSize, lineFilter, genDelaySec, sendBatchToBot, autoQueueChecker, validatorBot, validatorPrefix, validatorDelaySec, recheckBot, recheckDelaySec } =
    req.body as {
      generatorBot?: string;
      destinationBot?: string;
      batchSize?: number;
      lineFilter?: string;
      genDelaySec?: number;
      sendBatchToBot?: boolean;
      autoQueueChecker?: boolean;
      validatorBot?: string;
      validatorPrefix?: string;
      validatorDelaySec?: number;
      recheckBot?: string;
      recheckDelaySec?: number;
    };

  if (!generatorBot || !destinationBot) {
    res
      .status(400)
      .json({ error: "generatorBot and destinationBot are required" });
    return;
  }

  if (lineFilter) {
    try {
      new RegExp(lineFilter);
    } catch {
      res
        .status(400)
        .json({ error: "lineFilter is not a valid regular expression" });
      return;
    }
  }

  const [existing] = await db.select().from(pipelineConfigsTable).limit(1);

  if (existing) {
    const [updated] = await db
      .update(pipelineConfigsTable)
      .set({
        generatorBot,
        destinationBot,
        batchSize: batchSize ?? 400,
        lineFilter: lineFilter ?? existing.lineFilter,
        genDelaySec: genDelaySec ?? existing.genDelaySec ?? 25,
        sendBatchToBot: sendBatchToBot ?? existing.sendBatchToBot ?? true,
        autoQueueChecker: autoQueueChecker ?? existing.autoQueueChecker ?? true,
        validatorBot: validatorBot ?? existing.validatorBot ?? "",
        validatorPrefix: validatorPrefix ?? existing.validatorPrefix ?? "",
        validatorDelaySec: validatorDelaySec ?? existing.validatorDelaySec ?? 5,
        recheckBot: recheckBot ?? existing.recheckBot ?? "",
        recheckDelaySec: recheckDelaySec ?? existing.recheckDelaySec ?? 10,
      })
      .where(eq(pipelineConfigsTable.id, existing.id))
      .returning();
    res.json({
      id: updated.id,
      generatorBot: updated.generatorBot,
      destinationBot: updated.destinationBot,
      batchSize: updated.batchSize,
      lineFilter: updated.lineFilter,
      genDelaySec: updated.genDelaySec,
      sendBatchToBot: updated.sendBatchToBot ?? true,
      autoQueueChecker: updated.autoQueueChecker ?? true,
      validatorBot: updated.validatorBot ?? "",
      validatorPrefix: updated.validatorPrefix ?? "",
      validatorDelaySec: updated.validatorDelaySec ?? 5,
      recheckBot: updated.recheckBot ?? "",
      recheckDelaySec: updated.recheckDelaySec ?? 10,
      updatedAt: updated.updatedAt.toISOString(),
    });
  } else {
    const [created] = await db
      .insert(pipelineConfigsTable)
      .values({
        generatorBot,
        destinationBot,
        batchSize: batchSize ?? 400,
        lineFilter: lineFilter ?? "\\d{9,}",
        genDelaySec: genDelaySec ?? 25,
      })
      .returning();
    res.json({
      id: created.id,
      generatorBot: created.generatorBot,
      destinationBot: created.destinationBot,
      batchSize: created.batchSize,
      lineFilter: created.lineFilter,
      genDelaySec: created.genDelaySec,
      updatedAt: created.updatedAt.toISOString(),
    });
  }
});

// ── Batches ──────────────────────────────────────────────────────────────────

router.get("/batches", async (_req, res): Promise<void> => {
  const batches = await db
    .select()
    .from(batchesTable)
    .orderBy(desc(batchesTable.createdAt));

  res.json(
    batches.map((b) => ({
      ...b,
      createdAt: b.createdAt.toISOString(),
      sentAt: b.sentAt ? b.sentAt.toISOString() : null,
      fileUrl: b.fileUrl ?? null,
    })),
  );
});

router.post("/batches/:id/send", async (req, res): Promise<void> => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid batch id" });
    return;
  }

  const [batch] = await db
    .select()
    .from(batchesTable)
    .where(eq(batchesTable.id, id));
  if (!batch) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  try {
    await manualSendBatch(id);
    const [updated] = await db
      .select()
      .from(batchesTable)
      .where(eq(batchesTable.id, id));
    res.json({
      ...updated,
      createdAt: updated!.createdAt.toISOString(),
      sentAt: updated!.sentAt ? updated!.sentAt.toISOString() : null,
    });
  } catch (err) {
    req.log.error({ err }, "Failed to manually send batch");
    res.status(400).json({ error: String(err) });
  }
});

router.delete("/batches/:id", async (req, res): Promise<void> => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid batch id" });
    return;
  }

  const [batch] = await db.select().from(batchesTable).where(eq(batchesTable.id, id));
  if (!batch) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  // Collect all 8-digit prefixes from the batch lines so we can free them
  const lines = await db
    .select()
    .from(batchLinesTable)
    .where(eq(batchLinesTable.batchId, id));

  const prefixes = [
    ...new Set(
      lines
        .map((l) => l.content.match(/^(\d{8})/)?.[1])
        .filter((p): p is string => !!p),
    ),
  ];

  // Wipe in order: lines → used prefixes → batch record
  await db.delete(batchLinesTable).where(eq(batchLinesTable.batchId, id));

  let freedPrefixes = 0;
  if (prefixes.length > 0) {
    await db.delete(usedPrefixesTable).where(inArray(usedPrefixesTable.prefix, prefixes));
    freedPrefixes = prefixes.length;
  }

  await db.delete(batchesTable).where(eq(batchesTable.id, id));

  res.json({ ok: true, deletedLines: lines.length, freedPrefixes });
});

router.post("/batches/:id/reset-prefixes", async (req, res): Promise<void> => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid batch id" });
    return;
  }

  const [batch] = await db.select().from(batchesTable).where(eq(batchesTable.id, id));
  if (!batch) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  const lines = await db
    .select()
    .from(batchLinesTable)
    .where(eq(batchLinesTable.batchId, id));

  // Extract the 8-digit prefix from the start of each line
  const prefixes = [
    ...new Set(
      lines
        .map((l) => l.content.match(/^(\d{8})/)?.[1])
        .filter((p): p is string => !!p),
    ),
  ];

  if (prefixes.length === 0) {
    res.json({ deleted: 0 });
    return;
  }

  await db.delete(usedPrefixesTable).where(inArray(usedPrefixesTable.prefix, prefixes));

  res.json({ deleted: prefixes.length });
});

router.get("/batches/:id/download", async (req, res): Promise<void> => {
  const rawId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
  const id = parseInt(rawId, 10);

  if (isNaN(id)) {
    res.status(400).json({ error: "Invalid batch id" });
    return;
  }

  const [batch] = await db
    .select()
    .from(batchesTable)
    .where(eq(batchesTable.id, id));
  if (!batch) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  const lines = await db
    .select()
    .from(batchLinesTable)
    .where(eq(batchLinesTable.batchId, id))
    .orderBy(batchLinesTable.id);

  const content = lines.map((l) => l.content).join("\n");
  res.setHeader("Content-Type", "text/plain");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="batch_${id}.txt"`,
  );
  res.send(content);
});

// ── Activity ─────────────────────────────────────────────────────────────────

router.get("/activity", async (req, res): Promise<void> => {
  const limitRaw = req.query["limit"];
  const limit = limitRaw ? parseInt(String(limitRaw), 10) : 50;

  const entries = await db
    .select()
    .from(activityLogTable)
    .orderBy(desc(activityLogTable.createdAt))
    .limit(limit);

  res.json(
    entries.map((e) => ({
      ...e,
      createdAt: e.createdAt.toISOString(),
    })),
  );
});

router.post("/admin/nav-menu", async (_req, res): Promise<void> => {
  try {
    await navigateBotMenu();
    res.json({ ok: true, message: "Menu navigation completed" });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.get("/admin/nav-config", async (_req, res): Promise<void> => {
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  let clickPath: number[] = [0, 1, 0, 3, 0];
  let pathLabels: string[] = [];
  try { if (config?.navClickPath) clickPath = JSON.parse(config.navClickPath); } catch { /* default */ }
  try { if (config?.navPathLabels) pathLabels = JSON.parse(config.navPathLabels); } catch { /* default */ }
  res.json({ clickPath, pathLabels, filesPerNav: config?.filesPerNav ?? 2 });
});

router.put("/admin/nav-config", async (req, res): Promise<void> => {
  const { clickPath, pathLabels, filesPerNav } = req.body as {
    clickPath?: number[];
    pathLabels?: string[];
    filesPerNav?: number;
  };
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  if (config) {
    await db
      .update(pipelineConfigsTable)
      .set({
        navClickPath: JSON.stringify(clickPath ?? []),
        navPathLabels: JSON.stringify(pathLabels ?? []),
        filesPerNav: filesPerNav ?? 2,
      })
      .where(eq(pipelineConfigsTable.id, config.id));
  } else {
    await db.insert(pipelineConfigsTable).values({
      navClickPath: JSON.stringify(clickPath ?? []),
      navPathLabels: JSON.stringify(pathLabels ?? []),
      filesPerNav: filesPerNav ?? 2,
    });
  }
  res.json({ ok: true });
});

router.post("/admin/nav-scan", async (req, res): Promise<void> => {
  try {
    const { path = [] } = req.body as { path?: number[] };
    const result = await scanBotMenu(path);
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.get("/admin/session-status", async (_req, res): Promise<void> => {
  try {
    const status = await getSessionQueueStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.put("/admin/session-config", async (req, res): Promise<void> => {
  const { couponsPerSecond, sessionCooldownSec } = req.body as {
    couponsPerSecond?: number;
    sessionCooldownSec?: number;
  };
  try {
    await updateSessionConfig(
      Math.max(0.01, couponsPerSecond ?? 1.0),
      Math.max(0, sessionCooldownSec ?? 120),
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.post("/admin/session-skip", async (_req, res): Promise<void> => {
  try {
    await skipSessionTimer();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.post("/admin/session-clear-queue", async (_req, res): Promise<void> => {
  try {
    await clearSessionQueue();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.post("/admin/reset-all", async (_req, res): Promise<void> => {
  await db.transaction(async (tx) => {
    await tx.delete(batchLinesTable);
    await tx.delete(batchesTable);
    await tx.delete(usedPrefixesTable);
    await tx.delete(processedMessagesTable);
    await tx.delete(activityLogTable);
  });
  res.json({ ok: true });
});

// ── Hits (CHARGED detection) ──────────────────────────────────────────────────

router.get("/hits", async (_req, res): Promise<void> => {
  try {
    const hits = await getHits(100);
    res.json(hits);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.post("/hits/:id/dismiss", async (req, res): Promise<void> => {
  try {
    await dismissHit(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.delete("/hits/:id", async (req, res): Promise<void> => {
  try {
    await db.delete(hitsTable).where(eq(hitsTable.id, Number(req.params.id)));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// ── Re-capture keywords ───────────────────────────────────────────────────────

router.get("/admin/recapture-keywords", async (_req, res): Promise<void> => {
  try {
    const keywords = await getRecaptureKeywords();
    res.json({ keywords });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.put("/admin/recapture-keywords", async (req, res): Promise<void> => {
  try {
    const { keywords } = req.body as { keywords: string[] };
    if (!Array.isArray(keywords)) {
      res.status(400).json({ error: "keywords must be an array" });
      return;
    }
    await setRecaptureKeywords(keywords.map(String));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// ── Paused Prefixes ───────────────────────────────────────────────────────────

router.get("/admin/paused-prefixes", async (_req, res): Promise<void> => {
  try {
    const rows = await db.select().from(pausedPrefixesTable).orderBy(pausedPrefixesTable.createdAt);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.post("/admin/paused-prefixes", async (req, res): Promise<void> => {
  try {
    const { prefix } = req.body as { prefix?: string };
    const clean = (prefix ?? "").trim();
    if (!clean) { res.status(400).json({ error: "prefix required" }); return; }
    const [row] = await db
      .insert(pausedPrefixesTable)
      .values({ prefix: clean })
      .onConflictDoNothing({ target: pausedPrefixesTable.prefix })
      .returning();
    res.json(row ?? { alreadyExists: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

router.delete("/admin/paused-prefixes/:id", async (req, res): Promise<void> => {
  try {
    await db.delete(pausedPrefixesTable).where(eq(pausedPrefixesTable.id, Number(req.params.id)));
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

// ── Historical file scan ──────────────────────────────────────────────────────

router.post("/admin/scan-bot-files", async (_req, res): Promise<void> => {
  try {
    const result = await scanHistoricalBotFiles();
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ error: String(err) });
  }
});

export default router;
