import { pgTable, text, serial, timestamp, integer } from "drizzle-orm/pg-core";

export const hitsTable = pgTable("hits", {
  id: serial("id").primaryKey(),
  rawMessage: text("raw_message").notNull(),
  extractedLines: text("extracted_lines").notNull().default("[]"),
  sourceMessageId: integer("source_message_id"),
  dismissed: text("dismissed").notNull().default("no"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type Hit = typeof hitsTable.$inferSelect;
