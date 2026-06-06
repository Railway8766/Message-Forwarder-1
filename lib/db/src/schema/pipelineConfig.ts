import { pgTable, text, serial, timestamp, integer, real, bigint, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const pipelineConfigsTable = pgTable("pipeline_configs", {
  id: serial("id").primaryKey(),
  sourceChannel: text("source_channel").notNull().default(""),
  generatorBot: text("generator_bot").notNull().default("@Zenithv1Bot"),
  destinationBot: text("destination_bot").notNull().default(""),
  batchSize: integer("batch_size").notNull().default(500),
  lineFilter: text("line_filter").notNull().default("\\d{9,}"),
  navClickPath: text("nav_click_path").notNull().default("[0,1,0,3,0]"),
  navPathLabels: text("nav_path_labels").notNull().default('["STRIKE — Check Cards","Other Gates","Stripe","User SK Tools","SK $1 + Refund"]'),
  filesPerNav: integer("files_per_nav").notNull().default(2),
  // Re-capture keywords (JSON array of strings)
  recaptureKeywords: text("recapture_keywords").notNull().default("[]"),
  genDelaySec: integer("gen_delay_sec").notNull().default(25),
  // Session queue settings
  couponsPerSecond: real("coupons_per_second").notNull().default(1.0),
  sessionCooldownSec: integer("session_cooldown_sec").notNull().default(120),
  pendingBatchQueue: text("pending_batch_queue").notNull().default("[]"),
  sessionStartedAt: bigint("session_started_at", { mode: "number" }),
  sessionDurationSec: integer("session_duration_sec").notNull().default(0),
  // Batch dispatch toggles
  sendBatchToBot: boolean("send_batch_to_bot").notNull().default(true),
  autoQueueChecker: boolean("auto_queue_checker").notNull().default(true),
  // Validator bot (runs between extraction and /gen)
  validatorBot: text("validator_bot").notNull().default(""),
  validatorPrefix: text("validator_prefix").notNull().default(""),
  validatorDelaySec: integer("validator_delay_sec").notNull().default(5),
  // Recheck bot (re-checks banned bins; sends first 6 digits, no prefix)
  recheckBot: text("recheck_bot").notNull().default(""),
  recheckDelaySec: integer("recheck_delay_sec").notNull().default(10),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertPipelineConfigSchema = createInsertSchema(pipelineConfigsTable).omit({ id: true, updatedAt: true });
export type InsertPipelineConfig = z.infer<typeof insertPipelineConfigSchema>;
export type PipelineConfig = typeof pipelineConfigsTable.$inferSelect;
