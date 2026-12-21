import { currentEventContext } from "@/modules/events/context";

type Level = "debug" | "info" | "warn" | "error";
type Context = Record<string, unknown>;

const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const SENSITIVE_KEY = /pass(word)?|token|secret|authorization|cookie|api[-_]?key|magic|link|url$/i;

const SHORT_CODE = /^[A-Za-z0-9_.-]{1,40}$/;

/**
 * An error as a log field (V3 feature 13 §2). The MESSAGE of an error from a parser, a database driver or an AI provider can
 * echo the text a person wrote ("Unexpected token ... in JSON", "Failing row contains (...)"), so outside development the
 * message is left out: the log carries the error's class, its short machine code or HTTP status, and the stack frames (code
 * locations, not text). That is enough to find the line that failed. In development the message stays, because those logs
 * never leave the developer's machine.
 */
export function describeError(error: Error, depth = 0): Record<string, unknown> {
  const out: Record<string, unknown> = { name: error.name };
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && SHORT_CODE.test(code)) out.code = code;
  const status =
    (error as { status?: unknown; statusCode?: unknown }).status ??
    (error as { statusCode?: unknown }).statusCode;
  if (typeof status === "number") out.status = status;
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => line.trimStart().startsWith("at "))
    .slice(0, 12);
  if (frames.length > 0) out.stack = frames.join("\n");
  if (process.env.NODE_ENV === "development") out.message = error.message;
  if (error.cause instanceof Error && depth < 2) out.cause = describeError(error.cause, depth + 1);
  return out;
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 5 || value === null || typeof value !== "object") return value;
  if (value instanceof Error) return describeError(value);
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? "[redacted]" : redact(v, depth + 1);
  }
  return out;
}

// Which process wrote the line: `web` unless an entry point says otherwise (`worker`, `collab`).
let component = process.env.LOG_COMPONENT || "web";
export function setLogComponent(name: string): void {
  component = name;
}

/** The ambient facts on every line (V3 feature 13 §2): the unit of work it belongs to. Ids only, never content. */
function ambient(): Context {
  const ctx = currentEventContext();
  return { component, correlationId: ctx?.correlationId ?? null };
}

function minLevel(): number {
  const configured = process.env.LOG_LEVEL as Level | undefined;
  if (configured && configured in LEVEL_ORDER) return LEVEL_ORDER[configured];
  return process.env.NODE_ENV === "test" ? LEVEL_ORDER.warn : LEVEL_ORDER.debug;
}

function write(level: Level, message: string, context: Context = {}) {
  if (LEVEL_ORDER[level] < minLevel()) return;
  const safe = { ...ambient(), ...(redact(context) as Context) };

  if (process.env.NODE_ENV === "production") {
    // One JSON object per line on stdout/stderr; Docker collects it (DevOps spec §21).
    const line = JSON.stringify({ level, time: new Date().toISOString(), msg: message, ...safe });
    (level === "error" || level === "warn" ? console.error : console.log)(line);
    return;
  }

  // Development lines stay short: the process name only matters in production, and a missing id is just noise.
  const shown: Context = { ...safe };
  delete shown.component;
  if (!shown.correlationId) delete shown.correlationId;
  const extras = Object.keys(shown).length > 0 ? ` ${JSON.stringify(shown)}` : "";
  const line = `${level.toUpperCase().padEnd(5)} ${message}${extras}`;
  (level === "error" ? console.error : level === "warn" ? console.warn : console.log)(line);
}

export const logger = {
  debug: (message: string, context?: Context) => write("debug", message, context),
  info: (message: string, context?: Context) => write("info", message, context),
  warn: (message: string, context?: Context) => write("warn", message, context),
  error: (message: string, context?: Context) => write("error", message, context),
};
