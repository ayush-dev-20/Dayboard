// Drill 1b: WebSocket load (V3 feature 13 §7). Opens 50 documents with 4 editors each against a collaboration service and
// measures how long an edit takes to reach another editor of the same document, and how long until it is saved to the note.
//
//   DATABASE_URL=postgres://localhost:5433/dayboard_test pnpm drill:ws
//
// By default it starts the service in this process on a free port. Against a deployed service, give the same secrets the
// service uses and point at it (the notes are created in the database that service uses, so use staging, never production):
//   DRILL_ALLOW_REMOTE=1 COLLAB_URL=wss://staging.example.com/collab COLLAB_TOKEN_SECRET=... DATABASE_URL=... pnpm drill:ws
//
// The 4 editors of a document are 4 connections of one person, so the per-person connection cap is raised for the in-process
// run (a real team has 4 people); the per-document cap stays at its default.
import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { percentile, requireDrillDatabase } from "./guard";

requireDrillDatabase();
process.env.BETTER_AUTH_SECRET ??= "drill-only-secret-0123456789abcdef-0123456789";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
process.env.NEXT_PUBLIC_APP_URL ??= "http://localhost:3000";
const tokenSecret = process.env.COLLAB_TOKEN_SECRET ?? "d".repeat(40);
process.env.COLLAB_TOKEN_SECRET = tokenSecret;
process.env.COLLAB_INTERNAL_SECRET ??= "e".repeat(40);
process.env.SHARING_ENABLED = "true";
process.env.COLLAB_URL ??= "ws://127.0.0.1:1";

const DOCS = Number(process.env.DRILL_DOCS ?? 50);
const EDITORS = 4;
const EDITS = Number(process.env.DRILL_EDITS ?? 5);
const P95_TARGET_MS = Number(process.env.DRILL_P95_MS ?? 500);

const { db, sql } = await import("@/db/client");
const { notes, user } = await import("@/db/schema");
const { eq } = await import("drizzle-orm");
const { createCollabServer } = await import("@/collab/service");
const { signCollabToken } = await import("@/lib/collab/token");
const { BODY_FIELD } = await import("@/lib/collab/convert");
const { uuidv7 } = await import("@/lib/ids");

const remote = process.env.COLLAB_URL !== "ws://127.0.0.1:1" && Boolean(process.env.COLLAB_URL);
const port = 17_000 + Math.floor(Math.random() * 1000);
const url = remote ? process.env.COLLAB_URL! : `ws://127.0.0.1:${port}`;

const personId = uuidv7();
await db
  .insert(user)
  .values({
    id: personId,
    name: "drill",
    email: `drill-${personId.slice(-12)}@drill.test`,
    emailVerified: true,
  });
const noteIds: string[] = [];
for (let i = 0; i < DOCS; i += 1) {
  const [n] = await db
    .insert(notes)
    .values({
      userId: personId,
      title: `drill ${i}`,
      contentJson: {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "start" }] }],
      },
      contentText: "start",
    })
    .returning({ id: notes.id });
  noteIds.push(n!.id);
}

let service: ReturnType<typeof createCollabServer> | null = null;
if (!remote) {
  service = createCollabServer({
    port,
    tokenSecret,
    internalSecret: process.env.COLLAB_INTERNAL_SECRET!,
    debounceMs: 200,
    maxDebounceMs: 1000,
    limits: { connectionsPerUser: 10_000 },
  });
  await service.start();
}

type Editor = { ydoc: Y.Doc; provider: HocuspocusProvider };
const editors: Editor[][] = [];
const t0 = Date.now();
await Promise.all(
  noteIds.map(async (noteId) => {
    const group: Editor[] = [];
    await Promise.all(
      Array.from({ length: EDITORS }, async () => {
        const ydoc = new Y.Doc();
        const provider = new HocuspocusProvider({
          url,
          name: noteId,
          document: ydoc,
          token: signCollabToken({ userId: personId, noteId, role: "edit" }, tokenSecret),
        });
        await new Promise<void>((resolve, reject) => {
          provider.on("synced", () => resolve());
          provider.on("authenticationFailed", () => reject(new Error("authentication failed")));
          setTimeout(() => reject(new Error("connect timeout")), 20_000);
        });
        group.push({ ydoc, provider });
      }),
    );
    editors.push(group);
  }),
);
const connectSeconds = (Date.now() - t0) / 1000;

// One editor types; another editor of the same document must see it. The time between is the update latency.
const latencies: number[] = [];
for (let round = 0; round < EDITS; round += 1) {
  await Promise.all(
    editors.map(async (group, d) => {
      const [writer, reader] = [group[0]!, group[1]!];
      const marker = `m${round}-${d}`;
      const seen = new Promise<number>((resolve, reject) => {
        const start = performance.now();
        const timer = setTimeout(() => reject(new Error(`edit ${marker} never arrived`)), 15_000);
        reader.ydoc.getXmlFragment(BODY_FIELD).observeDeep(() => {
          if (reader.ydoc.getXmlFragment(BODY_FIELD).toString().includes(marker)) {
            clearTimeout(timer);
            resolve(performance.now() - start);
          }
        });
      });
      const p = new Y.XmlElement("paragraph");
      const t = new Y.XmlText();
      t.insert(0, marker);
      p.insert(0, [t]);
      writer.ydoc
        .getXmlFragment(BODY_FIELD)
        .insert(writer.ydoc.getXmlFragment(BODY_FIELD).length, [p]);
      latencies.push(await seen);
    }),
  );
}
latencies.sort((a, b) => a - b);

// Saved to the note: poll until every note's text holds its last marker; the wait is the projection lag.
const saveStart = Date.now();
let unsaved = DOCS;
while (Date.now() - saveStart < 30_000) {
  const rows = await Promise.all(
    noteIds.map((id) => db.select({ t: notes.contentText }).from(notes).where(eq(notes.id, id))),
  );
  unsaved = rows.filter(
    (r, i) => !r[0]?.t?.includes(`m${EDITS - 1}-${editors.findIndex((g) => g === editors[i])}`),
  ).length;
  // Documents were pushed in connection order, not note order, so compare by note instead:
  const saved = await Promise.all(
    noteIds.map(async (id) =>
      (
        (await db.select({ t: notes.contentText }).from(notes).where(eq(notes.id, id)))[0]?.t ?? ""
      ).includes(`m${EDITS - 1}-`),
    ),
  );
  unsaved = saved.filter((ok) => !ok).length;
  if (unsaved === 0) break;
  await new Promise((r) => setTimeout(r, 200));
}
const lagSeconds = (Date.now() - saveStart) / 1000;

console.log(
  `${DOCS} documents x ${EDITORS} editors = ${DOCS * EDITORS} connections, connected in ${connectSeconds.toFixed(1)} s${remote ? " (deployed service)" : " (in-process service)"}`,
);
console.log(
  `edits: ${latencies.length}; update latency p50 ${percentile(latencies, 50).toFixed(0)} ms, p95 ${percentile(latencies, 95).toFixed(0)} ms, max ${percentile(latencies, 100).toFixed(0)} ms`,
);
console.log(
  `every note saved within ${lagSeconds.toFixed(1)} s of the last edit (${unsaved} not saved)`,
);
const checks: [string, boolean][] = [
  [
    `all ${DOCS * EDITORS} editors connected`,
    editors.reduce((n, g) => n + g.length, 0) === DOCS * EDITORS,
  ],
  [`update latency p95 under ${P95_TARGET_MS} ms`, percentile(latencies, 95) < P95_TARGET_MS],
  ["every note was saved", unsaved === 0],
];
for (const [name, ok] of checks) console.log(`${ok ? "ok  " : "FAIL"} ${name}`);

for (const group of editors) for (const e of group) e.provider.destroy();
await service?.stop();
await db.delete(user).where(eq(user.id, personId)); // cascades the notes
await sql.end();
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
