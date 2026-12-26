// 경로 두 개만 다루는 작은 라우터.
export type Route =
  | { page: "list"; runId: string | null; fresh: boolean }
  | { page: "case"; runId: string; caseId: string }
  | { page: "none" };

export function parseRoute(path: string, search: string): Route {
  const query = new URLSearchParams(search);
  if (path === "/" || path === "/investigations" || path === "/investigations/") {
    return { page: "list", runId: query.get("runId"), fresh: query.has("new") };
  }
  const match = /^\/investigations\/([^/]+)\/cases\/([^/]+)\/?$/.exec(path);
  if (match) {
    try {
      return { page: "case", runId: decodeURIComponent(match[1]!), caseId: decodeURIComponent(match[2]!) };
    } catch {
      return { page: "none" };
    }
  }
  return { page: "none" };
}

export const listPath = (runId?: string | null) =>
  runId ? `/investigations?runId=${encodeURIComponent(runId)}` : "/investigations";
export const newRunPath = "/investigations?new=1";
export const casePath = (runId: string, caseId: string) =>
  `/investigations/${encodeURIComponent(runId)}/cases/${encodeURIComponent(caseId)}`;

export const NAVIGATE = "ar:navigate";

export function navigate(to: string, replace = false): void {
  if (replace) history.replaceState(null, "", to);
  else history.pushState(null, "", to);
  dispatchEvent(new Event(NAVIGATE));
}
