import { useCallback, useEffect, useRef, useState } from "react";
import type { LatestRunResponse, OpenFollowup, RunResponse } from "../../../server/src/contracts.ts";
import { ApiFailure, request } from "../api/client.ts";
import { findPending, keyFor, lookupCommand, sendCommand, type CommandKind, type Lookup, type Outcome, type Target } from "../api/commands.ts";
import type { Session } from "../App.tsx";
import { CaseTable } from "../components/CaseTable.tsx";
import { OpenFollowups } from "../components/OpenFollowups.tsx";
import { RunForm, type RunInput } from "../components/RunForm.tsx";
import { RunSummary } from "../components/RunSummary.tsx";
import { Blank, Icon, Notice, Tag } from "../components/ui.tsx";
import { period } from "../lib/format.ts";
import { useRevalidate } from "../lib/useRevalidate.ts";
import { isActive, RUN_FLAGS } from "../lib/presentation.ts";
import { listPath, navigate } from "../router.ts";

const POLL_MS = 2000;

type View =
  | { for: string; type: "run"; run: RunResponse }
  | { for: string; type: "start"; followups: OpenFollowup[] }
  | { for: string; type: "disconnected" }
  | { for: string; type: "missing" };

/** 마지막 쓰기 요청의 상태. 본문은 메모리에만 둔다. */
interface Command {
  kind: Exclude<CommandKind, "decision" | "check">;
  state: "sending" | "checking" | "unknown" | "absent" | "busy" | "rejected";
  message?: string;
  code?: string;
  key: string;
  body?: string;
  path?: string;
}

const NAMES: Record<Command["kind"], string> = { run: "조사 시작", retry: "재시도", cancel: "조사 중단" };

export function InvestigationsPage({ session, runId, fresh, refreshSession }: {
  session: Session; runId: string | null; fresh: boolean; refreshSession(): void;
}) {
  const want = runId ?? (fresh ? "new" : "latest");
  const [stored, setView] = useState<View | null>(null);
  const [reload, setReload] = useState(0);
  const [command, setCommand] = useState<Command | null>(null);
  const alive = useRef(true);
  /** 다음 조회가 배경 갱신인지 */
  const quiet = useRef(false);
  const activeRef = useRef(false);
  const view = stored?.for === want ? stored : null;
  const manager = session.user.role === "manager";

  // 조회. 다음 조회는 앞선 응답 2초 뒤에 예약한다. 화면을 벗어나면 조회만 취소한다.
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // 배경 갱신이 한 번 실패하면 보던 내용을 그대로 둔다.
    let background = quiet.current;
    quiet.current = false;
    let active = activeRef.current;
    const read = async () => {
      try {
        if (!runId) {
          const latest = await request<LatestRunResponse>("/runs/latest", { signal });
          if (signal.aborted) return;
          if (latest.run && !fresh) navigate(listPath(latest.run.runId), true);
          else setView({ for: want, type: "start", followups: latest.openFollowups });
          return;
        }
        const run = await request<RunResponse>(`/runs/${encodeURIComponent(runId)}`, { signal });
        if (signal.aborted) return;
        setView({ for: want, type: "run", run });
        background = false;
        active = isActive(run.status);
        activeRef.current = active;
        if (active) timer = setTimeout(() => void read(), POLL_MS);
      } catch (error) {
        if (signal.aborted || !(error instanceof ApiFailure)) return;
        const keep = background && error.status !== 404;
        background = false;
        setView((previous) => keep && previous?.for === want && (previous.type === "run" || previous.type === "start")
          ? previous
          : { for: want, type: error.status === 404 ? "missing" : "disconnected" });
        if (keep && active) timer = setTimeout(() => void read(), POLL_MS);
      }
    };
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [want, runId, fresh, reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);

  const items = view?.type === "run" ? view.run.openFollowups : view?.type === "start" ? view.followups : [];
  const waiting = items.filter((f) => !f.due).map((f) => Date.parse(f.dueAt));
  useRevalidate(() => { quiet.current = true; refresh(); }, waiting.length ? Math.min(...waiting) : null, session);

  const settle = useCallback((base: Omit<Command, "state">, outcome: Outcome<{ runId?: string }> | Lookup<{ runId?: string }>) => {
    if (!alive.current) return;
    if (outcome.type === "stored") {
      setCommand(null);
      if (base.kind === "run" && outcome.data.runId) navigate(listPath(outcome.data.runId));
      else refresh();
    } else if (outcome.type === "rejected") {
      const { code, message } = outcome.failure;
      setCommand({ ...base, state: "rejected", code, message });
      if (code === "AI_NOT_READY") refreshSession();
      else refresh();
    } else if (outcome.type === "busy") {
      setCommand({ ...base, state: "busy", message: outcome.failure.message });
    } else {
      setCommand({ ...base, state: outcome.type });
    }
  }, [refresh, refreshSession]);

  // 새로고침 전에 보낸 요청이 있으면 결과를 먼저 확인한다.
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    const targets: Target[] = [{ kind: "run" }, ...(runId ? [{ kind: "retry" as const, runId }, { kind: "cancel" as const, runId }] : [])];
    for (const target of targets) {
      const pending = findPending(target);
      if (!pending) continue;
      const base = { kind: pending.kind as Command["kind"], key: pending.key };
      setCommand({ ...base, state: "checking" });
      void lookupCommand<{ runId?: string }>(pending.key).then((result) => { if (!cancelled) settle(base, result); });
      break;
    }
    return () => {
      cancelled = true;
      alive.current = false;
    };
  }, [runId, settle]);

  const send = async (kind: Command["kind"], path: string, body: string) => {
    const previous = command?.kind === kind && command.body !== undefined && command.state !== "rejected" ? { key: command.key, body: command.body } : null;
    const base = { kind, path, body, key: keyFor(previous, body) };
    setCommand({ ...base, state: "sending" });
    const target: Target = kind === "run" ? { kind } : { kind, runId: runId! };
    let outcome: Outcome<{ runId?: string }> | Lookup<{ runId?: string }> = await sendCommand({ path, body, key: base.key, target });
    if (outcome.type === "unknown") {
      if (alive.current) setCommand({ ...base, state: "checking" });
      outcome = await lookupCommand<{ runId?: string }>(base.key);
    }
    settle(base, outcome);
  };

  const check = async (current: Command) => {
    setCommand({ ...current, state: "checking" });
    settle(current, await lookupCommand<{ runId?: string }>(current.key));
  };

  const start = (input: RunInput) => void send("run", "/runs", JSON.stringify(input));

  if (!view) {
    return <Blank spin title="조사 내역을 불러오고 있습니다">최근 조회한 기준일과 처리 상태를 확인합니다.</Blank>;
  }
  if (view.type === "disconnected") {
    return (
      <Blank title="조사 결과를 불러오지 못했습니다" action={<button type="button" className="btn" onClick={() => { setView(null); refresh(); }}>결과 다시 조회</button>}>
        조사는 서버에서 계속됩니다. 같은 조사 내역을 다시 불러오세요.
      </Blank>
    );
  }
  if (view.type === "missing") {
    return (
      <Blank title="조사 내역을 찾지 못했습니다" action={<button type="button" className="btn" onClick={() => navigate(listPath())}>최근 조사 열기</button>}>
        주소의 조사 번호를 확인해 주세요.
      </Blank>
    );
  }

  const run = view.type === "run" ? view.run : null;
  const followups = view.type === "run" ? view.run.openFollowups : view.followups;
  const active = run ? isActive(run.status) : false;
  const busy = command?.state === "sending" || command?.state === "checking";
  const aiDown = !session.ai.ready || command?.code === "AI_NOT_READY";
  const empty = run?.status === "completed" && run.progress.total === 0;
  const flag = command?.code === "AI_NOT_READY" ? { text: "연결 확인 필요", tone: "amber" }
    : run ? RUN_FLAGS[run.status] : { text: "새 조사", tone: "slate" };
  const failed = run?.cases.filter((c) => c.status === "failed") ?? [];
  const stale = run?.cases.filter((c) => c.status === "stale" || c.sourceChanged) ?? [];
  const kept = run ? run.progress.total - run.progress.failed : 0;

  const retryButton = manager && failed.length > 0 && (
    <button type="button" className="btn secondary small" disabled={busy}
      onClick={() => void send("retry", `/runs/${encodeURIComponent(run!.runId)}/retry`, JSON.stringify({ caseIds: failed.map((c) => c.caseId) }))}>
      {failed.length}건 재시도
    </button>
  );

  return (
    <>
      <div className="heading">
        <div>
          <div className="line">
            <h1>미수금 조사</h1>
            <Tag tone={`pill ${flag.tone}`} {...(run?.status === "completed" ? { icon: "check" as const } : {})}>{flag.text}</Tag>
          </div>
          <p>{run ? period(run.asOf) : "이번 달 미수금을 조사하고 거래처별 처리 방법을 알아보세요."}</p>
        </div>
        {manager && (
          <RunForm key={run?.runId ?? "new"} today={session.today} active={active} busy={busy}
            initial={{ asOf: run?.asOf ?? session.today, stage: run?.stage ?? "followup" }}
            onStart={start}
            onCancel={() => void send("cancel", `/runs/${encodeURIComponent(run!.runId)}/cancel`, "{}")} />
        )}
      </div>

      {command && (command.state === "checking" || command.state === "sending") && (
        <Notice spin title={command.state === "checking" ? `${NAMES[command.kind]} 결과를 확인하고 있습니다` : `${NAMES[command.kind]} 요청을 보내고 있습니다`} />
      )}
      {command?.state === "unknown" && (
        <Notice tone="amber" title={`${NAMES[command.kind]} 결과 확인 중`}
          action={<button type="button" className="btn secondary small" onClick={() => void check(command)}>결과 확인</button>}>
          응답이 끊겼습니다. 같은 요청의 결과를 확인해 주세요.
        </Notice>
      )}
      {(command?.state === "absent" || command?.state === "busy") && (
        <Notice tone="amber" title={`${NAMES[command.kind]} 요청이 반영되지 않았습니다`}
          action={command.body !== undefined
            ? <button type="button" className="btn secondary small" onClick={() => void send(command.kind, command.path!, command.body!)}>다시 보내기</button>
            : undefined}>
          {command.message ?? (command.body !== undefined ? "같은 요청을 다시 보낼 수 있습니다." : "필요하면 다시 실행해 주세요.")}
        </Notice>
      )}
      {command?.state === "rejected" && command.code !== "AI_NOT_READY" && (
        <Notice tone="red" title={`${NAMES[command.kind]} 요청을 처리하지 못했습니다`}>{command.message}</Notice>
      )}
      {aiDown && !active && (
        <Notice tone="amber" title="Codex 연결을 확인해 주세요"
          action={manager
            ? <button type="button" className="btn secondary small" disabled={busy} onClick={() => start({ asOf: run?.asOf ?? session.today, stage: "balances" })}>잔액만 보기</button>
            : undefined}>
          {command?.code === "AI_NOT_READY" && command.message ? `${command.message} ` : ""}서버 설정과 도구 등록 상태를 확인하세요. 지금은 잔액만 조회할 수 있습니다.
        </Notice>
      )}

      {!run && (
        <>
          <OpenFollowups items={followups} runId={null} />
          <Blank icon="compare" title={fresh ? "새 조사를 시작하세요" : "첫 조사를 시작하세요"}>
            {manager ? "기준일과 조사 단계를 골라 주세요. 잔액 조회부터 후속 조치 제안까지 세 단계로 살펴볼 수 있습니다." : "아직 조회할 조사 내역이 없습니다. 조사 실행은 담당자에게 요청하세요."}
          </Blank>
        </>
      )}

      {run && empty && (
        <>
          <OpenFollowups items={followups} runId={run.runId} />
          <Blank icon="check" title="기한이 도래한 미수금이 없습니다">
            {run.asOf}까지 납기가 도래한 청구서는 0건입니다. 기준일을 바꿔 다시 조사할 수 있습니다.
          </Blank>
        </>
      )}

      {run && !empty && (
        <>
          {run.progress.total > 0 && <RunSummary totals={run.totals} count={run.progress.total} />}
          <OpenFollowups items={followups} runId={run.runId} />
          {active && (
            <Notice spin title="자료를 대조하고 있습니다">
              {run.progress.total ? `${run.progress.finished} / ${run.progress.total}건 완료 · 청구서별 증빙 확인 중` : "조사 대상을 확인하고 있습니다"}
            </Notice>
          )}
          {run.status === "partial" && (
            <Notice tone="amber" title={failed.length === 1 ? `${failed[0]!.customer}의 자료를 조회하지 못했습니다` : failed.length ? `${failed.length}건의 조사를 마치지 못했습니다` : "자료가 변경된 건이 있습니다"}
              action={retryButton || undefined}>
              {kept}건의 결과를 보존했습니다.{failed.length > 0 && ` 실패한 ${failed.length}건만 다시 조사할 수 있습니다.`}
              {stale.length > 0 && ` 자료가 변경된 ${stale.length}건은 새 조사를 시작하세요.`}
            </Notice>
          )}
          {run.status === "failed" && (
            <Notice tone="red" title={`${run.progress.total}건의 조사를 마치지 못했습니다`} action={retryButton || undefined}>
              도구 연결을 확인한 뒤 다시 시도해 주세요. 장부 잔액은 정상적으로 계산됐습니다.
              {failed.length === 0 && " 자료가 변경돼 새 조사가 필요합니다."}
            </Notice>
          )}
          {run.status === "cancelled" && (
            <Notice tone="amber" title="조사를 중단했습니다">
              완료한 {run.cases.filter((c) => c.status === "ready" || c.status === "balance").length}건을 보존했습니다. 검토를 진행하려면 새 조사를 시작하세요.
            </Notice>
          )}
          {run.status === "completed" && run.stage === "balances" && (
            <Notice tone="green" title="장부에서 청구와 입금을 대조했습니다">다음 단계에서 반품과 할인 조건을 조사할 수 있습니다.</Notice>
          )}
          {run.status === "completed" && run.stage === "evidence" && (
            <Notice tone="green" title={`반품과 계약에서 ${run.cases.filter((c) => c.cause === "return" || c.cause === "discount").length}건의 단서를 찾았습니다`}>
              메일까지 확인하면 나머지 건의 후속 조치를 검토할 수 있습니다.
            </Notice>
          )}
          {!manager && (
            <Notice title="조회 전용으로 열었습니다">증빙을 확인할 수 있습니다. 조사 실행과 결정 저장은 담당자에게 요청하세요.</Notice>
          )}
          {run.cases.length > 0 && (
            <CaseTable key={run.runId} runId={run.runId} runStatus={run.status} stage={run.stage} cases={run.cases} followups={followups} />
          )}
          <p className="helper"><Icon name="info" size={15} />반품 승인, 조건부 할인, 입금 약속은 장부에 반영되기 전까지 미수금에 포함됩니다.</p>
        </>
      )}
    </>
  );
}
