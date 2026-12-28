import { endpoint } from "@uri/typed-api";
import { z } from "zod/v4";

const eventCountSchema = z.number().int().min(1).max(1_000_000);

export const apiDefinition = {
  sendEvent: endpoint({
    authRequired: false,
    input: z.object({
      token: z.string(),
      userId: z.string().optional(),
      eventName: z.string(),
      count: eventCountSchema.optional(),
    }),
    output: z.object({}),
  }),
  sendEvents: endpoint({
    authRequired: false,
    input: z.object({
      token: z.string(),
      events: z.array(
        z.object({
          eventName: z.string(),
          userId: z.string().optional(),
          count: eventCountSchema.optional(),
        }),
      ).min(1).max(500),
    }),
    output: z.object({}),
  }),
  getAnomalies: endpoint({
    authRequired: false,
    input: z.object({
      token: z.string(),
    }),
    output: z.object({
      anomalies: z.array(
        z.object({
          projectId: z.string(),
          eventName: z.string(),
          bucket: z.string(),
          expected: z.number(),
          actual: z.number(),
          zScore: z.number(),
          detectedAt: z.string(),
          metric: z.enum([
            "totalCount",
            "userSpike",
            "percentageSpike",
            "percentageDrop",
            "conversionDrop",
          ]),
          userId: z.string().optional(),
        }),
      ),
    }),
  }),
  getEventCounts: endpoint({
    authRequired: false,
    input: z.object({
      token: z.string(),
    }),
    output: z.object({
      events: z.record(
        z.string(),
        z.array(z.object({ bucket: z.string(), count: z.number() })),
      ),
    }),
  }),
  sendTestAnomaly: endpoint({
    authRequired: false,
    input: z.object({
      token: z.string().min(1),
    }),
    output: z.object({
      ok: z.boolean(),
      sentTo: z.string(),
    }),
  }),
} as const;

export type Api = typeof apiDefinition;
