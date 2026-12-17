import { aiRoute, jsonOk } from "@/lib/ai/gate";
import { AppError } from "@/lib/errors";
import { requireUser } from "@/lib/session";
import { idSchema } from "@/lib/validations/tasks";
import { runQuerySchema } from "@/lib/validations/agents";
import { getRunSnapshot } from "@/modules/agents/queries";

export const dynamic = "force-dynamic";

// The timeline (V3 feature 09 §6): the run, the steps after `?after=`, and its plans. Owner only: anyone else's run is NOT_FOUND.
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  return aiRoute(async () => {
    const user = await requireUser();
    const { id } = await context.params;
    const runId = idSchema.safeParse(id);
    if (!runId.success) throw new AppError("NOT_FOUND");
    const { after } = runQuerySchema.parse(Object.fromEntries(new URL(request.url).searchParams));
    const snapshot = await getRunSnapshot(user.id, runId.data, after);
    if (!snapshot) throw new AppError("NOT_FOUND");
    return jsonOk(snapshot);
  });
}
