// 금액과 날짜 표시. 날짜와 시각은 한국 시각 기준이다.
const KST_MS = 9 * 60 * 60 * 1000;

export function won(value: number): string {
  const text = Math.abs(value).toLocaleString("ko-KR");
  return value < 0 ? `−${text}` : text;
}

export function percent(part: number, whole: number): number {
  return whole > 0 ? Math.round((part / whole) * 100) : 0;
}

/** YYYY-MM-DD 를 [년, 월, 일]로 나눈다. */
function parts(date: string): [number, number, number] {
  const [y = 0, m = 0, d = 0] = date.slice(0, 10).split("-").map(Number);
  return [y, m, d];
}

export function dotDate(date: string): string {
  const [y, m, d] = parts(date);
  return `${y}. ${m}. ${d}`;
}

export function monthDay(date: string): string {
  const [, m, d] = parts(date);
  return `${m}월 ${d}일`;
}

export function shortDue(date: string): string {
  const [, m, d] = parts(date);
  return `${m}.${d}`;
}

export function period(asOf: string): string {
  const [y, m, d] = parts(asOf);
  return `${y}년 ${m}월 1일 – ${d}일 납기 기준 · 원화`;
}

/** UTC ISO 시각을 한국 시각의 날짜와 시각으로 바꾼다. */
function kst(iso: string): { date: string; time: string } {
  const text = new Date(Date.parse(iso) + KST_MS).toISOString();
  return { date: text.slice(0, 10), time: text.slice(11, 16) };
}

export function kstDateTime(iso: string): string {
  const { date, time } = kst(iso);
  return `${dotDate(date)} ${time} KST`;
}

export function kstFriendly(iso: string): string {
  const { date, time } = kst(iso);
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  const half = hour < 12 ? "오전" : "오후";
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${monthDay(date)} ${half} ${h}시${minute ? ` ${minute}분` : ""}`;
}
