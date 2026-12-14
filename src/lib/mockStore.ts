import { subtractBusinessHours } from "./businessHours";
import { STATUS_RULES } from "./rulesConfig";
import {
  ServiceCallRecord,
  TicketNoteRecord,
  TicketRecord,
  TimeEntryRecord,
} from "./rulesEngine";

export interface ResourceRecord {
  id: number;
  name: string;
  isActive: boolean;
  isSystemAccount: boolean;
}

export interface CompanyRecord {
  id: number;
  name: string;
}

export interface QueueRecord {
  id: number;
  name: string;
}

export interface StateHistoryRecord {
  id: number;
  ticketId: number;
  statusId: number;
  assignedResourceId: number | null;
  startedAt: string;
  endedAt: string | null;
  businessMinutes: number | null;
}

export interface DailySnapshotRecord {
  snapshotDate: string;
  ticketId: number;
  assignedResourceId: number | null;
  statusId: number;
  isStale: boolean;
  flagCodes: string[];
}

export interface MockDataset {
  resources: ResourceRecord[];
  companies: CompanyRecord[];
  queues: QueueRecord[];
  tickets: TicketRecord[];
  notes: TicketNoteRecord[];
  timeEntries: TimeEntryRecord[];
  serviceCalls: ServiceCallRecord[];
  stateHistory: StateHistoryRecord[];
  dailySnapshots: DailySnapshotRecord[];
  holidays: Set<string>;
}

const RESOURCES: ResourceRecord[] = [
  { id: 101, name: "Trevor Halsey", isActive: true, isSystemAccount: false },
  { id: 102, name: "Logan Wallarab", isActive: true, isSystemAccount: false },
  { id: 103, name: "Joseph Corsale", isActive: true, isSystemAccount: false },
  { id: 104, name: "Liam Bogle", isActive: true, isSystemAccount: false },
  { id: 105, name: "Matt Staats", isActive: true, isSystemAccount: false },
  { id: 106, name: "Sue Grady", isActive: true, isSystemAccount: false },
  { id: 107, name: "Jeremy Blom", isActive: true, isSystemAccount: false },
  { id: 108, name: "Lee Thompson", isActive: true, isSystemAccount: false },
  { id: 109, name: "Danielle DeCarlo", isActive: true, isSystemAccount: false },
  { id: 110, name: "Chris Willoughby", isActive: true, isSystemAccount: false },
  { id: 111, name: "Jeff Borelli", isActive: true, isSystemAccount: false },
];

const QUEUES: QueueRecord[] = [
  { id: 29683498, name: "Service" },
  { id: 29683490, name: "Support Requests" },
  { id: 8, name: "Monitoring Alert" },
  { id: 29683486, name: "Break/Fix" },
  { id: 29683491, name: "Action Requests" },
  { id: 5, name: "Client Portal" },
  { id: 29683493, name: "Web Development" },
];

const COMPANIES: CompanyRecord[] = [
  { id: 201, name: "Hi-Tech Electronic Prod and Mfg" },
  { id: 202, name: "Schimmer Ford Lincoln Peru" },
  { id: 203, name: "IL Valley Regional Dispatch" },
  { id: 204, name: "Schimmer Chevrolet Mendota" },
  { id: 205, name: "Nanochem Solutions" },
  { id: 206, name: "Whittaker Construction" },
  { id: 207, name: "Illini State Bank - Tonica" },
  { id: 208, name: "IL Urologic Health - SV" },
  { id: 209, name: "Streator Home Savings Bank" },
  { id: 210, name: "Putnam Co Sheriff's Dept" },
  { id: 211, name: "Unytite" },
  { id: 212, name: "City of Oglesby" },
  { id: 213, name: "Double D Express Inc" },
  { id: 214, name: "Scott Swanson" },
  { id: 215, name: "Stanley Steemer" },
  { id: 216, name: "IL Valley Contractor's Association" },
  { id: 217, name: "Lionel Collectors Club" },
  { id: 218, name: "City of Streator" },
];

let cachedDataset: { builtAtMs: number; data: MockDataset } | null = null;

export function getDataset(now: Date = new Date()): MockDataset {
  if (cachedDataset && now.getTime() - cachedDataset.builtAtMs < 60_000) {
    return cachedDataset.data;
  }

  const holidays = new Set<string>();
  const bizAgo = (bizDays: number) => subtractBusinessHours(now, bizDays * 9, holidays).toISOString();
  const calAgo = (days: number) => new Date(now.getTime() - days * 86400_000).toISOString();
  const calFuture = (days: number) => new Date(now.getTime() + days * 86400_000).toISOString();

  const tickets: TicketRecord[] = [];
  const notes: TicketNoteRecord[] = [];
  const timeEntries: TimeEntryRecord[] = [];
  const serviceCalls: ServiceCallRecord[] = [];
  const stateHistory: StateHistoryRecord[] = [];
  const dailySnapshots: DailySnapshotRecord[] = [];

  let noteId = 1000;
  let teId = 2000;
  let scId = 3000;
  let histId = 4000;

  function addOpenTicket(cfg: {
    id: number;
    num: string;
    title: string;
    companyId: number;
    queueId: number;
    statusId: number;
    ownerId: number;
    secondaryIds?: number[];
    createdBizDaysAgo: number;
    statusEnteredBizDaysAgo: number;
    frBizMins: number | null;
    reopenedCount?: number;
    workEntries?: { bizDaysAgo: number; hours: number; resourceId: number; summary: string }[];
    ticketNotes?: {
      bizDaysAgo: number;
      resourceId: number | null;
      title: string;
      description: string;
      automated?: boolean;
      publishId?: number;
    }[];
    serviceCalls?: { startBizDaysAgo: number; endBizDaysAgo: number; future?: boolean; desc: string }[];
  }) {
    const createdIso = bizAgo(cfg.createdBizDaysAgo);
    const statusEnteredIso = bizAgo(cfg.statusEnteredBizDaysAgo);

    tickets.push({
      id: cfg.id,
      ticketNumber: cfg.num,
      title: cfg.title,
      companyId: cfg.companyId,
      queueId: cfg.queueId,
      statusId: cfg.statusId,
      assignedResourceId: cfg.ownerId,
      secondaryResourceIds: cfg.secondaryIds ?? [],
      createDate: createdIso,
      completedDate: null,
      reopenedCount: cfg.reopenedCount ?? 0,
      firstResponseResourceId: cfg.frBizMins !== null ? cfg.ownerId : null,
      firstResponseBizMinutes: cfg.frBizMins,
    });

    if (cfg.statusId !== 1) {
      stateHistory.push({
        id: histId++,
        ticketId: cfg.id,
        statusId: 1,
        assignedResourceId: cfg.ownerId,
        startedAt: createdIso,
        endedAt: statusEnteredIso,
        businessMinutes: Math.max(15, Math.round((cfg.createdBizDaysAgo - cfg.statusEnteredBizDaysAgo) * 540)),
      });
    }
    stateHistory.push({
      id: histId++,
      ticketId: cfg.id,
      statusId: cfg.statusId,
      assignedResourceId: cfg.ownerId,
      startedAt: statusEnteredIso,
      endedAt: null,
      businessMinutes: null,
    });

    notes.push({
      id: noteId++,
      ticketId: cfg.id,
      creatorResourceId: 4,
      noteTypeId: 13,
      publishId: 2,
      title: "Service Desk Notification - Ticket Created",
      description: "Automated Autotask workflow rule confirmation sent to customer.",
      createDateTime: createdIso,
      isAutomatedSystem: true,
    });

    for (const te of cfg.workEntries ?? []) {
      const ts = bizAgo(te.bizDaysAgo);
      timeEntries.push({
        id: teId++,
        ticketId: cfg.id,
        resourceId: te.resourceId,
        dateWorked: ts,
        startDateTime: ts,
        endDateTime: ts,
        hoursWorked: te.hours,
        summaryNotes: te.summary,
      });
    }

    for (const n of cfg.ticketNotes ?? []) {
      notes.push({
        id: noteId++,
        ticketId: cfg.id,
        creatorResourceId: n.resourceId,
        noteTypeId: n.automated ? 13 : 1,
        publishId: n.publishId ?? 1,
        title: n.title,
        description: n.description,
        createDateTime: bizAgo(n.bizDaysAgo),
        isAutomatedSystem: Boolean(n.automated),
      });
    }

    for (const sc of cfg.serviceCalls ?? []) {
      const startIso = sc.future ? calFuture(1) : bizAgo(sc.startBizDaysAgo);
      const endIso = sc.future ? calFuture(1.1) : bizAgo(sc.endBizDaysAgo);
      serviceCalls.push({
        id: scId++,
        ticketId: cfg.id,
        statusId: 1,
        isCanceled: false,
        startDateTime: startIso,
        endDateTime: endIso,
        description: sc.desc,
      });
    }
  }

  addOpenTicket({
    id: 46487,
    num: "T20261207.0024",
    title: "IP Information",
    companyId: 201,
    queueId: 29683498,
    statusId: 23,
    ownerId: 101,
    createdBizDaysAgo: 5.5,
    statusEnteredBizDaysAgo: 4.1,
    frBizMins: 95,
    workEntries: [
      { bizDaysAgo: 4.1, hours: 0.75, resourceId: 101, summary: "Documented static WAN/LAN IP assignments and submitted for final approval." },
    ],
  });

  addOpenTicket({
    id: 46219,
    num: "T20261119.0015",
    title: "Device went Offline (Offline for 14400 mins) for DESKTOP-9K2A",
    companyId: 202,
    queueId: 8,
    statusId: 10,
    ownerId: 101,
    createdBizDaysAgo: 6.0,
    statusEnteredBizDaysAgo: 2.5,
    frBizMins: 140,
    workEntries: [
      { bizDaysAgo: 3.0, hours: 0.5, resourceId: 101, summary: "Verified endpoint offline in RMM; scheduled onsite check." },
    ],
    serviceCalls: [{ startBizDaysAgo: 2.1, endBizDaysAgo: 1.9, desc: "Onsite hardware inspection" }],
  });

  addOpenTicket({
    id: 45899,
    num: "T20261104.0008",
    title: "Issues updating phones remotely",
    companyId: 203,
    queueId: 29683498,
    statusId: 24,
    ownerId: 101,
    secondaryIds: [108],
    createdBizDaysAgo: 7.0,
    statusEnteredBizDaysAgo: 2.0,
    frBizMins: 65,
    workEntries: [
      { bizDaysAgo: 2.2, hours: 1.0, resourceId: 101, summary: "Tested firmware provisioning server; rescheduled maintenance window." },
    ],
    serviceCalls: [{ startBizDaysAgo: 1.6, endBizDaysAgo: 1.4, desc: "Phone firmware push window" }],
  });

  addOpenTicket({
    id: 46211,
    num: "T20261119.0007",
    title: "Device went Offline (Offline for 14400 mins) for Chad-WS",
    companyId: 204,
    queueId: 8,
    statusId: 7,
    ownerId: 101,
    createdBizDaysAgo: 5.2,
    statusEnteredBizDaysAgo: 3.6,
    frBizMins: 120,
    workEntries: [
      { bizDaysAgo: 3.6, hours: 0.25, resourceId: 101, summary: "Confirmed workstation powered off; emailed site contact for confirmation." },
    ],
  });

  addOpenTicket({
    id: 45230,
    num: "T20260929.0010",
    title: "Onsite discussion about Cameras",
    companyId: 205,
    queueId: 29683490,
    statusId: 10,
    ownerId: 102,
    createdBizDaysAgo: 8.5,
    statusEnteredBizDaysAgo: 5.2,
    frBizMins: 185,
    workEntries: [
      { bizDaysAgo: 5.5, hours: 1.25, resourceId: 102, summary: "Reviewed camera placement floor plan prior to onsite visit." },
    ],
    serviceCalls: [{ startBizDaysAgo: 4.9, endBizDaysAgo: 4.7, desc: "Onsite camera walkthrough" }],
  });

  addOpenTicket({
    id: 46523,
    num: "T20261209.0006",
    title: "View your Microsoft 365 Business Standard invoice",
    companyId: 206,
    queueId: 29683491,
    statusId: 10,
    ownerId: 102,
    createdBizDaysAgo: 4.0,
    statusEnteredBizDaysAgo: 2.0,
    frBizMins: 75,
    serviceCalls: [{ startBizDaysAgo: 1.8, endBizDaysAgo: 1.7, desc: "Billing portal review call" }],
  });

  addOpenTicket({
    id: 46440,
    num: "T20261204.0003",
    title: "POSSIBLE ISSUE WITH COMPUTER ToTeller4",
    companyId: 207,
    queueId: 29683486,
    statusId: 23,
    ownerId: 102,
    createdBizDaysAgo: 4.8,
    statusEnteredBizDaysAgo: 2.3,
    frBizMins: 110,
    workEntries: [
      { bizDaysAgo: 2.3, hours: 1.5, resourceId: 102, summary: "Ran full diagnostics on ToTeller4 SSD and replaced SATA cable." },
    ],
  });

  addOpenTicket({
    id: 46514,
    num: "T20261208.0019",
    title: "Ethernet ports not connecting",
    companyId: 208,
    queueId: 29683486,
    statusId: 22,
    ownerId: 103,
    createdBizDaysAgo: 3.4,
    statusEnteredBizDaysAgo: 1.6,
    frBizMins: 80,
    workEntries: [
      { bizDaysAgo: 1.6, hours: 0.5, resourceId: 103, summary: "Traced wall jack drops to patch panel; office closed early, needs reschedule." },
    ],
  });

  addOpenTicket({
    id: 46421,
    num: "T20261202.0014",
    title: "Content filtering not working",
    companyId: 209,
    queueId: 29683498,
    statusId: 7,
    ownerId: 103,
    createdBizDaysAgo: 7.0,
    statusEnteredBizDaysAgo: 5.5,
    frBizMins: 55,
    workEntries: [
      { bizDaysAgo: 5.5, hours: 0.75, resourceId: 103, summary: "Adjusted DNS filter category policy; awaiting test verification from branch manager." },
    ],
  });

  addOpenTicket({
    id: 46530,
    num: "T20261209.0013",
    title: "Total Response server access",
    companyId: 210,
    queueId: 29683498,
    statusId: 26,
    ownerId: 103,
    createdBizDaysAgo: 3.1,
    statusEnteredBizDaysAgo: 1.8,
    frBizMins: 45,
    workEntries: [
      { bizDaysAgo: 1.8, hours: 0.5, resourceId: 103, summary: "Updated firewall VPN rule for dispatch workstation." },
    ],
  });

  addOpenTicket({
    id: 46503,
    num: "T20261208.0008",
    title: "FYSA: Threat Actor Use of ARTEX Penetration Testing Framework",
    companyId: 207,
    queueId: 29683491,
    statusId: 27,
    ownerId: 104,
    createdBizDaysAgo: 4.2,
    statusEnteredBizDaysAgo: 2.7,
    frBizMins: 195,
    workEntries: [
      { bizDaysAgo: 2.7, hours: 0.5, resourceId: 104, summary: "Reviewed IOCs against EDR telemetry; needs firewall review session scheduled." },
    ],
  });

  addOpenTicket({
    id: 46507,
    num: "T20261208.0012",
    title: "Ad blocker message",
    companyId: 211,
    queueId: 29683490,
    statusId: 23,
    ownerId: 104,
    createdBizDaysAgo: 2.8,
    statusEnteredBizDaysAgo: 1.7,
    frBizMins: 130,
    workEntries: [
      { bizDaysAgo: 1.7, hours: 0.35, resourceId: 104, summary: "Added exception in browser GPO for internal ERP portal." },
    ],
  });

  addOpenTicket({
    id: 46365,
    num: "T20261130.0024",
    title: "printing",
    companyId: 213,
    queueId: 29683490,
    statusId: 8,
    ownerId: 105,
    createdBizDaysAgo: 5.5,
    statusEnteredBizDaysAgo: 3.3,
    frBizMins: 90,
    workEntries: [
      { bizDaysAgo: 4.2, hours: 0.5, resourceId: 105, summary: "Reinstalled Ricoh universal print driver on dispatch workstation." },
    ],
    ticketNotes: [
      {
        bizDaysAgo: 2.8,
        resourceId: 105,
        title: "Follow up call",
        description: "Called user, no answer. Left voicemail checking in on printing status.",
      },
      {
        bizDaysAgo: 1.5,
        resourceId: 105,
        title: "Follow up email",
        description: "Following up again. Sent email and left voicemail checking in on printing status.",
      },
      {
        bizDaysAgo: 0.4,
        resourceId: 105,
        title: "Checking in",
        description: "Left voicemail and sent email following up with customer for an update.",
      },
    ],
  });

  addOpenTicket({
    id: 46314,
    num: "T20261125.0008",
    title: "WD HDD Read Error",
    companyId: 214,
    queueId: 29683486,
    statusId: 7,
    ownerId: 105,
    createdBizDaysAgo: 4.9,
    statusEnteredBizDaysAgo: 3.4,
    frBizMins: 105,
    workEntries: [
      { bizDaysAgo: 3.4, hours: 1.0, resourceId: 105, summary: "Cloned failing drive sectors and quoted replacement NVMe drive." },
    ],
  });

  addOpenTicket({
    id: 46294,
    num: "T20261124.0002",
    title: "IL Valley Contractor's Association - Divi 4 to Divi 5 Migration",
    companyId: 216,
    queueId: 29683493,
    statusId: 8,
    ownerId: 106,
    createdBizDaysAgo: 8.0,
    statusEnteredBizDaysAgo: 6.0,
    frBizMins: 60,
    workEntries: [
      { bizDaysAgo: 6.0, hours: 2.0, resourceId: 106, summary: "Cloned WordPress staging site and audited custom Divi modules." },
    ],
  });

  addOpenTicket({
    id: 46447,
    num: "T20261204.0010",
    title: "Lionel Collectors Club of America - Eblasts - December",
    companyId: 217,
    queueId: 29683493,
    statusId: 19,
    ownerId: 106,
    reopenedCount: 1,
    createdBizDaysAgo: 6.5,
    statusEnteredBizDaysAgo: 1.6,
    frBizMins: 50,
    workEntries: [
      { bizDaysAgo: 3.0, hours: 1.5, resourceId: 106, summary: "Built December newsletter template and scheduled test send." },
    ],
    ticketNotes: [
      {
        bizDaysAgo: 1.6,
        resourceId: 106,
        title: "Client Portal Reply",
        description: "Customer requested one additional image swap in banner section.",
      },
    ],
  });

  addOpenTicket({
    id: 46564,
    num: "T20261210.0014",
    title: "City Streator - Yates Remote Connection",
    companyId: 218,
    queueId: 29683498,
    statusId: 10,
    ownerId: 107,
    createdBizDaysAgo: 3.5,
    statusEnteredBizDaysAgo: 2.1,
    frBizMins: 420,
    workEntries: [
      { bizDaysAgo: 2.1, hours: 0.75, resourceId: 107, summary: "Configured VPN profile; awaiting confirmation of dispatch slot." },
    ],
  });

  addOpenTicket({
    id: 45776,
    num: "T20261028.0005",
    title: "Suspicious traffic alerts",
    companyId: 203,
    queueId: 8,
    statusId: 22,
    ownerId: 108,
    createdBizDaysAgo: 6.2,
    statusEnteredBizDaysAgo: 2.9,
    frBizMins: 30,
    workEntries: [
      { bizDaysAgo: 2.9, hours: 1.25, resourceId: 108, summary: "Captured firewall packet logs and blocked outbound C2 probe IPs." },
    ],
  });

  const healthySpecs = [
    { id: 46601, num: "T20261212.0001", title: "New hire laptop provisioning", companyId: 201, queueId: 29683498, statusId: 8, ownerId: 101 },
    { id: 46602, num: "T20261212.0004", title: "VPN MFA token reset", companyId: 209, queueId: 29683490, statusId: 8, ownerId: 103 },
    { id: 46603, num: "T20261212.0009", title: "Shared mailbox permission update", companyId: 206, queueId: 5, statusId: 1, ownerId: 104 },
    { id: 46604, num: "T20261212.0011", title: "Switch firmware maintenance window", companyId: 212, queueId: 29683498, statusId: 10, ownerId: 102, futureSc: true },
    { id: 46605, num: "T20261212.0014", title: "Backup appliance storage alert", companyId: 205, queueId: 8, statusId: 8, ownerId: 105 },
    { id: 46606, num: "T20261212.0018", title: "Outlook search index rebuild", companyId: 215, queueId: 29683490, statusId: 7, ownerId: 107 },
    { id: 46607, num: "T20261212.0021", title: "Website SSL renewal check", companyId: 216, queueId: 29683493, statusId: 8, ownerId: 106 },
    { id: 46608, num: "T20261212.0025", title: "Printer tray sensor replacement", companyId: 202, queueId: 29683486, statusId: 12, ownerId: 101 },
  ];

  for (const h of healthySpecs) {
    addOpenTicket({
      id: h.id,
      num: h.num,
      title: h.title,
      companyId: h.companyId,
      queueId: h.queueId,
      statusId: h.statusId,
      ownerId: h.ownerId,
      createdBizDaysAgo: 0.6,
      statusEnteredBizDaysAgo: 0.3,
      frBizMins: 45,
      workEntries: [{ bizDaysAgo: 0.3, hours: 0.5, resourceId: h.ownerId, summary: "Initial troubleshooting completed; next action in progress." }],
      serviceCalls: h.futureSc
        ? [{ startBizDaysAgo: 0, endBizDaysAgo: 0, future: true, desc: "Scheduled maintenance window" }]
        : undefined,
    });
  }

  const techPerfProfiles = [
    { resourceId: 101, tickets30d: 32, tickets90dExtra: 58, avgFrMins: 195, avgCompHrs: 18, avgHrsWorked: 1.4, staleDays30d: 3, keepAlive30d: 0, drift30d: 2, waitTe30d: 0 },
    { resourceId: 102, tickets30d: 24, tickets90dExtra: 44, avgFrMins: 245, avgCompHrs: 24, avgHrsWorked: 1.6, staleDays30d: 4, keepAlive30d: 0, drift30d: 4, waitTe30d: 0 },
    { resourceId: 103, tickets30d: 28, tickets90dExtra: 50, avgFrMins: 180, avgCompHrs: 16, avgHrsWorked: 1.2, staleDays30d: 2, keepAlive30d: 0, drift30d: 0, waitTe30d: 2 },
    { resourceId: 104, tickets30d: 20, tickets90dExtra: 38, avgFrMins: 290, avgCompHrs: 22, avgHrsWorked: 1.3, staleDays30d: 1, keepAlive30d: 0, drift30d: 0, waitTe30d: 0 },
    { resourceId: 105, tickets30d: 22, tickets90dExtra: 40, avgFrMins: 230, avgCompHrs: 20, avgHrsWorked: 1.1, staleDays30d: 2, keepAlive30d: 2, drift30d: 0, waitTe30d: 0 },
    { resourceId: 106, tickets30d: 10, tickets90dExtra: 18, avgFrMins: 140, avgCompHrs: 28, avgHrsWorked: 2.2, staleDays30d: 2, keepAlive30d: 0, drift30d: 0, waitTe30d: 0 },
    { resourceId: 107, tickets30d: 18, tickets90dExtra: 32, avgFrMins: 610, avgCompHrs: 32, avgHrsWorked: 1.0, staleDays30d: 1, keepAlive30d: 0, drift30d: 1, waitTe30d: 0 },
    { resourceId: 108, tickets30d: 6, tickets90dExtra: 12, avgFrMins: 65, avgCompHrs: 14, avgHrsWorked: 1.5, staleDays30d: 1, keepAlive30d: 0, drift30d: 0, waitTe30d: 0 },
    { resourceId: 109, tickets30d: 8, tickets90dExtra: 14, avgFrMins: 75, avgCompHrs: 9, avgHrsWorked: 0.8, staleDays30d: 0, keepAlive30d: 0, drift30d: 0, waitTe30d: 0 },
    { resourceId: 110, tickets30d: 4, tickets90dExtra: 9, avgFrMins: 50, avgCompHrs: 8, avgHrsWorked: 0.9, staleDays30d: 0, keepAlive30d: 0, drift30d: 0, waitTe30d: 0 },
  ];

  let closedId = 50000;
  for (const prof of techPerfProfiles) {
    const totalCount = prof.tickets30d + prof.tickets90dExtra;
    for (let i = 0; i < totalCount; i++) {
      const in30d = i < prof.tickets30d;
      const daysAgo = in30d ? 2 + ((i * 25) % 26) : 33 + ((i * 19) % 52);
      const createIso = calAgo(daysAgo + 2);
      const compIso = calAgo(Math.max(1, daysAgo));
      const queue = QUEUES[(closedId + i) % QUEUES.length];
      const company = COMPANIES[(closedId + i) % COMPANIES.length];
      const variance = ((i % 5) - 2) * 0.25;
      const frMins = Math.max(15, Math.round(prof.avgFrMins * (1 + variance)));
      const tid = closedId++;

      tickets.push({
        id: tid,
        ticketNumber: `T2026${in30d ? "11" : "10"}${String((i % 28) + 1).padStart(2, "0")}.${String(i + 1).padStart(4, "0")}`,
        title: `Completed service request #${tid}`,
        companyId: company.id,
        queueId: queue.id,
        statusId: 5,
        assignedResourceId: prof.resourceId,
        secondaryResourceIds: [],
        createDate: createIso,
        completedDate: compIso,
        reopenedCount: i % 17 === 0 ? 1 : 0,
        firstResponseResourceId: prof.resourceId,
        firstResponseBizMinutes: frMins,
      });

      timeEntries.push({
        id: teId++,
        ticketId: tid,
        resourceId: prof.resourceId,
        dateWorked: compIso,
        startDateTime: compIso,
        endDateTime: compIso,
        hoursWorked: Math.round(prof.avgHrsWorked * (1 + (i % 3) * 0.15) * 100) / 100,
        summaryNotes: "Resolved ticket and verified with end user.",
      });

      const inProgMins = Math.round(prof.avgCompHrs * 22);
      const waitCustMins = Math.round(prof.avgCompHrs * 18);
      const schedMins = Math.round(prof.avgCompHrs * 12);

      const t1 = new Date(new Date(createIso).getTime() + 4 * 3600_000).toISOString();
      const t2 = new Date(new Date(createIso).getTime() + 18 * 3600_000).toISOString();

      stateHistory.push(
        {
          id: histId++,
          ticketId: tid,
          statusId: 8,
          assignedResourceId: prof.resourceId,
          startedAt: createIso,
          endedAt: t1,
          businessMinutes: inProgMins,
        },
        {
          id: histId++,
          ticketId: tid,
          statusId: 7,
          assignedResourceId: prof.resourceId,
          startedAt: t1,
          endedAt: t2,
          businessMinutes: waitCustMins,
        },
        {
          id: histId++,
          ticketId: tid,
          statusId: 10,
          assignedResourceId: prof.resourceId,
          startedAt: t2,
          endedAt: compIso,
          businessMinutes: schedMins,
        }
      );
    }

    for (let s = 0; s < prof.staleDays30d; s++) {
      const snapDate = calAgo(2 + s * 4).slice(0, 10);
      const codes = ["STALE_STATUS"];
      if (s < prof.keepAlive30d) codes.push("KEEP_ALIVE_LOOP");
      if (s < prof.drift30d) codes.push("SCHEDULE_DRIFT");
      if (s < prof.waitTe30d) codes.push("WAITING_TIME_ENTRIES");
      dailySnapshots.push({
        snapshotDate: snapDate,
        ticketId: 46000 + prof.resourceId * 10 + s,
        assignedResourceId: prof.resourceId,
        statusId: s < prof.drift30d ? 10 : 8,
        isStale: true,
        flagCodes: codes,
      });
    }
    for (let s = 0; s < Math.max(1, prof.staleDays30d); s++) {
      const snapDate = calAgo(38 + s * 9).slice(0, 10);
      const codes = ["STALE_STATUS"];
      if (s < prof.drift30d) codes.push("SCHEDULE_DRIFT");
      dailySnapshots.push({
        snapshotDate: snapDate,
        ticketId: 45000 + prof.resourceId * 10 + s,
        assignedResourceId: prof.resourceId,
        statusId: 8,
        isStale: true,
        flagCodes: codes,
      });
    }
  }

  const data: MockDataset = {
    resources: RESOURCES,
    companies: COMPANIES,
    queues: QUEUES,
    tickets,
    notes,
    timeEntries,
    serviceCalls,
    stateHistory,
    dailySnapshots,
    holidays,
  };

  cachedDataset = { builtAtMs: now.getTime(), data };
  return data;
}

export function getStatusPicklist() {
  return Object.values(STATUS_RULES).map((r) => ({
    id: r.statusId,
    name: r.name,
    bucket: r.bucket,
  }));
}
