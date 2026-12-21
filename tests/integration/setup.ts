import { vi } from "vitest";
import { AppError } from "@/lib/errors";

// The framework pieces that only exist inside a running Next.js server. Everything else (actions,
// mutations, queries, the database) is the real thing.
vi.mock("@/lib/session", async () => {
  // The real `requireUser` names the person as the actor of the events written during the action (V3 feature 07).
  const { noteActor } = await import("@/modules/events/context");
  const { isSessionFresh } = await import("@/lib/auth-methods");
  return {
    requireFreshSession: (user: { sessionCreatedAt: Date }) => {
      if (!isSessionFresh(user.sessionCreatedAt, 600)) {
        throw new AppError("UNAUTHENTICATED", "For your security, sign in again first.");
      }
    },
    requireUser: async () => {
      const user = (globalThis as { __testUser?: { id: string } | null }).__testUser;
      if (!user) throw new AppError("UNAUTHENTICATED");
      noteActor(user.id);
      return user;
    },
  };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ unstable_rethrow: () => {} }));
