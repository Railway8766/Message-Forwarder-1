import { pgTable, text, serial, timestamp } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const usedPrefixesTable = pgTable("used_prefixes", {
  id: serial("id").primaryKey(),
  prefix: text("prefix").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertUsedPrefixSchema = createInsertSchema(usedPrefixesTable).omit({ id: true, createdAt: true });
export type InsertUsedPrefix = z.infer<typeof insertUsedPrefixSchema>;
export type UsedPrefix = typeof usedPrefixesTable.$inferSelect;
