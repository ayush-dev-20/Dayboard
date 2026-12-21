import { headers } from "next/headers";
import { z } from "zod";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { requireUser } from "@/lib/session";
import { getStorage } from "@/lib/storage";
import { claimDownload } from "@/modules/account/export";
import { requestOrigin } from "@/modules/account/security";

export const dynamic = "force-dynamic";

// Download an export (V3 feature 12 §6). The person, the state and the expiry are checked here, then a link that lasts a
// minute is handed to the browser. Someone else's id, or an expired one, is simply not found.
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const id = z.uuid().safeParse((await context.params).id);
    const storage = getStorage();
    if (!id.success || !storage) return notFound();
    const { key, readyAt } = await claimDownload(user.id, id.data, requestOrigin(await headers()));
    const url = await storage.createDownloadUrl(key, {
      filename: `dayboard-export-${readyAt.toISOString().slice(0, 10)}.zip`,
      disposition: "attachment",
      mime: "application/zip",
      expiresIn: 60,
    });
    return new Response(null, {
      status: 302,
      headers: { location: url, "cache-control": "no-store" },
    });
  } catch (error) {
    if (error instanceof AppError && error.code === "UNAUTHENTICATED") {
      return new Response("Sign in first.", { status: 401 });
    }
    if (error instanceof AppError && error.code === "NOT_FOUND") return notFound();
    logger.error("export download failed", { error });
    return new Response("Something went wrong.", { status: 500 });
  }
}

const notFound = () => new Response("Not found.", { status: 404 });
