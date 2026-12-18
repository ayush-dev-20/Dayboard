# Feature: Memory controls

**Phase:** V3 (feature 10)
**Status:** Done for slices A, B and C, tested against the mock provider only (no real-model run). Migration `0034` is applied to dev, test and production (2026-12-17).
**Date:** 2026-12-17

## What was built

- **Three tables** (migration `0034`, expand-only; `ai_feature` gains `MEMORY_SUGGEST`): `memory_items` (category, text 1–300, `approval_state` SUGGESTED/APPROVED, origin, confidence, quality, `enabled`, `use_count`, `last_used_at`; unique on `(user, category, lower(text))`), `memory_sources` (type, nullable id, ≤120-char title snapshot; not a foreign key, so a deleted note leaves the row and the page says "Source no longer available") and `memory_preferences` (`memory_enabled` default **false**, per-category map, `suggestions_enabled` default false). All cascade with the user.
- **Memory page** (`/settings/memory`, new Settings tab, `memory-settings.tsx`): master switch, AI-suggestion switch, six category switches (each with the words On/Off), Add a memory, memories grouped by category with source ("Source: 3 notes", expandable, each a link or "no longer available"), use ("Used 4 times, last 2 days ago"), inline Edit, a per-memory switch, **Forget** with a 10-second Undo, **Forget all** (ConfirmDialog with the count), a Suggestions tab (Keep / Dismiss, "Likely"/"Maybe"), and the "Not used while memory is off" / "category is off" / "Not used" labels. `?ids=` (from "Used 3 memories") marks the entries an answer used.
- **Use in the assistant** (`src/lib/ai/memory.ts`, `src/lib/memory/rank.ts`): one selection function. Exclusion is in the query (memory off, category off, single memory off, SUGGESTED). Up to 20 memories and 1,500 characters, ranked by words shared with the question, then last use, then newest. The block goes in the newest user turn as `<data name="memory">`; the system prompt gains one rule line only when a block is present. The route streams a `memories` event (ids); the answer shows **Used N memories** linking to the page, and the ids are stored on the browser-side message. `use_count` / `last_used_at` change only when a block was really built.
- **Use by agents and MCP:** `getMemories` is a read tool in the feature 09 registry (scope `memories:read`, which was a dormant seam), offered only while memory is on. Step summaries carry memory ids only; the run timeline links "See the memories it used". `memories:read` is a grantable MCP scope, off by default, listed as personal in Connections.
- **Ways to create one:** typed on the page; **Remember this** under a chat answer or the person's own message (confirm card with editable text and category, only while memory is on, `origin CHAT`, source "a conversation"); **Suggest memories** in a note's menu (owner only, only when suggestions are allowed) via `POST /api/ai/suggest-memories` (one `MEMORY_SUGGEST` AI action, writes SUGGESTED rows only). Identical text in a category merges.
- **Hooks for later:** `exportMemories(userId)` returns plain JSON (feature 12's export calls it); deletion relies on the FK cascade (tested).
- **Tests:** unit `memory` (11: text, ranking, caps, block, prompt rule, suggestion schema); integration `memory` (21: default off, merge, 100 limit, switches excluded at the query, 20-cap ranking, ownership and signed-out, assistant block read from the real route via the mock's `[mock:echo-memory]`, use counts, injection, **forget removes row, sources, prompt, list and export**, account cascade, Remember this, suggestions never approved without Keep, shared/other's note refused, AI off, source unavailable, agent tool and scopes, agent run link); `e2e/memory.spec.ts` (6: off by default, used-and-edit-and-category-off, Undo then real forget, Remember this, suggestion Keep/Dismiss, axe light and dark and 360 px).

## Why

People want an assistant that knows a few stable facts about them without a hidden profile. Everything is explicit, visible and deletable, and goes into exactly two places, so "what does it know about me" has one answer. See ADR 0030 and the spec's §0 and §11.

## What was deferred

- **Account export and deletion UI** (feature 12 is not built): `exportMemories` exists but nothing calls it yet.
- **A hint to turn memory on** next to answers: "Remember this" is simply hidden while memory is off.
- **Real model:** suggestions and answers were only exercised with the mock.
- **Semantic retrieval**, memory in Plan my day / summaries / weekly review, memory from voice or calendar: out of scope by spec.
- A memory edited in place keeps its sources; there is no "edit source".

## Related files

- `src/db/schema/memory.ts`, migration `drizzle/migrations/0034_memory_controls.sql`
- `src/modules/memory/service.ts` (all reads and writes), `suggest.ts`; `src/actions/memory.ts`; `src/lib/validations/memory.ts`
- `src/lib/memory/{types,rank,schema}.ts` (pure), `src/lib/ai/memory.ts` (selection, use counters), `src/lib/ai/providers/mock-memory.ts`
- `src/app/api/ai/assistant/route.ts` (block and `memories` event), `src/app/api/ai/suggest-memories/route.ts`
- `src/modules/agents/tools/read.ts` (`getMemories`), `src/components/assistant/{remember-this,message-view}.tsx`, `src/components/settings/memory-settings.tsx`

## Hand-off notes

- **Production:** `0034` was applied to Neon on 2026-12-17 (three tables and the `MEMORY_SUGGEST` enum value). The feature code ships with the next deploy.
- Memory text is private: never log it, never put it in `ai_usage`, step summaries or audit rows. Any new place a memory enters a prompt needs an ADR 0030 update.
- The Forget Undo is a client delay; leaving the page flushes waiting forgets, a refresh within 10 s leaves the memory.
- `WorkspaceContext` has `memoryEnabled` and `memorySuggestions`; the app layout reads `memory_preferences` once per page.
- The unit-test config cannot import the database, so rules that need it are in the integration suite and the pure parts live in `src/lib/memory/`.
- Related: `ai-workspace-assistant_v2.md` (prompt and threads in the browser), `ai-agent-runtime_v3.md` (registry, MCP scopes), ADRs 0016, 0022, 0025, 0030.
