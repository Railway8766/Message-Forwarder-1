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
} from "@workspace/db";
import { eq, desc } from "drizzle-orm";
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
    return /\b\d{16,}\b/.test(line);
  }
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
    await finalizeBatch(batchId);
  }
}

async function finalizeBatch(batchId: number): Promise<void> {
  await db
    .update(batchesTable)
    .set({ status: "ready" })
    .where(eq(batchesTable.id, batchId));
  await logActivity(
    "batch_complete",
    `Batch #${batchId} complete with ${lineCount} lines. Sending to destination bot.`,
  );

  currentBatchId = null;
  lineCount = 0;

  await sendBatchToDestination(batchId);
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

    await client.disconnect();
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

  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  if (!config?.sourceChannel || !config?.generatorBot) {
    throw new Error(
      "Pipeline not configured. Set source channel and generator bot first.",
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

  await logActivity(
    "start",
    `Pipeline started. Monitoring: ${config.sourceChannel}`,
  );

  const generatorBot = config.generatorBot;
  const lineFilter = config.lineFilter;
  const client = monitorClient;

  client.addEventHandler(async (event: NewMessageEvent) => {
    if (!pipelineRunning) return;

    const text = event.message?.text ?? "";
    const matches = text.match(/\b\d{16,}\b/g);

    if (matches && matches.length > 0) {
      for (const match of matches) {
        await processExtractedString(match, generatorBot, lineFilter, client);
      }
    }
  }, new NewMessage({ chats: [config.sourceChannel] }));

  logger.info(
    { sourceChannel: config.sourceChannel },
    "Pipeline monitoring started",
  );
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
