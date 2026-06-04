import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { NewMessage, NewMessageEvent } from "telegram/events/index.js";
import { createCipheriv, createDecipheriv, randomBytes, createHash } from "crypto";
import { db } from "@workspace/db";
import {
  telegramSessionsTable,
  pipelineConfigsTable,
  batchesTable,
  batchLinesTable,
  activityLogTable,
  usedPrefixesTable,
  sourceChannelsTable,
} from "@workspace/db";
import { eq, desc, and } from "drizzle-orm";
import { logger } from "./logger.js";

function getEncryptionKey(): Buffer {
  const secret = process.env["SESSION_ENCRYPTION_KEY"] ?? process.env["TELEGRAM_API_HASH"] ?? "default-key-change-in-prod";
  return createHash("sha256").update(secret).digest();
}

function encryptSession(plain: string): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return iv.toString("hex") + ":" + encrypted.toString("hex");
}

function decryptSession(stored: string): string {
  if (!stored.includes(":")) return stored;
  const [ivHex, encHex] = stored.split(":", 2);
  const iv = Buffer.from(ivHex!, "hex");
  const enc = Buffer.from(encHex!, "hex");
  const decipher = createDecipheriv("aes-256-cbc", getEncryptionKey(), iv);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

function matchesLineFilter(line: string, pattern: string): boolean {
  try {
    return new RegExp(pattern).test(line);
  } catch {
    return /\d{9,}/.test(line);
  }
}

function shuffle<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

export interface AuthState {
  loggedIn: boolean;
  phone?: string | null;
  username?: string | null;
  firstName?: string | null;
}

interface PendingAuth {
  client: TelegramClient;
  phoneCodeHash: string;
  phone: string;
}

const pendingAuthSessions = new Map<string, PendingAuth>();

let monitorClient: TelegramClient | null = null;
let pipelineRunning = false;
let currentBatchId: number | null = null;
let lineCount = 0;
let batchTarget = 400;
let pendingStrings = 0;
let lastActivity: string | null = null;
let lastExtracted: string | null = null;

// Serializes all batch mutations (append / shuffle / finalize) so they never
// interleave. The whole pipeline runs in a single Node process, so a
// promise-chain mutex fully prevents concurrent appends from racing a shuffle's
// delete+reinsert (which would otherwise drop lines). Not reentrant.
let batchLock: Promise<unknown> = Promise.resolve();
function withBatchLock<T>(fn: () => Promise<T>): Promise<T> {
  const result = batchLock.then(() => fn());
  batchLock = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function getApiCredentials() {
  const apiId = process.env["TELEGRAM_API_ID"];
  const apiHash = process.env["TELEGRAM_API_HASH"];
  if (!apiId || !apiHash) {
    throw new Error(
      "TELEGRAM_API_ID and TELEGRAM_API_HASH environment variables are required. Get them from https://my.telegram.org/apps",
    );
  }
  return { apiId: parseInt(apiId, 10), apiHash };
}

export async function getAuthStatus(): Promise<AuthState> {
  const [session] = await db
    .select()
    .from(telegramSessionsTable)
    .orderBy(desc(telegramSessionsTable.id))
    .limit(1);

  if (!session) return { loggedIn: false };

  return {
    loggedIn: true,
    phone: session.phone,
    username: session.username,
    firstName: session.firstName,
  };
}

export async function requestCode(
  phone: string,
): Promise<{ phoneCodeHash: string; sessionId: string }> {
  const { apiId, apiHash } = getApiCredentials();
  const client = new TelegramClient(new StringSession(""), apiId, apiHash, {
    connectionRetries: 3,
  });
  await client.connect();

  const result = await client.sendCode({ apiId, apiHash }, phone);
  const sessionId = Math.random().toString(36).slice(2);
  pendingAuthSessions.set(sessionId, {
    client,
    phoneCodeHash: result.phoneCodeHash,
    phone,
  });

  return { phoneCodeHash: result.phoneCodeHash, sessionId };
}

export async function verifyCode(
  phone: string,
  phoneCodeHash: string,
  code: string,
  sessionId: string,
  password?: string | null,
): Promise<AuthState> {
  const pending = pendingAuthSessions.get(sessionId);
  if (!pending)
    throw new Error(
      "Session expired or not found. Please request a new code.",
    );

  const { client } = pending;

  try {
    await client.start({
      phoneNumber: () => Promise.resolve(phone),
      phoneCode: () => Promise.resolve(code),
      password: password ? () => Promise.resolve(password) : undefined,
      onError: (err: Error) => {
        throw err;
      },
    });
    void phoneCodeHash;
  } finally {
    pendingAuthSessions.delete(sessionId);
  }

  const plainSession = client.session.save() as unknown as string;
  const sessionString = encryptSession(plainSession);
  const me = await client.getMe();

  await db.delete(telegramSessionsTable);
  await db.insert(telegramSessionsTable).values({
    sessionString,
    phone: (me as { phone?: string }).phone ?? phone,
    username: (me as { username?: string }).username ?? null,
    firstName: (me as { firstName?: string }).firstName ?? null,
  });

  await client.disconnect();

  return {
    loggedIn: true,
    phone: (me as { phone?: string }).phone ?? phone,
    username: (me as { username?: string }).username ?? null,
    firstName: (me as { firstName?: string }).firstName ?? null,
  };
}

// Import a pre-existing GramJS session string directly (no phone/OTP flow).
// Validates it against Telegram, then stores it encrypted.
export async function importSession(sessionString: string): Promise<AuthState> {
  const { apiId, apiHash } = getApiCredentials();
  const client = new TelegramClient(
    new StringSession(sessionString.trim()),
    apiId,
    apiHash,
    { connectionRetries: 3 },
  );
  await client.connect();

  try {
    const me = await client.getMe();
    const encrypted = encryptSession(sessionString.trim());

    await db.delete(telegramSessionsTable);
    await db.insert(telegramSessionsTable).values({
      sessionString: encrypted,
      phone: (me as { phone?: string }).phone ?? null,
      username: (me as { username?: string }).username ?? null,
      firstName: (me as { firstName?: string }).firstName ?? null,
    });

    return {
      loggedIn: true,
      phone: (me as { phone?: string }).phone ?? null,
      username: (me as { username?: string }).username ?? null,
      firstName: (me as { firstName?: string }).firstName ?? null,
    };
  } finally {
    try {
      await client.disconnect();
    } catch {}
  }
}

export async function logout(): Promise<void> {
  if (monitorClient) {
    await stopPipeline();
  }
  await db.delete(telegramSessionsTable);
}

export function getPipelineStatus() {
  return {
    running: pipelineRunning,
    lineCount,
    batchTarget,
    pendingStrings,
    lastActivity,
    lastExtracted,
  };
}

async function logActivity(
  type: string,
  message: string,
  metadata?: string,
) {
  try {
    await db.insert(activityLogTable).values({ type, message, metadata });
    lastActivity = new Date().toISOString();
  } catch (err) {
    logger.error({ err }, "Failed to log activity");
  }
}

async function getOrCreateBatch(): Promise<number> {
  if (currentBatchId !== null) return currentBatchId;

  const [batch] = await db
    .insert(batchesTable)
    .values({ status: "in_progress", lineCount: 0 })
    .returning();
  currentBatchId = batch.id;
  lineCount = 0;
  return batch.id;
}

async function appendLines(lines: string[]): Promise<void> {
  if (lines.length === 0) return;

  const finishedBatchId = await withBatchLock(async () => {
    const batchId = await getOrCreateBatch();

    const [config] = await db.select().from(pipelineConfigsTable).limit(1);
    const configBatchSize = config?.batchSize ?? 400;
    batchTarget = configBatchSize;

    const toInsert = lines.map((content) => ({ batchId, content }));
    await db.insert(batchLinesTable).values(toInsert);

    lineCount += lines.length;
    await db
      .update(batchesTable)
      .set({ lineCount })
      .where(eq(batchesTable.id, batchId));

    await logActivity(
      "generate",
      `Captured ${lines.length} lines (total: ${lineCount}/${configBatchSize})`,
    );

    if (lineCount >= configBatchSize) {
      const finalLineCount = lineCount;
      // Close the batch to further appends BEFORE shuffling: any queued
      // appendLines will now create a fresh batch instead of writing into the
      // one we are about to delete+reinsert.
      currentBatchId = null;
      lineCount = 0;

      await shuffleBatchLinesRaw(batchId);
      // Claim the batch for sending atomically (in_progress -> sending) so a
      // concurrent manual send cannot also dispatch the same batch.
      await db
        .update(batchesTable)
        .set({ status: "sending" })
        .where(eq(batchesTable.id, batchId));
      await logActivity(
        "batch_complete",
        `Batch #${batchId} complete with ${finalLineCount} lines, lines shuffled. Sending to destination bot.`,
      );
      return batchId;
    }
    return null;
  });

  if (finishedBatchId !== null) {
    // Network send happens outside the lock; errors are logged and the batch is
    // rolled back to "ready" for retry (no rethrow on the auto path).
    await dispatchBatch(finishedBatchId).catch((err) => {
      logger.error({ err, batchId: finishedBatchId }, "Auto batch send failed");
    });
  }
}

// Sends a claimed ("sending") batch. On success sendBatchToDestination marks it
// "sent"; on failure we roll it back to "ready" so it can be retried, then
// rethrow for the caller to handle.
async function dispatchBatch(batchId: number): Promise<void> {
  try {
    await sendBatchToDestination(batchId);
  } catch (err) {
    // Only roll back if the batch is still "sending" — never clobber a batch
    // that was actually delivered (status already "sent") by a late error such
    // as a post-send disconnect failure.
    await db
      .update(batchesTable)
      .set({ status: "ready" })
      .where(and(eq(batchesTable.id, batchId), eq(batchesTable.status, "sending")))
      .catch(() => {});
    throw err;
  }
}

// Manual send entry point. Claims the batch atomically under the lock (closing
// it to further appends if it is the active batch), shuffles it, marks it
// "sending", then dispatches outside the lock. Rejects double-sends.
export async function manualSendBatch(batchId: number): Promise<void> {
  await withBatchLock(async () => {
    const [batch] = await db
      .select()
      .from(batchesTable)
      .where(eq(batchesTable.id, batchId));
    if (!batch) throw new Error("Batch not found");
    if (batch.status === "sent")
      throw new Error("Batch has already been sent");
    if (batch.status === "sending")
      throw new Error("Batch is already being sent");

    if (currentBatchId === batchId) {
      currentBatchId = null;
      lineCount = 0;
    }

    await shuffleBatchLinesRaw(batchId);
    await db
      .update(batchesTable)
      .set({ status: "sending" })
      .where(eq(batchesTable.id, batchId));
  });

  await dispatchBatch(batchId);
}

async function shuffleBatchLinesRaw(batchId: number): Promise<void> {
  const lines = await db
    .select()
    .from(batchLinesTable)
    .where(eq(batchLinesTable.batchId, batchId))
    .orderBy(batchLinesTable.id);

  if (lines.length <= 1) return;

  const shuffled = shuffle(lines.map((l) => l.content));

  await db.transaction(async (tx) => {
    await tx
      .delete(batchLinesTable)
      .where(eq(batchLinesTable.batchId, batchId));
    await tx
      .insert(batchLinesTable)
      .values(shuffled.map((content) => ({ batchId, content })));
  });
}

export async function sendBatchToDestination(batchId: number): Promise<void> {
  try {
    const [session] = await db
      .select()
      .from(telegramSessionsTable)
      .orderBy(desc(telegramSessionsTable.id))
      .limit(1);

    if (!session) throw new Error("Not logged in to Telegram");

    const [config] = await db.select().from(pipelineConfigsTable).limit(1);
    if (!config?.destinationBot)
      throw new Error("Destination bot not configured");

    const lines = await db
      .select()
      .from(batchLinesTable)
      .where(eq(batchLinesTable.batchId, batchId))
      .orderBy(batchLinesTable.id);

    const { apiId, apiHash } = getApiCredentials();
    const plainSession = decryptSession(session.sessionString);
    const client = new TelegramClient(
      new StringSession(plainSession),
      apiId,
      apiHash,
      { connectionRetries: 3 },
    );
    await client.connect();

    const content = lines.map((l) => l.content).join("\n");
    const fileName = `batch_${batchId}_${Date.now()}.txt`;
    const buffer = Buffer.from(content, "utf-8");

    try {
      await client.sendFile(config.destinationBot, {
        file: buffer,
        attributes: [
          {
            CONSTRUCTOR_ID: 0x15590068,
            className: "DocumentAttributeFilename",
            fileName,
          } as any,
        ],
      });

      await db
        .update(batchesTable)
        .set({ status: "sent", sentAt: new Date(), fileUrl: `tg:${fileName}` })
        .where(eq(batchesTable.id, batchId));
      await logActivity(
        "send",
        `Batch #${batchId} sent to ${config.destinationBot}`,
      );
    } finally {
      // Disconnect must never fail the send: once status is "sent" above, a
      // disconnect error here would otherwise trigger a rollback + duplicate send.
      try {
        await client.disconnect();
      } catch (disconnectErr) {
        logger.warn(
          { err: disconnectErr, batchId },
          "Error disconnecting after batch send (ignored)",
        );
      }
    }
  } catch (err) {
    logger.error({ err }, `Failed to send batch ${batchId}`);
    await logActivity(
      "error",
      `Failed to send batch #${batchId}: ${String(err)}`,
    );
    throw err;
  }
}

async function processExtractedString(
  extracted: string,
  genBot: string,
  lineFilter: string,
  client: TelegramClient,
): Promise<void> {
  const prefix = extracted.slice(0, 8);
  const command = `/gen ${prefix}`;

  const reserved = await db
    .insert(usedPrefixesTable)
    .values({ prefix })
    .onConflictDoNothing({ target: usedPrefixesTable.prefix })
    .returning();

  if (reserved.length === 0) {
    await logActivity(
      "skip",
      `Prefix ${prefix} already used — skipping (no repeats).`,
    );
    return;
  }

  lastExtracted = extracted;
  await logActivity("extract", `Extracted: ${extracted}, sending: ${command}`);
  pendingStrings++;

  try {
    await client.sendMessage(genBot, { message: command });

    await new Promise<void>((resolve) => {
      const handler = async (event: NewMessageEvent) => {
        const msg = event.message;
        const sender = await msg.getSender();
        const senderUsername =
          (sender as { username?: string }).username ?? "";

        if (
          senderUsername.toLowerCase() !==
          genBot.replace("@", "").toLowerCase()
        )
          return;

        const text = msg.text ?? "";
        const matchedLines = text
          .split("\n")
          .filter((line) => matchesLineFilter(line, lineFilter));

        if (matchedLines.length > 0) {
          client.removeEventHandler(
            handler,
            new NewMessage({ fromUsers: [genBot] }),
          );
          pendingStrings = Math.max(0, pendingStrings - 1);
          await appendLines(matchedLines);
          resolve();
        }
      };

      client.addEventHandler(handler, new NewMessage({ fromUsers: [genBot] }));

      setTimeout(() => {
        client.removeEventHandler(
          handler,
          new NewMessage({ fromUsers: [genBot] }),
        );
        pendingStrings = Math.max(0, pendingStrings - 1);
        logger.warn({ command }, "Timeout waiting for gen bot response");
        resolve();
      }, 30000);
    });
  } catch (err) {
    pendingStrings = Math.max(0, pendingStrings - 1);
    // The /gen command never went through — release the reserved prefix so it
    // can be retried later (timeouts keep it reserved since it was delivered).
    await db
      .delete(usedPrefixesTable)
      .where(eq(usedPrefixesTable.prefix, prefix))
      .catch(() => {});
    logger.error({ err }, "Error processing extracted string");
    await logActivity(
      "error",
      `Error processing ${extracted}: ${String(err)}`,
    );
  }
}

export async function startPipeline(): Promise<void> {
  if (pipelineRunning) return;

  const [session] = await db
    .select()
    .from(telegramSessionsTable)
    .orderBy(desc(telegramSessionsTable.id))
    .limit(1);

  if (!session) throw new Error("Not logged in to Telegram");

  const channels = await db.select().from(sourceChannelsTable);
  if (channels.length === 0) {
    throw new Error(
      "No source channels configured. Add at least one channel in Settings first.",
    );
  }

  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  if (!config?.generatorBot) {
    throw new Error(
      "Generator bot not configured. Set it in Settings first.",
    );
  }

  batchTarget = config.batchSize;

  const { apiId, apiHash } = getApiCredentials();
  const plainSession = decryptSession(session.sessionString);
  monitorClient = new TelegramClient(
    new StringSession(plainSession),
    apiId,
    apiHash,
    { connectionRetries: 5 },
  );

  await monitorClient.connect();
  pipelineRunning = true;

  const channelIds = channels.map((c) => c.channelId);
  await logActivity(
    "start",
    `Pipeline started. Monitoring ${channelIds.length} channel(s): ${channelIds.join(", ")}`,
  );

  const client = monitorClient;

  // Re-read generatorBot / lineFilter on every message so changes in Settings
  // take effect without restarting the pipeline.
  client.addEventHandler(async (event: NewMessageEvent) => {
    if (!pipelineRunning) return;

    const text = event.message?.text ?? "";
    const matches = text.match(/\b\d{16,}\b/g);

    if (matches && matches.length > 0) {
      const [cfg] = await db.select().from(pipelineConfigsTable).limit(1);
      const generatorBot = cfg?.generatorBot ?? "@Zenithv1Bot";
      const lineFilter = cfg?.lineFilter ?? "\\d{9,}";

      for (const match of matches) {
        await processExtractedString(match, generatorBot, lineFilter, client);
      }
    }
  }, new NewMessage({ chats: channelIds }));

  logger.info({ channelIds }, "Pipeline monitoring started");
}

export async function stopPipeline(): Promise<void> {
  pipelineRunning = false;
  pendingStrings = 0;

  if (monitorClient) {
    try {
      await monitorClient.disconnect();
    } catch {
      // ignore disconnect errors
    }
    monitorClient = null;
  }

  await logActivity("stop", "Pipeline stopped");
  logger.info("Pipeline stopped");
}

export async function clearBuffer(): Promise<void> {
  if (currentBatchId !== null) {
    await db
      .update(batchesTable)
      .set({ status: "cancelled" })
      .where(eq(batchesTable.id, currentBatchId));
    await db
      .delete(batchLinesTable)
      .where(eq(batchLinesTable.batchId, currentBatchId));
    currentBatchId = null;
  }
  lineCount = 0;
  await logActivity("clear", "Batch buffer cleared");
}
