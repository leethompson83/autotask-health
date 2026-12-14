const CHICAGO_TZ = "America/Chicago";
export const BIZ_MINUTES_PER_DAY = 9 * 60; // 540 minutes (8:00 AM - 5:00 PM CT)

const chicagoDateFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: CHICAGO_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const chicagoPartsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: CHICAGO_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

function getChicagoOffsetMs(date: Date): number {
  const parts = chicagoPartsFmt.formatToParts(date);
  const map: Record<string, number> = {};
  for (const p of parts) {
    if (p.type !== "literal") {
      map[p.type] = Number(p.value);
    }
  }
  const h = map.hour === 24 ? 0 : map.hour;
  const asUtcMs = Date.UTC(map.year, map.month - 1, map.day, h, map.minute, map.second);
  const origSecMs = Math.floor(date.getTime() / 1000) * 1000;
  return asUtcMs - origSecMs;
}

function chicagoWallTimeToUtc(year: number, month: number, day: number, hour: number, minute: number): Date {
  const guessMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  const offset1 = getChicagoOffsetMs(new Date(guessMs));
  const candidateMs = guessMs - offset1;
  const offset2 = getChicagoOffsetMs(new Date(candidateMs));
  return new Date(guessMs - offset2);
}

function parseYmd(ymd: string): [number, number, number] {
  const [y, m, d] = ymd.split("-").map(Number);
  return [y, m, d];
}

function addOneCalendarDay(year: number, month: number, day: number): [number, number, number] {
  const d = new Date(Date.UTC(year, month - 1, day + 1));
  return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()];
}

function formatYmd(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function businessMinutesBetween(
  startDt: Date,
  endDt: Date,
  holidays: Set<string> = new Set()
): number {
  if (endDt.getTime() <= startDt.getTime()) {
    return 0;
  }

  let [curY, curM, curD] = parseYmd(chicagoDateFmt.format(startDt));
  const lastYmd = chicagoDateFmt.format(endDt);
  let totalMinutes = 0;

  while (true) {
    const curYmd = formatYmd(curY, curM, curD);
    const weekday = new Date(Date.UTC(curY, curM - 1, curD)).getUTCDay();

    if (weekday >= 1 && weekday <= 5 && !holidays.has(curYmd)) {
      const dayOpen = chicagoWallTimeToUtc(curY, curM, curD, 8, 0).getTime();
      const dayClose = chicagoWallTimeToUtc(curY, curM, curD, 17, 0).getTime();
      const overlapStart = Math.max(startDt.getTime(), dayOpen);
      const overlapEnd = Math.min(endDt.getTime(), dayClose);
      if (overlapEnd > overlapStart) {
        totalMinutes += Math.floor((overlapEnd - overlapStart) / 60000);
      }
    }

    if (curYmd >= lastYmd) break;
    [curY, curM, curD] = addOneCalendarDay(curY, curM, curD);
  }

  return totalMinutes;
}

export function businessDaysBetween(
  startDt: Date,
  endDt: Date,
  holidays: Set<string> = new Set()
): number {
  const mins = businessMinutesBetween(startDt, endDt, holidays);
  return Math.round((mins / BIZ_MINUTES_PER_DAY) * 100) / 100;
}

export function subtractBusinessHours(from: Date, bizHours: number, holidays: Set<string> = new Set()): Date {
  let remainingMins = Math.round(bizHours * 60);
  let cursor = new Date(from.getTime());
  let safety = 0;
  while (remainingMins > 0 && safety < 20000) {
    safety++;
    const prev = new Date(cursor.getTime() - 15 * 60000);
    const delta = businessMinutesBetween(prev, cursor, holidays);
    remainingMins -= delta;
    cursor = prev;
  }
  return cursor;
}
