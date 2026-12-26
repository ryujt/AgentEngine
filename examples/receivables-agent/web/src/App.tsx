import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionResponse } from "../../server/src/contracts.ts";
import { ApiFailure, request, setAuthHandler, setCsrfToken, setSessionRefresher } from "./api/client.ts";
import { clearPending } from "./api/commands.ts";
import { Blank, Link, Masthead } from "./components/ui.tsx";
import { CaseReviewPage } from "./pages/CaseReviewPage.tsx";
import { InvestigationsPage } from "./pages/InvestigationsPage.tsx";
import { NAVIGATE, newRunPath, parseRoute } from "./router.ts";

export interface Session extends SessionResponse {
  /** 세션을 받은 시각. 서버 시각을 추정할 때 쓴다. */
  receivedAt: number;
}

const here = () => location.pathname + location.search;

export function App() {
  const [url, setUrl] = useState(here);
  const [session, setSession] = useState<Session | null>(null);
  const [auth, setAuth] = useState<401 | 403 | null>(null);
  const [offline, setOffline] = useState(false);
  const [deniedAgain, setDeniedAgain] = useState(false);
  const [seq, setSeq] = useState(0);
  const main = useRef<HTMLElement>(null);
  const userId = useRef<string | null>(null);
  const route = parseRoute(url.split("?")[0]!, url.includes("?") ? url.slice(url.indexOf("?")) : "");
  const path = url.split("?")[0];

  useEffect(() => {
    // 401·403 이면 화면을 통째로 내려 금액, 증빙, 편집값을 지운다.
    setAuthHandler((status) => {
      setAuth(status);
      if (status === 401) setSession(null);
    });
    const change = () => {
      setUrl(here());
      setDeniedAgain(false);
      setAuth((value) => (value === 403 ? null : value));
    };
    addEventListener("popstate", change);
    addEventListener(NAVIGATE, change);
    return () => {
      removeEventListener("popstate", change);
      removeEventListener(NAVIGATE, change);
    };
  }, []);

  useEffect(() => {
    if (location.pathname === "/") {
      history.replaceState(null, "", "/investigations" + location.search);
      setUrl(here());
    }
  }, [url]);

  const loadSession = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await request<SessionResponse>("/session", signal ? { signal } : {});
      if (userId.current && userId.current !== data.user.id) clearPending();
      userId.current = data.user.id;
      setCsrfToken(data.csrfToken);
      setSession({ ...data, receivedAt: Date.now() });
      setOffline(false);
      return true;
    } catch (error) {
      if (!(error instanceof ApiFailure) || signal?.aborted) return false;
      if (error.status !== 401 && error.status !== 403) setOffline(true);
      return false;
    }
  }, []);

  useEffect(() => {
    // 사용자가 바뀌면 화면의 key 가 달라져 이전 자료를 버리고 새로 읽는다.
    setSessionRefresher(async () => {
      const before = userId.current;
      return await loadSession() && userId.current === before;
    });
  }, [loadSession]);

  // 화면을 옮길 때마다 역할과 AI 준비 상태를 다시 확인한다.
  useEffect(() => {
    const controller = new AbortController();
    void loadSession(controller.signal);
    return () => controller.abort();
  }, [path, seq, loadSession]);

  useEffect(() => {
    main.current?.focus({ preventScroll: true });
    scrollTo(0, 0);
    document.title = `${route.page === "case" ? "청구서 검토" : "미수금 조사"} · 정산노트`;
  }, [path, route.page]);

  const recheck = async () => {
    setDeniedAgain(false);
    if (await loadSession()) setAuth(null);
    // 다시 읽어도 거절되면 이 문구가 보인다.
    setDeniedAgain(true);
  };
  const back = route.page === "case" ? <Link className="back" to="/investigations">← 조사 목록</Link> : null;

  let content;
  if (auth === 401) {
    content = (
      <Blank title="로그인이 필요합니다" action={<button type="button" className="btn" onClick={() => { setAuth(null); setSeq(seq + 1); }}>다시 확인</button>}>
        서버를 시작할 때 터미널에 출력된 로그인 링크를 여세요. <code>npm start</code>를 실행하면 링크가 나옵니다.
      </Blank>
    );
  } else if (auth === 403) {
    content = route.page === "case" ? (
      <>{back}<Blank title="이 자료를 열 수 없습니다" action={<button type="button" className="btn" onClick={() => void recheck()}>권한 다시 확인</button>}>
        접근 거부 · 접근 권한이 변경됐습니다. 담당자에게 권한을 확인하세요.
        {deniedAgain && <span role="status"> 여전히 조회 권한이 없습니다.</span>}
      </Blank></>
    ) : (
      <Blank title="조회 권한이 없습니다" action={<button type="button" className="btn" onClick={() => void recheck()}>권한 다시 확인</button>}>
        접근 거부 · 담당자에게 접근 권한을 요청한 뒤 다시 확인하세요.
        {deniedAgain && <span role="status"> 여전히 조회 권한이 없습니다.</span>}
      </Blank>
    );
  } else if (!session) {
    content = offline ? (
      <>{back}<Blank title={route.page === "case" ? "조사 내역을 열 수 없습니다" : "조사 결과를 불러오지 못했습니다"}
        action={<button type="button" className="btn" onClick={() => { setOffline(false); setSeq(seq + 1); }}>다시 조회</button>}>
        서버 연결을 확인한 뒤 다시 조회하세요.
      </Blank></>
    ) : (
      <Blank title="조사 내역을 불러오고 있습니다" spin>접속 권한을 확인합니다.</Blank>
    );
  } else if (route.page === "list") {
    content = <InvestigationsPage key={`${session.user.id}/${route.fresh ? "new" : "run"}`} session={session} runId={route.runId} fresh={route.fresh} refreshSession={() => setSeq((n) => n + 1)} />;
  } else if (route.page === "case") {
    content = <CaseReviewPage key={`${session.user.id}/${route.runId}/${route.caseId}`} session={session} runId={route.runId} caseId={route.caseId} />;
  } else {
    content = <Blank title="없는 화면입니다" action={<Link className="btn" to={newRunPath}>미수금 조사로 이동</Link>}>주소를 다시 확인해 주세요.</Blank>;
  }

  return (
    <>
      <Masthead role={auth ? null : session?.user.role ?? null} />
      <main id="content" className="wrap" tabIndex={-1} ref={main}>{content}</main>
    </>
  );
}
