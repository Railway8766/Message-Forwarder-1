import { pgTable, text, integer, serial, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const processedMessagesTable = pgTable(
  "processed_messages",
  {
    id: serial("id").primaryKey(),
    channelKey: text("channel_key").notNull(),
    messageId: integer("message_id").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("processed_messages_uniq").on(table.channelKey, table.messageId),
  ],
);

export type ProcessedMessage = typeof processedMessagesTable.$inferSelect;
