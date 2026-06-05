import { pgTable, serial, integer, timestamp } from "drizzle-orm/pg-core";

export const scannedBotFilesTable = pgTable("scanned_bot_files", {
  id: serial("id").primaryKey(),
  messageId: integer("message_id").notNull().unique(),
  scannedAt: timestamp("scanned_at", { withTimezone: true }).notNull().defaultNow(),
});

export type ScannedBotFile = typeof scannedBotFilesTable.$inferSelect;
