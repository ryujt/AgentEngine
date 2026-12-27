// 로컬 로그인 세션. 메모리에만 두며 서버를 다시 켜면 새로 로그인한다.
import { randomBytes } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { ApiError, type Principal } from "../contracts.ts";
import { safeEqual, type UserSource } from "./users.ts";

export const SESSION_COOKIE = "ar_session";

export interface Session { userId: string; csrfToken: string }
export interface Sessions {
  /** 로그인 토큰이 맞으면 쿠키에 담을 세션 ID를 돌려준다. */
  login(token: string): string | null;
  /** 세션이 없으면 401이다. 역할은 확인하지 않는다. */
  require(request: IncomingMessage): Session;
  /** 사용자 파일의 현재 역할을 읽는다. 조회 권한도 없으면 403이다. */
  principal(session: Session): Principal;
  manager(session: Session): Principal;
}

export function createSessions(users: UserSource): Sessions {
  const sessions = new Map<string, Session>();

  function principal(session: Session): Principal {
    const user = users.list().find((item) => item.id === session.userId);
    if (!user || user.role === "none") throw new ApiError(403, "FORBIDDEN", "조회 권한이 없습니다.");
    return { userId: user.id, name: user.name, role: user.role };
  }

  return {
    login(token) {
      const user = users.list().find((item) => safeEqual(item.token, token));
      if (!user) return null;
      const id = randomBytes(32).toString("base64url");
      sessions.set(id, { userId: user.id, csrfToken: randomBytes(32).toString("base64url") });
      return id;
    },
    require(request) {
      const cookie = request.headers.cookie?.split(";").map((item) => item.trim()).find((item) => item.startsWith(`${SESSION_COOKIE}=`));
      const session = cookie && sessions.get(cookie.slice(SESSION_COOKIE.length + 1));
      if (!session) throw new ApiError(401, "UNAUTHENTICATED", "로그인 주소로 다시 접속해 주세요.");
      return session;
    },
    principal,
    manager(session) {
      const user = principal(session);
      if (user.role !== "manager") throw new ApiError(403, "FORBIDDEN", "담당자만 할 수 있는 작업입니다.");
      return user;
    },
  };
}
