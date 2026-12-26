import type { OpenFollowup } from "../../../server/src/contracts.ts";
import { kstFriendly } from "../lib/format.ts";
import { casePath } from "../router.ts";
import { Icon, Link } from "./ui.tsx";

export function OpenFollowups({ items, runId }: { items: OpenFollowup[]; runId: string | null }) {
  if (!items.length) return null;
  const sorted = [...items].sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  const title = `${items.every((f) => f.runId !== runId) ? "이전 조사의 " : ""}미결 일정 ${items.length}건`;
  return (
    <section className="notice green followups" aria-label={title}>
      <Icon name="calendar" size={20} />
      <div>
        <h3>{title}</h3>
        <ul>
          {sorted.map((f) => (
            <li key={f.id}>
              <span>{f.customer} · {f.invoiceId} · {kstFriendly(f.dueAt)} 입금 확인{f.due && <b> · 지금 확인 가능</b>}</span>
              <Link className="btn secondary small" to={casePath(f.runId, f.caseId)} label={`${f.customer} ${f.invoiceId} 일정 열기`}>일정 열기</Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
