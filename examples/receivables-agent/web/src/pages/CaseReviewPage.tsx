import { useCallback, useEffect, useRef, useState } from "react";
import type { CaseResponse, DecisionPayload, DecisionRequest } from "../../../server/src/contracts.ts";
import { ApiFailure, request } from "../api/client.ts";
import { findPending, keyFor, lookupCommand, sendCommand, type Lookup, type Outcome, type Target } from "../api/commands.ts";
import type { Session } from "../App.tsx";
import { EvidencePanel, type EvidenceHandle } from "../components/EvidencePanel.tsx";
import { Blank, Icon, Link, Notice, Tag } from "../components/ui.tsx";
import { serverClock } from "../lib/due.ts";
import { dotDate, won } from "../lib/format.ts";
import { useRevalidate } from "../lib/useRevalidate.ts";
import { CAUSES, caseScene, caseTag, evidenceRows, isActive, promisedDate, stageName } from "../lib/presentation.ts";
import type { Form } from "../lib/validation.ts";
import { listPath } from "../router.ts";
import { CaseResult, type CheckState, type Recovery } from "./CaseResult.tsx";
import { ReviewDialog, type SaveState } from "./ReviewDialog.tsx";

const POLL_MS = 2000;
type View = { type: "loading" } | { type: "case"; data: CaseResponse } | { type: "error" } | { type: "missing" };

export function CaseReviewPage({ session, runId, caseId }: { session: Session; runId: string; caseId: string }) {
  const [view, setView] = useState<View>({ type: "loading" });
  const [reload, setReload] = useState(0);
  const [form, setForm] = useState<Form | null>(null);
  const [save, setSave] = useState<SaveState>({ state: "idle" });
  const [recovery, setRecovery] = useState<Recovery>("none");
  const [check, setCheck] = useState<CheckState>({ state: "idle" });
  const [staleSeen, setStaleSeen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const evidence = useRef<EvidenceHandle>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const focusResult = useRef(false);
  const alive = useRef(true);
  /** 마지막 결정 요청. 본문은 메모리에만 둔다. */
  const sent = useRef<{ key: string; body: string } | null>(null);
  const checkSent = useRef<{ key: string; body: string } | null>(null);
  const decisionKey = useRef<string | null>(null);
  /** 검토 창을 연 때의 버전. 배경 갱신이 있어도 요청 본문이 바뀌지 않는다. */
  const formVersion = useRef(0);
  const quiet = useRef(false);
  const activeRef = useRef(false);

  const base = `/runs/${encodeURIComponent(runId)}/cases/${encodeURIComponent(caseId)}`;
  const refresh = useCallback(() => setReload((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // 배경 갱신이 한 번 실패하면 보던 내용과 편집 중인 입력을 그대로 둔다.
    let background = quiet.current;
    quiet.current = false;
    const read = async () => {
      try {
        const data = await request<CaseResponse>(base, { signal });
        if (signal.aborted) return;
        setView({ type: "case", data });
        background = false;
        activeRef.current = isActive(data.runStatus);
        if (activeRef.current) timer = setTimeout(() => void read(), POLL_MS);
      } catch (error) {
        if (signal.aborted || !(error instanceof ApiFailure)) return;
        const keep = background && error.status !== 404;
        background = false;
        setView((previous) => keep && previous.type === "case" ? previous : { type: error.status === 404 ? "missing" : "error" });
        if (keep && activeRef.current) timer = setTimeout(() => void read(), POLL_MS);
      }
    };
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [base, reload]);

  const settleDecision = useCallback((outcome: Outcome<unknown> | Lookup<unknown>) => {
    if (!alive.current) return;
    if (outcome.type === "stored") {
      sent.current = null;
      setForm(null);
      setRecovery("none");
      setSave({ state: "idle" });
      focusResult.current = true;
      refresh();
    } else if (outcome.type === "rejected") {
      sent.current = null;
      setRecovery("none");
      const { status, code, message } = outcome.failure;
      if (status === 409 && code !== "KEY_REUSED") {
        setForm(null);
        setSave({ state: "idle" });
        if (code === "STALE_SOURCE") setStaleSeen(true);
        else setNotice(code === "ALREADY_DECIDED" ? `${message} 저장된 기록을 다시 불러왔습니다.` : message);
        focusResult.current = true;
        refresh();
      } else {
        setSave({ state: "rejected", message });
        if (status === 404) refresh();
      }
    } else if (outcome.type === "busy") {
      setRecovery("none");
      setSave({ state: "busy", message: outcome.failure.message });
    } else if (outcome.type === "absent") {
      setRecovery("none");
      setSave({ state: "absent" });
      // 새로고침 뒤에는 본문이 없으므로 다시 입력해야 한다.
      if (!sent.current) {
        setNotice("이전 요청은 저장되지 않았습니다. 내용을 다시 입력해 주세요.");
        refresh();
      }
    } else {
      setRecovery("unknown");
      setSave({ state: "unknown" });
    }
  }, [refresh]);

  const settleCheck = useCallback((outcome: Outcome<unknown> | Lookup<unknown>) => {
    if (!alive.current) return;
    if (outcome.type === "stored") {
      checkSent.current = null;
      setCheck({ state: "idle" });
      focusResult.current = true;
      refresh();
    } else if (outcome.type === "rejected") {
      checkSent.current = null;
      if (outcome.failure.status === 409) {
        setCheck({ state: "idle" });
        setNotice(outcome.failure.message);
        refresh();
      } else {
        setCheck({ state: "failed", message: outcome.failure.message });
      }
    } else if (outcome.type === "unknown") {
      setCheck({ state: "unknown" });
    } else {
      setCheck({ state: "failed", ...(outcome.type === "busy" ? { message: outcome.failure.message } : {}) });
    }
  }, [refresh]);

  // 새로고침 전에 보낸 저장 요청이 있으면 결과를 먼저 확인한다. 조회만 한다.
  useEffect(() => {
    alive.current = true;
    let cancelled = false;
    const pending = findPending({ kind: "decision", runId, caseId });
    if (pending) {
      decisionKey.current = pending.key;
      setRecovery("checking");
      void lookupCommand(pending.key).then((result) => { if (!cancelled) settleDecision(result); });
    }
    return () => {
      cancelled = true;
      alive.current = false;
    };
  }, [runId, caseId, settleDecision]);

  const data = view.type === "case" ? view.data : null;
  const followupId = data?.followup?.id;

  useEffect(() => {
    if (!followupId) return;
    const pending = findPending({ kind: "check", runId, caseId, followupId });
    if (!pending) return;
    checkSent.current = null;
    setCheck({ state: "checking" });
    void lookupCommand(pending.key).then((result) => {
      if (result.type === "absent") {
        if (alive.current) setCheck({ state: "idle" });
      } else settleCheck(result);
    });
  }, [followupId, runId, caseId, settleCheck]);

  useEffect(() => {
    if (focusResult.current && data && !form) {
      focusResult.current = false;
      document.getElementById("result")?.focus();
    }
  }, [data, form]);

  const serverNow = serverClock(session);
  const followup = data?.followup;
  const dueMs = followup?.status === "open" && !followup.due ? Date.parse(followup.dueAt) : null;
  useRevalidate(() => { quiet.current = true; refresh(); }, dueMs, session);

  const confirm = async (payload: DecisionPayload) => {
    if (!data || !form || data.action === null || data.action === "none") return;
    const body: DecisionRequest = { version: formVersion.current, outcome: form === "reject" ? "reject" : "approve", action: data.action, payload };
    const text = JSON.stringify(body);
    const key = keyFor(sent.current, text);
    sent.current = { key, body: text };
    decisionKey.current = key;
    setNotice(null);
    setSave({ state: "sending" });
    let outcome: Outcome<unknown> | Lookup<unknown> = await sendCommand({ path: `${base}/decisions`, body: text, key, target: { kind: "decision", runId, caseId } });
    if (outcome.type === "unknown") {
      if (alive.current) setSave({ state: "checking" });
      outcome = await lookupCommand(key);
    }
    settleDecision(outcome);
  };

  const recover = async () => {
    const key = decisionKey.current;
    if (!key) return;
    setRecovery("checking");
    if (form) setSave({ state: "checking" });
    settleDecision(await lookupCommand(key));
  };

  const recheck = async () => {
    const followup = data?.followup;
    if (!followup) return;
    const target: Target = { kind: "check", runId, caseId, followupId: followup.id };
    setNotice(null);
    const pending = findPending(target);
    if (check.state === "unknown" && pending) {
      setCheck({ state: "checking" });
      settleCheck(await lookupCommand(pending.key));
      return;
    }
    const body = JSON.stringify({ version: followup.version });
    const key = keyFor(checkSent.current, body);
    checkSent.current = { key, body };
    setCheck({ state: "sending" });
    let outcome: Outcome<unknown> | Lookup<unknown> = await sendCommand({ path: `/followups/${encodeURIComponent(followup.id)}/checks`, body, key, target });
    if (outcome.type === "unknown") {
      if (alive.current) setCheck({ state: "checking" });
      outcome = await lookupCommand(key);
    }
    settleCheck(outcome);
  };

  const close = () => {
    setForm(null);
    // 저장 결과를 모르면 본문은 버리고 확인 동작은 화면에 남긴다.
    if (save.state !== "unknown") setSave({ state: "idle" });
    sent.current = null;
    const button = trigger.current;
    requestAnimationFrame(() => (button?.isConnected ? button : document.getElementById("result"))?.focus());
  };

  const back = <Link className="back" to={listPath(runId)}><Icon name="back" size={16} />조사 목록</Link>;

  if (view.type === "loading") return <>{back}<Blank spin title="조사 내역을 불러오고 있습니다">청구서와 조회 범위를 확인합니다.</Blank></>;
  if (view.type === "error") {
    return (
      <>{back}<Blank title="조사 내역을 열 수 없습니다" action={<button type="button" className="btn" onClick={() => { setView({ type: "loading" }); refresh(); }}>다시 조회</button>}>
        연결을 확인한 뒤 다시 조회하세요.
      </Blank></>
    );
  }
  if (view.type === "missing") return <>{back}<Blank title="조사 건을 찾지 못했습니다">목록에서 청구서를 다시 선택하세요.</Blank></>;

  const item = view.data;
  const scene = caseScene(item, staleSeen);
  const tag = recovery !== "none" ? { text: "결과 확인 중", tone: "amber" }
    : save.state === "sending" ? { text: "저장 중", tone: "" }
    : check.state === "failed" ? { text: "재확인 실패", tone: "amber" }
    : caseTag(scene, item);
  const rows = evidenceRows(item);
  const open = rows
    .filter((r) => r.state === "failed"
      || (r.state === "done" && (r.tool === "get_returns" || r.tool === "get_contract" || r.tool === "search_emails"))
      || (r.tool === "get_payments" && (item.cause === "unknown" || item.cause === "promise")))
    .map((r) => r.tool);
  const color = item.cause ? CAUSES[item.cause].tone : "slate";
  const amount = (label: string, value: number) => <div><dt>{label}</dt><dd>{won(value)}<span>원</span></dd></div>;

  return (
    <>
      {back}
      <div className="heading case-title">
        <div className="identity">
          <span className={`symbol ${color}`} aria-hidden="true">{item.customer.slice(0, 1)}</span>
          <div>
            <div className="line"><h1>{item.customer}</h1><Tag tone={tag.tone || "pill"}>{tag.text}</Tag></div>
            <p>청구서 {item.invoiceId} · 납기 {dotDate(item.dueOn)}</p>
          </div>
        </div>
        <div className="minor">{dotDate(item.asOf)} 기준 · {stageName(item.stage)}</div>
      </div>
      {notice && <Notice tone="amber" title="확인해 주세요">{notice}</Notice>}
      <dl className="card balance numbers">
        {amount("청구액", item.invoicedWon)}
        {amount("입금 배정액", item.paidWon)}
        {amount("반영 조정액", item.postedWon)}
        {amount("조사 당시 미수금", item.balanceWon)}
      </dl>
      <div className="split">
        <EvidencePanel ref={evidence} rows={rows} initialOpen={open} />
        <CaseResult data={item} scene={scene} role={session.user.role} today={session.today} recovery={form ? "none" : recovery} check={check}
          onCite={(id) => evidence.current?.reveal(id)}
          onReview={(next, button) => { trigger.current = button; formVersion.current = item.version; sent.current = null; setSave({ state: "idle" }); setNotice(null); setForm(next); }}
          onRecover={() => void recover()} onRecheck={() => void recheck()} />
      </div>
      <p className="helper"><Icon name="info" size={15} />조사 의견은 검토를 위한 제안입니다. 장부 변경이나 메일 발송은 실행되지 않습니다.</p>
      {form && (
        <ReviewDialog form={form} data={item} save={save} promisedDate={promisedDate(item)} serverNow={serverNow}
          onClose={close} onConfirm={(payload) => void confirm(payload)} onCheck={() => void recover()} />
      )}
    </>
  );
}
