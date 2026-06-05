import { pgTable, text, serial, timestamp } from "drizzle-orm/pg-core";

export const blacklistedBinsTable = pgTable("blacklisted_bins", {
  id: serial("id").primaryKey(),
  bin: text("bin").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type BlacklistedBin = typeof blacklistedBinsTable.$inferSelect;
