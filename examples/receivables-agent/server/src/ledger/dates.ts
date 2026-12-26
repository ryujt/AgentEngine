// 날짜는 한국 업무일(YYYY-MM-DD), 시각은 UTC ISO 8601로 다룬다.
import type { Clock } from "../contracts.ts";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 달력에 실제로 있는 날짜인지 검사한다. 2026-02-30은 거절한다. */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function kstDate(at: Date): string {
  return new Date(at.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** 한국 날짜와 시각을 초 단위 UTC 문자열로 바꾼다. */
export function kstInstant(date: string, time: string): string {
  return toInstant(new Date(`${date}T${time}:00+09:00`));
}

/** 정렬할 수 있도록 일정 시각은 항상 초 단위 UTC로 저장한다. */
export function toInstant(at: Date): string {
  return `${at.toISOString().slice(0, 19)}Z`;
}

/** 시간대가 명시된 ISO 시각만 받는다. 잘못된 값이면 null이다. */
export function parseInstant(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!match || !isCalendarDate(match[1])) return null;
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return null;
  const year = at.getUTCFullYear();
  return year >= 0 && year <= 9999 ? at : null;
}

export const systemClock: Clock = { now: () => new Date() };

/** 주어진 시각에서 시작해 실제 속도로 흐르는 시계. 시연에 쓴다. */
export function clockFrom(start: Date): Clock {
  const base = start.getTime();
  const origin = performance.now();
  return { now: () => new Date(base + (performance.now() - origin)) };
}
