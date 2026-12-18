"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { createAutomation } from "@/actions/automations";
import { Button } from "@/components/ui/button";

// "New automation" makes a saved, switched-off automation with the smallest valid shape and opens it in the builder, so every
// automation has an id from the first moment. The worked example is the one in the empty state (V3 feature 08 §7).
export const BLANK_AUTOMATION = {
  name: "New automation",
  definition: {
    trigger: { type: "task.completed", config: {} },
    conditions: [],
    actions: [{ type: "notify", config: {}, requireApproval: false }],
  },
};
const EXAMPLE = {
  name: "Review note when I complete a task",
  definition: {
    trigger: { type: "task.completed", config: {} },
    conditions: [],
    actions: [
      {
        type: "create_note",
        config: { title: "Review: {{task.title}}", useSubjectProject: true, linkToSubject: true },
        requireApproval: false,
      },
    ],
  },
};

export function NewAutomationButton({
  example = false,
  variant = "primary",
}: {
  example?: boolean;
  variant?: "primary" | "secondary";
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);

  async function create() {
    setPending(true);
    const result = await createAutomation(example ? EXAMPLE : BLANK_AUTOMATION);
    setPending(false);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    router.push(`/automations/${result.data.id}`);
  }

  return (
    <Button variant={variant} onClick={create} disabled={pending}>
      {example ? null : <Plus strokeWidth={1.5} aria-hidden />}
      {example ? "Add the example (turned off)" : "New automation"}
    </Button>
  );
}
