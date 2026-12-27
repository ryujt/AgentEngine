// datetime-local 값(한국 시각)과 UTC ISO 사이의 변환.
const KST_MS = 9 * 60 * 60 * 1000;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2})?$/;

export function kstLocalToIso(local: string): string | null {
  const match = LOCAL.exec(local);
  if (!match) return null;
  const [y = 0, m = 0, d = 0, h = 0, min = 0] = match.slice(1).map(Number);
  const utc = Date.UTC(y, m - 1, d, h, min) - KST_MS;
  const back = new Date(utc + KST_MS).toISOString().slice(0, 16);
  if (back !== local.slice(0, 16)) return null; // 없는 날짜
  return new Date(utc).toISOString().replace(".000Z", "Z");
}

export function isoToKstLocal(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return "";
  return new Date(time + KST_MS).toISOString().slice(0, 16);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
