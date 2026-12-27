// 서버 시각 기준의 기한 타이머.
/** setTimeout 이 다룰 수 있는 최대 지연(약 24.8일) */
const MAX_DELAY = 2_147_483_647;

/** 세션을 받은 뒤 흐른 시간을 더해 서버의 지금 시각을 추정한다. */
export function serverClock(session: { now: string; receivedAt: number }): () => number {
  return () => Date.parse(session.now) + (Date.now() - session.receivedAt);
}

/**
 * 서버 시각이 dueMs 에 닿으면 onDue 를 부른다. 해제 함수를 돌려준다.
 * 부른 뒤에도 해제되지 않으면 서버가 아직 기한 전이라고 본 것이므로 잠시 뒤 다시 부른다.
 */
export function atServerTime(dueMs: number, serverNow: () => number, onDue: () => void, retryMs = 10_000): () => void {
  let timer: ReturnType<typeof setTimeout>;
  const delay = () => Math.min(Math.max(dueMs - serverNow(), 0), MAX_DELAY);
  const run = () => {
    if (dueMs - serverNow() > 0) {
      timer = setTimeout(run, delay());
      return;
    }
    onDue();
    timer = setTimeout(run, retryMs);
  };
  timer = setTimeout(run, delay());
  return () => clearTimeout(timer);
}
