"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, type ActionResult } from "@/lib/actions";
import { requireUser } from "@/lib/session";
import {
  createToken,
  GRANTABLE_SCOPES,
  MAX_TTL_DAYS,
  revokeToken,
} from "@/modules/agents/mcp/tokens";

const createSchema = z.strictObject({
  name: z.string().trim().min(1, "Give the token a name.").max(60),
  scopes: z.array(z.enum(GRANTABLE_SCOPES)).min(1, "Choose what this token may do.").max(8),
  expiresInDays: z.number().int().min(1).max(MAX_TTL_DAYS).optional(),
});

/** Makes a token. The secret is returned here once and never again. */
export async function createMcpToken(
  input: unknown,
): Promise<ActionResult<{ id: string; secret: string }>> {
  return runAction("mcp.createToken", async () => {
    const user = await requireUser();
    const values = createSchema.parse(input);
    const { token, secret } = await createToken(user.id, values);
    revalidatePath("/settings/connections");
    return { id: token.id, secret };
  });
}

export async function revokeMcpToken(input: unknown): Promise<ActionResult> {
  return runAction("mcp.revokeToken", async () => {
    const user = await requireUser();
    const { id } = z.strictObject({ id: z.string().uuid() }).parse(input);
    await revokeToken(user.id, id);
    revalidatePath("/settings/connections");
  });
}
