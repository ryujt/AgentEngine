import type { ReactNode } from "react";
import type { CaseResponse, Role } from "../../../server/src/contracts.ts";
import { Icon, Link, Spinner, Tag } from "../components/ui.tsx";
import { kstDateTime, won } from "../lib/format.ts";
import { caption, CAUSES, failureText, isActive, todo, type CaseScene } from "../lib/presentation.ts";
import type { Form } from "../lib/validation.ts";
import { casePath, newRunPath } from "../router.ts";

export interface CheckState { state: "idle" | "sending" | "checking" | "failed" | "unknown"; message?: string }
export type Recovery = "none" | "checking" | "unknown";

const LABELS = { review: "확인 기록 검토", draft: "확인 요청 초안 검토", schedule: "재확인 일정 검토" };

const Block = ({ title, warn, children }: { title: string; warn?: boolean; children: ReactNode }) => (
  <div className={`todo ${warn ? "warn" : ""}`}><b>{title}</b><p>{children}</p></div>
);
const NewRun = () => <Link className="btn" to={newRunPath}>새 조사로 이동</Link>;
const Helper = ({ children }: { children: ReactNode }) => <p className="helper"><Icon name="info" size={15} />{children}</p>;

export function CaseResult({ data, scene, role, today, recovery, check, onCite, onReview, onRecover, onRecheck }: {
  data: CaseResponse; scene: CaseScene; role: Role; today: string; recovery: Recovery; check: CheckState;
  onCite(id: string): void; onReview(form: Form, trigger: HTMLButtonElement): void;
  onRecover(): void; onRecheck(): void;
}) {
  const past = ["scheduled", "due", "outstanding", "paid", "overpaid", "stale"].includes(scene);
  const cause = data.cause ? CAUSES[data.cause]
    : data.status === "failed" ? { text: "조회 실패", tone: "red" }
    : data.status === "balance" ? { text: "조사 전", tone: "slate" }
    : data.status === "cancelled" ? { text: "중단", tone: "slate" }
    : data.status === "stale" ? { text: "자료 변경", tone: "amber" }
    : { text: "조사 중", tone: "slate" };

  let title: string;
  let finding: string | null = data.finding;
  if (data.cause) title = caption(data, today);
  else if (data.status === "failed") {
    title = "조사를 마치지 못했어요";
    finding = `${failureText(data.errorCode)} 근거가 없다는 뜻은 아닙니다.`;
  } else if (data.status === "balance") {
    title = "아직 원인을 조사하지 않았어요";
    finding = "잔액만 조회한 결과입니다. 반품·계약 대조나 메일 단계로 조사하면 원인을 확인할 수 있습니다.";
  } else if (data.status === "cancelled") {
    title = "조사를 중단했어요";
    finding = "이 청구서의 조사 의견은 없습니다.";
  } else if (data.status === "stale") {
    title = "조사 중에 자료가 바뀌었어요";
    finding = "바뀐 자료는 새 조사에서 확인할 수 있습니다.";
  } else {
    title = "자료를 대조하고 있어요";
    finding = "조사가 끝나면 의견이 보입니다.";
  }

  const followup = data.followup;
  const last = followup?.checks.at(-1);
  const decision = data.decision;
  const payload = (decision?.payload ?? {}) as { note?: string; subject?: string; body?: string; reason?: string; dueAt?: string };
  const manager = role === "manager";
  const checking = check.state === "sending" || check.state === "checking";

  const recheck = manager && followup?.status === "open" && followup.due && (
    <>
      {check.state === "failed" && (
        <Block title="입금 재확인 실패" warn>{check.message ?? "원장 조회가 지연되고 있습니다."} 기존 일정과 직전 확인 결과는 유지됩니다.</Block>
      )}
      {check.state === "unknown" && <Block title="입금 확인 결과 확인 중" warn>응답이 끊겼습니다. 같은 요청의 결과를 확인하세요.</Block>}
      <button type="button" className="btn" disabled={checking} onClick={onRecheck}>
        {checking ? <Spinner /> : <Icon name="wallet" size={16} />}
        {checking ? "확인 중" : check.state === "failed" ? "다시 확인" : check.state === "unknown" ? "확인 결과 조회" : "입금 재확인"}
      </button>
    </>
  );
  const compare = last && (
    <dl className="compare numbers">
      <div><dt>조사 당시 미수금</dt><dd>{won(data.snapshot.balanceWon)}<span>원</span></dd></div>
      <div><dt>현재 잔액</dt><dd>{won(last.balanceWon)}<span>원</span></dd></div>
    </dl>
  );
  const from = decision?.from && (
    <p className="from">다른 조사에서 승인한 기록입니다. <Link className="text-link" to={casePath(decision.from.runId, decision.from.caseId)}>승인한 조사 건 열기</Link></p>
  );
  const changed = decision && data.sourceChanged && <Helper>이후 자료가 변경됐습니다. 위 기록은 조사 당시 기준입니다.</Helper>;

  // 같은 청구서의 다른 일정이 열려 있으면 새 일정을 승인할 수 없다.
  const blocked = data.action === "schedule" ? data.blockingFollowup ?? null : null;

  let result: ReactNode;
  if (recovery !== "none") {
    result = (
      <>
        <Block title="저장 결과 확인 중" warn>응답이 끊겼습니다. 같은 요청의 저장 결과를 확인하세요.</Block>
        <button type="button" className="btn" disabled={recovery === "checking"} onClick={onRecover}>
          {recovery === "checking" ? <Spinner /> : <Icon name="search" size={16} />}저장 결과 확인
        </button>
      </>
    );
  } else if (scene === "stale") {
    result = <><Block title="자료가 변경됐습니다" warn>입금이나 증빙이 바뀌어 이전 제안을 저장할 수 없습니다. 최신 기준으로 다시 조사하세요.</Block><NewRun /></>;
  } else if (scene === "confirmed") {
    result = <Block title="내부 확인 기록을 저장했습니다">{payload.note}{"\n"}장부 금액은 그대로 유지됩니다.</Block>;
  } else if (scene === "saved") {
    result = <Block title="초안을 저장했습니다 · 미발송">{payload.subject}{"\n\n"}{payload.body}</Block>;
  } else if (scene === "rejected") {
    result = <><Block title="제안을 반려했습니다" warn>{payload.reason}{"\n"}후속 조치는 생성되지 않았습니다.</Block><NewRun /></>;
  } else if (scene === "schedule-done") {
    result = <Block title="재확인 일정을 등록했습니다">{payload.dueAt ? kstDateTime(payload.dueAt) : ""}</Block>;
  } else if (scene === "scheduled") {
    result = <Block title="재확인 일정을 등록했습니다">{kstDateTime(followup!.dueAt)}{"\n"}기한이 되면 이 화면에서 최신 입금을 확인할 수 있습니다.</Block>;
  } else if (scene === "due") {
    result = <><Block title="지금 입금을 확인할 수 있습니다">{kstDateTime(followup!.dueAt)} · 확인 기한 도래{"\n"}{manager ? "아래 버튼으로 현재 잔액을 조회하세요." : "담당자가 입금을 확인할 수 있습니다."}</Block>{recheck}</>;
  } else if (scene === "outstanding") {
    const reduced = data.snapshot.balanceWon - last!.balanceWon;
    result = (
      <>
        <Block title={reduced > 0 ? `입금 후 ${won(last!.balanceWon)}원이 남았습니다` : `아직 ${won(last!.balanceWon)}원이 남았습니다`} warn>
          {kstDateTime(last!.checkedAt)} 확인{reduced > 0 ? ` · 조사 이후 ${won(reduced)}원 감소` : ""}{"\n"}추가 입금이 배정되면 다시 확인하세요.
        </Block>
        {compare}{recheck}
      </>
    );
  } else if (scene === "paid") {
    result = <><Block title="정산 확인 · 현재 잔액 0원">{last ? `${kstDateTime(last.checkedAt)} 확인` : ""}{"\n"}재확인을 마쳤습니다. 위 금액은 조사 당시 기록입니다.</Block>{compare}</>;
  } else if (scene === "overpaid") {
    const balance = last?.balanceWon ?? 0;
    result = (
      <>
        <Block title={`${won(Math.abs(balance))}원 초과 입금`} warn>
          {last ? `${kstDateTime(last.checkedAt)} 확인` : ""}{"\n"}현재 잔액은 {won(balance)}원입니다. 배정 내역을 별도로 대조하세요.
        </Block>
        {compare}<NewRun />
      </>
    );
  } else if (scene === "failed" || scene === "balance" || scene === "cancelled" || scene === "running") {
    result = scene === "running" ? null : <Block title="다음 행동">{scene === "failed" ? "조사 목록에서 실패한 건을 다시 조사하세요." : "조사 목록에서 새 조사를 시작하세요."}</Block>;
  } else {
    const action = data.action;
    result = (
      <>
        {blocked ? (
          <>
            <Block title="이 청구서에 진행 중인 재확인 일정이 있습니다" warn>
              {kstDateTime(blocked.dueAt)} 입금 확인 예정입니다. 새 일정은 승인할 수 없습니다.
            </Block>
            <Link className="btn" to={casePath(blocked.runId, blocked.caseId)}>기존 일정의 조사 건 열기</Link>
          </>
        ) : <Block title="권장 행동">{todo(data, today)}</Block>}
        {data.canDecide && manager && action && action !== "none" ? (
          <div className="actions">
            {!blocked && (
              <button type="button" className="btn" onClick={(e) => onReview(action, e.currentTarget)}>
                <Icon name={action === "schedule" ? "calendar" : action === "draft" ? "mail" : "check"} size={16} />{LABELS[action]}
              </button>
            )}
            <button type="button" className="btn secondary" onClick={(e) => onReview("reject", e.currentTarget)}>반려</button>
          </div>
        ) : !manager ? (
          <Helper>조회 권한으로 열었습니다. 담당자만 저장할 수 있습니다.</Helper>
        ) : action && action !== "none" ? (
          <Helper>{isActive(data.runStatus) ? "조사가 끝난 뒤 검토할 수 있습니다." : "지금은 이 제안을 저장할 수 없습니다."}</Helper>
        ) : null}
      </>
    );
  }

  return (
    <section className="card panel opinion" aria-label="조사 의견">
      <div className="panelhead">
        <h2><Icon name="analysis" size={20} />{past ? "조사 당시 의견" : "조사 의견"}</h2>
        <span className="cue">Codex</span>
      </div>
      <Tag tone={cause.tone}>{cause.text}</Tag>
      <h3>{title}</h3>
      {finding && <p>{finding}</p>}
      {data.cause && data.missing && <p className="missing"><b>확인되지 않은 점</b> {data.missing}</p>}
      {data.evidenceIds.length > 0 && (
        <div className="citations">
          인용 자료 {data.evidenceIds.map((id) => <button key={id} type="button" className="mono" onClick={() => onCite(id)}>{id}</button>)}
        </div>
      )}
      <div className="result" tabIndex={-1} id="result">{result}{from}{changed}</div>
    </section>
  );
}
