import { TelegramClient, Api } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { NewMessage, NewMessageEvent } from "telegram/events/index.js";
import { CustomFile } from "telegram/client/uploads.js";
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
  processedMessagesTable,
  hitsTable,
  scannedBotFilesTable,
  blacklistedBinsTable,
  pausedPrefixesTable,
  binRecheckResultsTable,
} from "@workspace/db";
import { eq, desc, and, inArray, sql } from "drizzle-orm";
import { logger } from "./logger.js";

// ── Utilities ─────────────────────────────────────────────────────────────────

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function ensureConnected(client: TelegramClient): Promise<void> {
  if (!client.connected) {
    logger.warn("Telegram client disconnected — reconnecting…");
    try { await client.connect(); } catch (e) { logger.error({ e }, "Reconnect failed"); }
  }
}

function getEncryptionKey(): Buffer {
  const secret =
    process.env["SESSION_ENCRYPTION_KEY"] ??
    process.env["TELEGRAM_API_HASH"] ??
    "default-key-change-in-prod";
  return createHash("sha256").update(secret).digest();
}

export function encryptSession(plain: string): string {
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-cbc", getEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return iv.toString("hex") + ":" + encrypted.toString("hex");
}

export function decryptSession(stored: string): string {
  if (!stored.includes(":")) return stored;
  const [ivHex, encHex] = stored.split(":", 2);
  const iv = Buffer.from(ivHex!, "hex");
  const enc = Buffer.from(encHex!, "hex");
  const decipher = createDecipheriv("aes-256-cbc", getEncryptionKey(), iv);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString("utf8");
}

function matchesLineFilter(line: string, pattern: string): boolean {
  // Hard floor: a line must contain at least 9 consecutive digits no matter
  // what the user has configured — this is non-negotiable and prevents junk
  // lines (words, short numbers, decimals) from ever entering the batch.
  if (!/\d{9,}/.test(line)) return false;

  // Apply the configured pattern as an additional (stricter) filter.
  const pat = pattern?.trim() || "\\d{9,}";
  try {
    return new RegExp(pat).test(line);
  } catch {
    return true; // already passed the hard floor above
  }
}

// Strip leading non-digit characters (backtick, space, punctuation…)
// and trailing non-digit, non-sign characters so the stored line is clean.
// Trailing + and - are preserved (they are part of the number data).
function cleanLine(line: string): string {
  return line
    .replace(/^[^\d]+/, "")      // remove everything before the first digit
    .replace(/[^\d+\-]+$/, "");  // remove trailing non-digit/non-sign chars
}

function fisherYates<T>(arr: T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * Spread-shuffle: groups lines by their leading 8-digit prefix, shuffles
 * within each group, then interleaves groups using a greedy "most remaining
 * first" algorithm so no two consecutive lines share the same prefix.
 *
 * Falls back to placing a duplicate-prefix line only when unavoidable
 * (i.e. one prefix dominates more than half the batch).
 */
function shuffleAndSpread(lines: string[]): string[] {
  // Group by first 8 consecutive digits (the /gen prefix key)
  type Bucket = { key: string; items: string[] };
  const map = new Map<string, string[]>();
  for (const line of lines) {
    const key = line.match(/^(\d{8})/)?.[1] ?? "__other__";
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(line);
  }

  // Shuffle within each bucket so line order within a prefix is random
  const buckets: Bucket[] = [...map.entries()].map(([key, items]) => ({
    key,
    items: fisherYates(items),
  }));

  // Greedy interleave: always pick the largest bucket whose key ≠ lastKey
  const result: string[] = [];
  let lastKey = "";

  while (buckets.some((b) => b.items.length > 0)) {
    // Sort descending by remaining count
    buckets.sort((a, b) => b.items.length - a.items.length);

    // Prefer a bucket with a different key; fall back to any non-empty bucket
    const idx =
      buckets.findIndex((b) => b.items.length > 0 && b.key !== lastKey) !== -1
        ? buckets.findIndex((b) => b.items.length > 0 && b.key !== lastKey)
        : buckets.findIndex((b) => b.items.length > 0);

    if (idx === -1) break;
    const line = buckets[idx].items.shift()!;
    result.push(line);
    lastKey = buckets[idx].key;
  }

  return result;
}

export function getApiCredentials() {
  const apiId = process.env["TELEGRAM_API_ID"];
  const apiHash = process.env["TELEGRAM_API_HASH"];
  if (!apiId || !apiHash) {
    throw new Error(
      "TELEGRAM_API_ID and TELEGRAM_API_HASH environment variables are required. Get them from https://my.telegram.org/apps",
    );
  }
  return { apiId: parseInt(apiId, 10), apiHash };
}

// ── Auth types ────────────────────────────────────────────────────────────────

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

// ── State ─────────────────────────────────────────────────────────────────────

const pendingAuthSessions = new Map<string, PendingAuth>();

let monitorClient: TelegramClient | null = null;
let pipelineRunning = false;

// ── Batch-ready hook (registered by index.ts to avoid circular deps) ──────────
let _batchReadyHook: ((lines: string[]) => void) | null = null;
export function registerBatchReadyHook(fn: (lines: string[]) => void): void {
  _batchReadyHook = fn;
}

const FILES_PER_NAV = 2;
let currentBatchId: number | null = null;
let lineCount = 0;
let batchTarget = 400;
let genDelaySec = 25;
let pendingStrings = 0;
let lastActivity: string | null = null;
let lastExtracted: string | null = null;

// Per-channel historical scan cursors (in-memory, resets on pipeline restart).
const channelScanCursors = new Map<string, number>();

// Timestamp of the last live source-channel message that contained a 16-digit
// number.  Historical scanner checks this and yields whenever a live message
// just arrived so new strings always get priority.
let lastLiveMessageAt = 0;

// ── In-memory filter caches ───────────────────────────────────────────────────
// Avoids a DB round-trip on every extracted string.  Both caches refresh every
// 30 seconds — fast enough to pick up new entries without spamming the DB.

let _bannedBin6Cache: Set<string> = new Set();       // first-6 of every blacklisted bin
let _pausedPrefixCache: string[] = [];               // full prefix strings from paused_prefixes
let _filterCacheRefreshedAt = 0;
const FILTER_CACHE_TTL_MS = 30_000;

async function refreshFilterCaches(): Promise<void> {
  const now = Date.now();
  if (now - _filterCacheRefreshedAt < FILTER_CACHE_TTL_MS) return;
  _filterCacheRefreshedAt = now;
  try {
    const bins = await db.select({ bin: blacklistedBinsTable.bin }).from(blacklistedBinsTable);
    _bannedBin6Cache = new Set(bins.map((r) => r.bin.slice(0, 6)));
    const paused = await db.select({ prefix: pausedPrefixesTable.prefix }).from(pausedPrefixesTable);
    _pausedPrefixCache = paused.map((r) => r.prefix);
  } catch (err) {
    logger.warn({ err }, "Failed to refresh filter caches");
  }
}

// ── Session Queue State ────────────────────────────────────────────────────────
// Queued batchIds waiting to be sent when the current session timer allows.
let sendQueue: number[] = [];
let sessionStartedAtMs: number | null = null;
let sessionDurationMs: number = 0;
let sessionSchedulerHandle: ReturnType<typeof setInterval> | null = null;

async function persistQueueState(): Promise<void> {
  try {
    const [config] = await db.select().from(pipelineConfigsTable).limit(1);
    if (config) {
      await db
        .update(pipelineConfigsTable)
        .set({
          pendingBatchQueue: JSON.stringify(sendQueue),
          sessionStartedAt: sessionStartedAtMs,
          sessionDurationSec: Math.ceil(sessionDurationMs / 1000),
        })
        .where(eq(pipelineConfigsTable.id, config.id));
    }
  } catch { /* non-fatal */ }
}

async function drainQueue(): Promise<void> {
  if (sendQueue.length === 0) return;
  try {
    const [config] = await db.select().from(pipelineConfigsTable).limit(1);
    const filesPerSession = config?.filesPerNav ?? FILES_PER_NAV;
    const batchSize = config?.batchSize ?? 500;
    const couponsPerSec = Math.max(0.01, config?.couponsPerSecond ?? 1.0);
    const cooldown = config?.sessionCooldownSec ?? 120;

    // Dequeue up to filesPerSession batches
    const toSend = sendQueue.splice(0, filesPerSession);
    await persistQueueState();

    for (const batchId of toSend) {
      await sendBatchToDestination(batchId).catch((err) =>
        logger.error({ err, batchId }, "Queue batch send failed"),
      );
    }

    // Compute session duration: coupons to check / speed + cooldown
    const totalCoupons = toSend.length * batchSize;
    const checkSec = Math.ceil(totalCoupons / couponsPerSec);
    const totalSec = checkSec + cooldown;

    sessionStartedAtMs = Date.now();
    sessionDurationMs = totalSec * 1000;
    await persistQueueState();

    await logActivity(
      "session",
      `Session started: ${toSend.length} file(s) sent. ` +
      `Est. ${checkSec}s check + ${cooldown}s cooldown = ${totalSec}s until next send. ` +
      `Queue: ${sendQueue.length} remaining.`,
    );
  } catch (err) {
    logger.error({ err }, "drainQueue failed");
  }
}

async function enqueueBatch(batchId: number): Promise<void> {
  sendQueue.push(batchId);
  await persistQueueState();
  await logActivity("queue", `Batch #${batchId} queued. Queue depth: ${sendQueue.length}. Session: ${sessionStartedAtMs ? "active" : "idle"}.`);

  // If no active session, send immediately
  if (sessionStartedAtMs === null) {
    await drainQueue();
  }
}

function startSessionScheduler(): void {
  if (sessionSchedulerHandle) return;
  sessionSchedulerHandle = setInterval(async () => {
    if (sessionStartedAtMs === null) {
      if (sendQueue.length > 0) await drainQueue();
      return;
    }
    const elapsed = Date.now() - sessionStartedAtMs;
    if (elapsed >= sessionDurationMs) {
      // Session timer expired — clear and drain
      sessionStartedAtMs = null;
      sessionDurationMs = 0;
      await persistQueueState();
      await logActivity("session", "Session timer expired. Processing next queued batch.");
      if (sendQueue.length > 0) await drainQueue();
    }
  }, 10_000);
}

export interface SessionQueueStatus {
  queueLength: number;
  queuedBatchIds: number[];
  sessionStartedAt: number | null;
  sessionDurationSec: number | null;
  sessionEndsAt: number | null;
  remainingSec: number | null;
  couponsPerSecond: number;
  sessionCooldownSec: number;
  filesPerSession: number;
}

export async function getSessionQueueStatus(): Promise<SessionQueueStatus> {
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  const remainingSec = sessionStartedAtMs !== null
    ? Math.max(0, Math.ceil((sessionStartedAtMs + sessionDurationMs - Date.now()) / 1000))
    : null;
  return {
    queueLength: sendQueue.length,
    queuedBatchIds: [...sendQueue],
    sessionStartedAt: sessionStartedAtMs,
    sessionDurationSec: sessionDurationMs > 0 ? Math.ceil(sessionDurationMs / 1000) : null,
    sessionEndsAt: sessionStartedAtMs !== null ? sessionStartedAtMs + sessionDurationMs : null,
    remainingSec,
    couponsPerSecond: config?.couponsPerSecond ?? 1.0,
    sessionCooldownSec: config?.sessionCooldownSec ?? 120,
    filesPerSession: config?.filesPerNav ?? FILES_PER_NAV,
  };
}

export async function skipSessionTimer(): Promise<void> {
  sessionStartedAtMs = null;
  sessionDurationMs = 0;
  await persistQueueState();
  await logActivity("session", "Session timer skipped manually.");
  if (sendQueue.length > 0) await drainQueue();
}

export async function clearSessionQueue(): Promise<void> {
  sendQueue = [];
  sessionStartedAtMs = null;
  sessionDurationMs = 0;
  await persistQueueState();
  await logActivity("session", "Send queue cleared manually.");
}

// ── Re-capture / CHARGED detection ────────────────────────────────────────────

let recaptureBatchId: number | null = null;
let recaptureLineCount = 0;
let scanningHistoricalFiles = false;

/**
 * Extract the leading digit+pipe data from a line.
 * If `keyword` is supplied the line is first cut at the keyword position —
 * everything from the keyword onwards is ignored before extraction.
 *
 * e.g. keyword="rate limit":
 *   "4426|123|456 Request rate limit /!3574/46 exceeded." → "4426|123|456"
 */
function extractDataPart(line: string, keyword?: string): string | null {
  let trimmed = line.trim();
  if (keyword) {
    const idx = trimmed.toLowerCase().indexOf(keyword.toLowerCase());
    if (idx !== -1) trimmed = trimmed.slice(0, idx).trim();
  }
  const match = trimmed.match(/^([\d|]+)/);
  if (!match) return null;
  const part = match[1]!.replace(/\|+$/, ""); // strip trailing pipes
  if (!/\d{9,}/.test(part)) return null;       // must have at least one 9-digit run
  return part;
}

/** True when the text contains "CHARGED" (in any form: bold Unicode or plain ASCII). */
function containsCharged(text: string): boolean {
  // Unicode Mathematical Bold Sans-Serif version typed by user
  if (text.includes("\u{1D5F2}\u{1D5EB}\u{1D5E8}\u{1D5F1}\u{1D5F4}\u{1D5D8}\u{1D5D7}")) return true;
  // Bold letters mapped: 𝗖=U+1D5C6, 𝗛=U+1D5DF, 𝗔=U+1D5D4, 𝗥=U+1D5E5, 𝗚=U+1D5DA, 𝗘=U+1D5D8, 𝗗=U+1D5D7
  if (text.includes("𝗖𝗛𝗔𝗥𝗚𝗘𝗗")) return true;
  return /charged/i.test(text);
}

async function saveHit(rawMessage: string, sourceMessageId?: number): Promise<void> {
  try {
    const lines = rawMessage
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /\d{9,}/.test(l));
    const [hit] = await db
      .insert(hitsTable)
      .values({
        rawMessage,
        extractedLines: JSON.stringify(lines),
        sourceMessageId: sourceMessageId ?? null,
      })
      .returning();
    await logActivity("hit", `CHARGED hit detected! ${lines.length} line(s) extracted. Hit #${hit?.id}`);
  } catch (err) {
    logger.error({ err }, "Failed to save hit");
  }
}

async function processRecapturedLine(line: string): Promise<void> {
  try {
    const [config] = await db.select().from(pipelineConfigsTable).limit(1);
    const batchSize = config?.batchSize ?? 500;

    if (recaptureBatchId === null) {
      const [newBatch] = await db
        .insert(batchesTable)
        .values({ status: "in_progress", lineCount: 0, source: "recapture" })
        .returning();
      recaptureBatchId = newBatch!.id;
      recaptureLineCount = 0;
      await logActivity("recapture", `New recapture batch #${recaptureBatchId} started.`);
    }

    await db.insert(batchLinesTable).values({
      batchId: recaptureBatchId,
      content: line,
      sortOrder: recaptureLineCount,
    });
    recaptureLineCount++;

    await db
      .update(batchesTable)
      .set({ lineCount: recaptureLineCount })
      .where(eq(batchesTable.id, recaptureBatchId));

    if (recaptureLineCount >= batchSize) {
      const finishedId = recaptureBatchId;
      recaptureBatchId = null;
      recaptureLineCount = 0;

      await shuffleBatchLinesRaw(finishedId);
      await db
        .update(batchesTable)
        .set({ status: "sending" })
        .where(eq(batchesTable.id, finishedId));
      await logActivity("recapture", `Recapture batch #${finishedId} complete (${batchSize} lines). Queuing.`);
      await enqueueBatch(finishedId);
    }
  } catch (err) {
    logger.error({ err }, "processRecapturedLine failed");
  }
}

async function parseReceivedFile(
  messageId: number,
  fileBuffer: Buffer,
  keywords: string[],
): Promise<void> {
  if (keywords.length === 0) return;

  // Mark as scanned to prevent re-processing
  const inserted = await db
    .insert(scannedBotFilesTable)
    .values({ messageId })
    .onConflictDoNothing()
    .returning();
  if (inserted.length === 0) return; // already scanned

  const text = fileBuffer.toString("utf-8");
  const lines = text.split("\n");
  const lowerKeywords = keywords.map((k) => k.toLowerCase());

  let captured = 0;
  for (const line of lines) {
    const lower = line.toLowerCase();
    // Find which keyword matched so we can cut the line at that position
    const matchedKw = keywords.find((kw) => lower.includes(kw.toLowerCase()));
    if (!matchedKw) continue;
    const dataPart = extractDataPart(line, matchedKw);
    if (!dataPart) continue;
    await processRecapturedLine(dataPart);
    captured++;
  }

  if (captured > 0) {
    await logActivity(
      "recapture",
      `Parsed file msg#${messageId}: ${captured} matching line(s) recaptured from ${lines.length} total.`,
    );
  }
}

/** Monitor destination bot for incoming messages (CHARGED text + reply files). */
function startDestBotMonitor(client: TelegramClient, destBot: string): void {
  client.addEventHandler(async (event: NewMessageEvent) => {
    if (!pipelineRunning) return;
    const msg = event.message;
    if ((msg as any).out) return; // skip our own messages

    const text: string = (msg as any).text ?? (msg as any).message ?? "";
    const msgId = Number((msg as any).id ?? 0);

    // CHARGED detection
    if (text && containsCharged(text)) {
      await saveHit(text, msgId);
    }

    // File re-capture
    const hasMedia = !!(msg as any).media;
    if (hasMedia) {
      try {
        const [config] = await db.select().from(pipelineConfigsTable).limit(1);
        const keywords: string[] = JSON.parse(config?.recaptureKeywords ?? "[]");
        if (keywords.length > 0) {
          const fileBytes = await client.downloadMedia(msg, {} as any);
          if (fileBytes) {
            const buf = Buffer.isBuffer(fileBytes) ? fileBytes : Buffer.from(fileBytes as any);
            await parseReceivedFile(msgId, buf, keywords);
          }
        }
      } catch (err) {
        logger.warn({ err, msgId }, "Failed to process incoming bot file (non-fatal)");
      }
    }
  }, new NewMessage({ chats: [destBot] }));
}

/** Scan historical files sent by the destination bot and recapture matching lines. */
export async function scanHistoricalBotFiles(): Promise<{ scanned: number; captured: number }> {
  if (scanningHistoricalFiles) throw new Error("Historical scan already in progress");
  scanningHistoricalFiles = true;

  try {
    const [session] = await db
      .select()
      .from(telegramSessionsTable)
      .orderBy(desc(telegramSessionsTable.id))
      .limit(1);
    if (!session) throw new Error("Not logged in to Telegram");

    const [config] = await db.select().from(pipelineConfigsTable).limit(1);
    const destBot = config?.destinationBot;
    if (!destBot) throw new Error("Destination bot not configured");
    const keywords: string[] = JSON.parse(config?.recaptureKeywords ?? "[]");
    if (keywords.length === 0) throw new Error("No recapture keywords configured");

    const { apiId, apiHash } = getApiCredentials();
    const plainSession = decryptSession(session.sessionString);
    const client = new TelegramClient(new StringSession(plainSession), apiId, apiHash, {
      connectionRetries: 3,
    });
    await client.connect();

    let scanned = 0;
    let captured = 0;
    const prevRecaptureCount = recaptureLineCount;

    try {
      await logActivity("recapture", `Starting historical file scan from ${destBot}…`);

      for await (const msg of client.iterMessages(destBot, { limit: 500 })) {
        if (!(msg as any).media) continue;

        const msgId = Number((msg as any).id ?? 0);

        // Check if already scanned
        const existing = await db
          .select()
          .from(scannedBotFilesTable)
          .where(eq(scannedBotFilesTable.messageId, msgId))
          .limit(1);
        if (existing.length > 0) continue;

        try {
          const fileBytes = await client.downloadMedia(msg, {} as any);
          if (!fileBytes) continue;
          const buf = Buffer.isBuffer(fileBytes) ? fileBytes : Buffer.from(fileBytes as any);

          const before = recaptureLineCount;
          await parseReceivedFile(msgId, buf, keywords);
          const after = recaptureLineCount;
          captured += (after - before + (after < before ? (config?.batchSize ?? 500) : 0));
          scanned++;

          await sleep(1000); // pace the scan
        } catch (err) {
          logger.warn({ err, msgId }, "Skipping file in historical scan");
        }
      }

      await logActivity(
        "recapture",
        `Historical scan complete: ${scanned} file(s) processed, ~${captured} line(s) recaptured.`,
      );
    } finally {
      await client.disconnect().catch(() => {});
    }

    return { scanned, captured };
  } finally {
    scanningHistoricalFiles = false;
  }
}

export async function getHits(limit = 50): Promise<typeof hitsTable.$inferSelect[]> {
  return db.select().from(hitsTable).orderBy(desc(hitsTable.createdAt)).limit(limit);
}

export async function dismissHit(id: number): Promise<void> {
  await db.update(hitsTable).set({ dismissed: "yes" }).where(eq(hitsTable.id, id));
}

export async function getRecaptureKeywords(): Promise<string[]> {
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  try { return JSON.parse(config?.recaptureKeywords ?? "[]"); } catch { return []; }
}

export async function setRecaptureKeywords(keywords: string[]): Promise<void> {
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  if (config) {
    await db
      .update(pipelineConfigsTable)
      .set({ recaptureKeywords: JSON.stringify(keywords) })
      .where(eq(pipelineConfigsTable.id, config.id));
  } else {
    await db.insert(pipelineConfigsTable).values({ recaptureKeywords: JSON.stringify(keywords) });
  }
}

export async function updateSessionConfig(couponsPerSecond: number, sessionCooldownSec: number): Promise<void> {
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  if (config) {
    await db
      .update(pipelineConfigsTable)
      .set({ couponsPerSecond, sessionCooldownSec })
      .where(eq(pipelineConfigsTable.id, config.id));
  } else {
    await db.insert(pipelineConfigsTable).values({ couponsPerSecond, sessionCooldownSec });
  }
}

// Serializes all batch mutations (append / shuffle / finalize) so they never
// interleave. The whole pipeline runs in a single Node process, so a
// promise-chain mutex fully prevents concurrent appends from racing a shuffle's
// delete+reinsert. Not reentrant.
let batchLock: Promise<unknown> = Promise.resolve();
function withBatchLock<T>(fn: () => Promise<T>): Promise<T> {
  const result = batchLock.then(() => fn());
  batchLock = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

// ── Auth ──────────────────────────────────────────────────────────────────────

export async function getAuthStatus(): Promise<AuthState> {
  const [session] = await db
    .select()
    .from(telegramSessionsTable)
    .where(eq(telegramSessionsTable.role, "primary"))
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
    throw new Error("Session expired or not found. Please request a new code.");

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

  await db.delete(telegramSessionsTable).where(eq(telegramSessionsTable.role, "primary"));
  await db.insert(telegramSessionsTable).values({
    sessionString,
    role: "primary",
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

    await db.delete(telegramSessionsTable).where(eq(telegramSessionsTable.role, "primary"));
    await db.insert(telegramSessionsTable).values({
      sessionString: encrypted,
      role: "primary",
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
  await db.delete(telegramSessionsTable).where(eq(telegramSessionsTable.role, "primary"));
}

// ── Status ────────────────────────────────────────────────────────────────────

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

// ── Activity log ──────────────────────────────────────────────────────────────

async function logActivity(type: string, message: string, metadata?: string) {
  try {
    await db.insert(activityLogTable).values({ type, message, metadata });
    lastActivity = new Date().toISOString();
  } catch (err) {
    logger.error({ err }, "Failed to log activity");
  }
}

// ── Batch management ──────────────────────────────────────────────────────────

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
  // Drop blank lines to avoid empty entries in the batch file
  const clean = lines.map(cleanLine).filter((l) => l.length > 0);
  if (clean.length === 0) return;
  lines = clean;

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
      currentBatchId = null;
      lineCount = 0;

      await shuffleBatchLinesRaw(batchId);
      await db
        .update(batchesTable)
        .set({ status: "sending" })
        .where(eq(batchesTable.id, batchId));
      await logActivity(
        "batch_complete",
        `Batch #${batchId} complete with ${finalLineCount} lines, shuffled. Sending to destination bot.`,
      );
      return batchId;
    }
    return null;
  });

  if (finishedBatchId !== null) {
    await enqueueBatch(finishedBatchId).catch((err) => {
      logger.error({ err, batchId: finishedBatchId }, "Auto batch enqueue failed");
    });
  }
}

export async function manualSendBatch(batchId: number): Promise<void> {
  await withBatchLock(async () => {
    const [batch] = await db
      .select()
      .from(batchesTable)
      .where(eq(batchesTable.id, batchId));
    if (!batch) throw new Error("Batch not found");
    if (batch.status === "sent") throw new Error("Batch has already been sent");
    if (batch.status === "sending") throw new Error("Batch is already being sent");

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

  await sendBatchToDestination(batchId);
}

async function shuffleBatchLinesRaw(batchId: number): Promise<void> {
  const lines = await db
    .select()
    .from(batchLinesTable)
    .where(eq(batchLinesTable.batchId, batchId))
    .orderBy(batchLinesTable.id);

  if (lines.length <= 1) return;

  const shuffled = shuffleAndSpread(lines.map((l) => l.content));

  await db.transaction(async (tx) => {
    await tx.delete(batchLinesTable).where(eq(batchLinesTable.batchId, batchId));
    await tx
      .insert(batchLinesTable)
      .values(shuffled.map((content, i) => ({ batchId, content, sortOrder: i })));
  });
}

export async function sendBatchToDestination(batchId: number): Promise<void> {
  try {
    const [config] = await db.select().from(pipelineConfigsTable).limit(1);

    const lines = await db
      .select()
      .from(batchLinesTable)
      .where(eq(batchLinesTable.batchId, batchId))
      .orderBy(batchLinesTable.sortOrder);

    const lineContents = lines.map((l) => l.content);

    // ── Auto-queue to checker (if enabled) ───────────────────────────────
    if (config?.autoQueueChecker !== false && _batchReadyHook && lineContents.length > 0) {
      try {
        _batchReadyHook(lineContents);
        logger.info({ batchId, count: lineContents.length }, "Batch auto-queued to checker");
      } catch (hookErr) {
        logger.warn({ err: hookErr }, "Batch-ready hook failed (non-fatal)");
      }
    }

    // ── Send file to destination bot (if enabled) ─────────────────────────
    if (config?.sendBatchToBot === false) {
      logger.info({ batchId }, "sendBatchToBot=false — skipping Telegram file send");
      await db
        .update(batchesTable)
        .set({ status: "sent", sentAt: new Date(), fileUrl: "skipped" })
        .where(eq(batchesTable.id, batchId));
      await logActivity("send", `Batch #${batchId} dispatch skipped (sendBatchToBot disabled)`);
      return;
    }

    const [session] = await db
      .select()
      .from(telegramSessionsTable)
      .orderBy(desc(telegramSessionsTable.id))
      .limit(1);

    if (!session) throw new Error("Not logged in to Telegram");
    if (!config?.destinationBot) throw new Error("Destination bot not configured");

    const { apiId, apiHash } = getApiCredentials();
    const plainSession = decryptSession(session.sessionString);
    const client = new TelegramClient(
      new StringSession(plainSession),
      apiId,
      apiHash,
      { connectionRetries: 3 },
    );
    await client.connect();

    const content = lineContents.join("\n");
    const fileName = `batch_${batchId}_${Date.now()}.txt`;
    const buffer = Buffer.from(content, "utf-8");

    try {
      await client.sendFile(config.destinationBot, {
        file: new CustomFile(fileName, buffer.length, "", buffer),
        forceDocument: true,
      });

      await db
        .update(batchesTable)
        .set({ status: "sent", sentAt: new Date(), fileUrl: `tg:${fileName}` })
        .where(eq(batchesTable.id, batchId));
      await logActivity("send", `Batch #${batchId} sent to ${config.destinationBot}`);

      // After file sent, wait 3 s then navigate the bot menu.
      const destBotNav = config.destinationBot;
      void (async () => {
        await sleep(3_000);
        await navigateBotMenu(destBotNav).catch((err) =>
          logger.error({ err }, "Post-send menu navigation failed (non-fatal)"),
        );
      })();
    } finally {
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
    await logActivity("error", `Failed to send batch #${batchId}: ${String(err)}`);
    throw err;
  }
}

// ── Bot menu navigation ────────────────────────────────────────────────────────
// Sequence (run once after every 2 files sent to destination bot):
//   /start → click STRIKE (1st) → click OTHER GATES (2nd) →
//   click 1st option → click USER SK TOOLS (4th of 5) → click 1st of 2 → done

/** Flatten all buttons from raw replyMarkup (works for both inline and reply keyboards). */
function flattenMarkupButtons(markup: any): any[] {
  const rows: any[] = markup?.rows ?? [];
  return rows.flatMap((row: any) => row.buttons ?? []);
}

/**
 * Wait for ANY new bot response — used only for /start handshake.
 * Returns the first incoming message with id > refId, or an edit of refId.
 */
async function waitForBotResponse(
  client: TelegramClient,
  peer: string,
  refId: number,
  refEditDate: number,
  timeoutMs = 20_000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msgs = await client.getMessages(peer, { limit: 10 });
    const incoming = msgs.filter((m: any) => !m.out);
    if (incoming.length > 0) {
      const latest = incoming[0];
      const latestId = Number(latest.id);
      const latestEdit = (latest as any).editDate ?? 0;
      if (latestId > refId) return latest;
      if (latestId === refId && latestEdit > refEditDate) return latest;
    }
    await sleep(1_000);
  }
  throw new Error(`Timed out waiting for bot response (refId=${refId})`);
}

/**
 * Wait specifically for a KEYBOARD-bearing response after a nav click.
 *
 * Priority 1 — the clicked message is EDITED (inline keyboard updated in-place):
 *              same id, higher editDate, has replyMarkup.
 * Priority 2 — a NEW message with a replyMarkup arrived (reply-keyboard flow).
 *
 * Deliberately ignores messages without a keyboard so we never mistake a
 * file-processing reply or other bot noise for a menu response.
 */
async function waitForNavKeyboard(
  client: TelegramClient,
  peer: string,
  clickedMsgId: number,
  clickedEditDate: number,
  timeoutMs = 30_000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const msgs = await client.getMessages(peer, { limit: 15 });
    const incoming = msgs.filter((m: any) => !m.out);

    // 1. The exact message we clicked was edited with a new keyboard
    const edited = incoming.find((m: any) => Number(m.id) === clickedMsgId);
    if (edited) {
      const editDate = (edited as any).editDate ?? 0;
      if (editDate > clickedEditDate && (edited as any).replyMarkup) {
        return edited;
      }
    }

    // 2. A new message arrived that has a keyboard (reply keyboard path)
    const newWithKb = incoming.find(
      (m: any) => Number(m.id) > clickedMsgId && (m as any).replyMarkup,
    );
    if (newWithKb) return newWithKb;

    await sleep(1_000);
  }
  throw new Error(`Nav timed out waiting for keyboard after clicking msg#${clickedMsgId}`);
}

/**
 * Click a button by flat index from the message's replyMarkup.
 * Uses GetBotCallbackAnswer for inline callback buttons,
 * sendMessage for reply-keyboard text buttons.
 */
async function clickButton(
  client: TelegramClient,
  peer: string,
  msg: any,
  flatIndex: number,
  stepLabel: string,
): Promise<void> {
  const markup = (msg as any).replyMarkup;
  if (!markup) throw new Error(`[${stepLabel}] No keyboard on message id=${msg.id}`);

  const isInline = (markup.className ?? "") === "ReplyInlineMarkup";
  const flat = flattenMarkupButtons(markup);

  logger.info(
    {
      step: stepLabel,
      type: isInline ? "inline" : "reply",
      buttons: flat.map((b: any) => b.text),
      clicking: flatIndex,
    },
    "Nav step",
  );

  const btn = flat[flatIndex];
  if (!btn)
    throw new Error(
      `[${stepLabel}] Button ${flatIndex} out of range (${flat.length} total)`,
    );

  if (isInline && btn.data) {
    // Inline callback button → send callback query directly (avoids GramJS btn.click() bug)
    const inputPeer = await client.getInputEntity(peer);
    await client.invoke(
      new Api.messages.GetBotCallbackAnswer({
        peer: inputPeer,
        msgId: Number(msg.id),
        data: btn.data,
      }),
    );
    logger.info({ step: stepLabel, text: btn.text }, "Button clicked (inline callback)");
  } else {
    // Reply keyboard → send text
    await client.sendMessage(peer, { message: btn.text });
    logger.info({ step: stepLabel, text: btn.text }, "Button clicked (reply text)");
  }
}

/** Shared helper: connect a fresh client, send /start, wait for the keyboard response. */
async function connectAndStart(
  peer: string,
): Promise<{ client: TelegramClient; msg: any }> {
  const [session] = await db
    .select()
    .from(telegramSessionsTable)
    .orderBy(desc(telegramSessionsTable.id))
    .limit(1);
  if (!session) throw new Error("Not logged in to Telegram");

  const { apiId, apiHash } = getApiCredentials();
  const plainSession = decryptSession(session.sessionString);
  const client = new TelegramClient(new StringSession(plainSession), apiId, apiHash, {
    connectionRetries: 5,
  });
  await client.connect();

  const preMsgs = await client.getMessages(peer, { limit: 5 });
  const preBot = (preMsgs as any[]).filter((m: any) => !m.out)[0];
  const preId = preBot ? Number((preBot as any).id) : 0;
  const preEdit = preBot ? ((preBot as any).editDate ?? 0) : 0;

  await client.sendMessage(peer, { message: "/start" });

  // Brief settle before polling — gives the bot time to process /start
  await sleep(1_500);
  let msg = await waitForBotResponse(client, peer, preId, preEdit, 25_000);

  // If the response has no keyboard yet, wait a bit more and re-fetch
  if (!(msg as any).replyMarkup) {
    await sleep(2_000);
    const fresh = await client.getMessages(peer, { limit: 5 }) as any[];
    const freshBot = fresh.filter((m: any) => !m.out)[0];
    if (freshBot && (freshBot as any).replyMarkup) msg = freshBot;
  }

  return { client, msg };
}

/**
 * Scan the bot's menu tree at a given depth.
 * path = [] → returns buttons at /start level.
 * path = [0] → clicks button 0 then returns that level's buttons.
 * etc.
 */
export async function scanBotMenu(
  path: number[],
): Promise<{ buttons: Array<{ text: string; index: number }>; level: number }> {
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  const peer = config?.destinationBot;
  if (!peer) throw new Error("Destination bot not configured");

  const { client, msg: startMsg } = await connectAndStart(peer);
  try {
    let currentMsg = startMsg;

    for (let i = 0; i < path.length; i++) {
      await clickButton(client, peer, currentMsg, path[i], `scan-step-${i}`);
      await sleep(2_000);
      currentMsg = await waitForBotResponse(
        client,
        peer,
        Number(currentMsg.id),
        (currentMsg as any).editDate ?? 0,
        15_000,
      );
    }

    const markup = (currentMsg as any).replyMarkup;
    const flat = markup ? flattenMarkupButtons(markup) : [];
    return {
      buttons: flat.map((b: any, idx: number) => ({ text: b.text ?? `Button ${idx}`, index: idx })),
      level: path.length,
    };
  } finally {
    try { await client.disconnect(); } catch { /* ignore */ }
  }
}

// ── Nav serialization — only one nav sequence runs at a time ──────────────────
// Prevents two rapid file-sends from starting overlapping sessions that
// race each other and click wrong menus.
let navQueue: Promise<void> = Promise.resolve();

/**
 * Navigate the bot menu using the path stored in pipeline_configs.navClickPath.
 * Serialized via navQueue so concurrent calls run one after another, never
 * simultaneously.  Uses waitForNavKeyboard instead of waitForBotResponse so it
 * only advances on a genuine keyboard update, never on unrelated bot messages.
 */
export async function navigateBotMenu(destinationBot?: string): Promise<void> {
  // Enqueue: wait for any running nav to finish, then run ours
  const thisNav = navQueue.then(() => runNavSequence(destinationBot)).catch((err) => {
    logger.error({ err }, "Nav sequence error (caught in queue)");
  });
  navQueue = thisNav as Promise<void>;
  return thisNav as Promise<void>;
}

async function runNavSequence(destinationBot?: string): Promise<void> {
  const [config] = await db.select().from(pipelineConfigsTable).limit(1);
  const peer = destinationBot ?? config?.destinationBot;
  if (!peer) throw new Error("Destination bot not configured");

  let clickPath: number[] = [0, 1, 0, 3, 0];
  let pathLabels: string[] = [];
  try {
    if (config?.navClickPath) clickPath = JSON.parse(config.navClickPath);
    if (config?.navPathLabels) pathLabels = JSON.parse(config.navPathLabels);
  } catch { /* keep defaults */ }

  if (clickPath.length === 0) {
    logger.info({ peer }, "Nav click path empty — skipping");
    return;
  }

  logger.info({ peer, clickPath, pathLabels }, "Nav: starting sequence");
  await logActivity("nav", `Nav starting — ${clickPath.length} step(s) on ${peer}`);

  const { client, msg: startMsg } = await connectAndStart(peer);

  try {
    let currentMsg = startMsg;

    for (let i = 0; i < clickPath.length; i++) {
      const btnIdx   = clickPath[i]!;
      const label    = pathLabels[i] ?? `step-${i}`;

      // Log what we are about to click for easy debugging
      const flat = flattenMarkupButtons((currentMsg as any).replyMarkup);
      const target = flat[btnIdx];
      logger.info(
        {
          step: i,
          label,
          buttonIndex: btnIdx,
          buttonText: target?.text ?? "(out of range)",
          totalButtons: flat.length,
          msgId: Number(currentMsg.id),
        },
        "Nav: clicking",
      );

      if (!target) {
        throw new Error(
          `Nav step ${i} (${label}): button index ${btnIdx} out of range — only ${flat.length} button(s) available. Buttons: [${flat.map((b: any) => b.text).join(", ")}]`,
        );
      }

      const beforeId   = Number(currentMsg.id);
      const beforeEdit = (currentMsg as any).editDate ?? 0;

      await clickButton(client, peer, currentMsg, btnIdx, label);

      if (i < clickPath.length - 1) {
        // Allow bot time to process the click before we start polling
        await sleep(2_500);
        currentMsg = await waitForNavKeyboard(client, peer, beforeId, beforeEdit, 35_000);

        logger.info(
          {
            step: i,
            responseMsgId: Number(currentMsg.id),
            responseEditDate: (currentMsg as any).editDate ?? 0,
            buttonsAvailable: flattenMarkupButtons((currentMsg as any).replyMarkup).length,
          },
          "Nav: keyboard received, advancing",
        );
      } else {
        // Last step — let it settle; no keyboard needed after final click
        await sleep(2_000);
        logger.info({ step: i, label }, "Nav: final step done");
      }
    }

    await logActivity("nav", `Nav completed ✓ (${clickPath.length} steps on ${peer})`);
    logger.info({ peer }, "Nav: sequence completed successfully");
  } finally {
    try { await client.disconnect(); } catch { /* ignore */ }
  }
}

// ── Extraction ────────────────────────────────────────────────────────────────

// Supported separators for the 12-digit retry extraction
const RETRY_SEPS = ["\\", "|", "/"] as const;

/**
 * When the 8-digit prefix is already exhausted, derive up to 3 alternative
 * command arguments using separator-aware 12-digit extraction.
 *
 * Rules (per separator type found in the source string):
 *  1. Take the first 12 digits from the text BEFORE the 1st separator.
 *  2. Append: sep + segment1 + sep + segment2  (up to 2 segments after sep).
 *  3. The 3rd separator and everything after it is discarded.
 *
 * Examples:
 *  "1234567898945621354897897\788\78\78"  → "123456789894\788\78"
 *  "123456456131465465465|82|96|56"       → "123456456131|82|96"
 *  "123456789894651894651238945612/56/89" → "123456789894/56/89"
 */
function extractRetryVariants(source: string): string[] {
  const variants: string[] = [];

  for (const sep of RETRY_SEPS) {
    const parts = source.split(sep);
    if (parts.length < 2) continue; // separator not present in source

    const first12 = (parts[0] ?? "").replace(/\D/g, "").slice(0, 12);
    if (first12.length < 12) continue; // not enough leading digits

    const seg1 = parts[1] ?? "";
    const seg2 = parts[2] ?? "";

    let variant = first12 + sep + seg1;
    if (seg2) variant += sep + seg2;

    variants.push(variant);
  }

  return variants;
}

/**
 * Send a single `/gen <commandArg>` to the gen bot and poll for a valid
 * response. Handles both "new message" and "edit in place" bot patterns.
 *
 * Returns true if lines were captured and appended to the batch.
 * On timeout or error the prefixKey reservation is rolled back automatically.
 */
async function dispatchGenCommand(
  commandArg: string,
  prefixKey: string,
  genBot: string,
  lineFilter: string,
  client: TelegramClient,
): Promise<boolean> {
  const command = `/gen ${commandArg} 25`;

  try {
    // Snapshot latest bot message ID so we ignore pre-existing messages
    let lastBotMsgId = 0;
    try {
      const preMsgs = await client.getMessages(genBot, { limit: 1 });
      lastBotMsgId = Number((preMsgs[0] as any)?.id ?? 0);
    } catch {}

    // Serialized send with FloodWait retry — runs through _genQueue so only
    // one /gen hits Telegram at a time regardless of extraction concurrency.
    await new Promise<void>((resolve, reject) => {
      _genQueue = _genQueue
        .then(async () => {
          const gap = genDelaySec * 1_000;
          const elapsed = Date.now() - _lastGenSendMs;
          if (elapsed < gap) await sleep(gap - elapsed);
          await ensureConnected(client);

          let attempt = 0;
          while (attempt < 4) {
            try {
              await client.sendMessage(genBot, { message: command });
              _lastGenSendMs = Date.now();
              resolve();
              return;
            } catch (sendErr: unknown) {
              if (isFloodWait(sendErr)) {
                const waitSec = floodWaitSeconds(sendErr);
                logger.warn({ waitSec, command }, "FloodWait on /gen — sleeping");
                void logActivity("warn", `FloodWait ${waitSec}s — pausing /gen sends`).catch(() => {});
                await sleep((waitSec + 5) * 1_000);
                attempt++;
              } else {
                reject(sendErr);
                return;
              }
            }
          }
          reject(new Error(`FloodWait retries exhausted for ${command}`));
        })
        .catch(reject);
    });

    // Wait for bot's initial message before polling
    await sleep(2500);

    let captured = false;
    const deadline = Date.now() + 30_000;

    while (!captured && Date.now() < deadline && pipelineRunning) {
      try {
        await ensureConnected(client);
        const msgs = await client.getMessages(genBot, { limit: 5 });

        for (const msg of msgs) {
          const msgId = Number((msg as any)?.id ?? 0);
          if (msgId <= lastBotMsgId) continue;

          // Try message text first
          let rawText: string = (msg as any)?.text ?? (msg as any)?.message ?? "";

          // Also try downloading an attached file (new bot sends a .txt document
          // with 25 lines; keep text extraction as fallback for older responses)
          if ((msg as any)?.media) {
            try {
              const fileData = await client.downloadMedia(msg as any, {} as any);
              const fileText =
                fileData instanceof Buffer
                  ? fileData.toString("utf-8")
                  : typeof fileData === "string"
                    ? fileData
                    : "";
              if (fileText) {
                rawText = rawText ? `${rawText}\n${fileText}` : fileText;
              }
            } catch (dlErr) {
              logger.warn({ dlErr }, "Could not download gen bot response file");
            }
          }

          const matchedLines = rawText
            .split("\n")
            .map(cleanLine)
            .filter((line) => matchesLineFilter(line, lineFilter))
            .filter((line) => line.length > 0);

          if (matchedLines.length > 0) {
            await appendLines(matchedLines);
            captured = true;
            break;
          }
        }
      } catch (pollErr) {
        logger.warn({ pollErr, command }, "Error polling gen bot for response");
      }

      if (!captured) await sleep(1500);
    }

    if (!captured) {
      await db
        .delete(usedPrefixesTable)
        .where(eq(usedPrefixesTable.prefix, prefixKey))
        .catch(() => {});
      await logActivity("error", `Gen bot did not respond to ${command} within 30 s`);
      logger.warn({ command }, "Timeout waiting for gen bot response");
    }

    return captured;
  } catch (err) {
    await db
      .delete(usedPrefixesTable)
      .where(eq(usedPrefixesTable.prefix, prefixKey))
      .catch(() => {});
    logger.error({ err }, `Error dispatching ${command}`);
    await logActivity("error", `Error for ${command}: ${String(err)}`);
    throw err;
  }
}

// ── FloodWait helpers ─────────────────────────────────────────────────────────
function isFloodWait(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as any)?.constructor?.name ?? "";
  const msg = String(err);
  return (
    name === "FloodWaitError" ||
    msg.includes("FloodWaitError") ||
    msg.includes("FLOOD_WAIT") ||
    (typeof (err as any).seconds === "number" && (err as any).seconds > 0)
  );
}

function floodWaitSeconds(err: unknown): number {
  const s = (err as any)?.seconds;
  if (typeof s === "number" && s > 0) return s;
  const m = String(err).match(/wait of (\d+) seconds/i);
  if (m) return parseInt(m[1]!, 10);
  return 180;
}

// ── Gen send serialization (mirrors _validatorQueue) ─────────────────────────
// All /gen sends share one promise-chain queue — only one sendMessage in-flight
// at a time.  FloodWaitError is caught here, honoured (sleep + retry), not
// propagated.  This prevents bursts of extractions from hitting Telegram's
// flood limiter.
let _genQueue: Promise<unknown> = Promise.resolve();
let _lastGenSendMs = 0;

// ── Validator serialization ────────────────────────────────────────────────────
// All validator sends share a single promise-chain queue so they run strictly
// one at a time.  A timestamp tracks when the last message was actually sent;
// the next call waits however many milliseconds remain of the configured gap
// before it sends — no matter how many extractions fire simultaneously.
let _validatorQueue: Promise<unknown> = Promise.resolve();
let _lastValidatorSendMs = 0;

/**
 * Send the extracted string to the configured validator bot and check for
 * ✅ (pass → send to /gen) or ❌ (fail → blacklist permanently, skip /gen).
 *
 * All sends are serialized through _validatorQueue — only one message is
 * in-flight at a time, with a strict minimum gap of validatorDelaySec between
 * sends regardless of how many extractions arrive simultaneously.
 *
 * Returns true  = passed / no validator configured / timeout (non-blocking).
 * Returns false = ❌ received; string has been added to the blacklist.
 */
async function validateWithBot(
  extracted: string,
  validatorBot: string,
  validatorPrefix: string,
  validatorDelaySec: number,
  client: TelegramClient,
): Promise<boolean> {
  // Enqueue: wait for the previous validator call to finish, then run ours.
  const result = _validatorQueue.then(() => _runValidation(extracted, validatorBot, validatorPrefix, validatorDelaySec, client));
  // Swallow rejections on the queue chain so one failure doesn't kill future calls.
  _validatorQueue = result.then(() => undefined, () => undefined);
  return result;
}

async function _runValidation(
  extracted: string,
  validatorBot: string,
  validatorPrefix: string,
  validatorDelaySec: number,
  client: TelegramClient,
): Promise<boolean> {
  try {
    // Enforce minimum gap since last send — the key fix.
    // Even if many calls queued up, each one waits its full gap before sending.
    const elapsed = Date.now() - _lastValidatorSendMs;
    const gapMs = validatorDelaySec * 1_000;
    if (elapsed < gapMs) {
      await sleep(gapMs - elapsed);
    }

    // Snapshot latest incoming message ID so we skip pre-existing messages
    let lastMsgId = 0;
    try {
      const preMsgs = await client.getMessages(validatorBot, { limit: 1 });
      const first = (preMsgs as any[])[0];
      lastMsgId = first ? Number((first as any).id ?? 0) : 0;
    } catch { /* non-fatal */ }

    const command = `${validatorPrefix} ${extracted}`;
    await client.sendMessage(validatorBot, { message: command });
    _lastValidatorSendMs = Date.now(); // record send time for next call's gap
    await logActivity("validate", `Validator → ${command}`);

    // Poll up to 15 s for ✅ or ❌ in the bot's response
    await sleep(1_500);
    const deadline = Date.now() + 15_000;

    while (Date.now() < deadline && pipelineRunning) {
      try {
        const msgs = await client.getMessages(validatorBot, { limit: 8 });
        for (const msg of (msgs as any[])) {
          const msgId = Number((msg as any).id ?? 0);
          if (msgId <= lastMsgId) continue;

          const text: string = (msg as any).text ?? (msg as any).message ?? "";

          if (text.includes("✅")) {
            await logActivity("validate", `✅ PASS — ${extracted}`);
            return true;
          }
          if (text.includes("❌")) {
            await logActivity("validate", `❌ FAIL — blacklisting ${extracted}`);
            await db
              .insert(blacklistedBinsTable)
              .values({ bin: extracted })
              .onConflictDoNothing();
            return false;
          }
        }
      } catch (pollErr) {
        logger.warn({ pollErr }, "Validator poll error (non-fatal)");
      }
      await sleep(1_000);
    }

    // Timeout — pass through so we don't block the pipeline
    await logActivity("validate", `Validator timeout for ${extracted} — passing through`);
    return true;
  } catch (err) {
    logger.warn({ err }, "validateWithBot failed — passing through");
    return true;
  }
}

async function processExtractedString(
  extracted: string,
  genBot: string,
  lineFilter: string,
  client: TelegramClient,
): Promise<void> {
  // ── Refresh filter caches (no-op if fresh) ───────────────────────────────────
  await refreshFilterCaches();

  // ── Blacklist check (6-digit prefix, in-memory) ───────────────────────────────
  const bin6 = extracted.slice(0, 6);
  if (_bannedBin6Cache.has(bin6)) {
    await logActivity("skip", `Banned prefix ${bin6} matched — skipping ${extracted}`);
    return;
  }

  // ── Paused-prefix check (in-memory) ──────────────────────────────────────────
  for (const prefix of _pausedPrefixCache) {
    if (extracted.startsWith(prefix)) {
      await logActivity("skip", `Paused prefix "${prefix}" matched — skipping ${extracted}`);
      return;
    }
  }

  // ── Validator bot check (if configured) ─────────────────────────────────────
  const [cfg] = await db.select().from(pipelineConfigsTable).limit(1);
  const validatorBot = cfg?.validatorBot?.trim() ?? "";
  const validatorPrefix = cfg?.validatorPrefix?.trim() ?? "";
  const validatorDelaySec = cfg?.validatorDelaySec ?? 5;

  if (validatorBot && validatorPrefix) {
    const passed = await validateWithBot(
      extracted,
      validatorBot,
      validatorPrefix,
      validatorDelaySec,
      client,
    );
    if (!passed) return; // ❌ — blacklisted and skipped
  }

  const prefix = extracted.slice(0, 8);

  const reserved = await db
    .insert(usedPrefixesTable)
    .values({ prefix })
    .onConflictDoNothing({ target: usedPrefixesTable.prefix })
    .returning();

  if (reserved.length === 0) {
    // ── Retry path: 8-digit prefix exhausted ────────────────────────────────
    // Derive up to 3 alternatives using 12-digit+separator extraction.
    // Only applicable when the source string contains \, |, or / separators.
    // Fresh 8-digit strings (no separators) are unaffected.
    await logActivity("skip", `Prefix ${prefix} already used — checking retry variants`);

    const variants = extractRetryVariants(extracted);

    if (variants.length === 0) {
      await logActivity("skip", `No retry variants available for ${extracted}`);
      return;
    }

    for (const variant of variants) {
      const variantReserved = await db
        .insert(usedPrefixesTable)
        .values({ prefix: variant })
        .onConflictDoNothing({ target: usedPrefixesTable.prefix })
        .returning();

      if (variantReserved.length === 0) continue; // this variant already tried

      lastExtracted = extracted;
      await logActivity("retry", `Retrying with 12-digit variant: /gen ${variant}`);
      pendingStrings++;

      try {
        await dispatchGenCommand(variant, variant, genBot, lineFilter, client);
      } catch (err) {
        logger.error({ err }, "Error during retry gen command");
        await logActivity("error", `Retry error for ${variant}: ${String(err)}`);
      } finally {
        pendingStrings = Math.max(0, pendingStrings - 1);
      }

      return; // one retry attempt per invocation; scanner will revisit later
    }

    await logActivity("skip", `All retry variants for prefix ${prefix} already exhausted`);
    return;
  }

  // ── Normal path: fresh 8-digit prefix ───────────────────────────────────────
  lastExtracted = extracted;
  await logActivity("extract", `Extracted: ${extracted}, sending: /gen ${prefix}`);
  pendingStrings++;

  try {
    await dispatchGenCommand(prefix, prefix, genBot, lineFilter, client);
  } catch (err) {
    logger.error({ err }, "Error processing extracted string");
    await logActivity("error", `Error processing ${extracted}: ${String(err)}`);
  } finally {
    pendingStrings = Math.max(0, pendingStrings - 1);
  }
}

// ── Bin Recheck Scanner ───────────────────────────────────────────────────────
//
// Separate background loop.  Reads every entry in blacklisted_bins that has
// not yet been rechecked (no row in bin_recheck_results for that bin6 prefix).
// Sends just the first 6 digits to recheckBot (no command prefix).
// ✅ → dispatch /gen directly + record pass (2 chances stored)
// ❌ → record fail; bin stays banned forever
// Old validator / main pipeline code is completely untouched.

let _recheckSendMs = 0; // last time a message was sent to recheck bot

async function _recheckDispatchGen(
  bin8: string,
  genBot: string,
  lineFilter: string,
  client: TelegramClient,
): Promise<void> {
  const command = `/gen ${bin8} 25`;
  let lastBotMsgId = 0;
  try {
    const pre = await client.getMessages(genBot, { limit: 1 });
    lastBotMsgId = Number((pre as any[])[0]?.id ?? 0);
  } catch { /* non-fatal */ }

  // Use same serialized queue + FloodWait retry as dispatchGenCommand
  await new Promise<void>((resolve, reject) => {
    _genQueue = _genQueue
      .then(async () => {
        const gap = genDelaySec * 1_000;
        const elapsed = Date.now() - _lastGenSendMs;
        if (elapsed < gap) await sleep(gap - elapsed);
        await ensureConnected(client);

        let attempt = 0;
        while (attempt < 4) {
          try {
            await client.sendMessage(genBot, { message: command });
            _lastGenSendMs = Date.now();
            resolve();
            return;
          } catch (sendErr: unknown) {
            if (isFloodWait(sendErr)) {
              const waitSec = floodWaitSeconds(sendErr);
              logger.warn({ waitSec, command }, "FloodWait on recheck /gen — sleeping");
              void logActivity("warn", `FloodWait ${waitSec}s — pausing /gen sends`).catch(() => {});
              await sleep((waitSec + 5) * 1_000);
              attempt++;
            } else {
              reject(sendErr);
              return;
            }
          }
        }
        reject(new Error(`FloodWait retries exhausted for ${command}`));
      })
      .catch(reject);
  });
  await sleep(2_500);

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline && pipelineRunning) {
    try {
      await ensureConnected(client);
      const msgs = await client.getMessages(genBot, { limit: 5 });
      for (const msg of msgs as any[]) {
        const msgId = Number((msg as any).id ?? 0);
        if (msgId <= lastBotMsgId) continue;
        let rawText: string = (msg as any)?.text ?? (msg as any)?.message ?? "";
        if ((msg as any)?.media) {
          try {
            const fd = await client.downloadMedia(msg as any, {} as any);
            const ft = fd instanceof Buffer ? fd.toString("utf-8") : typeof fd === "string" ? fd : "";
            if (ft) rawText = rawText ? `${rawText}\n${ft}` : ft;
          } catch { /* non-fatal */ }
        }
        const lines = rawText.split("\n").map(cleanLine).filter((l) => matchesLineFilter(l, lineFilter) && l.length > 0);
        if (lines.length > 0) {
          await appendLines(lines);
          await logActivity("recheck", `Recheck /gen ${bin8} → captured ${lines.length} line(s)`);
          return;
        }
      }
    } catch { /* non-fatal */ }
    await sleep(1_500);
  }
  await logActivity("recheck", `Recheck /gen ${bin8} → no response within 30s`);
}

async function runRecheckScanner(client: TelegramClient): Promise<void> {
  await sleep(8_000); // startup delay — let pipeline settle first
  logger.info("Bin recheck scanner started");

  while (pipelineRunning) {
    try {
      const [cfg] = await db.select().from(pipelineConfigsTable).limit(1);
      const recheckBot = cfg?.recheckBot?.trim() ?? "";
      const recheckDelaySec = cfg?.recheckDelaySec ?? 10;
      const genBot = cfg?.generatorBot ?? "";
      const lineFilter = cfg?.lineFilter ?? "\\d{9,}";

      if (!recheckBot || !genBot) {
        await sleep(30_000);
        continue;
      }

      // Load already-rechecked bin6 prefixes (in memory for this cycle)
      const doneRows = await db.select({ bin6: binRecheckResultsTable.bin6 }).from(binRecheckResultsTable);
      const doneSet = new Set(doneRows.map((r) => r.bin6));

      // Load all banned bins, deduplicate by bin6, skip already-rechecked
      const allBanned = await db.select().from(blacklistedBinsTable);
      const seen6 = new Set<string>();
      const toCheck = allBanned.filter((row) => {
        const b6 = row.bin.slice(0, 6);
        if (doneSet.has(b6) || seen6.has(b6)) return false;
        seen6.add(b6);
        return true;
      });

      if (toCheck.length === 0) {
        logger.info("Recheck scanner: nothing new to recheck, waiting 120s");
        await sleep(120_000);
        continue;
      }

      logger.info({ count: toCheck.length }, "Recheck scanner: starting cycle");

      for (const row of toCheck) {
        if (!pipelineRunning) break;

        const bin6 = row.bin.slice(0, 6);
        const bin8 = row.bin.slice(0, 8);

        // Enforce minimum gap between sends
        const elapsed = Date.now() - _recheckSendMs;
        const gapMs = recheckDelaySec * 1_000;
        if (elapsed < gapMs) await sleep(gapMs - elapsed);

        // Snapshot last message in recheck bot chat
        let lastMsgId = 0;
        try {
          const pre = await client.getMessages(recheckBot, { limit: 1 });
          lastMsgId = Number((pre as any[])[0]?.id ?? 0);
        } catch { /* non-fatal */ }

        // Send just the 6 digits — no command prefix
        try {
          await client.sendMessage(recheckBot, { message: bin6 });
        } catch (sendErr) {
          logger.warn({ sendErr, bin6 }, "Recheck send failed — skipping");
          continue;
        }
        _recheckSendMs = Date.now();
        await logActivity("recheck", `Recheck → ${bin6}`);

        // Poll up to 30s for "Approved" keyword
        await sleep(1_500);
        const deadline = Date.now() + 30_000;
        let result: "pass" | "fail" | "timeout" = "timeout";

        outer: while (Date.now() < deadline && pipelineRunning) {
          try {
            const msgs = await client.getMessages(recheckBot, { limit: 8 });
            for (const msg of msgs as any[]) {
              const msgId = Number((msg as any).id ?? 0);
              if (msgId <= lastMsgId) continue;
              const text: string = (msg as any).text ?? (msg as any).message ?? "";
              if (/\bApproved\b/i.test(text)) { result = "pass"; break outer; }
            }
          } catch { /* non-fatal */ }
          await sleep(1_000);
        }

        // Record result (ignore duplicate — same bin6 might race)
        await db.insert(binRecheckResultsTable).values({
          bin6,
          fullBin: row.bin,
          result,
          dispatchesSent: result === "pass" ? 1 : 0,
        }).onConflictDoNothing();

        if (result === "pass") {
          await logActivity("recheck", `✅ RECHECK PASS ${bin6} — dispatching /gen ${bin8}`);
          // Invalidate filter cache so cache doesn't still block this bin
          _filterCacheRefreshedAt = 0;
          try {
            await _recheckDispatchGen(bin8, genBot, lineFilter, client);
          } catch (dispErr) {
            logger.error({ dispErr }, "Recheck gen dispatch error");
          }
        } else {
          await logActivity("recheck", `❌ RECHECK ${result.toUpperCase()} ${bin6} — stays banned`);
        }
      }
    } catch (err) {
      logger.warn({ err }, "Recheck scanner cycle error");
      await sleep(30_000);
    }
  }

  logger.info("Bin recheck scanner stopped");
}

// ── Historical message scanner ────────────────────────────────────────────────
//
// Scans source channels for old messages with 16-digit numbers that the live
// event handler hasn't seen yet. Uses the processed_messages table to ensure
// each source message is only processed once (strict, same as prefix dedup).
// Runs in background while the pipeline is active; advances a per-channel
// cursor backward through history as recent messages are exhausted.

async function tryMarkProcessed(channelKey: string, messageId: number): Promise<boolean> {
  const inserted = await db
    .insert(processedMessagesTable)
    .values({ channelKey, messageId })
    .onConflictDoNothing()
    .returning();
  return inserted.length > 0; // true = first time seeing this message
}

// Max new messages to fully process per channel per scanner cycle.
// Keeps all channels getting fair turns — scanner returns after this many
// so the outer loop can move to the next channel immediately.
const MSGS_PER_CHANNEL_PER_CYCLE = 5;

async function scanChannelHistory(
  channelId: string,
  client: TelegramClient,
  generatorBot: string,
  lineFilter: string,
): Promise<{ processedAny: boolean; oldestMsgId: number | null; cappedEarly: boolean }> {
  const cursor = channelScanCursors.get(channelId) ?? 0;
  const params: Record<string, unknown> = { limit: 100 };
  if (cursor > 0) params["offsetId"] = cursor;

  let processedAny = false;
  let oldestMsgId: number | null = null;
  let newMsgsHandled = 0;
  let cappedEarly = false;

  try {
    for await (const msg of client.iterMessages(channelId, params as any)) {
      if (!pipelineRunning) break;

      // Yield to next channel once we've handled enough new messages this cycle
      if (newMsgsHandled >= MSGS_PER_CHANNEL_PER_CYCLE) {
        cappedEarly = true;
        break;
      }

      const msgId = Number((msg as any).id);
      const channelKey = String((msg as any).chatId ?? channelId);

      if (oldestMsgId === null || msgId < oldestMsgId) oldestMsgId = msgId;

      const isNew = await tryMarkProcessed(channelKey, msgId);
      if (!isNew) continue; // already handled by event handler or a prior scan

      const text: string = (msg as any).text ?? "";
      const matches = text.match(/\b\d{16,}\b/g);
      if (!matches || matches.length === 0) continue;

      processedAny = true;
      newMsgsHandled++;
      await logActivity("history", `Scanning old message #${msgId} from ${channelId}`);

      for (const match of matches) {
        if (!pipelineRunning) break;
        // Pause if a live message just came in — live always wins priority
        const sinceLastLive = Date.now() - lastLiveMessageAt;
        if (sinceLastLive < 30_000) {
          logger.info({ sinceLastLiveSec: Math.round(sinceLastLive / 1000) }, "Historical scanner yielding — live message recently received");
          await sleep(30_000 - sinceLastLive);
        }
        await processExtractedString(match, generatorBot, lineFilter, client);
      }
    }
  } catch (err) {
    logger.warn({ err, channelId }, "Error iterating channel history (will retry)");
  }

  return { processedAny, oldestMsgId, cappedEarly };
}

async function runHistoricalScanner(client: TelegramClient): Promise<void> {
  // Give the live event handler a moment to register before we start
  await sleep(4000);
  logger.info("Historical message scanner started");

  while (pipelineRunning) {
    try {
      const channels = await db.select().from(sourceChannelsTable);
      const [cfg] = await db.select().from(pipelineConfigsTable).limit(1);
      const generatorBot = cfg?.generatorBot ?? "@Zenithv1Bot";
      const lineFilter = cfg?.lineFilter ?? "\\d{9,}";

      let anyProcessed = false;
      let allExhausted = true; // true if every channel had nothing new in this batch

      for (const ch of channels) {
        if (!pipelineRunning) break;

        const { processedAny, oldestMsgId, cappedEarly } = await scanChannelHistory(
          ch.channelId,
          client,
          generatorBot,
          lineFilter,
        );

        if (oldestMsgId !== null) {
          // Always advance cursor to oldest seen — whether we processed or skipped
          channelScanCursors.set(ch.channelId, oldestMsgId);
          allExhausted = false;
        }
        if (processedAny || cappedEarly) {
          anyProcessed = true;
          allExhausted = false;
        }
        // If oldestMsgId === null, this channel had no messages → stay exhausted
      }

      if (allExhausted) {
        // Every channel is empty; wait before polling again
        logger.info("Historical scanner: all channels exhausted, waiting 60s");
        await sleep(60_000);
      } else if (anyProcessed) {
        // Found work — loop back quickly for next round-robin pass
        await sleep(500);
      } else {
        // All messages already processed in this pass; short wait
        await sleep(3_000);
      }
    } catch (err) {
      logger.warn({ err }, "Historical scanner cycle failed");
      await sleep(30_000);
    }
  }

  logger.info("Historical message scanner stopped");
}

// ── Junk batch cleanup ────────────────────────────────────────────────────────
//
// Before the pipeline starts, scan every in_progress batch and remove any
// lines that do not contain a 9+ digit number. This cleans up "Processing
// Your Request…" noise that may have been captured before the polling fix.
// Batches that end up with 0 lines are cancelled.

async function cleanJunkBatchLines(): Promise<void> {
  try {
    const inProgressBatches = await db
      .select()
      .from(batchesTable)
      .where(eq(batchesTable.status, "in_progress"));

    for (const batch of inProgressBatches) {
      const lines = await db
        .select()
        .from(batchLinesTable)
        .where(eq(batchLinesTable.batchId, batch.id));

      const junkIds = lines
        .filter((l) => !/\d{9,}/.test(l.content))
        .map((l) => l.id);

      if (junkIds.length === 0) continue;

      await db.delete(batchLinesTable).where(inArray(batchLinesTable.id, junkIds));

      const remaining = lines.length - junkIds.length;

      if (remaining === 0) {
        await db
          .update(batchesTable)
          .set({ status: "cancelled", lineCount: 0 })
          .where(eq(batchesTable.id, batch.id));
        await logActivity(
          "clean",
          `Batch #${batch.id} had only junk lines — cancelled (removed ${junkIds.length} lines)`,
        );
      } else {
        await db
          .update(batchesTable)
          .set({ lineCount: remaining })
          .where(eq(batchesTable.id, batch.id));
        await logActivity(
          "clean",
          `Cleaned ${junkIds.length} junk lines from batch #${batch.id} (${remaining} good lines remain)`,
        );
      }
    }
  } catch (err) {
    logger.warn({ err }, "Failed to clean junk batch lines (non-fatal)");
  }
}

// ── Pipeline control ──────────────────────────────────────────────────────────

export async function startPipeline(): Promise<void> {
  if (pipelineRunning) return;

  const [session] = await db
    .select()
    .from(telegramSessionsTable)
    .where(eq(telegramSessionsTable.role, "primary"))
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
    throw new Error("Generator bot not configured. Set it in Settings first.");
  }

  batchTarget    = config.batchSize;
  genDelaySec    = config.genDelaySec ?? 25;
  channelScanCursors.clear();

  // Restore queue + session state from DB on startup
  try {
    sendQueue = JSON.parse(config.pendingBatchQueue ?? "[]");
  } catch { sendQueue = []; }
  if (config.sessionStartedAt && config.sessionDurationSec) {
    const endMs = config.sessionStartedAt + config.sessionDurationSec * 1000;
    if (endMs > Date.now()) {
      sessionStartedAtMs = config.sessionStartedAt;
      sessionDurationMs = config.sessionDurationSec * 1000;
    } else {
      // Timer already expired — clear it so drainQueue fires immediately
      sessionStartedAtMs = null;
      sessionDurationMs = 0;
    }
  } else {
    sessionStartedAtMs = null;
    sessionDurationMs = 0;
  }
  startSessionScheduler();

  // Remove any junk lines (non-number content) from in_progress batches
  // before connecting, so the batch counter starts from a clean state.
  await cleanJunkBatchLines();

  // Re-sync lineCount from DB in case an in_progress batch survived a restart
  const [existingBatch] = await db
    .select()
    .from(batchesTable)
    .where(eq(batchesTable.status, "in_progress"))
    .orderBy(desc(batchesTable.id))
    .limit(1);

  if (existingBatch) {
    currentBatchId = existingBatch.id;
    lineCount = existingBatch.lineCount;
  } else {
    currentBatchId = null;
    lineCount = 0;
  }

  const { apiId, apiHash } = getApiCredentials();
  const plainSession = decryptSession(session.sessionString);
  monitorClient = new TelegramClient(new StringSession(plainSession), apiId, apiHash, {
    connectionRetries: 10,
    autoReconnect: true,
    retryDelay: 2000,
  });

  await monitorClient.connect();
  pipelineRunning = true;

  const channelIds = channels.map((c) => c.channelId);
  await logActivity(
    "start",
    `Pipeline started. Monitoring ${channelIds.length} channel(s): ${channelIds.join(", ")}`,
  );

  const client = monitorClient;

  // Live event handler: marks each incoming message as processed so the
  // historical scanner won't re-process it.
  client.addEventHandler(async (event: NewMessageEvent) => {
    if (!pipelineRunning) return;

    const msg = event.message;
    const channelKey = String((msg as any).chatId ?? "");
    const messageId = Number((msg as any).id ?? 0);

    // Claim this message before extracting — prevents historical scanner racing
    if (channelKey && messageId) {
      await db
        .insert(processedMessagesTable)
        .values({ channelKey, messageId })
        .onConflictDoNothing();
    }

    const text = msg?.text ?? "";
    const matches = text.match(/\b\d{16,}\b/g);

    if (matches && matches.length > 0) {
      // Mark that a fresh live message arrived — historical scanner will yield
      lastLiveMessageAt = Date.now();

      // Re-read config on each message so bot/filter changes take effect without restart
      const [cfg] = await db.select().from(pipelineConfigsTable).limit(1);
      const generatorBot = cfg?.generatorBot ?? "@Zenithv1Bot";
      const lineFilter = cfg?.lineFilter ?? "\\d{9,}";

      for (const match of matches) {
        await processExtractedString(match, generatorBot, lineFilter, client);
      }
    }
  }, new NewMessage({ chats: channelIds }));

  // Historical scanner runs in background — non-blocking
  void runHistoricalScanner(client);

  // Recheck scanner runs in background — completely separate from main pipeline
  void runRecheckScanner(client);

  // Monitor destination bot for CHARGED hits + file re-capture
  const destBotForMonitor = config?.destinationBot;
  if (destBotForMonitor) {
    startDestBotMonitor(client, destBotForMonitor);
    logger.info({ destBotForMonitor }, "Destination bot monitor started");
  }

  logger.info({ channelIds }, "Pipeline monitoring started");
}

export async function stopPipeline(): Promise<void> {
  pipelineRunning = false;
  pendingStrings = 0;
  channelScanCursors.clear();

  if (sessionSchedulerHandle) {
    clearInterval(sessionSchedulerHandle);
    sessionSchedulerHandle = null;
  }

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
