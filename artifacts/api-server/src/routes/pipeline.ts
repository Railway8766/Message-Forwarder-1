import { Router, type IRouter } from "express";
import { eq, desc } from "drizzle-orm";
import { db } from "@workspace/db";
import {
  pipelineConfigsTable,
  batchesTable,
  batchLinesTable,
  activityLogTable,
} from "@workspace/db";
import {
  startPipeline,
  stopPipeline,
  getPipelineStatus,
  clearBuffer,
  sendBatchToDestination,
} from "../lib/pipelineService.js";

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

router.get("/pipeline/config", async (_req, res): Promise<void> => {
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);

  if (!config) {
    const [created] = await db
      .insert(pipelineConfigsTable)
      .values({
        sourceChannel: "",
        generatorBot: "",
        destinationBot: "",
        batchSize: 400,
      })
      .returning();
    res.json({ ...created, updatedAt: created.updatedAt.toISOString() });
    return;
  }

  res.json({ ...config, updatedAt: config.updatedAt.toISOString() });
});

router.put("/pipeline/config", async (req, res): Promise<void> => {
  const { sourceChannel, generatorBot, destinationBot, batchSize } = req.body as {
    sourceChannel?: string;
    generatorBot?: string;
    destinationBot?: string;
    batchSize?: number;
  };

  const { lineFilter } = req.body as { lineFilter?: string };

  if (!sourceChannel || !generatorBot || !destinationBot) {
    res.status(400).json({ error: "sourceChannel, generatorBot, and destinationBot are required" });
    return;
  }

  if (lineFilter) {
    try {
      new RegExp(lineFilter);
    } catch {
      res.status(400).json({ error: "lineFilter is not a valid regular expression" });
      return;
    }
  }

  const [existing] = await db.select().from(pipelineConfigsTable).limit(1);

  if (existing) {
    const [updated] = await db
      .update(pipelineConfigsTable)
      .set({
        sourceChannel,
        generatorBot,
        destinationBot,
        batchSize: batchSize ?? 400,
        lineFilter: lineFilter ?? existing.lineFilter,
      })
      .where(eq(pipelineConfigsTable.id, existing.id))
      .returning();
    res.json({ ...updated, updatedAt: updated.updatedAt.toISOString() });
  } else {
    const [created] = await db
      .insert(pipelineConfigsTable)
      .values({
        sourceChannel,
        generatorBot,
        destinationBot,
        batchSize: batchSize ?? 400,
        lineFilter: lineFilter ?? "\\b\\d{16,}\\b",
      })
      .returning();
    res.json({ ...created, updatedAt: created.updatedAt.toISOString() });
  }
});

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

  const [batch] = await db.select().from(batchesTable).where(eq(batchesTable.id, id));
  if (!batch) {
    res.status(404).json({ error: "Batch not found" });
    return;
  }

  if (batch.status === "sent") {
    res.status(400).json({ error: "Batch has already been sent" });
    return;
  }

  try {
    await sendBatchToDestination(id);
    const [updated] = await db.select().from(batchesTable).where(eq(batchesTable.id, id));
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

router.get("/batches/:id/download", async (req, res): Promise<void> => {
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
    .where(eq(batchLinesTable.batchId, id))
    .orderBy(batchLinesTable.id);

  const content = lines.map((l) => l.content).join("\n");
  res.setHeader("Content-Type", "text/plain");
  res.setHeader("Content-Disposition", `attachment; filename="batch_${id}.txt"`);
  res.send(content);
});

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

export default router;
