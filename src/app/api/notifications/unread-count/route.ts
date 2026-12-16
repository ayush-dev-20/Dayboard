import { handle } from "@/lib/api-route";
import { requireUser } from "@/lib/session";
import { countUnread } from "@/modules/comments/notifications";

export const dynamic = "force-dynamic";

// The number on the bell (V3 feature 06 §6): cheap, polled every minute while the tab is visible. Never cached.
export async function GET() {
  return handle("notifications.unreadCount", async () => {
    const user = await requireUser();
    return Response.json(
      { count: await countUnread(user.id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  });
}
