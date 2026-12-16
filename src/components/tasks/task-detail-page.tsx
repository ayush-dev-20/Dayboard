"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { rememberOpened } from "@/lib/search/recent-items";
import type { TaskDetailDTO } from "@/lib/tasks/dto";
import { TaskDetail } from "./task-detail";
import { PageContainer } from "@/components/layout/page-container";

/** The full-page view used below 1024px (and by direct links). */
export function TaskDetailPage({
  detail,
  role,
  focusCommentId,
}: {
  detail: TaskDetailDTO;
  role?: "OWNER" | "EDITOR" | "COMMENTER" | "VIEWER";
  focusCommentId?: string | null;
}) {
  const router = useRouter();
  useEffect(() => rememberOpened("task", detail.id), [detail.id]);

  return (
    <PageContainer>
      <Link
        href="/tasks"
        className="mb-4 -ml-2 inline-flex h-11 items-center gap-2 rounded-md px-2 type-body-md text-muted-foreground hover:bg-accent hover:text-foreground md:h-8"
      >
        <ArrowLeft className="size-4" strokeWidth={1.5} aria-hidden /> Tasks
      </Link>
      <h1 className="sr-only">Task</h1>
      <TaskDetail
        detail={detail}
        variant="page"
        role={role}
        focusCommentId={focusCommentId}
        onClose={() => router.push("/tasks")}
      />
    </PageContainer>
  );
}
