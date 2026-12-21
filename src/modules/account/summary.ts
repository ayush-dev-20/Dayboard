import "server-only";
import { and, count, desc, eq, gte } from "drizzle-orm";
import { db } from "@/db/client";
import { aiUsage, userPreferences } from "@/db/schema";

// The AI summary on the account page (V3 feature 12 §4): how much was used this month, and whether agents are on. The
// settings themselves stay in Settings → AI.

export type AiSummary = {
  usage: { feature: string; requests: number }[];
  agentEnabled: boolean;
  mcpEnabled: boolean;
};

export async function getAiSummary(userId: string, now: Date = new Date()): Promise<AiSummary> {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const [usage, [prefs]] = await Promise.all([
    db
      .select({ feature: aiUsage.feature, requests: count() })
      .from(aiUsage)
      .where(and(eq(aiUsage.userId, userId), gte(aiUsage.createdAt, monthStart)))
      .groupBy(aiUsage.feature)
      .orderBy(desc(count())),
    db
      .select({
        agentEnabled: userPreferences.agentEnabled,
        mcpEnabled: userPreferences.mcpEnabled,
      })
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId)),
  ]);
  return {
    usage,
    agentEnabled: prefs?.agentEnabled ?? true,
    mcpEnabled: prefs?.mcpEnabled ?? false,
  };
}
