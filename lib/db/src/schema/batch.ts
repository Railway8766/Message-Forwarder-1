import { pgTable, text, serial, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const batchesTable = pgTable("batches", {
  id: serial("id").primaryKey(),
  status: text("status").notNull().default("pending"),
  lineCount: integer("line_count").notNull().default(0),
  fileUrl: text("file_url"),
  source: text("source").notNull().default("pipeline"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
});

export const batchLinesTable = pgTable("batch_lines", {
  id: serial("id").primaryKey(),
  batchId: integer("batch_id").notNull(),
  content: text("content").notNull(),
  sortOrder: integer("sort_order"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertBatchSchema = createInsertSchema(batchesTable).omit({ id: true, createdAt: true });
export const insertBatchLineSchema = createInsertSchema(batchLinesTable).omit({ id: true, createdAt: true });
export type InsertBatch = z.infer<typeof insertBatchSchema>;
export type InsertBatchLine = z.infer<typeof insertBatchLineSchema>;
export type Batch = typeof batchesTable.$inferSelect;
export type BatchLine = typeof batchLinesTable.$inferSelect;
