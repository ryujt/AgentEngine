import { forwardRef, useImperativeHandle, useRef } from "react";
import type { EvidenceRow } from "../lib/presentation.ts";
import { Icon } from "./ui.tsx";

export interface EvidenceHandle { reveal(id: string): void }

const STATE_TEXT = { done: "", empty: "0건", failed: "조회 실패", waiting: "조사 전" };
const STATE_DETAIL = {
  done: "",
  empty: "이 청구서에 연결된 자료가 없습니다.",
  failed: "자료를 조회하지 못했습니다. 자료가 없다는 뜻은 아닙니다.",
  waiting: "아직 조사하지 않은 자료입니다.",
};

export const EvidencePanel = forwardRef<EvidenceHandle, { rows: EvidenceRow[]; initialOpen: string[] }>(
  function EvidencePanel({ rows, initialOpen }, ref) {
    const panel = useRef<HTMLElement>(null);
    // 처음 펼침 상태는 한 번만 정한다. 이후에는 사용자의 선택을 따른다.
    const first = useRef(initialOpen);
    useImperativeHandle(ref, () => ({
      reveal(id) {
        const row = rows.find((r) => r.ids.includes(id));
        if (!row) return;
        const block = panel.current?.querySelector<HTMLDetailsElement>(`[data-tool="${row.tool}"]`);
        if (!block) return;
        block.open = true;
        block.querySelector("summary")?.focus();
        block.scrollIntoView({ block: "center" });
      },
    }), [rows]);
    const done = rows.filter((r) => r.state === "done" || r.state === "empty").length;
    return (
      <section className="card panel" ref={panel}>
        <div className="panelhead"><h2>대조한 자료</h2><small>조회 완료 {done} / {rows.length}</small></div>
        {rows.map((row) => (
          <details key={row.tool} data-tool={row.tool} open={first.current.includes(row.tool)}>
            <summary>
              <Icon name={row.icon} size={18} />
              <span>{row.label}</span>
              <span className={`mono ${row.state === "done" && row.shownIds ? "" : "empty-id"} state-${row.state}`}>{STATE_TEXT[row.state] || row.shownIds || "0건"}</span>
              <Icon name="down" size={16} />
            </summary>
            <div className="fact">
              {row.items.length
                ? row.items.map((item, index) => <div key={index}><p>{item.text}</p><small>{item.note}</small></div>)
                : <p>{STATE_DETAIL[row.state]}</p>}
            </div>
          </details>
        ))}
        <p className="helper"><Icon name="info" size={15} />조사 기준일에 확인한 자료입니다. 항목을 펼쳐 근거를 읽어 보세요.</p>
      </section>
    );
  },
);
