import type { RouteKind } from "./types";

/** What kind of page a path is. Used for context only; the page itself says what it can do. */
export function routeKind(pathname: string): RouteKind {
  if (/^\/notes\/(?!new$)[^/]+$/.test(pathname)) return "note";
  if (/^\/journal\/(?!today$)[^/]+$/.test(pathname) || pathname === "/journal/today")
    return "journal";
  if (/^\/tasks\/[^/]+$/.test(pathname)) return "task";
  if (/^\/projects\/[^/]+$/.test(pathname)) return "project";
  if (/^\/canvases\/[^/]+$/.test(pathname)) return "canvas";
  return "other";
}
