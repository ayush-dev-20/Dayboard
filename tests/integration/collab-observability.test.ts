import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.SHARING_ENABLED = "true";
  process.env.COLLAB_URL = "ws://127.0.0.1:1";
  process.env.COLLAB_TOKEN_SECRET = "t".repeat(40);
  process.env.COLLAB_INTERNAL_SECRET = "i".repeat(40);
});
vi.mock("@/actions/notes", () => ({}));

import { HocuspocusProvider } from "@hocuspocus/provider";
import * as Y from "yjs";
import { createCollabServer } from "@/collab/service";
import { db } from "@/db/client";
import { notes } from "@/db/schema";
import { BODY_FIELD } from "@/lib/collab/convert";
import { signCollabToken } from "@/lib/collab/token";
import type { TiptapDoc } from "@/lib/editor/types";
import { createTestUser, type TestUser } from "./harness";

// V3 feature 13 on the collaboration service: secret rotation (the previous secret still works, an unknown one does not),
// and its own /metrics endpoint with the same token rule as the web app's.

const CURRENT = "c".repeat(40);
const PREVIOUS = "p".repeat(40);
const INTERNAL = "n".repeat(40);
const INTERNAL_PREVIOUS = "o".repeat(40);
const METRICS = "m".repeat(40);
const METRICS_PREVIOUS = "q".repeat(40);
const PORT = 15_000 + Math.floor(Math.random() * 1000);
const BARE_PORT = PORT + 1;

let owner: TestUser;
let noteId: string;
let service: ReturnType<typeof createCollabServer>;
let bare: ReturnType<typeof createCollabServer>;
const providers: HocuspocusProvider[] = [];

const doc0: TiptapDoc = {
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
} as TiptapDoc;

function connect(secret: string) {
  const ydoc = new Y.Doc();
  const provider = new HocuspocusProvider({
    url: `ws://127.0.0.1:${PORT}`,
    name: noteId,
    document: ydoc,
    token: signCollabToken({ userId: owner.id, noteId, role: "edit" }, secret),
  });
  providers.push(provider);
  const synced = new Promise<void>((resolve, reject) => {
    provider.on("synced", () => resolve());
    provider.on("authenticationFailed", () => reject(new Error("authenticationFailed")));
  });
  return { ydoc, provider, synced };
}

const scrape = (port: number, token?: string) =>
  fetch(`http://127.0.0.1:${port}/metrics`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

beforeAll(async () => {
  owner = await createTestUser("co-owner");
  const [n] = await db
    .insert(notes)
    .values({ userId: owner.id, title: "Rot", contentJson: doc0, contentText: "Hello" })
    .returning({ id: notes.id });
  noteId = n!.id;
  service = createCollabServer({
    port: PORT,
    tokenSecret: CURRENT,
    tokenSecretPrevious: PREVIOUS,
    internalSecret: INTERNAL,
    internalSecretPrevious: INTERNAL_PREVIOUS,
    metricsToken: METRICS,
    metricsTokenPrevious: METRICS_PREVIOUS,
    debounceMs: 100,
    maxDebounceMs: 300,
    recheckMs: 60_000,
  });
  await service.start();
  bare = createCollabServer({
    port: BARE_PORT,
    tokenSecret: CURRENT,
    internalSecret: INTERNAL,
  });
  await bare.start();
});

afterAll(async () => {
  for (const p of providers) p.destroy();
  await service.stop();
  await bare.stop();
});

describe("secret rotation", () => {
  it("accepts a token made with the current secret and with the previous one", async () => {
    await connect(CURRENT).synced;
    await connect(PREVIOUS).synced;
  });

  it("refuses a token made with any other secret", async () => {
    await expect(connect("z".repeat(40)).synced).rejects.toThrow("authenticationFailed");
  });

  it("accepts the previous internal secret on the recheck endpoint, and refuses an unknown one", async () => {
    const call = (secret: string) =>
      fetch(`http://127.0.0.1:${PORT}/internal/recheck`, {
        method: "POST",
        headers: { "x-collab-secret": secret, "content-type": "application/json" },
        body: JSON.stringify({}),
      });
    expect((await call(INTERNAL)).status).toBe(200);
    expect((await call(INTERNAL_PREVIOUS)).status).toBe(200);
    expect((await call("x".repeat(40))).status).toBe(403);
  });
});

describe("the metrics endpoint", () => {
  it("does not exist when no token is configured", async () => {
    expect((await scrape(BARE_PORT, METRICS)).status).toBe(404);
  });

  it("answers 401 without the token and serves text for the token or its previous value", async () => {
    expect((await scrape(PORT)).status).toBe(401);
    expect((await scrape(PORT, "wrong".repeat(10))).status).toBe(401);
    for (const token of [METRICS, METRICS_PREVIOUS]) {
      const response = await scrape(PORT, token);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/plain");
    }
  });

  it("counts connections, updates and the delay before a note is saved, with no note or person in a label", async () => {
    const a = connect(CURRENT);
    await a.synced;
    const p = new Y.XmlElement("paragraph");
    const t = new Y.XmlText();
    t.insert(0, "an edit");
    p.insert(0, [t]);
    a.ydoc.getXmlFragment(BODY_FIELD).insert(1, [p]);

    let text = "";
    const end = Date.now() + 8000;
    while (Date.now() < end) {
      text = await (await scrape(PORT, METRICS)).text();
      if (
        /dayboard_collab_projection_lag_seconds_count \d+/.test(text) &&
        !/_count 0\b/.test(text)
      ) {
        const m = /dayboard_collab_projection_lag_seconds_count (\d+)/.exec(text);
        if (m && Number(m[1]) > 0) break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    expect(text).toMatch(/dayboard_collab_connections [1-9]/);
    expect(text).toMatch(/dayboard_collab_documents [1-9]/);
    expect(text).toMatch(/dayboard_collab_connects_total\{outcome="ok"\} [1-9]/);
    expect(text).toMatch(/dayboard_collab_connects_total\{outcome="denied"\} [1-9]/);
    expect(text).toMatch(/dayboard_collab_updates_total [1-9]/);
    expect(text).toMatch(/dayboard_collab_projection_lag_seconds_count [1-9]/);
    expect(text).toContain("dayboard_collab_oldest_unsaved_seconds");
    expect(text).not.toContain(noteId);
    expect(text).not.toContain(owner.id);
    expect(text).not.toContain("an edit");
  });
});
