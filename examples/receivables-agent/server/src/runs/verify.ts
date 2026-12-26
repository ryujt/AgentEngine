// 저장 직전의 대조. 종료 문자열이 아니라 서버가 남긴 조회 기록을 기준으로 한다.
import { REQUIRED_TOOLS, type FailureCode, type Proposal, type Snapshot, type ToolRead } from "../contracts.ts";

export function verifyReads(snapshot: Snapshot, proposal: Proposal, reads: ToolRead[]): FailureCode | null {
  if (snapshot.stage === "balances") return "INVALID_OUTPUT";
  const finished = new Set(reads.filter((read) => read.status !== "error").map((read) => read.tool));
  if (REQUIRED_TOOLS[snapshot.stage].some((tool) => !finished.has(tool))) return "MISSING_READS";
  const returned = new Set(reads.filter((read) => read.status === "ok").flatMap((read) => read.ids));
  if (proposal.invoiceId !== snapshot.invoice.id || !proposal.evidenceIds.includes(snapshot.invoice.id)) return "INVALID_CITATION";
  return proposal.evidenceIds.every((id) => returned.has(id)) ? null : "INVALID_CITATION";
}
