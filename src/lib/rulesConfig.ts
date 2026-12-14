export type StatusBucket = "ON_US" | "EXTERNAL_WAIT" | "DONE";

export interface StatusRule {
  statusId: number;
  name: string;
  bucket: StatusBucket;
  warnBizDays: number | null;
  staleBizDays: number | null;
  requiresFutureServiceCall: boolean;
}

export const STATUS_RULES: Record<number, StatusRule> = {
  // --- ON_US ---
  1: { statusId: 1, name: "New", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: false },
  8: { statusId: 8, name: "In Progress", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: false },
  10: { statusId: 10, name: "Scheduled", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: true },
  13: { statusId: 13, name: "Ready for Approval", bucket: "ON_US", warnBizDays: 1.0, staleBizDays: 2.0, requiresFutureServiceCall: false },
  19: { statusId: 19, name: "Customer Note Added", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: false },
  21: { statusId: 21, name: "Reopened for Modification", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: false },
  22: { statusId: 22, name: "Needs to be Rescheduled", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: false },
  23: { statusId: 23, name: "Jeff's Final Approval", bucket: "ON_US", warnBizDays: 1.0, staleBizDays: 2.0, requiresFutureServiceCall: false },
  24: { statusId: 24, name: "Rescheduled", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: true },
  26: { statusId: 26, name: "Waiting Time Entries", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: false },
  27: { statusId: 27, name: "Needs to be Scheduled", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: false },
  28: { statusId: 28, name: "Waiting Internal", bucket: "ON_US", warnBizDays: null, staleBizDays: 1.0, requiresFutureServiceCall: false },
  29: { statusId: 29, name: "Waiting Sales", bucket: "ON_US", warnBizDays: null, staleBizDays: 3.0, requiresFutureServiceCall: false },
  // --- EXTERNAL_WAIT ---
  7: { statusId: 7, name: "Waiting Customer", bucket: "EXTERNAL_WAIT", warnBizDays: 3.0, staleBizDays: 5.0, requiresFutureServiceCall: false },
  9: { statusId: 9, name: "Waiting Materials", bucket: "EXTERNAL_WAIT", warnBizDays: 3.0, staleBizDays: 5.0, requiresFutureServiceCall: false },
  12: { statusId: 12, name: "Waiting Vendor", bucket: "EXTERNAL_WAIT", warnBizDays: 3.0, staleBizDays: 5.0, requiresFutureServiceCall: false },
  17: { statusId: 17, name: "On Hold", bucket: "EXTERNAL_WAIT", warnBizDays: null, staleBizDays: 5.0, requiresFutureServiceCall: false },
  // --- DONE ---
  5: { statusId: 5, name: "Complete", bucket: "DONE", warnBizDays: null, staleBizDays: null, requiresFutureServiceCall: false },
  30: { statusId: 30, name: "Closed - Incomplete", bucket: "DONE", warnBizDays: null, staleBizDays: null, requiresFutureServiceCall: false },
};

export const DONE_STATUS_IDS = new Set<number>(
  Object.values(STATUS_RULES)
    .filter((r) => r.bucket === "DONE")
    .map((r) => r.statusId)
);

export const REOPEN_STATUS_IDS = new Set<number>([19, 21]);
export const SYSTEM_RESOURCE_IDS = new Set<number>([4, 29682932]);
export const AUTOMATED_NOTE_TYPE_IDS = new Set<number>([13, 15, 16, 17, 91, 93, 94, 95, 99, 100]);

export const PUBLISH_ALL_AUTOTASK = 1;
export const PUBLISH_INTERNAL_TEAM = 2;
export const PUBLISH_INTERNAL_COMANAGED = 4;

export const SC_CANCELED_STATUS_IDS = new Set<number>([101, 102]);
export const SC_NOT_DONE_STATUS_ID = 103;

export const FLAG_CODES = [
  "STALE_STATUS",
  "KEEP_ALIVE_LOOP",
  "SCHEDULE_DRIFT",
  "WAITING_TIME_ENTRIES",
  "MISMATCH_WAIT_CUST",
  "MISMATCH_SCHEDULED",
  "REOPENED_AFTER_COMPLETE",
  "WARN_AGING",
] as const;

export function isAutomatedNote(
  creatorResourceId: number | null,
  noteTypeId: number | null,
  title: string | null
): boolean {
  if (creatorResourceId === null || SYSTEM_RESOURCE_IDS.has(creatorResourceId)) {
    return true;
  }
  if (noteTypeId !== null && AUTOMATED_NOTE_TYPE_IDS.has(noteTypeId)) {
    return true;
  }
  const cleanTitle = (title ?? "").trim().toLowerCase();
  if (noteTypeId === 2 && cleanTitle.startsWith("service desk notification")) {
    return true;
  }
  return false;
}
