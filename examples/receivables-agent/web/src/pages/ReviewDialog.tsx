import { useEffect, useRef, useState, type FormEvent } from "react";
import type { CaseResponse, DecisionPayload } from "../../../server/src/contracts.ts";
import { Icon, Notice } from "../components/ui.tsx";
import { won } from "../lib/format.ts";
import { isoToKstLocal } from "../lib/kst.ts";
import { validateDecision, type FieldName, type Fields, type Form } from "../lib/validation.ts";

export interface SaveState {
  state: "idle" | "sending" | "checking" | "unknown" | "absent" | "busy" | "rejected";
  message?: string;
}

const TEXT: Record<Form, { title: string; end: string; help: string }> = {
  review: { title: "내부 확인 기록", end: "기록 승인 및 저장", help: "내부 기록만 저장됩니다. 장부에는 반영되지 않습니다." },
  draft: { title: "확인 요청 초안", end: "초안 승인 및 저장", help: "문안만 저장됩니다. 메일은 발송되지 않습니다." },
  schedule: { title: "재확인 일정", end: "일정 승인 및 등록", help: "약속일이 지난 뒤의 시간을 지정하세요. 한국 시각 기준입니다." },
  reject: { title: "제안 반려", end: "반려 확정", help: "반려하면 이 제안으로 초안이나 일정을 만들 수 없습니다." },
};

function initialFields(data: CaseResponse): Fields {
  const d = data.defaults;
  if (!d) return {};
  if ("note" in d) return { note: d.note };
  if ("subject" in d) return { subject: d.subject, body: d.body };
  return { dueAt: isoToKstLocal(d.dueAt) };
}

export function ReviewDialog({ form, data, save, promisedDate, serverNow, onClose, onConfirm, onCheck }: {
  form: Form; data: CaseResponse; save: SaveState; promisedDate: string | null;
  serverNow(): number; onClose(): void; onConfirm(payload: DecisionPayload): void; onCheck(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [fields, setFields] = useState<Fields>(() => initialFields(data));
  const [invalid, setInvalid] = useState<{ field: FieldName; message: string } | null>(null);
  const saving = save.state === "sending" || save.state === "checking";
  const frozen = saving || save.state === "unknown";
  const text = TEXT[form];

  useEffect(() => {
    const element = dialog.current!;
    if (!element.open) element.showModal();
    element.querySelector<HTMLElement>("input:not(:disabled),textarea:not(:disabled)")?.focus();
    return () => element.close();
  }, []);

  useEffect(() => {
    // 잠긴 동안에도 초점이 창 안에 남게 한다.
    if (saving) dialog.current?.focus();
  }, [saving]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (frozen) return;
    const result = validateDecision(form, fields, { promisedDate, nowMs: serverNow() });
    if (!result.ok) {
      setInvalid(result);
      dialog.current?.querySelector<HTMLElement>(`[name="${result.field}"]`)?.focus();
      return;
    }
    setInvalid(null);
    onConfirm(result.payload);
  };

  const field = (name: FieldName) => ({
    name,
    value: fields[name] ?? "",
    disabled: frozen,
    "aria-invalid": invalid?.field === name ? true : undefined,
    "aria-describedby": invalid?.field === name ? "fieldError" : undefined,
    onChange: (e: { target: { value: string } }) => {
      setFields((previous) => ({ ...previous, [name]: e.target.value }));
      if (invalid?.field === name) setInvalid(null);
    },
  });

  return (
    <dialog ref={dialog} aria-labelledby="modalTitle" tabIndex={-1}
      onCancel={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        if (!saving) onClose();
      }}>
      <form className="modal-body" noValidate onSubmit={submit}>
        <div className="modal-head">
          <h2 id="modalTitle">{text.title}</h2>
          <button type="button" className="close" aria-label="닫기" disabled={saving} onClick={onClose}><Icon name="close" size={18} /></button>
        </div>
        <p>{data.customer} · {data.invoiceId} · 차액 {won(data.balanceWon)}원</p>
        {form === "review" && <label>담당자가 확인할 내용<textarea {...field("note")} maxLength={500} required /></label>}
        {form === "draft" && (
          <>
            <label>제목<input {...field("subject")} maxLength={100} required /></label>
            <label>본문<textarea {...field("body")} maxLength={2000} required /></label>
          </>
        )}
        {form === "schedule" && <label>확인 일시 (한국 시각)<input type="datetime-local" {...field("dueAt")} required /></label>}
        {form === "reject" && <label>반려 사유<textarea {...field("reason")} maxLength={500} required placeholder="담당자가 다시 확인할 이유를 적어 주세요." /></label>}
        <div className="validation" id="fieldError" role="alert">{invalid?.message ?? (save.state === "rejected" ? save.message : "")}</div>
        {save.state === "sending" && <Notice spin title="저장 중">검토한 내용을 저장하고 있습니다.</Notice>}
        {save.state === "checking" && <Notice spin title="저장 결과 확인 중">같은 요청의 저장 결과를 조회하고 있습니다.</Notice>}
        {save.state === "unknown" && (
          <Notice tone="amber" title="저장 결과 확인 중" action={<button type="button" className="btn secondary small" onClick={onCheck}>저장 결과 확인</button>}>
            응답이 끊겼습니다. 같은 요청의 저장 결과를 확인하세요.
          </Notice>
        )}
        {save.state === "absent" && <Notice tone="amber" title="아직 저장되지 않았습니다">같은 내용으로 다시 저장할 수 있습니다.</Notice>}
        {save.state === "busy" && <Notice tone="amber" title="지금은 저장하지 못했습니다">{save.message} 잠시 뒤 다시 저장해 주세요.</Notice>}
        <div className="helper"><Icon name="info" size={15} />{text.help}</div>
        <div className="actions">
          <button type="button" className="btn secondary" disabled={saving} onClick={onClose}>취소</button>
          <button type="submit" className={`btn ${form === "reject" ? "danger" : ""}`} disabled={frozen}>{text.end}</button>
        </div>
      </form>
    </dialog>
  );
}
