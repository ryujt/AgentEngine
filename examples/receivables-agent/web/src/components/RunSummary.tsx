import type { RunResponse } from "../../../server/src/contracts.ts";
import { percent, won } from "../lib/format.ts";
import { Icon } from "./ui.tsx";

const Amount = ({ label, value }: { label: string; value: number }) => (
  <div><dt>{label}</dt><dd>{won(value)}<span>원</span></dd></div>
);

export function RunSummary({ totals, count }: { totals: RunResponse["totals"]; count: number }) {
  const { invoicedWon, paidWon, postedWon, balanceWon } = totals;
  const paid = percent(paidWon, invoicedWon);
  const posted = percent(postedWon, invoicedWon);
  const balance = percent(balanceWon, invoicedWon);
  return (
    <section className="card summary" aria-label="조사 시점의 미수금">
      <div className="total">
        <div className="labelrow"><Icon name="wallet" size={18} />장부 미수금</div>
        <strong>{won(balanceWon)}<span>원</span></strong>
        <p>청구서 <b>{count}건</b> · 전체 청구액의 <b>{balance}%</b></p>
      </div>
      <div className="breakdown">
        <dl className="numbers">
          <Amount label="총 청구액" value={invoicedWon} />
          <Amount label="입금 배정액" value={paidWon} />
          <Amount label="반영 조정액" value={postedWon} />
        </dl>
        <div className="rail" aria-hidden="true">
          <i className="paid" style={{ width: `${paid}%` }} />
          {posted > 0 && <i className="posted" style={{ width: `${posted}%` }} />}
          <i className="rest" />
        </div>
        <div className="legend">
          <span>입금 {paid}%</span>
          {posted > 0 && <span>조정 {posted}%</span>}
          <span>미수금 {balance}%</span>
        </div>
      </div>
    </section>
  );
}
