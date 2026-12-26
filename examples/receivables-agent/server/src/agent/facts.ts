// 스냅샷에서 바로 계산할 수 있는 업무 사실. 조회 도구와 검증기가 같은 계산을 쓴다.
import type { Snapshot, SnapshotEvidence } from "../contracts.ts";

export type ReturnEvidence = Extract<SnapshotEvidence, { kind: "return" }>;
export type ContractEvidence = Extract<SnapshotEvidence, { kind: "contract" }>;
export type EmailEvidence = Extract<SnapshotEvidence, { kind: "email" }>;

/** 기준일 뒤에 알게 된 자료는 스냅샷에 잘못 들어 있어도 쓰지 않는다. */
export function visibleEvidence(snapshot: Snapshot): SnapshotEvidence[] {
  return snapshot.evidence.filter((item) => item.knownOn <= snapshot.asOf);
}
export function returnsOf(snapshot: Snapshot): ReturnEvidence[] {
  return visibleEvidence(snapshot).filter((item) => item.kind === "return");
}
export function contractsOf(snapshot: Snapshot): ContractEvidence[] {
  return visibleEvidence(snapshot).filter((item) => item.kind === "contract");
}
export function emailsOf(snapshot: Snapshot): EmailEvidence[] {
  return visibleEvidence(snapshot).filter((item) => item.kind === "email");
}

/** 이 증빙을 근거로 이미 장부에 반영한 조정 ID */
export function postedAdjustmentIds(snapshot: Snapshot, evidenceId: string): string[] {
  return snapshot.adjustments.filter((item) => item.evidenceId === evidenceId).map((item) => item.id);
}

export function isOpenReturn(snapshot: Snapshot, item: ReturnEvidence): boolean {
  return item.facts.status === "approved" && postedAdjustmentIds(snapshot, item.id).length === 0;
}

/** 할인율을 청구액에 적용한 금액. 원 미만은 버린다. */
export function discountWon(snapshot: Snapshot, item: ContractEvidence): number {
  return Number((BigInt(snapshot.invoice.amountWon) * BigInt(item.facts.rateBps)) / 10_000n);
}

export function conditionMet(item: ContractEvidence): boolean | null {
  return item.facts.actualUnits === null ? null : item.facts.actualUnits >= item.facts.minUnits;
}

/** 청구일에 유효하고 아직 반영하지 않은 계약인가 */
export function isOpenContract(snapshot: Snapshot, item: ContractEvidence): boolean {
  return item.facts.validThrough >= snapshot.invoice.issuedOn
    && postedAdjustmentIds(snapshot, item.id).length === 0;
}
