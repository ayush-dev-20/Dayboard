import { aiRoute, jsonOk, openGate } from "@/lib/ai/gate";
import { suggestMemoriesRequestSchema } from "@/lib/validations/memory";
import { suggestFromNote } from "@/modules/memory/suggest";

export const dynamic = "force-dynamic";

// V3 feature 10 §4: "Suggest memories from this note". One AI action; writes SUGGESTED rows only, never an approved memory.
export async function POST(request: Request) {
  return aiRoute(async () => {
    const { ctx, input } = await openGate(request, "MEMORY_SUGGEST", suggestMemoriesRequestSchema);
    return jsonOk(await suggestFromNote(ctx.user.id, input.noteId));
  });
}
