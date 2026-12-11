const DAY_MS = 24 * 60 * 60 * 1000;
export const OVERLAP_MS = DAY_MS;
export const MAX_WINDOW_DAYS = 30;

export function parseSince(value: string, now: Date = new Date()): Date {
  const trimmed = value.trim().toLowerCase();
  const relative = /^(\d+)\s*(h|d|w)$/.exec(trimmed);
  if (relative) {
    const amount = Number(relative[1]);
    const unit = relative[2];
    const ms = unit === "h" ? 3_600_000 : unit === "d" ? DAY_MS : 7 * DAY_MS;
    return new Date(now.getTime() - amount * ms);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid --since value: ${value} (use 14d, 2w, or an ISO date)`);
  }
  return parsed;
}

export interface FetchWindow {
  start: Date;
  end: Date;
  clamped: boolean;
}

export function computeWindow(
  lastRunIso: string | null,
  lookbackDays: number,
  now: Date = new Date(),
): FetchWindow {
  const hardFloor = new Date(now.getTime() - MAX_WINDOW_DAYS * DAY_MS);
  let start: Date;
  if (lastRunIso) {
    start = new Date(new Date(lastRunIso).getTime() - OVERLAP_MS);
  } else {
    start = new Date(now.getTime() - lookbackDays * DAY_MS);
  }
  let clamped = false;
  if (start.getTime() < hardFloor.getTime()) {
    start = hardFloor;
    clamped = true;
  }
  if (start.getTime() > now.getTime()) start = new Date(now.getTime());
  return { start, end: now, clamped };
}

export function computeDueAt(
  lastRunIso: string | null,
  everyDays: number,
  at: string,
): Date | null {
  if (!lastRunIso) return null;
  const [hours, minutes] = at.split(":").map(Number);
  const due = new Date(lastRunIso);
  due.setDate(due.getDate() + everyDays);
  due.setHours(hours, minutes, 0, 0);
  return due;
}

export function isDue(
  lastRunIso: string | null,
  everyDays: number,
  at: string,
  now: Date = new Date(),
): boolean {
  const due = computeDueAt(lastRunIso, everyDays, at);
  if (!due) return true;
  return now.getTime() >= due.getTime();
}

export function withinWindow(
  publishedIso: string | null,
  window: FetchWindow,
  fallback: Date = window.end,
): boolean {
  const published = publishedIso ? new Date(publishedIso) : fallback;
  if (Number.isNaN(published.getTime())) return true;
  const tolerance = DAY_MS;
  return (
    published.getTime() >= window.start.getTime() - tolerance &&
    published.getTime() <= window.end.getTime() + tolerance
  );
}

export function iso(date: Date): string {
  return date.toISOString();
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function formatDate(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().slice(0, 10);
}
