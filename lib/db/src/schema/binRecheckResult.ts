import { pgTable, text, serial, integer, timestamp } from "drizzle-orm/pg-core";

export const binRecheckResultsTable = pgTable("bin_recheck_results", {
  id: serial("id").primaryKey(),
  bin6: text("bin6").notNull().unique(),
  fullBin: text("full_bin").notNull(),
  result: text("result").notNull(),
  dispatchesSent: integer("dispatches_sent").notNull().default(0),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
});

export type BinRecheckResult = typeof binRecheckResultsTable.$inferSelect;
