import { pgTable, text, serial, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const couponCheckQueueTable = pgTable("coupon_check_queue", {
  id: serial("id").primaryKey(),
  batchId: integer("batch_id").notNull().unique(),
  status: text("status").notNull().default("pending"),
  queuedAt: timestamp("queued_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  errorMsg: text("error_msg"),
});

export const insertCouponCheckQueueSchema = createInsertSchema(couponCheckQueueTable).omit({ id: true, queuedAt: true });
export type InsertCouponCheckQueue = z.infer<typeof insertCouponCheckQueueSchema>;
export type CouponCheckQueueItem = typeof couponCheckQueueTable.$inferSelect;
