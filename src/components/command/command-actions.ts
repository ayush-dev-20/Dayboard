import { createAutomation } from "@/actions/automations";
import { createCanvas } from "@/actions/canvases";
import { createTemplate } from "@/actions/templates";
import { BLANK_AUTOMATION } from "@/components/automations/new-automation-button";

// The client functions a command can name (V3 feature 11 §2): "new canvas", "new template", "new automation". Each calls
// the same action as its page's own button and answers with where to go, or a plain message. Nothing is built from a string.

export type CreateOutcome = { ok: true; href: string } | { ok: false; message: string };

export async function createAndOpen(
  kind: "new-canvas" | "new-template" | "new-automation",
): Promise<CreateOutcome> {
  try {
    if (kind === "new-canvas") {
      const r = await createCanvas({});
      return r.ok
        ? { ok: true, href: `/canvases/${r.data.id}` }
        : { ok: false, message: r.error.message };
    }
    if (kind === "new-template") {
      const r = await createTemplate({});
      return r.ok
        ? { ok: true, href: `/templates/${r.data.id}` }
        : { ok: false, message: r.error.message };
    }
    const r = await createAutomation(BLANK_AUTOMATION);
    return r.ok
      ? { ok: true, href: `/automations/${r.data.id}` }
      : { ok: false, message: r.error.message };
  } catch {
    return { ok: false, message: "That didn't work. Try again." };
  }
}
