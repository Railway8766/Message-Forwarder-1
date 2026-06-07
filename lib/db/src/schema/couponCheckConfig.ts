import { pgTable, text, serial, timestamp, integer, real, bigint } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const couponCheckConfigsTable = pgTable("coupon_check_configs", {
  id: serial("id").primaryKey(),
  couponCheckBot: text("coupon_check_bot").notNull().default(""),
  navClickPath: text("nav_click_path").notNull().default("[]"),
  navPathLabels: text("nav_path_labels").notNull().default("[]"),
  couponsPerSec: real("coupons_per_sec").notNull().default(0.75),
  cooldownSec: integer("cooldown_sec").notNull().default(60),
  pendingQueue: text("pending_queue").notNull().default("[]"),
  sessionStartedAt: bigint("session_started_at", { mode: "number" }),
  sessionDurationSec: integer("session_duration_sec").notNull().default(0),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertCouponCheckConfigSchema = createInsertSchema(couponCheckConfigsTable).omit({ id: true, updatedAt: true });
export type InsertCouponCheckConfig = z.infer<typeof insertCouponCheckConfigSchema>;
export type CouponCheckConfig = typeof couponCheckConfigsTable.$inferSelect;
