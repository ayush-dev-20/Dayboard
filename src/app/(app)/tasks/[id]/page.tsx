import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { TaskContextProvider } from "@/components/tasks/task-context";
import { TaskDetailPage } from "@/components/tasks/task-detail-page";
import { getTaskDetail } from "@/db/queries/tasks";
import { requireUser } from "@/lib/session";
import { readAccessFor } from "@/modules/permissions/acting";
import { loadTaskContext } from "@/lib/tasks/context";
import { idSchema } from "@/lib/validations/tasks";

export const metadata: Metadata = { title: "Task" };

export default async function TaskPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser({ redirect: true });
  const { id } = await params;
  // A malformed id and someone else's id both look like any other missing page.
  if (!idSchema.safeParse(id).success) notFound();
  // `?comment=` from a notification or an email: the thread to bring into view (access is checked by the section itself).
  const rawComment = (await searchParams).comment;
  const comment =
    typeof rawComment === "string" && idSchema.safeParse(rawComment).success ? rawComment : null;

  // The owner's rows read through the person's access (V3 feature 06): a collaborator opens a shared task here.
  const access = await readAccessFor(user.id, "TASK", id);
  if (!access) notFound();
  const found = await getTaskDetail(access.ownerId, id);
  if (!found) notFound();
  // What belongs to the owner alone (linked notes and canvases, tags) is not shown to a collaborator.
  const detail = access.role === "OWNER" ? found : { ...found, notes: [], canvases: [], tags: [] };

  const { context } = await loadTaskContext(user.id);
  return (
    <TaskContextProvider value={context}>
      <TaskDetailPage detail={detail} role={access.role} focusCommentId={comment} />
    </TaskContextProvider>
  );
}
