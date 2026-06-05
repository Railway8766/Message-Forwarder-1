import { pgTable, serial, integer, text, timestamp } from "drizzle-orm/pg-core";

export const checkerSlotsTable = pgTable("checker_slots", {
  id: serial("id").primaryKey(),
  slotId: integer("slot_id").notNull().unique(),
  name: text("name").notNull().default("Worker"),
  proxyServer: text("proxy_server"),
  proxyUsername: text("proxy_username"),
  proxyPassword: text("proxy_password"),
  enabled: text("enabled").notNull().default("yes"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const checkerSessionsTable = pgTable("checker_sessions", {
  id: serial("id").primaryKey(),
  slotId: integer("slot_id").notNull(),
  batchId: integer("batch_id"),
  status: text("status").notNull().default("pending"),
  livesCount: integer("lives_count").notNull().default(0),
  diesCount: integer("dies_count").notNull().default(0),
  unknownCount: integer("unknown_count").notNull().default(0),
  totalCount: integer("total_count").notNull().default(0),
  checkedCount: integer("checked_count").notNull().default(0),
  livesData: text("lives_data").notNull().default("[]"),
  errorMessage: text("error_message"),
  startedAt: timestamp("started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const proxyPoolTable = pgTable("proxy_pool", {
  id: serial("id").primaryKey(),
  label: text("label").notNull(),
  server: text("server").notNull(),
  username: text("username"),
  password: text("password"),
  active: text("active").notNull().default("yes"),
  failCount: integer("fail_count").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type CheckerSlot = typeof checkerSlotsTable.$inferSelect;
export type CheckerSession = typeof checkerSessionsTable.$inferSelect;
export type ProxyPoolEntry = typeof proxyPoolTable.$inferSelect;
