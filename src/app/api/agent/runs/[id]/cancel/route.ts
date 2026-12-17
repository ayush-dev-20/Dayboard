import { aiRoute, jsonOk } from "@/lib/ai/gate";
import { AppError } from "@/lib/errors";
import { requireUser } from "@/lib/session";
import { idSchema } from "@/lib/validations/tasks";
import { cancelRun } from "@/modules/agents/service";

export const dynamic = "force-dynamic";

// Stop (V3 feature 09 §5). Works at any time; a run waiting for approval is rejected. Nothing staged is applied.
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  return aiRoute(async () => {
    const user = await requireUser();
    const { id } = await context.params;
    const runId = idSchema.safeParse(id);
    if (!runId.success) throw new AppError("NOT_FOUND");
    await cancelRun(user.id, runId.data);
    return jsonOk({ ok: true });
  });
}
