import assert from "node:assert/strict";
import { test } from "node:test";
import { validate } from "../../../server/src/agent/validator.ts";
import type { Snapshot, ToolRead } from "../../../server/src/contracts.ts";
import { PROPOSALS, email, fullReads, snapshotOf } from "./fixtures.ts";
import type { InvoiceId } from "./fixtures.ts";

const TODAY = "2026-12-24";

interface Options { snapshot?: Snapshot; reads?: ToolRead[]; today?: string; text?: string }

function run(id: InvoiceId, change: Record<string, unknown> = {}, options: Options = {}) {
  const snapshot = options.snapshot ?? snapshotOf(id);
  return validate({
    text: options.text ?? JSON.stringify({ ...PROPOSALS[id], ...change }),
    snapshot, reads: options.reads ?? fullReads(snapshot), today: options.today ?? TODAY,
  });
}
function outcome(result: ReturnType<typeof run>): string {
  return result.ok ? `${result.proposal.cause}/${result.proposal.action}` : result.code;
}

test("가상 청구서 네 건의 기대 제안을 그대로 받아들인다", () => {
  for (const id of Object.keys(PROPOSALS) as InvoiceId[]) {
    const result = run(id);
    assert.ok(result.ok, id);
    assert.deepEqual(result.proposal, PROPOSALS[id]);
  }
});

test("형식 오류는 INVALID_OUTPUT이다", () => {
  const json = JSON.stringify(PROPOSALS["I-101"]);
  const { missing: _, ...withoutMissing } = PROPOSALS["I-101"];
  const texts = [
    "", "반품입니다.", "null", "[]", `[${json}]`, `결과: ${json}`, `${json}\n이상입니다.`, `${json}${json}`,
    `설명\n\`\`\`json\n${json}\n\`\`\``, `\`\`\`json\n${json}`, json.slice(0, -1), JSON.stringify(withoutMissing),
  ];
  for (const text of texts) assert.equal(outcome(run("I-101", {}, { text })), "INVALID_OUTPUT", text);

  const changes: Record<string, unknown>[] = [
    { note: "추가" }, { cause: "refund" }, { cause: null }, { action: "send" }, { invoiceId: 101 },
    { evidenceIds: "R-11" }, { evidenceIds: ["I-101", "R-11", "R-11"] }, { evidenceIds: ["I-101", 1] }, { evidenceIds: ["I-101", ""] },
    { finding: "" }, { finding: "  \n " }, { finding: null }, { missing: "가".repeat(301) },
    { promisedDate: "2026-02-30" }, { promisedDate: "2026-13-01" }, { promisedDate: "12월 29일" }, { promisedDate: "" }, { promisedDate: "2026-12-29T00:00:00Z" },
  ];
  for (const change of changes) assert.equal(outcome(run("I-101", change)), "INVALID_OUTPUT", JSON.stringify(change));
});

test("코드 블록 하나와 300자 설명은 받아들인다", () => {
  const json = JSON.stringify(PROPOSALS["I-101"], null, 2);
  for (const text of [`\`\`\`json\n${json}\n\`\`\``, `\n\`\`\`\r\n${json}\r\n\`\`\`\n`, `  ${json}\n`]) {
    assert.equal(outcome(run("I-101", {}, { text })), "return/review");
  }
  assert.equal(outcome(run("I-101", { finding: "🙂".repeat(300) })), "return/review");
});

test("인용은 이 시도에서 실제로 받은 ID여야 한다", () => {
  for (const change of [
    { invoiceId: "I-102" }, { evidenceIds: [] }, { evidenceIds: ["R-11"] },
    { evidenceIds: ["I-101", "R-11", "C-22"] }, { evidenceIds: ["I-101", "R-99"] }, { evidenceIds: ["I-101", "r-11"] },
  ]) assert.equal(outcome(run("I-101", change)), "INVALID_CITATION", JSON.stringify(change));

  // 스냅샷에 있어도 조회 기록에 없으면 인용할 수 없다.
  const snapshot = snapshotOf("I-101");
  const reads = fullReads(snapshot).map((read) => (read.tool === "get_returns" ? { ...read, ids: [], status: "empty" as const } : read));
  assert.equal(outcome(run("I-101", {}, { snapshot, reads })), "INVALID_CITATION");
});

test("필수 조회 누락과 조회 실패를 구분한다", () => {
  const snapshot = snapshotOf("I-101");
  const reads = fullReads(snapshot);
  assert.equal(outcome(run("I-101", {}, { reads: [] })), "MISSING_READS");
  for (const tool of reads.map((read) => read.tool)) {
    assert.equal(outcome(run("I-101", {}, { reads: reads.filter((read) => read.tool !== tool) })), "MISSING_READS", tool);
  }
  const failed: ToolRead = { seq: 3, tool: "get_returns", status: "error", ids: [] };
  assert.equal(outcome(run("I-101", {}, { reads: reads.map((read) => (read.tool === "get_returns" ? failed : read)) })), "TOOL_FAILED");
  // 실패한 뒤 다시 읽어 성공했으면 완전한 조회다.
  assert.equal(outcome(run("I-101", {}, { reads: [failed, ...reads] })), "return/review");
  // evidence 단계는 메일 조회가 필요 없다.
  assert.equal(outcome(run("I-101", {}, { snapshot: snapshotOf("I-101", "evidence") })), "return/review");
});

test("원인에 맞는 근거와 금액을 다시 계산한다", () => {
  const withReturn = (facts: { approvedWon: number; status: string }): Options => {
    const snapshot = snapshotOf("I-101");
    snapshot.evidence = [{ id: "R-11", kind: "return", knownOn: "2026-12-12", excerpt: "반품", facts }];
    return { snapshot };
  };
  assert.equal(outcome(run("I-101", {}, withReturn({ approvedWon: 90_000, status: "approved" }))), "INVALID_CITATION");
  assert.equal(outcome(run("I-101", {}, withReturn({ approvedWon: 100_000, status: "requested" }))), "INVALID_CITATION");

  const posted = snapshotOf("I-101");
  posted.adjustments = [{ id: "A-1", evidenceId: "R-11", postedOn: "2026-12-20", amountWon: 100_000 }];
  assert.equal(outcome(run("I-101", {}, { snapshot: posted })), "INVALID_CITATION");

  const split = snapshotOf("I-101");
  split.evidence = ["R-1", "R-2"].map((id, index) => ({ id, kind: "return", knownOn: "2026-12-12", excerpt: "반품", facts: { approvedWon: index === 0 ? 40_000 : 60_000, status: "approved" } }));
  assert.equal(outcome(run("I-101", { evidenceIds: ["I-101", "R-1", "R-2"] }, { snapshot: split })), "return/review");
  assert.equal(outcome(run("I-101", { evidenceIds: ["I-101", "R-1"] }, { snapshot: split })), "INVALID_CITATION");

  const contract = (facts: Partial<{ actualUnits: number; rateBps: number; validThrough: string }>): Options => {
    const snapshot = snapshotOf("I-102");
    const item = snapshot.evidence[0]!;
    assert.equal(item.kind, "contract");
    Object.assign(item.facts, facts);
    return { snapshot };
  };
  assert.equal(outcome(run("I-102", {}, contract({ rateBps: 500 }))), "INVALID_CITATION");
  assert.equal(outcome(run("I-102", {}, contract({ validThrough: "2026-12-01" }))), "INVALID_CITATION");
  for (const actualUnits of [999, 1000]) assert.equal(outcome(run("I-102", {}, contract({ actualUnits }))), "discount/review");
  assert.equal(outcome(run("I-101", { cause: "discount" })), "INVALID_CITATION");
  assert.equal(outcome(run("I-101", { cause: "promise" })), "INVALID_CITATION");
});

test("원인과 어울리지 않는 행동은 INVALID_ACTION이다", () => {
  for (const id of ["I-101", "I-102"] as const) {
    for (const action of ["draft", "schedule", "none"]) assert.equal(outcome(run(id, { action })), "INVALID_ACTION", `${id} ${action}`);
  }
  for (const action of ["draft", "none"]) assert.equal(outcome(run("I-104", { action })), "INVALID_ACTION");
  for (const action of ["schedule", "none"]) assert.equal(outcome(run("I-103", { action })), "INVALID_ACTION");
});

test("약속일은 메일에 명시된 값만 받고 지났거나 모호하면 검토로 돌린다", () => {
  assert.equal(outcome(run("I-104", { promisedDate: "2026-12-30" })), "INVALID_CITATION");
  assert.equal(outcome(run("I-104", { promisedDate: null })), "promise/review");
  assert.equal(outcome(run("I-104", { action: "review" })), "promise/review");
  assert.equal(outcome(run("I-104", {}, { today: "2026-12-29" })), "promise/schedule");
  assert.equal(outcome(run("I-104", {}, { today: "2026-12-30" })), "promise/review");
  // 업무 시계가 기준일보다 앞서도 기준일로 판단한다.
  const past = snapshotOf("I-104");
  past.asOf = "2026-12-30";
  assert.equal(outcome(run("I-104", {}, { snapshot: past, today: "2026-12-01" })), "promise/review");

  const vague = snapshotOf("I-104");
  vague.evidence = [email("M-44", "다음 주에 처리할게요.", { promisedDate: null })];
  assert.equal(outcome(run("I-104", { promisedDate: null }, { snapshot: vague })), "promise/review");
  assert.equal(outcome(run("I-104", { promisedDate: "2026-12-29" }, { snapshot: vague })), "INVALID_CITATION");
  // 메일을 인용하지 않고 날짜만 적을 수 없다.
  assert.equal(outcome(run("I-104", { evidenceIds: ["I-104"] })), "INVALID_CITATION");
});

test("원인 미확인은 단계와 남은 자료에 따라 행동이 정해진다", () => {
  const evidence = { snapshot: snapshotOf("I-103", "evidence") };
  for (const action of ["none", "review", "draft"]) assert.equal(outcome(run("I-103", { action }, evidence)), "unknown/none");
  assert.equal(outcome(run("I-103", { action: "schedule" }, evidence)), "INVALID_ACTION");
  assert.equal(outcome(run("I-103", { action: "review" })), "unknown/review");
  const leftover = { snapshot: snapshotOf("I-103", "followup", [email("M-1", "확인 부탁드립니다.")]) };
  assert.equal(outcome(run("I-103", {}, leftover)), "unknown/review");
});

test("상충하는 근거는 모두 인용해야 하고 검토만 허용한다", () => {
  const snapshot = snapshotOf("I-101", "followup", [email("M-15", "10만 원은 할인받은 금액입니다.", { claims: "discount" })]);
  const both = ["I-101", "R-11", "M-15"];
  assert.equal(outcome(run("I-101", { cause: "conflict", evidenceIds: both }, { snapshot })), "conflict/review");
  for (const action of ["draft", "schedule", "none"]) {
    assert.equal(outcome(run("I-101", { cause: "conflict", evidenceIds: both, action }, { snapshot })), "INVALID_ACTION");
  }
  // 둘 다 인용하고 한쪽으로 결론 내면 충돌로 바꾼다.
  assert.equal(outcome(run("I-101", { evidenceIds: both }, { snapshot })), "conflict/review");
  // 충돌 자료를 빼면 거절한다.
  assert.equal(outcome(run("I-101", {}, { snapshot })), "INVALID_CITATION");
  assert.equal(outcome(run("I-101", { cause: "conflict" }, { snapshot })), "INVALID_CITATION");
  assert.equal(outcome(run("I-101", { cause: "conflict", evidenceIds: ["I-101", "P-11"] })), "INVALID_CITATION");
});

test("반품과 할인이 같은 차액을 설명하면 충돌이다", () => {
  const snapshot = snapshotOf("I-102");
  snapshot.evidence.push({ id: "R-20", kind: "return", knownOn: "2026-12-10", excerpt: "반품", facts: { approvedWon: 200_000, status: "approved" } });
  assert.equal(outcome(run("I-102", {}, { snapshot })), "INVALID_CITATION");
  assert.equal(outcome(run("I-102", { evidenceIds: ["I-102", "C-22", "R-20"] }, { snapshot })), "conflict/review");
});

test("기준일 뒤에 알게 된 자료는 근거가 아니다", () => {
  const snapshot = snapshotOf("I-101");
  snapshot.evidence[0]!.knownOn = "2026-12-25";
  assert.equal(outcome(run("I-101", {}, { snapshot })), "INVALID_CITATION");
});

test("차액을 설명하는 원인이 하나면 다른 원인과 미확인을 거절한다", () => {
  const unknown = { cause: "unknown", evidenceIds: ["I-101"], action: "none", promisedDate: null };
  assert.equal(outcome(run("I-101", unknown, { snapshot: snapshotOf("I-101", "evidence") })), "INVALID_CITATION");
  assert.equal(outcome(run("I-101", { ...unknown, action: "draft" })), "INVALID_CITATION");
  assert.equal(outcome(run("I-102", { ...unknown, evidenceIds: ["I-102"], action: "review" })), "INVALID_CITATION");
  assert.equal(outcome(run("I-104", { ...unknown, evidenceIds: ["I-104", "M-44"], action: "review" })), "INVALID_CITATION");
  // 일부 금액만 약속한 메일로 반품을 덮을 수 없다.
  const partial = snapshotOf("I-101", "followup", [email("M-7", "12월 29일에 5만 원 보냅니다.", { promisedDate: "2026-12-29", promisedWon: 50_000 })]);
  assert.equal(outcome(run("I-101", { cause: "promise", evidenceIds: ["I-101", "M-7"], action: "schedule", promisedDate: "2026-12-29" }, { snapshot: partial })), "INVALID_CITATION");
  assert.equal(outcome(run("I-101", {}, { snapshot: partial })), "return/review");
  // 금액을 확인할 수 없는 메일의 주장만으로는 원인을 강제하지 않는다.
  const claimed = snapshotOf("I-103", "followup", [email("M-8", "할인받은 금액입니다.", { claims: "discount" })]);
  assert.equal(outcome(run("I-103", { evidenceIds: ["I-103", "M-8"] }, { snapshot: claimed })), "unknown/review");
});

test("충돌은 서로 다른 원인을 가리키는 문서 두 건이 필요하다", () => {
  const conflict = (evidenceIds: string[], options: Options = {}) => outcome(run("I-101", { cause: "conflict", evidenceIds }, options));
  assert.equal(conflict(["I-101", "R-11", "P-11"]), "INVALID_CITATION");
  // 메일 본문에만 있는 모순은 서버가 분류하지 못해도 받아들인다.
  const textOnly = snapshotOf("I-101", "followup", [email("M-15", "10만 원은 할인받기로 한 금액입니다.", { promisedDate: null, promisedWon: null, claims: null })]);
  assert.equal(conflict(["I-101", "R-11", "M-15"], { snapshot: textOnly }), "conflict/review");
  assert.equal(conflict(["I-101", "R-11", "P-11"], { snapshot: textOnly }), "INVALID_CITATION");
  // 같은 원인을 가리키는 두 문서는 충돌이 아니다.
  const same = snapshotOf("I-101", "followup", [email("M-16", "반품한 금액입니다.", { claims: "return" })]);
  assert.equal(conflict(["I-101", "R-11", "M-16"], { snapshot: same }), "INVALID_CITATION");
});

test("약속 메일이 여럿이면 가장 최근 약속을 따른다", () => {
  const later = { ...email("M-50", "12월 31일로 미루겠습니다.", { promisedDate: "2026-12-31", promisedWon: 4_000_000 }), knownOn: "2026-12-24" };
  const two = { snapshot: snapshotOf("I-104", "followup", [later]) };
  assert.equal(outcome(run("I-104", {}, two)), "INVALID_CITATION");
  assert.equal(outcome(run("I-104", { evidenceIds: ["I-104", "M-44", "M-50"] }, two)), "INVALID_CITATION");
  assert.equal(outcome(run("I-104", { evidenceIds: ["I-104", "M-50"], promisedDate: "2026-12-31" }, two)), "promise/schedule");
  // 같은 날짜를 다시 알린 메일은 날짜를 바꾸지 않는다. 어느 쪽을 인용해도 된다.
  const repeated = { ...email("M-45", "12월 29일에 400만 원 보냅니다.", { promisedDate: "2026-12-29", promisedWon: 4_000_000 }), knownOn: "2026-12-24" };
  const again = { snapshot: snapshotOf("I-104", "followup", [repeated]) };
  for (const id of ["M-44", "M-45"]) assert.equal(outcome(run("I-104", { evidenceIds: ["I-104", id] }, again)), "promise/schedule");
  // 같은 날 온 메일의 날짜가 다르면 순서를 알 수 없다.
  const tie = { snapshot: snapshotOf("I-104", "followup", [{ ...later, knownOn: "2026-12-23" }]) };
  assert.equal(outcome(run("I-104", {}, tie)), "promise/review");
  // 날짜 없이 미룬 메일이 뒤에 오면 앞의 날짜로 일정을 만들지 않는다.
  const postponed = { snapshot: snapshotOf("I-104", "followup", [{ ...email("M-51", "입금이 늦어질 것 같습니다."), knownOn: "2026-12-24" }]) };
  assert.equal(outcome(run("I-104", {}, postponed)), "promise/review");
});

test("날짜 없는 약속은 낱말과 상관없이 검토로만 받고, 다른 원인을 말한 메일은 받지 않는다", () => {
  const promise = { cause: "promise", evidenceIds: ["I-103", "M-9"], action: "review" };
  const withMail = (text: string, facts = {}) => ({ snapshot: snapshotOf("I-103", "followup", [email("M-9", text, facts)]) });
  for (const text of ["다음 주에 처리할게요.", "다음 주에 정산하겠습니다.", "월말까지 완납하겠습니다.", "다음 주에 잔금 드리겠습니다."]) {
    assert.equal(outcome(run("I-103", promise, withMail(text))), "promise/review");
    assert.equal(outcome(run("I-103", { ...promise, action: "schedule" }, withMail(text))), "promise/review");
  }
  assert.equal(outcome(run("I-103", promise, withMail("할인 금액입니다.", { claims: "discount" }))), "INVALID_CITATION");
  assert.equal(outcome(run("I-103", { ...promise, evidenceIds: ["I-103"] })), "INVALID_CITATION");
});

test("날짜 있는 약속 뒤에 온 분류되지 않은 메일은 표현과 상관없이 일정을 검토로 낮춘다", () => {
  const later = { ...email("M-51", "자금 사정으로 다음 달로 미뤄야 할 것 같습니다."), knownOn: "2026-12-24" };
  assert.equal(outcome(run("I-104", {}, { snapshot: snapshotOf("I-104", "followup", [later]) })), "promise/review");
});

test("이미 장부에 반영한 계약은 할인 근거가 아니다", () => {
  const snapshot = snapshotOf("I-102");
  snapshot.adjustments = [{ id: "A-2", evidenceId: "C-22", postedOn: "2026-12-20", amountWon: 200_000 }];
  snapshot.payments[0]!.amountWon = 1_600_000;
  Object.assign(snapshot, { paidWon: 1_600_000, postedWon: 200_000, balanceWon: 200_000 });
  assert.equal(outcome(run("I-102", {}, { snapshot })), "INVALID_CITATION");
});
