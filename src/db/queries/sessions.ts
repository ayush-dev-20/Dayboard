import "server-only";
import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { session } from "@/db/schema";

// Sessions are read straight from the table, always scoped to the signed-in user (the list on the account page is in
// `modules/account/devices.ts`).

/** The token is needed once, server-side, to revoke. It is looked up by id AND owner. */
export async function findUserSessionToken(
  userId: string,
  sessionId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ token: session.token })
    .from(session)
    .where(and(eq(session.id, sessionId), eq(session.userId, userId)))
    .limit(1);
  return row?.token ?? null;
}
