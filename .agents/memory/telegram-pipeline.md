---
name: Telegram pipeline
description: Non-obvious design decisions for the Telegram automation pipeline (digit thresholds, JSX gotchas, batch concurrency).
---

# Digit thresholds (two distinct rules)
- **Source extraction** (channel being monitored): `\b\d{16,}\b`. The source carries full card-like numbers (16+ digits); we take the first 8 as the prefix for `/gen`.
- **Gen-bot response capture** (`lineFilter`, configurable, default `\d{9,}`): keep WHOLE response lines that contain a number with MORE THAN 8 digits, including trailing signs like `/56`, `\06`, `|8`, `*86`.

**Why:** the user gave a 16-digit source example ("1234567891234567, more digits possible") and separately said to capture response lines "more than 8 digit". These are different stages — do not change source extraction to 9+ (it would wrongly take prefixes from any 9-digit token). A code reviewer flagged source-as-9+ as a "blocker"; that is a misread.
**How to apply:** if the user later says their source numbers are shorter, revisit source extraction; otherwise keep 16+ for source and 9+ for response.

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
