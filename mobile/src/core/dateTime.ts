import type { NotificationPreferences, TaskRecurrenceRule, TaskStatus } from './types';

export function getTimeGreeting(date: Date = new Date()): string {
  const hour = date.getHours();
  if (hour >= 5 && hour < 12) {
    return 'Good morning';
  }
  if (hour >= 12 && hour < 17) {
    return 'Good afternoon';
  }
  if (hour >= 17 && hour < 22) {
    return 'Good evening';
  }
  return 'Good night';
}

export function formatDisplayDate(date: Date = new Date()): string {
  return date.toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

export function formatDeadlineLabel(isoDeadline: string | null): string {
  if (!isoDeadline) {
    return 'No deadline';
  }
  const parsed = new Date(isoDeadline);
  if (Number.isNaN(parsed.getTime())) {
    return isoDeadline;
  }

  const now = new Date();
  const isSameDay =
    parsed.getFullYear() === now.getFullYear() &&
    parsed.getMonth() === now.getMonth() &&
    parsed.getDate() === now.getDate();

  const timePart = parsed.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (isSameDay) {
    return `Today, ${timePart}`;
  }

  const datePart = parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
  return `${datePart}, ${timePart}`;
}

export function createRelativeDeadlineIso(hoursFromNow: number): string {
  const target = new Date(Date.now() + hoursFromNow * 60 * 60 * 1000);
  target.setMinutes(0, 0, 0);
  return target.toISOString();
}

export function isSameLocalDay(isoDate: string, reference: Date = new Date()): boolean {
  const parsed = new Date(isoDate);
  if (Number.isNaN(parsed.getTime())) {
    return false;
  }
  return (
    parsed.getFullYear() === reference.getFullYear() &&
    parsed.getMonth() === reference.getMonth() &&
    parsed.getDate() === reference.getDate()
  );
}

export function getLocalDateKey(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getLastNDays(days: number, reference: Date = new Date()): { dateKey: string; label: string }[] {
  const result: { dateKey: string; label: string }[] = [];
  for (let offset = days - 1; offset >= 0; offset -= 1) {
    const d = new Date(reference);
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - offset);
    result.push({
      dateKey: getLocalDateKey(d),
      label: d.toLocaleDateString('en-US', { weekday: 'short' }).slice(0, 2),
    });
  }
  return result;
}

export function isOverdueDeadline(
  deadline: string | null,
  status: TaskStatus,
  now: Date = new Date(),
): boolean {
  if (!deadline || status === 'completed') {
    return false;
  }
  const ts = new Date(deadline).getTime();
  if (Number.isNaN(ts)) {
    return false;
  }
  return ts < now.getTime();
}

export function isApproachingDeadline(
  deadline: string | null,
  status: TaskStatus,
  leadMinutes: number,
  now: Date = new Date(),
): boolean {
  if (!deadline || status === 'completed') {
    return false;
  }
  const ts = new Date(deadline).getTime();
  if (Number.isNaN(ts)) {
    return false;
  }
  const diffMs = ts - now.getTime();
  return diffMs >= 0 && diffMs <= leadMinutes * 60 * 1000;
}

export function parseTimeHHMM(value: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) {
    throw new Error(`Invalid time format "${value}". Expected HH:mm.`);
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new Error(`Time "${value}" is out of range.`);
  }
  return { hour, minute };
}

export function isWithinTimeWindow(date: Date, startHHMM: string, endHHMM: string): boolean {
  const start = parseTimeHHMM(startHHMM);
  const end = parseTimeHHMM(endHHMM);
  const currentMinutes = date.getHours() * 60 + date.getMinutes();
  const startMinutes = start.hour * 60 + start.minute;
  const endMinutes = end.hour * 60 + end.minute;

  if (startMinutes === endMinutes) {
    return false;
  }
  if (startMinutes < endMinutes) {
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }
  // Overnight window (e.g. 22:00 -> 07:00)
  return currentMinutes >= startMinutes || currentMinutes < endMinutes;
}

export function isWithinQuietHours(
  date: Date,
  prefs: Pick<NotificationPreferences, 'quietHoursEnabled' | 'quietHoursStart' | 'quietHoursEnd'>,
): boolean {
  if (!prefs.quietHoursEnabled) {
    return false;
  }
  return isWithinTimeWindow(date, prefs.quietHoursStart, prefs.quietHoursEnd);
}

export function shiftPastQuietHours(
  target: Date,
  prefs: Pick<NotificationPreferences, 'quietHoursEnabled' | 'quietHoursStart' | 'quietHoursEnd'>,
): Date {
  const candidate = new Date(target.getTime());
  if (!isWithinQuietHours(candidate, prefs)) {
    return candidate;
  }
  const start = parseTimeHHMM(prefs.quietHoursStart);
  const end = parseTimeHHMM(prefs.quietHoursEnd);
  const currentMinutes = candidate.getHours() * 60 + candidate.getMinutes();
  const startMinutes = start.hour * 60 + start.minute;
  const endMinutes = end.hour * 60 + end.minute;

  if (startMinutes > endMinutes && currentMinutes >= startMinutes) {
    // Overnight window before midnight -> move to next day's quietHoursEnd
    candidate.setDate(candidate.getDate() + 1);
  }
  candidate.setHours(end.hour, end.minute, 0, 0);
  return candidate;
}

export function computeNextRecurrenceIso(
  baseIso: string | null,
  rule: TaskRecurrenceRule,
  interval: number = 1,
  fallbackBase: Date = new Date(),
): string | null {
  if (rule === 'none') {
    return null;
  }
  const safeInterval = Math.max(1, Math.floor(interval));
  const baseDate = baseIso ? new Date(baseIso) : new Date(fallbackBase.getTime());
  const next = Number.isNaN(baseDate.getTime()) ? new Date(fallbackBase.getTime()) : new Date(baseDate.getTime());

  if (rule === 'daily') {
    next.setDate(next.getDate() + safeInterval);
  } else if (rule === 'weekdays') {
    let added = 0;
    while (added < safeInterval) {
      next.setDate(next.getDate() + 1);
      const day = next.getDay();
      if (day !== 0 && day !== 6) {
        added += 1;
      }
    }
  } else if (rule === 'weekly') {
    next.setDate(next.getDate() + 7 * safeInterval);
  } else if (rule === 'monthly') {
    const targetDay = next.getDate();
    next.setMonth(next.getMonth() + safeInterval);
    // Clamp month overflow (e.g. Jan 31 -> Feb 28)
    if (next.getDate() < targetDay) {
      next.setDate(0);
    }
  }

  return next.toISOString();
}
