"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { PRIORITY_LABELS, TASK_PRIORITIES } from "@/lib/tasks/status";
import type { BuilderChoices } from "@/modules/automations/queries";

// The form rows for each trigger, condition and action (V3 feature 08 §7): selects and fields, no free canvas. Each takes the
// part's config and returns a changed copy. The ids make the labels real labels.

type Config = Record<string, unknown>;
type Props = {
  id: string;
  config: Config;
  onChange: (config: Config) => void;
  choices: BuilderChoices;
  error?: string;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");
const num = (v: unknown, fallback: number) => (typeof v === "number" ? v : fallback);

function Row({ id, label, children }: { id: string; label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-40 flex-1 flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

function Pick({
  id,
  label,
  value,
  onChange,
  options,
  empty,
  none,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { id: string; name: string }[];
  empty: string;
  none?: string;
}) {
  return (
    <Row id={id} label={label}>
      <NativeSelect id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {none !== undefined ? <option value="">{none}</option> : <option value="">Choose…</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </NativeSelect>
      {options.length === 0 ? <p className="type-body-sm text-muted-foreground">{empty}</p> : null}
    </Row>
  );
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export function TriggerFields({
  id,
  type,
  config,
  onChange,
}: Omit<Props, "choices" | "error"> & { type: string }) {
  if (type !== "schedule") return null;
  const weekly = config.frequency === "WEEKLY";
  return (
    <div className="flex flex-wrap gap-3">
      <Row id={`${id}-freq`} label="Repeats">
        <NativeSelect
          id={`${id}-freq`}
          value={str(config.frequency)}
          onChange={(e) =>
            onChange(
              e.target.value === "WEEKLY"
                ? { ...config, frequency: "WEEKLY", weekday: num(config.weekday, 1) }
                : { frequency: "DAILY", time: config.time },
            )
          }
        >
          <option value="DAILY">Every day</option>
          <option value="WEEKLY">Every week</option>
        </NativeSelect>
      </Row>
      {weekly ? (
        <Row id={`${id}-day`} label="On">
          <NativeSelect
            id={`${id}-day`}
            value={String(num(config.weekday, 1))}
            onChange={(e) => onChange({ ...config, weekday: Number(e.target.value) })}
          >
            {WEEKDAYS.map((d, i) => (
              <option key={d} value={i + 1}>
                {d}
              </option>
            ))}
          </NativeSelect>
        </Row>
      ) : null}
      <Row id={`${id}-time`} label="At (your time zone)">
        <Input
          id={`${id}-time`}
          type="time"
          value={str(config.time)}
          onChange={(e) => onChange({ ...config, time: e.target.value })}
        />
      </Row>
    </div>
  );
}

export function ConditionFields({ id, type, config, onChange, choices }: Props & { type: string }) {
  switch (type) {
    case "project":
      return (
        <div className="flex flex-wrap gap-3">
          <Row id={`${id}-mode`} label="Project">
            <NativeSelect
              id={`${id}-mode`}
              value={str(config.mode)}
              onChange={(e) => onChange({ ...config, mode: e.target.value })}
            >
              <option value="IS">is</option>
              <option value="IS_NOT">is not</option>
            </NativeSelect>
          </Row>
          <Pick
            id={`${id}-project`}
            label="Which project"
            value={str(config.projectId)}
            onChange={(v) => onChange({ ...config, projectId: v })}
            options={choices.projects}
            empty="You have no projects yet."
          />
        </div>
      );
    case "tag":
      return (
        <Pick
          id={`${id}-tag`}
          label="Tag"
          value={str(config.tagId)}
          onChange={(v) => onChange({ tagId: v })}
          options={choices.tags}
          empty="You have no tags yet."
        />
      );
    case "priority":
      return (
        <Row id={`${id}-priority`} label="Priority is">
          <NativeSelect
            id={`${id}-priority`}
            value={str(config.priority)}
            onChange={(e) => onChange({ priority: e.target.value })}
          >
            {TASK_PRIORITIES.map((p) => (
              <option key={p} value={p}>
                {PRIORITY_LABELS[p]}
              </option>
            ))}
          </NativeSelect>
        </Row>
      );
    case "title_contains":
      return (
        <Row id={`${id}-text`} label="Title contains (not case sensitive)">
          <Input
            id={`${id}-text`}
            maxLength={80}
            value={str(config.text)}
            onChange={(e) => onChange({ text: e.target.value })}
          />
        </Row>
      );
    case "due_within":
      return (
        <Row id={`${id}-days`} label="Due within (days, from today)">
          <Input
            id={`${id}-days`}
            type="number"
            min={0}
            max={365}
            value={num(config.days, 3)}
            onChange={(e) => onChange({ days: Number(e.target.value) })}
          />
        </Row>
      );
    default:
      return null;
  }
}

const SAME = "SUBJECT";

export function ActionFields({
  id,
  type,
  config,
  onChange,
  choices,
  taskSubject,
}: Props & { type: string; taskSubject: boolean }) {
  const projectValue = str(config.projectId) || (config.useSubjectProject ? SAME : "");
  const setProject = (v: string) => {
    const { projectId: _p, useSubjectProject: _u, ...rest } = config;
    void _p;
    void _u;
    onChange(
      v === SAME
        ? { ...rest, useSubjectProject: true }
        : v
          ? { ...rest, projectId: v, useSubjectProject: false }
          : { ...rest, useSubjectProject: false },
    );
  };
  const projectPick = (
    <Row id={`${id}-project`} label="In project">
      <NativeSelect
        id={`${id}-project`}
        value={projectValue}
        onChange={(e) => setProject(e.target.value)}
      >
        <option value="">No project</option>
        <option value={SAME}>Same project as the item</option>
        {choices.projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </NativeSelect>
    </Row>
  );
  const hint = "You can use {{task.title}}, {{task.project}}, {{date}} and {{day}}.";
  switch (type) {
    case "create_note":
      return (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-3">
            <Pick
              id={`${id}-template`}
              label="From template"
              value={str(config.templateId)}
              onChange={(v) => {
                const { templateId: _t, ...rest } = config;
                void _t;
                onChange(v ? { ...rest, templateId: v } : rest);
              }}
              options={choices.templates}
              empty="You have no templates yet."
              none="No template (an empty note)"
            />
            {projectPick}
          </div>
          <Row id={`${id}-title`} label="Title (optional)">
            <Input
              id={`${id}-title`}
              maxLength={200}
              value={str(config.title)}
              onChange={(e) => {
                const { title: _t, ...rest } = config;
                void _t;
                onChange(e.target.value ? { ...rest, title: e.target.value } : rest);
              }}
              aria-describedby={`${id}-title-hint`}
            />
            <p id={`${id}-title-hint`} className="type-body-sm text-muted-foreground">
              {hint} Leave it empty to use the template’s own title.
            </p>
          </Row>
          {taskSubject ? (
            <label className="flex min-h-11 items-center gap-2 type-body-md md:min-h-0">
              <input
                type="checkbox"
                className="size-4 accent-[var(--primary)]"
                checked={Boolean(config.linkToSubject)}
                onChange={(e) => onChange({ ...config, linkToSubject: e.target.checked })}
              />
              Link the note to the task
            </label>
          ) : null}
        </div>
      );
    case "create_task":
      return (
        <div className="flex flex-col gap-3">
          <Row id={`${id}-title`} label="Title">
            <Input
              id={`${id}-title`}
              maxLength={200}
              value={str(config.title)}
              onChange={(e) => onChange({ ...config, title: e.target.value })}
              aria-describedby={`${id}-title-hint`}
            />
            <p id={`${id}-title-hint`} className="type-body-sm text-muted-foreground">
              {hint}
            </p>
          </Row>
          <div className="flex flex-wrap gap-3">
            {projectPick}
            <Row id={`${id}-due`} label="Due in (days, optional)">
              <Input
                id={`${id}-due`}
                type="number"
                min={0}
                max={365}
                value={typeof config.dueInDays === "number" ? config.dueInDays : ""}
                onChange={(e) => {
                  const { dueInDays: _d, ...rest } = config;
                  void _d;
                  onChange(
                    e.target.value === "" ? rest : { ...rest, dueInDays: Number(e.target.value) },
                  );
                }}
              />
            </Row>
            <Row id={`${id}-priority`} label="Priority">
              <NativeSelect
                id={`${id}-priority`}
                value={str(config.priority)}
                onChange={(e) => {
                  const { priority: _p, ...rest } = config;
                  void _p;
                  onChange(e.target.value ? { ...rest, priority: e.target.value } : rest);
                }}
              >
                <option value="">Your default</option>
                {TASK_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {PRIORITY_LABELS[p]}
                  </option>
                ))}
              </NativeSelect>
            </Row>
          </div>
        </div>
      );
    case "add_tag":
      return (
        <Pick
          id={`${id}-tag`}
          label="Tag"
          value={str(config.tagId)}
          onChange={(v) => onChange({ tagId: v })}
          options={choices.tags}
          empty="You have no tags yet."
        />
      );
    case "move_to_project":
      return (
        <Pick
          id={`${id}-project`}
          label="Project"
          value={str(config.projectId)}
          onChange={(v) => onChange({ projectId: v })}
          options={choices.projects}
          empty="You have no projects yet."
        />
      );
    case "set_due":
      return (
        <div className="flex flex-wrap gap-3">
          <Row id={`${id}-mode`} label="Due date">
            <NativeSelect
              id={`${id}-mode`}
              value={str(config.mode)}
              onChange={(e) =>
                onChange(
                  e.target.value === "NEXT_MONDAY"
                    ? { mode: "NEXT_MONDAY" }
                    : { mode: "IN_DAYS", days: 1 },
                )
              }
            >
              <option value="IN_DAYS">In some days</option>
              <option value="NEXT_MONDAY">Next Monday</option>
            </NativeSelect>
          </Row>
          {config.mode === "IN_DAYS" ? (
            <Row id={`${id}-days`} label="Days from today">
              <Input
                id={`${id}-days`}
                type="number"
                min={0}
                max={365}
                value={num(config.days, 1)}
                onChange={(e) => onChange({ mode: "IN_DAYS", days: Number(e.target.value) })}
              />
            </Row>
          ) : null}
        </div>
      );
    default:
      return (
        <p className="type-body-sm text-muted-foreground">You get a notification in the bell.</p>
      );
  }
}
