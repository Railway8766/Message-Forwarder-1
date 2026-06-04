import { pgTable, text, serial, timestamp } from "drizzle-orm/pg-core";

export const sourceChannelsTable = pgTable("source_channels", {
  id: serial("id").primaryKey(),
  channelId: text("channel_id").notNull().unique(),
  label: text("label"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type SourceChannel = typeof sourceChannelsTable.$inferSelect;
