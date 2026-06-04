---
name: Telegram pipeline
description: Non-obvious design decisions for the Telegram automation pipeline (digit thresholds, JSX gotchas, batch concurrency).
---

# Digit thresholds (two distinct rules)
- **Source extraction** (channel being monitored): `\b\d{16,}\b`. The source carries full card-like numbers (16+ digits); we take the first 8 as the prefix for `/gen`.
- **Gen-bot response capture** (`lineFilter`, configurable, default `\d{9,}`): keep WHOLE response lines that contain a number with MORE THAN 8 digits, including trailing signs like `/56`, `\06`, `|8`, `*86`.

**Why:** the user gave a 16-digit source example ("1234567891234567, more digits possible") and separately said to capture response lines "more than 8 digit". These are different stages — do not change source extraction to 9+ (it would wrongly take prefixes from any 9-digit token). A code reviewer flagged source-as-9+ as a "blocker"; that is a misread.
**How to apply:** if the user later says their source numbers are shorter, revisit source extraction; otherwise keep 16+ for source and 9+ for response.

# Gen bot response: polling not event-based
- Some gen bots send "Processing..." as a new message then EDIT it with results.
- NewMessage events do NOT fire on edits. Solution: poll client.getMessages() instead.
- Snapshot lastBotMsgId before sending /gen <prefix>; only accept replies with ID > that.
- getMessages() always reflects the current (edited) text; no separate MessageEdited handling needed.
- Timeout 30s; on timeout, roll back prefix in usedPrefixesTable so it can be retried.

# Historical message scanner
- `processed_messages` table: UNIQUE (channel_key, message_id). Both the live event handler and the background historical scanner insert here via ON CONFLICT DO NOTHING before processing.
- Scanner runs in background after pipeline start (4s delay). Fetches 200 messages per channel per cycle, newest first. Advances a per-channel in-memory cursor (offsetId) backward through history when a full batch is already processed.
- Pace: 2s delay between each processed historical message. 10s between scan cycles with new content; 120s when all channels are exhausted.
- Cursors are cleared on pipeline stop/start, so each run begins from the newest messages.

# Multi-channel support
- Channels stored in `source_channels` table. Pipeline reads all rows at start, adds one event handler with all channelIds. Channel add/remove requires pipeline restart to take effect.
- Generator bot and lineFilter are re-read from DB on every source message — changes in Settings take effect without restarting the pipeline.
- `source_channel` column still exists on `pipeline_configs` as a legacy unused field (kept to avoid DROP COLUMN migration).

# Session import
- `POST /telegram/auth/import` accepts a raw GramJS StringSession string, validates via `client.getMe()`, then stores encrypted. Login page has Phone/OTP vs Session String toggle.

# Prefix dedup (strict, never reuse)
- `used_prefixes` table, UNIQUE on `prefix`. Reserve atomically with `INSERT ... ON CONFLICT DO NOTHING ... RETURNING` BEFORE sending `/gen`; empty return = already used → skip.
- Released only on send-failure (catch). Kept on timeout (command was delivered).

# Batch concurrency
- Whole pipeline is one Node process → use an in-process promise-chain mutex (`withBatchLock`, non-reentrant) to serialize append/shuffle/finalize.
- Shuffle = delete + re-insert in shuffled order (Fisher-Yates); MUST run under the lock with `currentBatchId` nulled first, else concurrent appends get dropped.
- Send state machine: `in_progress → sending → sent`; rollback to `ready` only `WHERE status='sending'` (never clobber a delivered `sent` batch). `client.disconnect()` goes in a `finally` and swallows errors so a post-send disconnect failure can't trigger a duplicate resend.

# JSX gotcha
- Never put `{16,}` literals or backtick template literals containing `{}` in JSX text — Babel/Vite throw a parse error (`settings.tsx`). Use a plain JS string expression: `{"... \\d{16,} ..."}`.
