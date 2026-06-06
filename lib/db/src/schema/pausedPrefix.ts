import { pgTable, text, serial, timestamp } from "drizzle-orm/pg-core";

export const pausedPrefixesTable = pgTable("paused_prefixes", {
  id: serial("id").primaryKey(),
  prefix: text("prefix").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type PausedPrefix = typeof pausedPrefixesTable.$inferSelect;
