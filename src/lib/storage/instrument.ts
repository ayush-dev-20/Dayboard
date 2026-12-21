import "server-only";
import { webMetrics } from "@/lib/observability/metrics";
import type { StorageService } from "./types";

// Counts every storage call and how it ended (V3 feature 13 §3: "upload and download counts and errors"). The wrapper
// changes nothing about a call: same arguments, same result, same error. Labels are the kind of operation and the outcome,
// never a key (keys contain a person's id).

const DIRECTION: Record<keyof StorageService, string> = {
  createUploadUrl: "upload",
  put: "upload",
  createDownloadUrl: "download",
  read: "download",
  readHead: "download",
  head: "check",
  copy: "copy",
  delete: "delete",
  list: "list",
};

export function instrumentStorage(service: StorageService): StorageService {
  const wrapped = {} as Record<string, unknown>;
  for (const name of Object.keys(DIRECTION) as (keyof StorageService)[]) {
    const original = service[name] as (...args: unknown[]) => Promise<unknown>;
    wrapped[name] = async (...args: unknown[]) => {
      try {
        const result = await original.apply(service, args);
        webMetrics().storageOps.inc({ direction: DIRECTION[name], outcome: "ok" });
        return result;
      } catch (error) {
        webMetrics().storageOps.inc({ direction: DIRECTION[name], outcome: "error" });
        throw error;
      }
    };
  }
  return wrapped as StorageService;
}
