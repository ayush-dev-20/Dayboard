import "server-only";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, count, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db/client";
import { auditLog, mcpTokens, userPreferences } from "@/db/schema";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { uuidv7 } from "@/lib/ids";
import { TOOL_SCOPES, type ToolScope } from "../tools/types";

// Personal access tokens for external AI tools (V3 feature 09 §7A, docs/decisions/0025). The secret is 256 random bits shown once;
// only its SHA-256 is stored; it is compared in constant time on every request; and it never reaches a log, an audit row or an error.

export const TOKEN_PREFIX = "dbk_";
export const MAX_LIVE_TOKENS = 5;
export const DEFAULT_TTL_DAYS = 90;
export const MAX_TTL_DAYS = 365;

/** What a token may be given. Journal and calendar text is the most personal, so they are offered but never on by default. */
export const GRANTABLE_SCOPES = [
  "tasks:read",
  "notes:read",
  "tasks:stage",
  "notes:stage",
  "comments:stage",
  "journal:read",
  "calendar:read",
  "memories:read",
] as const satisfies readonly ToolScope[];
export const DEFAULT_SCOPES: ToolScope[] = [
  "tasks:read",
  "notes:read",
  "tasks:stage",
  "notes:stage",
];

export const SCOPE_TEXT: Record<(typeof GRANTABLE_SCOPES)[number], string> = {
  "tasks:read": "Read tasks and projects",
  "notes:read": "Read notes",
  "tasks:stage": "Propose task changes",
  "notes:stage": "Propose new notes and archiving notes",
  "comments:stage": "Propose comments",
  "journal:read": "Read journal entries",
  "calendar:read": "Read calendar events",
  "memories:read": "Read the memories you chose to keep",
};

export const hashSecret = (secret: string) => createHash("sha256").update(secret).digest("hex");

export function makeSecret(): { secret: string; prefix: string } {
  const secret = `${TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { secret, prefix: secret.slice(0, 8) };
}

export type TokenInfo = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  status: "ACTIVE" | "EXPIRED" | "REVOKED";
};

const statusOf = (
  t: { revokedAt: Date | null; expiresAt: Date },
  now: Date,
): TokenInfo["status"] =>
  t.revokedAt ? "REVOKED" : t.expiresAt.getTime() <= now.getTime() ? "EXPIRED" : "ACTIVE";

const toInfo = (t: typeof mcpTokens.$inferSelect, now = new Date()): TokenInfo => ({
  id: t.id,
  name: t.name,
  prefix: t.prefix,
  scopes: t.scopes,
  createdAt: t.createdAt.toISOString(),
  lastUsedAt: t.lastUsedAt?.toISOString() ?? null,
  expiresAt: t.expiresAt.toISOString(),
  revokedAt: t.revokedAt?.toISOString() ?? null,
  status: statusOf(t, now),
});

export async function listTokens(userId: string): Promise<TokenInfo[]> {
  const rows = await db
    .select()
    .from(mcpTokens)
    .where(eq(mcpTokens.userId, userId))
    .orderBy(mcpTokens.createdAt);
  return rows.map((r) => toInfo(r)).reverse();
}

async function audit(userId: string, tokenId: string, event: string, summary: string) {
  await db
    .insert(auditLog)
    .values({
      userId,
      source: "MCP",
      action: `mcp.token.${event}`,
      entityRefs: [],
      proposalId: `mcp-token:${tokenId}:${event}`,
      summary,
    })
    .onConflictDoNothing();
}

/** Makes a token. The secret is in the result once and nowhere else. */
export async function createToken(
  userId: string,
  input: { name: string; scopes: string[]; expiresInDays?: number },
): Promise<{ token: TokenInfo; secret: string }> {
  if (!env.mcpEnabled) throw new AppError("NOT_FOUND");
  const [prefs] = await db
    .select({ on: userPreferences.mcpEnabled })
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId));
  if (!prefs?.on) {
    throw new AppError("VALIDATION_ERROR", "Turn on “Allow other AI tools to use Dayboard” first.");
  }
  const scopes = [...new Set(input.scopes)].filter((s): s is ToolScope =>
    (GRANTABLE_SCOPES as readonly string[]).includes(s),
  );
  if (scopes.length === 0 || scopes.length !== new Set(input.scopes).size) {
    throw new AppError("VALIDATION_ERROR", "Choose what this token may do.");
  }
  const days = Math.min(Math.max(input.expiresInDays ?? DEFAULT_TTL_DAYS, 1), MAX_TTL_DAYS);
  const now = new Date();
  const [live] = await db
    .select({ n: count() })
    .from(mcpTokens)
    .where(
      and(eq(mcpTokens.userId, userId), isNull(mcpTokens.revokedAt), gt(mcpTokens.expiresAt, now)),
    );
  if ((live?.n ?? 0) >= MAX_LIVE_TOKENS) {
    throw new AppError(
      "VALIDATION_ERROR",
      `You can have ${MAX_LIVE_TOKENS} tokens at a time. Revoke one first.`,
    );
  }
  const { secret, prefix } = makeSecret();
  const [row] = await db
    .insert(mcpTokens)
    .values({
      id: uuidv7(),
      userId,
      name: input.name.trim(),
      tokenHash: hashSecret(secret),
      prefix,
      scopes,
      expiresAt: new Date(now.getTime() + days * 86_400_000),
    })
    .returning();
  await audit(userId, row!.id, "created", "Made a personal access token");
  return { token: toInfo(row!, now), secret };
}

export async function revokeToken(userId: string, id: string): Promise<void> {
  const [row] = await db
    .update(mcpTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(mcpTokens.id, id), eq(mcpTokens.userId, userId), isNull(mcpTokens.revokedAt)))
    .returning({ id: mcpTokens.id });
  if (row) await audit(userId, id, "revoked", "Revoked a personal access token");
  else {
    const [exists] = await db
      .select({ id: mcpTokens.id })
      .from(mcpTokens)
      .where(and(eq(mcpTokens.id, id), eq(mcpTokens.userId, userId)));
    if (!exists) throw new AppError("NOT_FOUND");
  }
}

/** Switching MCP off, signing out everywhere and deleting an account all end every token at once. */
export async function revokeAllTokens(userId: string): Promise<number> {
  const rows = await db
    .update(mcpTokens)
    .set({ revokedAt: new Date() })
    .where(and(eq(mcpTokens.userId, userId), isNull(mcpTokens.revokedAt)))
    .returning({ id: mcpTokens.id });
  for (const r of rows) await audit(userId, r.id, "revoked", "Revoked a personal access token");
  return rows.length;
}

export type Authenticated = {
  userId: string;
  tokenId: string;
  tokenName: string;
  scopes: ReadonlySet<ToolScope>;
};

/**
 * Who a request is, from its `Authorization: Bearer` header. Null for anything wrong, with no hint why (a missing, wrong,
 * expired or revoked token, MCP off for the person): the caller answers 401 without detail.
 */
export async function authenticate(header: string | null): Promise<Authenticated | null> {
  const match = /^Bearer\s+(\S{20,200})$/.exec(header ?? "");
  if (!match) return null;
  const secret = match[1]!;
  if (!secret.startsWith(TOKEN_PREFIX)) return null;
  const hash = hashSecret(secret);
  const [row] = await db
    .select({ token: mcpTokens, on: userPreferences.mcpEnabled })
    .from(mcpTokens)
    .innerJoin(userPreferences, eq(userPreferences.userId, mcpTokens.userId))
    .where(eq(mcpTokens.tokenHash, hash))
    .limit(1);
  if (!row) return null;
  // The lookup already matched; the constant-time comparison keeps the check from depending on where the strings first differ.
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(row.token.tokenHash, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  const now = new Date();
  if (statusOf(row.token, now) !== "ACTIVE" || !row.on) return null;

  const first = row.token.lastUsedAt === null;
  await db.update(mcpTokens).set({ lastUsedAt: now }).where(eq(mcpTokens.id, row.token.id));
  if (first)
    await audit(
      row.token.userId,
      row.token.id,
      "first-use",
      "A personal access token was used for the first time",
    );
  return {
    userId: row.token.userId,
    tokenId: row.token.id,
    tokenName: row.token.name,
    scopes: new Set(
      row.token.scopes.filter((s): s is ToolScope =>
        (TOOL_SCOPES as readonly string[]).includes(s),
      ),
    ),
  };
}
