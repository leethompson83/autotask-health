import {
  DONE_STATUS_IDS,
  PUBLISH_INTERNAL_TEAM,
  SC_CANCELED_STATUS_IDS,
  STATUS_RULES,
} from "./rulesConfig";
import { businessDaysBetween } from "./businessHours";

export interface TicketRecord {
  id: number;
  ticketNumber: string;
  title: string;
  companyId: number;
  queueId: number | null;
  statusId: number;
  assignedResourceId: number | null;
  secondaryResourceIds: number[];
  createDate: string;
  completedDate: string | null;
  reopenedCount: number;
  firstResponseResourceId: number | null;
  firstResponseBizMinutes: number | null;
}

export interface TicketNoteRecord {
  id: number;
  ticketId: number;
  creatorResourceId: number | null;
  noteTypeId: number | null;
  publishId: number | null;
  title: string;
  description: string;
  createDateTime: string;
  isAutomatedSystem: boolean;
}

export interface TimeEntryRecord {
  id: number;
  ticketId: number;
  resourceId: number | null;
  dateWorked: string;
  startDateTime: string | null;
  endDateTime: string | null;
  hoursWorked: number;
  summaryNotes: string;
}

export interface ServiceCallRecord {
  id: number;
  ticketId: number;
  statusId: number;
  isCanceled: boolean;
  startDateTime: string;
  endDateTime: string;
  description: string;
}

export interface TicketFlag {
  code: string;
  severity: "HIGH" | "STALE" | "MEDIUM" | "WARNING";
  message: string;
}

export interface TicketHealthResult {
  ticketId: number;
  isStale: boolean;
  isWarning: boolean;
  staleBizDays: number;
  daysSinceProgress: number;
  bizDaysInStatus: number;
  severityScore: number;
  lastSubstantiveWorkAt: string | null;
  latestServiceCallEnd: string | null;
  hasFutureServiceCall: boolean;
  flags: TicketFlag[];
}

const KEEP_ALIVE_PATTERNS =
  /\b(left\s+(a\s+)?(voicemail|vm|message|msg)|sent\s+(an?\s+)?email|emailed\s+(the\s+)?(user|client|customer)|called\s*(,|-)?\s*no\s+answer|no\s+answer\s+on\s+call|following\s+up|follow\s*-?\s*up|checking\s+in|touching\s+base|any\s+update\??|pinged\s+(the\s+)?(user|client|customer))\b/i;

const SCHEDULING_NOTE_PATTERNS =
  /\b(scheduled\s+(for|with|on)|booked\s+(for|with|on)|appointment\s+set)\b/i;

function cleanText(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(/\s+/g, " ").trim();
}

function levenshteinRatio(a: string, b: string): number {
  if (!a && !b) return 100;
  if (!a || !b) return 0;
  const m = a.length;
  const n = b.length;
  const prev = new Array<number>(n + 1);
  const curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= n; j++) prev[j] = curr[j];
  }
  const dist = prev[n];
  return ((m + n - dist) / (m + n)) * 100;
}

export function tokenSetRatio(s1: string, s2: string): number {
  const tokenize = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter(Boolean)
    );
  const t1 = tokenize(s1);
  const t2 = tokenize(s2);
  if (t1.size === 0 || t2.size === 0) return 0;

  const intersection = [...t1].filter((w) => t2.has(w)).sort();
  const diff1 = [...t1].filter((w) => !t2.has(w)).sort();
  const diff2 = [...t2].filter((w) => !t1.has(w)).sort();

  const sortedSect = intersection.join(" ");
  const combined1 = [sortedSect, ...diff1].filter(Boolean).join(" ").trim();
  const combined2 = [sortedSect, ...diff2].filter(Boolean).join(" ").trim();

  return Math.max(
    levenshteinRatio(sortedSect, combined1),
    levenshteinRatio(sortedSect, combined2),
    levenshteinRatio(combined1, combined2)
  );
}

export function evaluateTicketHealth(
  ticket: TicketRecord,
  notes: TicketNoteRecord[],
  timeEntries: TimeEntryRecord[],
  serviceCalls: ServiceCallRecord[],
  statusEnteredAt: Date,
  holidays: Set<string> = new Set(),
  nowUtc: Date = new Date()
): TicketHealthResult {
  if (DONE_STATUS_IDS.has(ticket.statusId)) {
    return {
      ticketId: ticket.id,
      isStale: false,
      isWarning: false,
      staleBizDays: 0,
      daysSinceProgress: 0,
      bizDaysInStatus: 0,
      severityScore: 0,
      lastSubstantiveWorkAt: null,
      latestServiceCallEnd: null,
      hasFutureServiceCall: false,
      flags: [],
    };
  }

  const rule = STATUS_RULES[ticket.statusId];
  const flags: TicketFlag[] = [];

  const sortedNotes = [...notes].sort(
    (a, b) => new Date(a.createDateTime).getTime() - new Date(b.createDateTime).getTime()
  );
  const sortedTes = [...timeEntries].sort(
    (a, b) => new Date(a.dateWorked).getTime() - new Date(b.dateWorked).getTime()
  );
  const activeScs = serviceCalls
    .filter((sc) => !sc.isCanceled && !SC_CANCELED_STATUS_IDS.has(sc.statusId))
    .sort((a, b) => new Date(a.endDateTime).getTime() - new Date(b.endDateTime).getTime());

  if (ticket.reopenedCount > 0 && (ticket.statusId === 19 || ticket.statusId === 21)) {
    flags.push({
      code: "REOPENED_AFTER_COMPLETE",
      severity: "MEDIUM",
      message: `Ticket reopened after completion (${ticket.reopenedCount}x).`,
    });
  }

  const substantiveTeDates = sortedTes
    .filter((te) => te.hoursWorked >= 0.1)
    .map((te) => new Date(te.endDateTime || te.startDateTime || te.dateWorked));

  const humanNotes = sortedNotes.filter((n) => !n.isAutomatedSystem);
  const humanNoteDates = humanNotes.map((n) => new Date(n.createDateTime));

  const progressAnchors = [new Date(ticket.createDate), ...substantiveTeDates, ...humanNoteDates];
  const lastProgressAt = new Date(Math.max(...progressAnchors.map((d) => d.getTime())));
  const daysSinceProgress = businessDaysBetween(lastProgressAt, nowUtc, holidays);
  const bizDaysInStatus = businessDaysBetween(statusEnteredAt, nowUtc, holidays);

  const lastSubstantiveWorkAt =
    substantiveTeDates.length > 0
      ? new Date(Math.max(...substantiveTeDates.map((d) => d.getTime()))).toISOString()
      : null;

  const latestServiceCallEnd =
    activeScs.length > 0
      ? new Date(Math.max(...activeScs.map((sc) => new Date(sc.endDateTime).getTime()))).toISOString()
      : null;
  const hasFutureServiceCall = activeScs.some((sc) => new Date(sc.endDateTime).getTime() >= nowUtc.getTime());

  let isStale = false;
  let isWarning = false;
  let staleBizDays = 0;

  if (rule?.requiresFutureServiceCall) {
    if (activeScs.length === 0) {
      isStale = true;
      staleBizDays = daysSinceProgress;
      flags.push({
        code: "SCHEDULE_DRIFT",
        severity: "STALE",
        message: `Status is '${rule.name}' with no active Service Call.`,
      });
    } else if (!hasFutureServiceCall && latestServiceCallEnd) {
      const driftDays = businessDaysBetween(new Date(latestServiceCallEnd), nowUtc, holidays);
      if (driftDays > (rule.staleBizDays ?? 1.0)) {
        isStale = true;
        staleBizDays = driftDays;
        flags.push({
          code: "SCHEDULE_DRIFT",
          severity: "STALE",
          message: `Latest Service Call ended ${driftDays.toFixed(1)} business days ago; status still '${rule.name}'.`,
        });
      }
    }
  } else if (rule) {
    if (rule.staleBizDays !== null && daysSinceProgress > rule.staleBizDays) {
      isStale = true;
      staleBizDays = Math.round((daysSinceProgress - rule.staleBizDays) * 100) / 100;
      const code = ticket.statusId === 26 ? "WAITING_TIME_ENTRIES" : "STALE_STATUS";
      flags.push({
        code,
        severity: "STALE",
        message: `In '${rule.name}' for ${daysSinceProgress.toFixed(1)} business days (limit: ${rule.staleBizDays.toFixed(1)}).`,
      });
    } else if (rule.warnBizDays !== null && daysSinceProgress > rule.warnBizDays) {
      isWarning = true;
      flags.push({
        code: "WARN_AGING",
        severity: "WARNING",
        message: `In '${rule.name}' for ${daysSinceProgress.toFixed(1)} business days (approaching ${(rule.staleBizDays ?? 5.0).toFixed(1)}-day limit).`,
      });
    }
  }

  if (humanNotes.length >= 2) {
    const lastWorkMs =
      substantiveTeDates.length > 0
        ? Math.max(...substantiveTeDates.map((d) => d.getTime()))
        : new Date(ticket.createDate).getTime();

    const trailingNotes = humanNotes.filter(
      (n) => new Date(n.createDateTime).getTime() > lastWorkMs && n.publishId !== PUBLISH_INTERNAL_TEAM
    );

    if (trailingNotes.length >= 2) {
      const spanDays = businessDaysBetween(
        new Date(trailingNotes[0].createDateTime),
        new Date(trailingNotes[trailingNotes.length - 1].createDateTime),
        holidays
      );
      if (spanDays >= 0.5) {
        const texts = trailingNotes.map((n) => cleanText(`${n.title} ${n.description}`));
        const patternHits = texts.filter((t) => KEEP_ALIVE_PATTERNS.test(t)).length;
        let maxSimilarity = 0;
        for (let i = 1; i < texts.length; i++) {
          if (texts[i - 1] && texts[i]) {
            maxSimilarity = Math.max(maxSimilarity, tokenSetRatio(texts[i - 1], texts[i]));
          }
        }
        if (patternHits >= 2 || maxSimilarity >= 65) {
          isStale = true;
          staleBizDays = Math.max(staleBizDays, spanDays);
          flags.push({
            code: "KEEP_ALIVE_LOOP",
            severity: "HIGH",
            message: `${trailingNotes.length} consecutive 0-hour follow-up notes across ${spanDays.toFixed(1)} business days without logged work (similarity ${Math.round(maxSimilarity)}%).`,
          });
        }
      }
    }
  }

  if (humanNotes.length > 0) {
    const latestNote = humanNotes[humanNotes.length - 1];
    const latestText = cleanText(`${latestNote.title} ${latestNote.description}`);

    if (ticket.statusId === 8 && KEEP_ALIVE_PATTERNS.test(latestText)) {
      isWarning = true;
      flags.push({
        code: "MISMATCH_WAIT_CUST",
        severity: "MEDIUM",
        message: "Latest note indicates customer outreach/voicemail, but status is still 'In Progress'.",
      });
    }

    if (ticket.statusId !== 10 && ticket.statusId !== 24 && SCHEDULING_NOTE_PATTERNS.test(latestText)) {
      if (!hasFutureServiceCall) {
        isWarning = true;
        flags.push({
          code: "MISMATCH_SCHEDULED",
          severity: "MEDIUM",
          message: "Latest note mentions scheduling work, but status is not 'Scheduled' or lacks a future Service Call.",
        });
      }
    }
  }

  const severityScore = flags.reduce((acc, f) => {
    if (f.severity === "HIGH") return acc + 100;
    if (f.severity === "STALE") return acc + 60;
    if (f.severity === "MEDIUM") return acc + 30;
    return acc + 10;
  }, Math.round(staleBizDays * 10));

  return {
    ticketId: ticket.id,
    isStale,
    isWarning,
    staleBizDays: Math.round(staleBizDays * 10) / 10,
    daysSinceProgress: Math.round(daysSinceProgress * 10) / 10,
    bizDaysInStatus: Math.round(bizDaysInStatus * 10) / 10,
    severityScore,
    lastSubstantiveWorkAt,
    latestServiceCallEnd,
    hasFutureServiceCall,
    flags,
  };
}
