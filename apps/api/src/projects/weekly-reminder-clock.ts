import { civilCalendar, weeklyReportRange } from './weekly-report';

const dayMs = 86_400_000;
const minuteMs = 60_000;
export const defaultReminder = { enabled: false, weekday: 1, minuteOfDay: 9 * 60, nextAt: null };

export function nextWeeklyReminder(weekday: number, minuteOfDay: number, timezone: string, after: Date) {
  const { localDate, boundary } = civilCalendar(timezone);
  const today = new Date(localDate(after) + 'T00:00:00Z');
  const start = today.getTime() + ((weekday - today.getUTCDay() + 7) % 7) * dayMs;
  const clock = new Intl.DateTimeFormat('en', {
    timeZone: timezone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
  });

  // Scan the scheduled local day in instant order. A gap uses the first later minute,
  // and a repeated hour uses its first occurrence.
  for (let date = start; ; date += 7 * dayMs) {
    const end = boundary(new Date(date + dayMs)).getTime();
    for (let time = boundary(new Date(date)).getTime(); time < end; time += minuteMs) {
      const [hour, minute] = clock.format(time).split(':').map(Number);
      if (hour * 60 + minute < minuteOfDay) continue;
      if (time > after.getTime()) return new Date(time);
      break;
    }
  }
}

export function nextUndeliveredReminder(
  weekday: number, minuteOfDay: number, timezone: string, after: Date, lastPeriodFrom: string | null,
) {
  let next = nextWeeklyReminder(weekday, minuteOfDay, timezone, after);
  while (lastPeriodFrom && weeklyReportRange({}, timezone, next).from <= lastPeriodFrom) {
    next = nextWeeklyReminder(weekday, minuteOfDay, timezone, next);
  }
  return next;
}
