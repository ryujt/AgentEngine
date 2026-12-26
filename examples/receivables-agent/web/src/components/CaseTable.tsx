import { useState } from "react";
import type { CaseRow, OpenFollowup, RunStatus, Stage } from "../../../server/src/contracts.ts";
import { shortDue, won } from "../lib/format.ts";
import { causeLabel, filterCases, nextStep } from "../lib/presentation.ts";
import { casePath } from "../router.ts";
import { Blank, Icon, Link, Tag } from "./ui.tsx";

export function CaseTable({ runId, runStatus, stage, cases, followups }: {
  runId: string; runStatus: RunStatus; stage: Stage; cases: CaseRow[]; followups: OpenFollowup[];
}) {
  const [query, setQuery] = useState("");
  const shown = filterCases(cases, query);
  return (
    <section className="card list-card">
      <div className="query">
        <h2>거래처별 조사 결과 <span className="count" aria-live="polite">{shown.length}건</span></h2>
        <label className="search">
          <Icon name="search" size={16} />
          <input id="filter" type="search" placeholder="거래처 또는 청구서 검색" aria-label="거래처 또는 청구서 검색"
            value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>
      {!shown.length ? (
        <Blank card={false} icon="search" title="일치하는 거래처가 없습니다"
          action={<button type="button" className="btn secondary small" onClick={() => { setQuery(""); document.getElementById("filter")?.focus(); }}>검색 초기화</button>}>
          검색어를 지우면 모든 조사 건이 보입니다.
        </Blank>
      ) : (
        <table>
          <caption className="sr">원 단위 미수금과 조사 결과</caption>
          <thead>
            <tr><th scope="col">거래처</th><th scope="col" className="num">청구액</th><th scope="col" className="num">입금액</th><th scope="col" className="num">미수금</th><th scope="col">원인 후보</th><th scope="col">다음 행동</th></tr>
          </thead>
          <tbody>
            {shown.map((row) => {
              const cause = causeLabel(row, stage);
              const open = row.status !== "pending" && row.status !== "running";
              const next = nextStep(row, runStatus, followups.some((f) => f.caseId === row.caseId));
              return (
                <tr key={row.caseId}>
                  <td>
                    <div className="identity">
                      <span className={`symbol ${cause.tone}`} aria-hidden="true">{row.customer.slice(0, 1)}</span>
                      <div>
                        {open ? <Link to={casePath(runId, row.caseId)} label={`${row.customer} ${row.invoiceId} 조사 내역`}>{row.customer}</Link> : row.customer}
                        <small>{row.invoiceId} · {shortDue(row.dueOn)} 납기</small>
                      </div>
                    </div>
                  </td>
                  <td className="num" data-label="청구액">{won(row.invoicedWon)}</td>
                  <td className="num" data-label="입금액">{won(row.paidWon)}</td>
                  <td className="num debt" data-label="미수금">{won(row.balanceWon)}</td>
                  <td className="cause"><Tag tone={cause.tone}>{cause.text}</Tag></td>
                  <td className="next"><div className="last">{next}{open && <Icon name="next" size={16} />}</div></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
