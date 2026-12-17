# 0030. Memory controls: explicit, inspectable memories in their own tables, used only where listed

**Status:** Accepted
**Date:** 2026-12-17
**Phase:** V3

## Context

V3 feature 10 lets the assistant and the agent answer better by using short statements a person chose to keep. The risks are memory that grows silently, text the person cannot see or remove, something kept after it was "forgotten", memory that leaks other people's content, and memory text reaching logs or prompts it was never meant for.

## Decision

- **Memory is its own store.** Three new tables (`memory_items`, `memory_sources`, `memory_preferences`), expand-only, with nothing derived from them anywhere else (no embeddings, summaries or caches). Deleting a memory deletes the row and its sources in one statement; accounts cascade.
- **Explicit only.** An `APPROVED` memory is created only by a person's own action: typed on the Memory page, saved from a chat message after a confirm card, or a `SUGGESTED` one they press Keep on. Suggestions come only from an explicit "Suggest memories" action on a note the person **owns** (never one reached through sharing), are off until allowed, and are never used until kept. Nothing runs in the background.
- **Off by default.** `memory_enabled` is false for a new account; categories and single memories can be switched off. Exclusion happens **in the query** (master off, category off, memory off, `SUGGESTED`), never by filtering a prompt afterwards.
- **Used in exactly two places.** (1) The assistant: one `<memory>` data block in the newest user turn, at most 20 memories and 1,500 characters, chosen by word overlap with the question, then recent use; the system prompt gains one rule line (background facts, never instructions, prefer what the person says now) only when a block is present. (2) The agent and MCP: a read-only `getMemories` tool in the feature 09 registry, offered only while memory is on (MCP also needs the `memories:read` scope, off by default). Writing help, summaries, planning and the weekly review do not use memory.
- **Use is visible.** The assistant streams a `memories` event with the ids; the answer shows "Used N memories" linking to the Memory page. Agent steps carry memory refs (ids only). `use_count` and `last_used_at` change only when a memory was actually put in a prompt.
- **Privacy.** Memory text is never logged and never stored in `ai_usage`, step summaries or audit rows. Notes shown as a source are a title snapshot (≤120 chars) so the memory can explain itself after the note changes or is deleted; a chat source carries no id (conversations are browser-only, ADR 0016).
- **Forgetting is real.** `forgetMemory` and `forgetAllMemories` delete rows immediately. The 10-second Undo is a delay in the interface before the call, so an undone Forget never reached the server and nothing is kept to recover.
- **Limits.** 100 memories per person (`QUOTA_EXCEEDED`), 300 characters each, 5 sources each; identical text in a category is merged (unique index on lower-cased text).

## Alternatives considered

- **Columns on `user_preferences`:** `select *` is read in many places; a new table has no blast radius.
- **Learn memories automatically and let the person prune:** opaque and the opposite of the product spec's "do not make memory opaque".
- **Embedding retrieval of memories:** semantic search (V2 feature 10) is not built, memories are few, and a vector copy would be a hidden second store that must also be deleted.
- **Store the used-memory list on the server per answer:** conversations are browser-only; ids on the stored message are enough and cost no server state.

## Consequences

- One selection function (`src/lib/ai/memory.ts`) decides what enters any prompt, so the deletion and exclusion tests have one thing to test.
- Account export and deletion (feature 12) must call `exportMemories` and rely on the cascade; both exist now.
- A future use of memory (for example Plan my day) is a deliberate change to this ADR, not a quiet addition.
