// 빌드한 웹 파일을 제공한다. dist 밖의 파일은 열지 않는다.
import { createReadStream, realpathSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, join, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
};
const CSP = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

export function serveStatic(webDist: string | undefined, path: string, request: IncomingMessage, response: ServerResponse): void {
  const isPage = path === "/investigations" || path.startsWith("/investigations/");
  const file = webDist && locate(webDist, isPage ? "/index.html" : path);
  if (!file) {
    response.writeHead(404, { "Content-Type": TYPES[".txt"] });
    response.end(isPage ? "웹 화면이 없습니다. npm run build를 먼저 실행하세요.\n" : "찾을 수 없습니다.\n");
    return;
  }
  response.writeHead(200, {
    "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
    "Content-Security-Policy": CSP,
    // 빌드 결과의 assets는 파일 이름에 해시가 있다.
    "Cache-Control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
  });
  if (request.method === "HEAD") response.end();
  else createReadStream(file).on("error", () => response.destroy()).pipe(response);
}

function locate(root: string, path: string): string | null {
  try {
    const base = realpathSync(root);
    const file = realpathSync(join(base, decodeURIComponent(path)));
    return file.startsWith(base + sep) && statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}
