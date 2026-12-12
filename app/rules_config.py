from dataclasses import dataclass


@dataclass(frozen=True)
class StatusRule:
    status_id: int
    name: str
    bucket: str  # ON_US | EXTERNAL_WAIT | DONE
    warn_biz_days: float | None = None
    stale_biz_days: float | None = None
    requires_future_service_call: bool = False


STATUS_RULES: dict[int, StatusRule] = {
    # --- ON_US ---
    1: StatusRule(1, "New", "ON_US", stale_biz_days=1.0),
    8: StatusRule(8, "In Progress", "ON_US", stale_biz_days=1.0),
    10: StatusRule(10, "Scheduled", "ON_US", stale_biz_days=1.0, requires_future_service_call=True),
    13: StatusRule(13, "Ready for Approval", "ON_US", warn_biz_days=1.0, stale_biz_days=2.0),
    19: StatusRule(19, "Customer Note Added", "ON_US", stale_biz_days=1.0),
    21: StatusRule(21, "Reopened for Modification", "ON_US", stale_biz_days=1.0),
    22: StatusRule(22, "Needs to be Rescheduled", "ON_US", stale_biz_days=1.0),
    23: StatusRule(23, "Jeff's Final Approval", "ON_US", warn_biz_days=1.0, stale_biz_days=2.0),
    24: StatusRule(24, "Rescheduled", "ON_US", stale_biz_days=1.0, requires_future_service_call=True),
    26: StatusRule(26, "Waiting Time Entries", "ON_US", stale_biz_days=1.0),
    27: StatusRule(27, "Needs to be Scheduled", "ON_US", stale_biz_days=1.0),
    28: StatusRule(28, "Waiting Internal", "ON_US", stale_biz_days=1.0),
    29: StatusRule(29, "Waiting Sales", "ON_US", stale_biz_days=3.0),
    # --- EXTERNAL_WAIT ---
    7: StatusRule(7, "Waiting Customer", "EXTERNAL_WAIT", warn_biz_days=3.0, stale_biz_days=5.0),
    9: StatusRule(9, "Waiting Materials", "EXTERNAL_WAIT", warn_biz_days=3.0, stale_biz_days=5.0),
    12: StatusRule(12, "Waiting Vendor", "EXTERNAL_WAIT", warn_biz_days=3.0, stale_biz_days=5.0),
    17: StatusRule(17, "On Hold", "EXTERNAL_WAIT", stale_biz_days=5.0),
    # --- DONE ---
    5: StatusRule(5, "Complete", "DONE"),
    30: StatusRule(30, "Closed - Incomplete", "DONE"),
}

DONE_STATUS_IDS = {sid for sid, r in STATUS_RULES.items() if r.bucket == "DONE"}
REOPEN_STATUS_IDS = {19, 21}  # Customer Note Added, Reopened for Modification

# System / Automated Accounts & Note Types to exclude from First Response & Keep-Alive
SYSTEM_RESOURCE_IDS = {4, 29682932}  # Autotask Administrator, Datto API
AUTOMATED_NOTE_TYPE_IDS = {13, 15, 16, 17, 91, 93, 94, 95, 99, 100}

# Publish IDs in Autotask TicketNotes
PUBLISH_ALL_AUTOTASK = 1
PUBLISH_INTERNAL_TEAM = 2
PUBLISH_INTERNAL_COMANAGED = 4

# Service Call Statuses
SC_CANCELED_STATUS_IDS = {101, 102}  # Canceled, Canceled by Company
SC_NOT_DONE_STATUS_ID = 103


def is_automated_note(
    creator_resource_id: int | None,
    note_type_id: int | None,
    title: str | None,
) -> bool:
    if creator_resource_id is None or creator_resource_id in SYSTEM_RESOURCE_IDS:
        return True
    if note_type_id in AUTOMATED_NOTE_TYPE_IDS:
        return True
    # Confirmed tweak: exclude automated "Service Desk Notification" (Task Detail)
    clean_title = (title or "").strip().lower()
    if note_type_id == 2 and clean_title.startswith("service desk notification"):
        return True
    return False
