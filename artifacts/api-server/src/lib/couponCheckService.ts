import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { CustomFile } from "telegram/client/uploads.js";
import { db } from "@workspace/db";
import {
  telegramSessionsTable,
  couponCheckConfigsTable,
  couponCheckQueueTable,
  batchesTable,
  batchLinesTable,
} from "@workspace/db";
import { eq, desc, asc } from "drizzle-orm";
import { decryptSession, getApiCredentials, encryptSession } from "./pipelineService.js";
import { logger } from "./logger.js";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// ── Auth ──────────────────────────────────────────────────────────────────────

const ccPendingAuth = new Map<string, { client: TelegramClient; phone: string }>();

export interface CCAuthState {
  loggedIn: boolean;
  phone?: string | null;
  username?: string | null;
  firstName?: string | null;
}

async function getCCSession() {
  const [session] = await db
    .select()
    .from(telegramSessionsTable)
    .where(eq(telegramSessionsTable.role, "coupon_check"))
    .orderBy(desc(telegramSessionsTable.id))
    .limit(1);
  return session ?? null;
}

export async function getCCAuthStatus(): Promise<CCAuthState> {
  const session = await getCCSession();
  if (!session) return { loggedIn: false };
  return { loggedIn: true, phone: session.phone, username: session.username, firstName: session.firstName };
}

export async function requestCCCode(phone: string): Promise<{ phoneCodeHash: string; sessionId: string }> {
  const { apiId, apiHash } = getApiCredentials();
  const client = new TelegramClient(new StringSession(""), apiId, apiHash, { connectionRetries: 3 });
  await client.connect();
  const result = await client.sendCode({ apiId, apiHash }, phone);
  const sessionId = Math.random().toString(36).slice(2);
  ccPendingAuth.set(sessionId, { client, phone });
  return { phoneCodeHash: result.phoneCodeHash, sessionId };
}

export async function verifyCCCode(
  phone: string, phoneCodeHash: string, code: string, sessionId: string, password?: string | null,
): Promise<CCAuthState> {
  const pending = ccPendingAuth.get(sessionId);
  if (!pending) throw new Error("Session expired or not found. Please request a new code.");
  const { client } = pending;
  try {
    await client.start({
      phoneNumber: () => Promise.resolve(phone),
      phoneCode: () => Promise.resolve(code),
      password: password ? () => Promise.resolve(password) : undefined,
      onError: (err: Error) => { throw err; },
    });
    void phoneCodeHash;
  } finally {
    ccPendingAuth.delete(sessionId);
  }
  const plainSession = client.session.save() as unknown as string;
  const sessionString = encryptSession(plainSession);
  const me = await client.getMe();
  await db.delete(telegramSessionsTable).where(eq(telegramSessionsTable.role, "coupon_check"));
  await db.insert(telegramSessionsTable).values({
    sessionString,
    role: "coupon_check",
    phone: (me as any).phone ?? phone,
    username: (me as any).username ?? null,
    firstName: (me as any).firstName ?? null,
  });
  await client.disconnect();
  return {
    loggedIn: true,
    phone: (me as any).phone ?? phone,
    username: (me as any).username ?? null,
    firstName: (me as any).firstName ?? null,
  };
}

export async function importCCSession(sessionString: string): Promise<CCAuthState> {
  const { apiId, apiHash } = getApiCredentials();
  const client = new TelegramClient(new StringSession(sessionString.trim()), apiId, apiHash, { connectionRetries: 3 });
  await client.connect();
  try {
    const me = await client.getMe();
    const encrypted = encryptSession(sessionString.trim());
    await db.delete(telegramSessionsTable).where(eq(telegramSessionsTable.role, "coupon_check"));
    await db.insert(telegramSessionsTable).values({
      sessionString: encrypted,
      role: "coupon_check",
      phone: (me as any).phone ?? null,
      username: (me as any).username ?? null,
      firstName: (me as any).firstName ?? null,
    });
    return {
      loggedIn: true,
      phone: (me as any).phone ?? null,
      username: (me as any).username ?? null,
      firstName: (me as any).firstName ?? null,
    };
  } finally {
    try { await client.disconnect(); } catch {}
  }
}

export async function logoutCC(): Promise<void> {
  await db.delete(telegramSessionsTable).where(eq(telegramSessionsTable.role, "coupon_check"));
}

// ── Client factory ────────────────────────────────────────────────────────────

async function createCCClient(): Promise<TelegramClient> {
  const session = await getCCSession();
  if (!session) throw new Error("Coupon check account not logged in. Please add the second Telegram account first.");
  const { apiId, apiHash } = getApiCredentials();
  const plain = decryptSession(session.sessionString);
  const client = new TelegramClient(new StringSession(plain), apiId, apiHash, {
    connectionRetries: 5,
    autoReconnect: true,
    retryDelay: 2000,
  });
  await client.connect();
  return client;
}

// ── Config ────────────────────────────────────────────────────────────────────

export async function getCCConfig() {
  const [cfg] = await db.select().from(couponCheckConfigsTable).limit(1);
  return cfg ?? null;
}

export async function upsertCCConfig(data: {
  couponCheckBot?: string;
  navClickPath?: string;
  navPathLabels?: string;
  couponsPerSec?: number;
  cooldownSec?: number;
}) {
  const [existing] = await db.select().from(couponCheckConfigsTable).limit(1);
  if (existing) {
    const [updated] = await db
      .update(couponCheckConfigsTable)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(couponCheckConfigsTable.id, existing.id))
      .returning();
    return updated;
  } else {
    const [created] = await db.insert(couponCheckConfigsTable).values(data).returning();
    return created;
  }
}

// ── Button helpers ────────────────────────────────────────────────────────────

function flattenCCButtons(markup: any): Array<{ text: string; data?: Buffer; url?: string }> {
  if (!markup) return [];
  const rows: any[] = markup.rows ?? markup.buttons ?? [];
  const out: any[] = [];
  for (const row of rows) {
    const btns = row.buttons ?? (Array.isArray(row) ? row : [row]);
    for (const btn of btns) out.push(btn);
  }
  return out;
}

async function waitForCCBotResponse(
  client: TelegramClient, peer: string, refId: number, refEditDate: number, timeoutMs: number,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msgs = await client.getMessages(peer, { limit: 10 });
    const incoming = (msgs as any[]).filter((m: any) => !m.out);
    const latest = incoming[0];
    if (latest) {
      const latestId = Number(latest.id ?? 0);
      const latestEdit = (latest as any).editDate ?? 0;
      if (latestId > refId) return latest;
      if (latestId === refId && latestEdit > refEditDate) return latest;
    }
    await sleep(1_000);
  }
  throw new Error(`Timed out waiting for CC bot response after ${timeoutMs}ms`);
}

async function waitForCCBotKeyboard(
  client: TelegramClient, peer: string, clickedMsgId: number, clickedEditDate: number, timeoutMs = 30_000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msgs = await client.getMessages(peer, { limit: 15 });
    const incoming = (msgs as any[]).filter((m: any) => !m.out);
    const edited = incoming.find((m: any) => Number(m.id) === clickedMsgId);
    if (edited && (edited as any).editDate > clickedEditDate && (edited as any).replyMarkup) return edited;
    const newWithKb = incoming.find((m: any) => Number(m.id) > clickedMsgId && (m as any).replyMarkup);
    if (newWithKb) return newWithKb;
    await sleep(1_000);
  }
  throw new Error(`CC nav timed out waiting for keyboard after msg#${clickedMsgId}`);
}

async function clickCCButton(
  client: TelegramClient, peer: string, msg: any, btnIdx: number, label: string,
): Promise<void> {
  const flat = flattenCCButtons(msg.replyMarkup);
  const btn = flat[btnIdx];
  if (!btn) {
    throw new Error(
      `CC Nav ${label}: button index ${btnIdx} out of range — ${flat.length} button(s) available: [${flat.map((b: any) => b.text).join(", ")}]`,
    );
  }
  if (btn.data) {
    await (client as any).invoke(new Api.messages.GetBotCallbackAnswer({
      peer, msgId: msg.id, data: btn.data,
    }));
    logger.info({ label, text: btn.text }, "CC Nav: clicked inline button");
  } else {
    await client.sendMessage(peer, { message: btn.text });
    logger.info({ label, text: btn.text }, "CC Nav: sent reply-keyboard text");
  }
}

// ── Menu scanning (sends real batch file → returns button list) ───────────────

export async function scanCCBotMenu(
  path: number[],
): Promise<{ buttons: Array<{ text: string; index: number }>; level: number }> {
  const cfg = await getCCConfig();
  const bot = cfg?.couponCheckBot?.trim();
  if (!bot) throw new Error("Coupon check bot not configured. Save the bot username in settings first.");

  // Pick the oldest batch that has lines to use as a real trigger file
  const firstLine = await db
    .select({ batchId: batchLinesTable.batchId })
    .from(batchLinesTable)
    .orderBy(asc(batchLinesTable.batchId))
    .limit(1);

  let fileContent: string;
  let fileName: string;

  if (firstLine.length > 0) {
    const batchId = firstLine[0]!.batchId;
    const lines = await db
      .select({ content: batchLinesTable.content })
      .from(batchLinesTable)
      .where(eq(batchLinesTable.batchId, batchId))
      .orderBy(asc(batchLinesTable.sortOrder));
    fileContent = lines.map((l) => l.content).join("\n");
    fileName = `batch_${batchId}.txt`;
  } else {
    throw new Error("No batches found. Process a source file through the pipeline first, then configure the nav path.");
  }

  const fileBuffer = Buffer.from(fileContent, "utf-8");

  const client = await createCCClient();
  try {
    const preMsgs = await client.getMessages(bot, { limit: 5 });
    const preBot = (preMsgs as any[]).filter((m: any) => !m.out)[0];
    const preId = preBot ? Number(preBot.id) : 0;
    const preEdit = preBot ? ((preBot as any).editDate ?? 0) : 0;

    await client.sendFile(bot, {
      file: new CustomFile(fileName, fileBuffer.length, "", fileBuffer),
      forceDocument: true,
    });

    await sleep(1_500);
    let currentMsg = await waitForCCBotResponse(client, bot, preId, preEdit, 20_000);

    // Give extra time if no keyboard yet
    if (!(currentMsg as any).replyMarkup) {
      await sleep(2_500);
      const fresh = (await client.getMessages(bot, { limit: 8 })) as any[];
      const freshBot = fresh.filter((m: any) => !m.out)[0];
      if (freshBot?.replyMarkup) currentMsg = freshBot;
    }

    // Click through path steps
    for (let i = 0; i < path.length; i++) {
      const btnIdx = path[i]!;
      const beforeId = Number(currentMsg.id);
      const beforeEdit = (currentMsg as any).editDate ?? 0;
      await clickCCButton(client, bot, currentMsg, btnIdx, `scan-step-${i}`);
      await sleep(2_000);
      currentMsg = await waitForCCBotResponse(client, bot, beforeId, beforeEdit, 15_000);
    }

    const flat = flattenCCButtons((currentMsg as any).replyMarkup);
    return {
      buttons: flat.map((b: any, idx: number) => ({ text: b.text ?? `Button ${idx}`, index: idx })),
      level: path.length,
    };
  } finally {
    try { await client.disconnect(); } catch {}
  }
}

// ── Nav sequence (after file send) ────────────────────────────────────────────

async function runCCNavSequence(
  client: TelegramClient, bot: string, afterMsgId: number, afterEditDate: number,
): Promise<void> {
  const cfg = await getCCConfig();
  let clickPath: number[] = [];
  let pathLabels: string[] = [];
  try {
    if (cfg?.navClickPath) clickPath = JSON.parse(cfg.navClickPath);
    if (cfg?.navPathLabels) pathLabels = JSON.parse(cfg.navPathLabels);
  } catch {}

  if (clickPath.length === 0) {
    logger.info({ bot }, "CC Nav: no path configured — skipping nav");
    return;
  }

  await sleep(1_500);
  let currentMsg = await waitForCCBotResponse(client, bot, afterMsgId, afterEditDate, 20_000);

  if (!(currentMsg as any).replyMarkup) {
    await sleep(2_500);
    const fresh = (await client.getMessages(bot, { limit: 8 })) as any[];
    const freshBot = fresh.filter((m: any) => !m.out)[0];
    if (freshBot?.replyMarkup) currentMsg = freshBot;
  }

  for (let i = 0; i < clickPath.length; i++) {
    const btnIdx = clickPath[i]!;
    const label = pathLabels[i] ?? `step-${i}`;
    const beforeId = Number(currentMsg.id);
    const beforeEdit = (currentMsg as any).editDate ?? 0;

    await clickCCButton(client, bot, currentMsg, btnIdx, label);

    if (i < clickPath.length - 1) {
      await sleep(2_500);
      currentMsg = await waitForCCBotKeyboard(client, bot, beforeId, beforeEdit, 35_000);
    } else {
      await sleep(2_000);
    }
  }

  logger.info({ bot, steps: clickPath.length }, "CC Nav: sequence completed");
}

// ── File sending ──────────────────────────────────────────────────────────────

export async function sendFileToCCBot(batchId: number): Promise<void> {
  const cfg = await getCCConfig();
  const bot = cfg?.couponCheckBot?.trim();
  if (!bot) throw new Error("Coupon check bot not configured");

  const lines = await db
    .select()
    .from(batchLinesTable)
    .where(eq(batchLinesTable.batchId, batchId))
    .orderBy(asc(batchLinesTable.sortOrder));

  if (lines.length === 0) throw new Error(`Batch #${batchId} has no lines`);

  const content = lines.map((l) => l.content).join("\n");
  const fileName = `batch_${batchId}_${Date.now()}.txt`;
  const buffer = Buffer.from(content, "utf-8");

  await db
    .update(couponCheckQueueTable)
    .set({ status: "sending" })
    .where(eq(couponCheckQueueTable.batchId, batchId));

  const client = await createCCClient();
  try {
    const preMsgs = await client.getMessages(bot, { limit: 5 });
    const preBot = (preMsgs as any[]).filter((m: any) => !m.out)[0];
    const preId = preBot ? Number(preBot.id) : 0;
    const preEdit = preBot ? ((preBot as any).editDate ?? 0) : 0;

    await client.sendFile(bot, {
      file: new CustomFile(fileName, buffer.length, "", buffer),
      forceDocument: true,
    });

    logger.info({ batchId, bot, lines: lines.length }, "CC: file sent, running nav sequence");
    await runCCNavSequence(client, bot, preId, preEdit);

    await db
      .update(couponCheckQueueTable)
      .set({ status: "sent", sentAt: new Date() })
      .where(eq(couponCheckQueueTable.batchId, batchId));

    logger.info({ batchId }, "CC: batch sent and nav complete");
  } catch (err) {
    await db
      .update(couponCheckQueueTable)
      .set({ status: "failed", errorMsg: String(err) })
      .where(eq(couponCheckQueueTable.batchId, batchId));
    throw err;
  } finally {
    try { await client.disconnect(); } catch {}
  }
}

// ── Queue state ───────────────────────────────────────────────────────────────

let ccSendQueue: number[] = [];
let ccSessionStartedAtMs: number | null = null;
let ccSessionDurationMs = 0;
let ccSchedulerInterval: ReturnType<typeof setInterval> | null = null;

export async function getCCQueueStatus() {
  const allItems = await db
    .select()
    .from(couponCheckQueueTable)
    .orderBy(asc(couponCheckQueueTable.batchId));
  const pending = allItems.filter((r) => r.status === "pending").length;
  const sent = allItems.filter((r) => r.status === "sent").length;
  const failed = allItems.filter((r) => r.status === "failed").length;
  const sending = allItems.filter((r) => r.status === "sending").length;

  let remainingMs: number | null = null;
  if (ccSessionStartedAtMs !== null && ccSessionDurationMs > 0) {
    const elapsed = Date.now() - ccSessionStartedAtMs;
    remainingMs = Math.max(0, ccSessionDurationMs - elapsed);
  }

  return {
    pending,
    sent,
    failed,
    sending,
    total: allItems.length,
    items: allItems,
    remainingMs,
    queueDepth: ccSendQueue.length,
  };
}

export async function enqueueAllBatches(): Promise<{ count: number }> {
  const sentBatches = await db
    .select()
    .from(batchesTable)
    .where(eq(batchesTable.status, "sent"))
    .orderBy(asc(batchesTable.id));

  const existingIds = (
    await db.select({ batchId: couponCheckQueueTable.batchId }).from(couponCheckQueueTable)
  ).map((r) => r.batchId);

  const toAdd = sentBatches.filter((b) => !existingIds.includes(b.id));
  if (toAdd.length === 0) return { count: 0 };

  await db
    .insert(couponCheckQueueTable)
    .values(toAdd.map((b) => ({ batchId: b.id, status: "pending" })))
    .onConflictDoNothing();

  const newIds = toAdd.map((b) => b.id);
  for (const id of newIds) {
    if (!ccSendQueue.includes(id)) ccSendQueue.push(id);
  }
  ccSendQueue.sort((a, b) => a - b);

  if (!ccSchedulerInterval) startCCScheduler();
  void drainCCQueue();
  return { count: toAdd.length };
}

export async function enqueueSingleBatch(batchId: number): Promise<void> {
  await db
    .insert(couponCheckQueueTable)
    .values({ batchId, status: "pending" })
    .onConflictDoNothing();
  if (!ccSendQueue.includes(batchId)) {
    ccSendQueue.push(batchId);
    ccSendQueue.sort((a, b) => a - b);
  }
  if (!ccSchedulerInterval) startCCScheduler();
  void drainCCQueue();
}

export async function skipCCTimer(): Promise<void> {
  ccSessionStartedAtMs = null;
  ccSessionDurationMs = 0;
  try {
    const [cfg] = await db.select().from(couponCheckConfigsTable).limit(1);
    if (cfg) {
      await db
        .update(couponCheckConfigsTable)
        .set({ sessionStartedAt: null, sessionDurationSec: 0 })
        .where(eq(couponCheckConfigsTable.id, cfg.id));
    }
  } catch {}
  void drainCCQueue();
}

export async function clearCCQueue(): Promise<void> {
  ccSendQueue = [];
  ccSessionStartedAtMs = null;
  ccSessionDurationMs = 0;
  await db
    .update(couponCheckQueueTable)
    .set({ status: "cancelled" } as any)
    .where(eq(couponCheckQueueTable.status, "pending"));
}

// ── Timer / Scheduler ─────────────────────────────────────────────────────────

function startCCScheduler(): void {
  if (ccSchedulerInterval) return;
  ccSchedulerInterval = setInterval(async () => {
    if (ccSendQueue.length === 0) return;
    if (ccSessionStartedAtMs === null) {
      void drainCCQueue();
      return;
    }
    const elapsed = Date.now() - ccSessionStartedAtMs;
    if (elapsed >= ccSessionDurationMs) {
      ccSessionStartedAtMs = null;
      ccSessionDurationMs = 0;
      void drainCCQueue();
    }
  }, 10_000);
}

let _drainingCC = false;
async function drainCCQueue(): Promise<void> {
  if (_drainingCC) return;
  if (ccSessionStartedAtMs !== null) {
    const remaining = ccSessionDurationMs - (Date.now() - ccSessionStartedAtMs);
    if (remaining > 0) return;
  }

  if (ccSendQueue.length === 0) {
    const pending = await db
      .select({ batchId: couponCheckQueueTable.batchId })
      .from(couponCheckQueueTable)
      .where(eq(couponCheckQueueTable.status, "pending"))
      .orderBy(asc(couponCheckQueueTable.batchId));
    ccSendQueue = pending.map((r) => r.batchId);
  }

  if (ccSendQueue.length === 0) return;

  _drainingCC = true;
  const batchId = ccSendQueue.shift()!;

  try {
    await sendFileToCCBot(batchId);

    const cfg = await getCCConfig();
    const couponsPerSec = cfg?.couponsPerSec ?? 0.75;
    const cooldownSec = cfg?.cooldownSec ?? 60;
    const [batch] = await db.select().from(batchesTable).where(eq(batchesTable.id, batchId));
    const lineCount = batch?.lineCount ?? 500;
    const processMs = Math.ceil((lineCount / couponsPerSec) * 1_000);
    const totalMs = processMs + cooldownSec * 1_000;

    ccSessionStartedAtMs = Date.now();
    ccSessionDurationMs = totalMs;

    if (cfg) {
      await db
        .update(couponCheckConfigsTable)
        .set({ sessionStartedAt: ccSessionStartedAtMs, sessionDurationSec: Math.ceil(totalMs / 1_000) })
        .where(eq(couponCheckConfigsTable.id, cfg.id));
    }

    logger.info({ batchId, waitSec: Math.round(totalMs / 1_000) }, "CC: timer started for next send");
  } catch (err) {
    logger.error({ err, batchId }, "CC: drainCCQueue error");
  } finally {
    _drainingCC = false;
  }
}

// Restore state on module load
(async () => {
  try {
    const cfg = await getCCConfig();
    if (!cfg) return;
    if (cfg.sessionStartedAt && cfg.sessionDurationSec) {
      const endMs = cfg.sessionStartedAt + cfg.sessionDurationSec * 1_000;
      if (endMs > Date.now()) {
        ccSessionStartedAtMs = cfg.sessionStartedAt;
        ccSessionDurationMs = cfg.sessionDurationSec * 1_000;
      }
    }
    const pending = await db
      .select({ batchId: couponCheckQueueTable.batchId })
      .from(couponCheckQueueTable)
      .where(eq(couponCheckQueueTable.status, "pending"))
      .orderBy(asc(couponCheckQueueTable.batchId));
    ccSendQueue = pending.map((r) => r.batchId);
    if (ccSendQueue.length > 0) startCCScheduler();
  } catch { /* non-fatal */ }
})();
