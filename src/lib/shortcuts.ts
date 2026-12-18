/** True when a key press is going into something the person is typing in. Single-key shortcuts must ignore it. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  const role = target.getAttribute("role");
  return role === "textbox" || role === "combobox" || role === "searchbox";
}

export const FOCUS_ADD_EVENT = "dayboard:focus-add";

/**
 * The single-key shortcuts, in one place: `AppShortcuts` binds them and the command menu displays them, so a test can
 * prove the two agree (V3 feature 11 §3). `label` is what a row shows; `key` is `KeyboardEvent.key` lower-cased.
 */
export const SINGLE_KEY_SHORTCUTS = {
  "new-task": { key: "n", shift: false, label: "N" },
  "new-todo": { key: "t", shift: false, label: "T" },
  "new-note": { key: "n", shift: true, label: "⇧N" },
  "capture-to-inbox": { key: "c", shift: false, label: "C" },
  "record-voice-capture": { key: "v", shift: false, label: "V" },
} as const;

export type SingleKeyShortcutId = keyof typeof SINGLE_KEY_SHORTCUTS;

/** True when a key press is exactly this shortcut (Shift as given; Ctrl, Cmd and Alt never). */
export function isShortcut(event: KeyboardEvent, id: SingleKeyShortcutId): boolean {
  const s = SINGLE_KEY_SHORTCUTS[id];
  return (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    event.shiftKey === s.shift &&
    event.key.toLowerCase() === s.key
  );
}
