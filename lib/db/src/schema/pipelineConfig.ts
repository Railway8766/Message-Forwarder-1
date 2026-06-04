import { pgTable, text, serial, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const pipelineConfigsTable = pgTable("pipeline_configs", {
  id: serial("id").primaryKey(),
  sourceChannel: text("source_channel").notNull().default(""),
  generatorBot: text("generator_bot").notNull().default("@Zenithv1Bot"),
  destinationBot: text("destination_bot").notNull().default(""),
  batchSize: integer("batch_size").notNull().default(400),
  lineFilter: text("line_filter").notNull().default("\\d{9,}"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertPipelineConfigSchema = createInsertSchema(pipelineConfigsTable).omit({ id: true, updatedAt: true });
export type InsertPipelineConfig = z.infer<typeof insertPipelineConfigSchema>;
export type PipelineConfig = typeof pipelineConfigsTable.$inferSelect;
