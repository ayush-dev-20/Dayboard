"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  deleteAutomation,
  listTestSubjects,
  previewAutomation,
  runAutomationNow,
  setAutomationEnabled,
  testAutomation,
  updateAutomation,
} from "@/actions/automations";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  ACTION_LABELS,
  CONDITION_LABELS,
  MAX_ACTIONS,
  MAX_CONDITIONS,
  TRIGGER_LABELS,
  TRIGGER_TYPES,
  type ActionType,
  type ConditionType,
  type StoredDefinition,
} from "@/modules/automations/definitions";
import type { AutomationDetail, BuilderChoices } from "@/modules/automations/queries";
import type { TestReport } from "@/modules/automations/service";
import {
  actionsFor,
  conditionsFor,
  defaultAction,
  defaultCondition,
  defaultTrigger,
  definitionOf,
  draftFrom,
  hasSubject,
  type Draft,
} from "./builder-model";
import { ActionFields, ConditionFields, TriggerFields } from "./builder-fields";

type Subject = { id: string; title: string };

/**
 * The builder (V3 feature 08 §7): WHEN, IF and THEN as form rows, the preview sentence (a live region), Test, and Turn on.
 * Changing what an automation does turns it off, so **Turn on** is only offered for a saved version whose sentence has been
 * shown. Reordering is by buttons, so it works the same on a phone.
 */
export function AutomationBuilder({
  automation,
  choices,
}: {
  automation: AutomationDetail & { definition: StoredDefinition };
  choices: BuilderChoices;
}) {
  const router = useRouter();
  const initial = useMemo(() => draftFrom(automation.name, automation.definition), [automation]);
  const [saved, setSaved] = useState<Draft>(initial);
  const [draft, setDraft] = useState<Draft>(initial);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sentence, setSentence] = useState(automation.sentence);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [enabled, setEnabled] = useState(automation.enabled);
  const [previewed, setPreviewed] = useState(automation.previewed);
  const [report, setReport] = useState<TestReport | null>(null);
  const [testing, setTesting] = useState(false);
  const [loaded, setLoaded] = useState<{ type: string; items: Subject[] } | null>(null);
  const [subjectId, setSubjectId] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  const subjectType = hasSubject(draft.trigger.type);
  const taskSubject = subjectType === "task" || draft.trigger.type === "manual";
  const manualSubjectType: "task" | "note" = "task";
  const pickType = (subjectType ?? (draft.trigger.type === "manual" ? manualSubjectType : null)) as
    "task" | "note" | null;

  // The sentence follows the form. A change that is not saved yet is previewed from the draft; the saved version is shown
  // (and marked as seen) once.
  const first = useRef(true);
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const result = await previewAutomation(
        dirty ? { draft: definitionOf(draft) } : { id: automation.id },
      );
      if (cancelled || !result.ok) return;
      setSentence(result.data.sentence);
      setIssues(result.data.issues);
      if (!dirty) setPreviewed(true);
    };
    const wait = first.current ? 0 : 400;
    first.current = false;
    const timer = setTimeout(run, wait);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [draft, dirty, automation.id]);

  // Recent items to try it on, loaded when the kind of item changes. What was loaded for the other kind is not shown.
  useEffect(() => {
    if (!pickType) return;
    let cancelled = false;
    void listTestSubjects({ type: pickType }).then((r) => {
      if (!cancelled && r.ok) setLoaded({ type: pickType, items: r.data });
    });
    return () => {
      cancelled = true;
    };
  }, [pickType]);
  const subjects = loaded && loaded.type === pickType ? loaded.items : [];

  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const move = <T,>(list: T[], from: number, to: number) => {
    const next = [...list];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item as T);
    return next;
  };

  async function save() {
    setSaving(true);
    setErrors({});
    const result = await updateAutomation({
      id: automation.id,
      name: draft.name,
      definition: definitionOf(draft),
    });
    setSaving(false);
    if (!result.ok) {
      setErrors(result.error.fieldErrors ?? {});
      toast.error(result.error.message);
      return;
    }
    setSaved(draft);
    setEnabled(result.data.enabled);
    if (dirty && JSON.stringify(definitionOf(draft)) !== JSON.stringify(definitionOf(saved)))
      setPreviewed(false);
    toast(enabled ? "Saved. It is off until you turn it on again." : "Saved.");
    router.refresh();
  }

  async function test() {
    setTesting(true);
    const subject = pickType && subjectId ? { type: pickType, id: subjectId } : undefined;
    const result = await testAutomation({
      ...(dirty ? { draft: definitionOf(draft) } : { id: automation.id }),
      subject,
    });
    setTesting(false);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    setReport(result.data);
  }

  async function toggle(on: boolean) {
    setBusy(true);
    const result = await setAutomationEnabled({ id: automation.id, enabled: on });
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    setEnabled(on);
    toast(on ? "Turned on." : "Turned off.");
    router.refresh();
  }

  async function runNow() {
    setBusy(true);
    const subject = pickType && subjectId ? { type: pickType, id: subjectId } : undefined;
    const result = await runAutomationNow({ id: automation.id, subject });
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    toast("Started. It appears in Activity.", {
      action: { label: "Open Activity", onClick: () => router.push("/automations?tab=activity") },
    });
  }

  async function remove() {
    setBusy(true);
    const result = await deleteAutomation({ id: automation.id });
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    toast("Automation deleted.");
    router.push("/automations");
  }

  const fieldError = (key: string) => errors[key] ?? issues[key];
  const onSubjectless = draft.trigger.type === "schedule";

  return (
    <div className="flex flex-col gap-8 pb-40 md:pb-32">
      <div className="flex max-w-xl flex-col gap-1.5">
        <Label htmlFor="automation-name">Name</Label>
        <Input
          id="automation-name"
          maxLength={120}
          value={draft.name}
          onChange={(e) => set({ name: e.target.value })}
          aria-invalid={Boolean(errors.name)}
        />
      </div>

      {Object.keys(errors).length > 0 ? (
        <Alert>Some parts need a change. Look for the messages next to each step.</Alert>
      ) : null}

      <section
        aria-labelledby="when-heading"
        className="flex flex-col gap-3 border-t border-border pt-5"
      >
        <h2 id="when-heading" className="type-headline-sm">
          When
        </h2>
        <fieldset className="flex flex-col gap-3">
          <legend className="sr-only">Trigger</legend>
          <div className="flex max-w-xl flex-col gap-1.5">
            <Label htmlFor="trigger-type">This happens</Label>
            <NativeSelect
              id="trigger-type"
              value={draft.trigger.type}
              onChange={(e) => {
                const trigger = defaultTrigger(e.target.value as never);
                const okConditions = conditionsFor(trigger.type);
                const okActions = actionsFor(trigger.type);
                setSubjectId("");
                setReport(null);
                set({
                  trigger,
                  conditions: draft.conditions.filter((c) =>
                    okConditions.includes(c.type as ConditionType),
                  ),
                  actions: draft.actions.filter((a) => okActions.includes(a.type as ActionType)),
                });
              }}
            >
              {TRIGGER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TRIGGER_LABELS[t]}
                </option>
              ))}
            </NativeSelect>
          </div>
          <TriggerFields
            id="trigger"
            type={draft.trigger.type}
            config={draft.trigger.config}
            onChange={(config) => set({ trigger: { ...draft.trigger, config } })}
          />
          {fieldError("trigger.config") ? (
            <p className="type-body-sm text-destructive">{fieldError("trigger.config")}</p>
          ) : null}
          {fieldError("trigger.config.weekday") ? (
            <p className="type-body-sm text-destructive">{fieldError("trigger.config.weekday")}</p>
          ) : null}
        </fieldset>
      </section>

      <section
        aria-labelledby="if-heading"
        className="flex flex-col gap-3 border-t border-border pt-5"
      >
        <h2 id="if-heading" className="type-headline-sm">
          If
        </h2>
        {onSubjectless ? (
          <p className="type-body-md text-muted-foreground">
            A schedule has no task or note to check, so it has no conditions.
          </p>
        ) : draft.conditions.length === 0 ? (
          <p className="type-body-md text-muted-foreground">
            No conditions: it applies every time.
          </p>
        ) : null}
        <ul className="flex flex-col">
          {draft.conditions.map((c, i) => (
            <li key={i} className="border-b border-border py-4">
              <fieldset className="flex flex-col gap-3">
                <legend className="mb-2 type-label-md">Condition {i + 1}</legend>
                <div className="flex max-w-xl flex-col gap-1.5">
                  <Label htmlFor={`condition-${i}-type`}>Check</Label>
                  <NativeSelect
                    id={`condition-${i}-type`}
                    value={c.type}
                    onChange={(e) =>
                      set({
                        conditions: draft.conditions.map((x, j) =>
                          j === i ? defaultCondition(e.target.value as ConditionType, choices) : x,
                        ),
                      })
                    }
                  >
                    {conditionsFor(draft.trigger.type).map((t) => (
                      <option key={t} value={t}>
                        {CONDITION_LABELS[t]}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <ConditionFields
                  id={`condition-${i}`}
                  type={c.type}
                  config={c.config}
                  choices={choices}
                  onChange={(config) =>
                    set({
                      conditions: draft.conditions.map((x, j) => (j === i ? { ...x, config } : x)),
                    })
                  }
                />
                {fieldError(`conditions.${i}`) ? (
                  <p role="alert" className="type-body-sm text-destructive">
                    {fieldError(`conditions.${i}`)}
                  </p>
                ) : null}
                <div>
                  <Button
                    variant="ghost"
                    onClick={() => set({ conditions: draft.conditions.filter((_, j) => j !== i) })}
                    aria-label={`Remove condition ${i + 1}`}
                  >
                    <Trash2 strokeWidth={1.5} aria-hidden /> Remove
                  </Button>
                </div>
              </fieldset>
            </li>
          ))}
        </ul>
        {!onSubjectless && draft.conditions.length < MAX_CONDITIONS ? (
          <div>
            <Button
              variant="secondary"
              onClick={() => {
                const type = conditionsFor(draft.trigger.type)[0];
                if (type)
                  set({ conditions: [...draft.conditions, defaultCondition(type, choices)] });
              }}
            >
              <Plus strokeWidth={1.5} aria-hidden /> Add condition
            </Button>
          </div>
        ) : null}
      </section>

      <section
        aria-labelledby="then-heading"
        className="flex flex-col gap-3 border-t border-border pt-5"
      >
        <h2 id="then-heading" className="type-headline-sm">
          Then
        </h2>
        <ol className="flex flex-col">
          {draft.actions.map((a, i) => (
            <li key={i} className="border-b border-border py-4">
              <fieldset className="flex flex-col gap-3">
                <legend className="mb-2 type-label-md">Action {i + 1}</legend>
                <div className="flex max-w-xl flex-col gap-1.5">
                  <Label htmlFor={`action-${i}-type`}>Do</Label>
                  <NativeSelect
                    id={`action-${i}-type`}
                    value={a.type}
                    onChange={(e) =>
                      set({
                        actions: draft.actions.map((x, j) =>
                          j === i
                            ? {
                                ...defaultAction(e.target.value as ActionType, choices),
                                requireApproval: x.requireApproval,
                              }
                            : x,
                        ),
                      })
                    }
                  >
                    {actionsFor(draft.trigger.type).map((t) => (
                      <option key={t} value={t}>
                        {ACTION_LABELS[t]}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <ActionFields
                  id={`action-${i}`}
                  type={a.type}
                  config={a.config}
                  choices={choices}
                  taskSubject={taskSubject}
                  onChange={(config) =>
                    set({ actions: draft.actions.map((x, j) => (j === i ? { ...x, config } : x)) })
                  }
                />
                <label className="flex min-h-11 items-center gap-2 type-body-md md:min-h-0">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--primary)]"
                    checked={a.requireApproval}
                    onChange={(e) =>
                      set({
                        actions: draft.actions.map((x, j) =>
                          j === i ? { ...x, requireApproval: e.target.checked } : x,
                        ),
                      })
                    }
                  />
                  Ask me first
                </label>
                {fieldError(`actions.${i}`) ? (
                  <p role="alert" className="type-body-sm text-destructive">
                    {fieldError(`actions.${i}`)}
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-1">
                  <Button
                    variant="ghost"
                    disabled={i === 0}
                    onClick={() => set({ actions: move(draft.actions, i, i - 1) })}
                    aria-label={`Move action ${i + 1} up`}
                  >
                    <ArrowUp strokeWidth={1.5} aria-hidden /> Up
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={i === draft.actions.length - 1}
                    onClick={() => set({ actions: move(draft.actions, i, i + 1) })}
                    aria-label={`Move action ${i + 1} down`}
                  >
                    <ArrowDown strokeWidth={1.5} aria-hidden /> Down
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => set({ actions: draft.actions.filter((_, j) => j !== i) })}
                    aria-label={`Remove action ${i + 1}`}
                  >
                    <Trash2 strokeWidth={1.5} aria-hidden /> Remove
                  </Button>
                </div>
              </fieldset>
            </li>
          ))}
        </ol>
        {fieldError("actions") ? (
          <p role="alert" className="type-body-sm text-destructive">
            {fieldError("actions")}
          </p>
        ) : null}
        {draft.actions.length < MAX_ACTIONS ? (
          <div>
            <Button
              variant="secondary"
              onClick={() => {
                const type = actionsFor(draft.trigger.type)[0];
                if (type) set({ actions: [...draft.actions, defaultAction(type, choices)] });
              }}
            >
              <Plus strokeWidth={1.5} aria-hidden /> Add action
            </Button>
          </div>
        ) : null}
      </section>

      <section
        aria-labelledby="test-heading"
        className="flex flex-col gap-3 border-t border-border pt-5"
      >
        <h2 id="test-heading" className="type-headline-sm">
          Test
        </h2>
        <p className="type-body-md text-muted-foreground">
          A test shows what each step would do. Nothing is changed or created.
        </p>
        {pickType ? (
          <div className="flex max-w-xl flex-col gap-1.5">
            <Label htmlFor="test-subject">
              Try it on {pickType === "task" ? "a task" : "a note"}
            </Label>
            <NativeSelect
              id="test-subject"
              value={subjectId}
              onChange={(e) => setSubjectId(e.target.value)}
            >
              <option value="">
                Choose one of your recent {pickType === "task" ? "tasks" : "notes"}…
              </option>
              {subjects.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title || "Untitled"}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={test} disabled={testing}>
            {testing ? "Testing…" : "Test"}
          </Button>
          {draft.trigger.type === "manual" && enabled && !dirty ? (
            <Button onClick={runNow} disabled={busy}>
              Run now
            </Button>
          ) : null}
        </div>
        {report ? <TestResult report={report} /> : null}
      </section>

      <div className="fixed inset-x-0 bottom-[calc(56px+env(safe-area-inset-bottom))] z-20 border-t border-border bg-background py-3 pr-20 pl-4 md:bottom-0 md:pb-[calc(0.75rem+env(safe-area-inset-bottom))] lg:left-(--sidebar-width) lg:pr-4">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          <div>
            <p className="type-label-md text-muted-foreground">What it will do</p>
            <p
              role="status"
              aria-live="polite"
              data-testid="preview-sentence"
              className="type-body-md"
            >
              {sentence || "Finish the highlighted parts to see what this will do."}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={save} disabled={!dirty || saving}>
              {saving ? "Saving…" : "Save changes"}
            </Button>
            {enabled ? (
              <Button variant="secondary" onClick={() => toggle(false)} disabled={busy}>
                Turn off
              </Button>
            ) : (
              <Button
                variant="secondary"
                onClick={() => toggle(true)}
                disabled={busy || dirty || !previewed || !sentence}
              >
                Turn on
              </Button>
            )}
            <span className="type-body-sm text-muted-foreground" data-testid="automation-state">
              {enabled ? "On" : dirty ? "Save your changes to turn it on." : "Off"}
            </span>
            <span className="grow" />
            <Button variant="ghost" onClick={() => setConfirmDelete(true)}>
              <Trash2 strokeWidth={1.5} aria-hidden /> Delete
            </Button>
            <Link
              href="/automations?tab=activity"
              className="type-label-md text-primary hover:underline"
            >
              Activity
            </Link>
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title="Delete this automation?"
        description="It stops running now. Its past runs are removed with it."
        confirmLabel="Delete"
        destructive
        pending={busy}
        onConfirm={remove}
      />
    </div>
  );
}

function TestResult({ report }: { report: TestReport }) {
  return (
    <div className="flex flex-col gap-3 border-l-2 border-border pl-4" data-testid="test-report">
      {report.needsSubject &&
      report.conditions.every((c) => c.met === null) &&
      report.conditions.length > 0 ? (
        <p className="type-body-md text-muted-foreground">
          Choose an item above to check the conditions.
        </p>
      ) : null}
      <ul className="flex flex-col gap-1">
        {report.conditions.map((c, i) => (
          <li key={i} className="type-body-md">
            If {c.text}:{" "}
            <strong className="font-semibold">
              {c.met === null ? "not checked" : c.met ? "met" : "not met"}
            </strong>
          </li>
        ))}
      </ul>
      <p className="type-label-md">
        {report.wouldRun ? "It would run:" : "It would not run for this item (conditions not met)."}
      </p>
      <ol className="flex flex-col gap-1">
        {report.actions.map((a, i) => (
          <li key={i} className="type-body-md">
            {a.ok ? a.message : <span className="text-destructive">{a.message}</span>}
            {a.requireApproval ? " You would be asked first." : ""}
          </li>
        ))}
      </ol>
    </div>
  );
}
