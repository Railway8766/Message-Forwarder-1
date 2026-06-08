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

// ── Action sequence type ──────────────────────────────────────────────────────

export type ActionStep =
  | { type: "send_text"; text: string }
  | { type: "send_file" }
  | { type: "click_button"; index: number; label: string };

export async function upsertCCConfig(data: {
  couponCheckBot?: string;
  actionSequence?: string;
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

// ── Scan: execute steps and return bot buttons ────────────────────────────────

async function getOldestBatchFile(): Promise<{ fileContent: string; fileName: string }> {
  const firstLine = await db
    .select({ batchId: batchLinesTable.batchId })
    .from(batchLinesTable)
    .orderBy(asc(batchLinesTable.batchId))
    .limit(1);
  if (firstLine.length === 0) {
    throw new Error("No batches found. Process a source file through the pipeline first.");
  }
  const batchId = firstLine[0]!.batchId;
  const lines = await db
    .select({ content: batchLinesTable.content })
    .from(batchLinesTable)
    .where(eq(batchLinesTable.batchId, batchId))
    .orderBy(asc(batchLinesTable.sortOrder));
  return {
    fileContent: lines.map((l) => l.content).join("\n"),
    fileName: `batch_${batchId}.txt`,
  };
}

export async function scanAfterSteps(
  steps: ActionStep[],
): Promise<{ buttons: Array<{ text: string; index: number }> }> {
  const cfg = await getCCConfig();
  const bot = cfg?.couponCheckBot?.trim();
  if (!bot) throw new Error("Coupon check bot not configured. Save the bot username in settings first.");

  const { fileContent, fileName } = await getOldestBatchFile();

  const client = await createCCClient();
  try {
    // Snapshot latest bot message before executing
    const preMsgs = await client.getMessages(bot, { limit: 5 });
    let refId = 0;
    let refEdit = 0;
    const preBot = (preMsgs as any[]).filter((m: any) => !m.out)[0];
    if (preBot) { refId = Number(preBot.id); refEdit = (preBot as any).editDate ?? 0; }

    let currentMsg: any = preBot ?? null;

    for (let i = 0; i < steps.length; i++) {
      const step = steps[i]!;
      if (step.type === "send_text") {
        const bId = refId; const bEdit = refEdit;
        await client.sendMessage(bot, { message: step.text });
        await sleep(1_500);
        currentMsg = await waitForCCBotResponse(client, bot, bId, bEdit, 20_000);
        if (!(currentMsg as any).replyMarkup) {
          await sleep(2_000);
          const fresh = (await client.getMessages(bot, { limit: 8 })) as any[];
          const fb = fresh.filter((m: any) => !m.out)[0];
          if (fb && Number(fb.id) >= Number(currentMsg.id)) currentMsg = fb;
        }
        refId = Number(currentMsg.id); refEdit = (currentMsg as any).editDate ?? 0;

      } else if (step.type === "send_file") {
        const bId = refId; const bEdit = refEdit;
        const buf = Buffer.from(fileContent, "utf-8");
        await client.sendFile(bot, { file: new CustomFile(fileName, buf.length, "", buf), forceDocument: true });
        await sleep(1_500);
        currentMsg = await waitForCCBotResponse(client, bot, bId, bEdit, 20_000);
        if (!(currentMsg as any).replyMarkup) {
          await sleep(2_500);
          const fresh = (await client.getMessages(bot, { limit: 8 })) as any[];
          const fb = fresh.filter((m: any) => !m.out)[0];
          if (fb && Number(fb.id) >= Number(currentMsg.id)) currentMsg = fb;
        }
        refId = Number(currentMsg.id); refEdit = (currentMsg as any).editDate ?? 0;

      } else if (step.type === "click_button") {
        if (!currentMsg) throw new Error(`Scan step ${i}: no bot message to click`);
        const bId = Number(currentMsg.id); const bEdit = (currentMsg as any).editDate ?? 0;
        await clickCCButton(client, bot, currentMsg, step.index, `scan-${i}`);
        await sleep(2_000);
        currentMsg = await waitForCCBotKeyboard(client, bot, bId, bEdit, 25_000);
        refId = Number(currentMsg.id); refEdit = (currentMsg as any).editDate ?? 0;
      }
    }

    const flat = flattenCCButtons(currentMsg?.replyMarkup);
    return {
      buttons: flat.map((b: any, idx: number) => ({ text: b.text ?? `Button ${idx}`, index: idx })),
    };
  } finally {
    try { await client.disconnect(); } catch {}
  }
}

// ── Action sequence executor ──────────────────────────────────────────────────

async function runActionSequence(
  client: TelegramClient,
  bot: string,
  steps: ActionStep[],
  fileContent: string,
  fileName: string,
): Promise<void> {
  if (steps.length === 0) {
    logger.info({ bot }, "CC Seq: no steps configured — skipping");
    return;
  }

  // Track the last bot message so click_button steps know what to click
  let currentMsg: any = null;

  // snapshot before first step
  const preMsgs = await client.getMessages(bot, { limit: 5 });
  let refId = 0;
  let refEdit = 0;
  const firstBot = (preMsgs as any[]).filter((m: any) => !m.out)[0];
  if (firstBot) { refId = Number(firstBot.id); refEdit = (firstBot as any).editDate ?? 0; }

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i]!;
    const label = `step-${i}(${step.type})`;

    if (step.type === "send_text") {
      const beforeId = refId;
      const beforeEdit = refEdit;
      await client.sendMessage(bot, { message: step.text });
      logger.info({ label, text: step.text }, "CC Seq: sent text");
      await sleep(1_500);
      currentMsg = await waitForCCBotResponse(client, bot, beforeId, beforeEdit, 20_000);
      // Extra wait if no keyboard yet
      if (!(currentMsg as any).replyMarkup) {
        await sleep(2_000);
        const fresh = (await client.getMessages(bot, { limit: 8 })) as any[];
        const freshBot = fresh.filter((m: any) => !m.out)[0];
        if (freshBot && Number(freshBot.id) >= Number(currentMsg.id)) currentMsg = freshBot;
      }
      refId = Number(currentMsg.id);
      refEdit = (currentMsg as any).editDate ?? 0;

    } else if (step.type === "send_file") {
      const beforeId = refId;
      const beforeEdit = refEdit;
      const buf = Buffer.from(fileContent, "utf-8");
      await client.sendFile(bot, {
        file: new CustomFile(fileName, buf.length, "", buf),
        forceDocument: true,
      });
      logger.info({ label, fileName }, "CC Seq: sent file");
      await sleep(1_500);
      currentMsg = await waitForCCBotResponse(client, bot, beforeId, beforeEdit, 20_000);
      if (!(currentMsg as any).replyMarkup) {
        await sleep(2_500);
        const fresh = (await client.getMessages(bot, { limit: 8 })) as any[];
        const freshBot = fresh.filter((m: any) => !m.out)[0];
        if (freshBot && Number(freshBot.id) >= Number(currentMsg.id)) currentMsg = freshBot;
      }
      refId = Number(currentMsg.id);
      refEdit = (currentMsg as any).editDate ?? 0;

    } else if (step.type === "click_button") {
      if (!currentMsg) throw new Error(`CC Seq ${label}: no bot message to click on`);
      const beforeId = Number(currentMsg.id);
      const beforeEdit = (currentMsg as any).editDate ?? 0;
      await clickCCButton(client, bot, currentMsg, step.index, label);
      logger.info({ stepLabel: label, index: step.index, btnLabel: step.label }, "CC Seq: clicked button");
      const isLast = i === steps.length - 1;
      if (!isLast) {
        await sleep(2_000);
        currentMsg = await waitForCCBotKeyboard(client, bot, beforeId, beforeEdit, 35_000);
        refId = Number(currentMsg.id);
        refEdit = (currentMsg as any).editDate ?? 0;
      } else {
        await sleep(1_500);
      }
    }
  }

  logger.info({ bot, steps: steps.length }, "CC Seq: sequence completed");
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

  // Load action sequence from config
  let steps: ActionStep[] = [];
  try {
    if (cfg?.actionSequence) steps = JSON.parse(cfg.actionSequence);
  } catch {}

  // If no sequence configured, default to just sending the file
  if (steps.length === 0) steps = [{ type: "send_file" }];

  const client = await createCCClient();
  try {
    logger.info({ batchId, bot, lines: lines.length, steps: steps.length }, "CC: running action sequence");
    await runActionSequence(client, bot, steps, content, fileName);

    await db
      .update(couponCheckQueueTable)
      .set({ status: "sent", sentAt: new Date() })
      .where(eq(couponCheckQueueTable.batchId, batchId));

    logger.info({ batchId }, "CC: batch sent and sequence complete");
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
