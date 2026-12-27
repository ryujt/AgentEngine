import { useState } from "react";
import type { Stage } from "../../../server/src/contracts.ts";
import { validateAsOf } from "../lib/validation.ts";
import { STAGES } from "../lib/presentation.ts";
import { Icon } from "./ui.tsx";

export interface RunInput { asOf: string; stage: Stage }

export function RunForm({ today, initial, active, busy, onStart, onCancel }: {
  today: string; initial: RunInput; active: boolean; busy: boolean;
  onStart(input: RunInput): void; onCancel(): void;
}) {
  const [asOf, setAsOf] = useState(initial.asOf);
  const [stage, setStage] = useState<Stage>(initial.stage);
  const [error, setError] = useState<string | null>(null);
  return (
    <form className="controls" noValidate onSubmit={(event) => {
      event.preventDefault();
      if (active || busy) return;
      const issue = validateAsOf(asOf, today);
      setError(issue);
      if (!issue) onStart({ asOf, stage });
    }}>
      <label>기준일
        <input type="date" name="asOf" value={asOf} max={today} required disabled={active || busy}
          aria-invalid={error ? true : undefined} aria-describedby={error ? "asOfError" : undefined}
          onChange={(e) => { setAsOf(e.target.value); setError(null); }} />
      </label>
      <label>조사 단계
        <select name="stage" value={stage} disabled={active || busy} onChange={(e) => setStage(e.target.value as Stage)}>
          {STAGES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {active
        ? <button type="button" className="btn secondary" disabled={busy} onClick={onCancel}>조사 중단</button>
        : <button type="submit" className="btn" disabled={busy}><Icon name="play" size={15} />조사 시작</button>}
      {error && <p className="validation" id="asOfError" role="alert">{error}</p>}
    </form>
  );
}
