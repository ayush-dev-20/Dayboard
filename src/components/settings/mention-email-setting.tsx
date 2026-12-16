"use client";

import { useState } from "react";
import { toast } from "sonner";
import { updatePreferences } from "@/actions/settings";
import { Switch } from "@/components/ui/switch";
import { SettingsRow } from "./settings-ui";

/** "Email me when I'm mentioned" (V3 feature 06 §4): off by default. The email names the person and the kind of item only. */
export function MentionEmailSetting({ initial }: { initial: boolean }) {
  const [enabled, setEnabled] = useState(initial);

  async function change(next: boolean) {
    setEnabled(next);
    const result = await updatePreferences({ emailOnMention: next });
    if (!result.ok) {
      setEnabled(!next);
      toast.error(result.error.message);
    }
  }

  return (
    <SettingsRow
      title="Email me when I'm mentioned"
      description="When someone mentions you in a comment. The email says who and what kind of item, never the comment or its title. At most one every 10 minutes."
    >
      <Switch checked={enabled} onCheckedChange={change} aria-label="Email me when I'm mentioned" />
    </SettingsRow>
  );
}
