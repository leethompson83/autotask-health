"use client";

import { FormEvent, useEffect, useState } from "react";

interface BugReportModalProps {
  open: boolean;
  onClose: () => void;
  defaultTicketNumber?: string;
  pageContext: string;
}

const CATEGORIES = [
  "Dashboard / UI",
  "Ticket Sync / Data",
  "Flags & Rules",
  "Scorecards / Export",
  "Other",
] as const;

const SEVERITIES = ["Low", "Normal", "High"] as const;

export function BugReportModal({
  open,
  onClose,
  defaultTicketNumber = "",
  pageContext,
}: BugReportModalProps) {
  const [summary, setSummary] = useState("");
  const [category, setCategory] = useState<(typeof CATEGORIES)[number]>("Ticket Sync / Data");
  const [severity, setSeverity] = useState<(typeof SEVERITIES)[number]>("Normal");
  const [ticketNumber, setTicketNumber] = useState(defaultTicketNumber);
  const [reporterName, setReporterName] = useState("");
  const [reporterEmail, setReporterEmail] = useState("");
  const [description, setDescription] = useState("");
  const [stepsToReproduce, setStepsToReproduce] = useState("");

  const [recipient, setRecipient] = useState("lthompson@cpointcc.com");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [sentRecipient, setSentRecipient] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTicketNumber(defaultTicketNumber);
    setErrorMsg(null);
    setSentRecipient(null);

    fetch("/api/bug-report", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d && typeof d.recipient === "string" && d.recipient) {
          setRecipient(d.recipient);
        }
      })
      .catch(() => {
        // fallback to default recipient display
      });
  }, [open, defaultTicketNumber]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  function resetForm() {
    setSummary("");
    setCategory("Ticket Sync / Data");
    setSeverity("Normal");
    setTicketNumber(defaultTicketNumber);
    setDescription("");
    setStepsToReproduce("");
    setErrorMsg(null);
    setSentRecipient(null);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);

    if (summary.trim().length < 5) {
      setErrorMsg("Please enter a short summary (at least 5 characters).");
      return;
    }
    if (description.trim().length < 10) {
      setErrorMsg("Please describe the issue (at least 10 characters).");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/bug-report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: summary.trim(),
          category,
          severity,
          ticketNumber: ticketNumber.trim(),
          reporterName: reporterName.trim(),
          reporterEmail: reporterEmail.trim(),
          description: description.trim(),
          stepsToReproduce: stepsToReproduce.trim(),
          pageContext,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorMsg(
          typeof data?.error === "string"
            ? data.error
            : "Unable to send the bug report. Please try again."
        );
        return;
      }
      setSentRecipient(typeof data?.recipient === "string" ? data.recipient : recipient);
    } catch {
      setErrorMsg("Network error while sending the bug report. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bug-report-title"
      onClick={() => {
        if (!submitting) onClose();
      }}
    >
      <div
        className="w-full max-w-xl rounded-lg border border-slate-200 bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="bug-report-title" className="text-base font-bold text-slate-900">
              Report a Bug
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Emails report to <span className="font-medium text-slate-700">{recipient}</span>
              <span className="mx-1.5" aria-hidden="true">·</span>
              <span>View: {pageContext}</span>
            </p>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50"
          >
            Close
          </button>
        </div>

        {sentRecipient ? (
          <div className="space-y-4 px-6 py-6">
            <div className="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              <div className="font-semibold">Bug report emailed</div>
              <p className="mt-1 text-xs text-emerald-800">
                Your report was delivered to <strong>{sentRecipient}</strong>.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={resetForm}
                className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Submit Another
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
            {errorMsg && (
              <div
                role="alert"
                className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
              >
                <span className="font-semibold">Error: </span>
                {errorMsg}
              </div>
            )}

            <div>
              <label htmlFor="bug-summary" className="block text-xs font-semibold text-slate-700">
                Summary <span className="text-red-600">*</span>
              </label>
              <input
                id="bug-summary"
                type="text"
                required
                maxLength={160}
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                placeholder="Brief one-line description of what looks wrong"
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div>
                <label htmlFor="bug-category" className="block text-xs font-semibold text-slate-700">
                  Area
                </label>
                <select
                  id="bug-category"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as (typeof CATEGORIES)[number])}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="bug-severity" className="block text-xs font-semibold text-slate-700">
                  Severity
                </label>
                <select
                  id="bug-severity"
                  value={severity}
                  onChange={(e) => setSeverity(e.target.value as (typeof SEVERITIES)[number])}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                >
                  {SEVERITIES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="bug-ticket" className="block text-xs font-semibold text-slate-700">
                  Ticket # (optional)
                </label>
                <input
                  id="bug-ticket"
                  type="text"
                  maxLength={40}
                  value={ticketNumber}
                  onChange={(e) => setTicketNumber(e.target.value)}
                  placeholder="e.g. T20261106.0011"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
            </div>

            <div>
              <label htmlFor="bug-description" className="block text-xs font-semibold text-slate-700">
                What happened? <span className="text-red-600">*</span>
              </label>
              <textarea
                id="bug-description"
                required
                rows={4}
                maxLength={4000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Describe what you saw on the dashboard vs. what you expected to see..."
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div>
              <label htmlFor="bug-steps" className="block text-xs font-semibold text-slate-700">
                Steps to reproduce (optional)
              </label>
              <textarea
                id="bug-steps"
                rows={2}
                maxLength={2000}
                value={stepsToReproduce}
                onChange={(e) => setStepsToReproduce(e.target.value)}
                placeholder="Any filters selected, ticket clicked, or recent Autotask edits..."
                className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="bug-name" className="block text-xs font-semibold text-slate-700">
                  Your Name (optional)
                </label>
                <input
                  id="bug-name"
                  type="text"
                  maxLength={100}
                  value={reporterName}
                  onChange={(e) => setReporterName(e.target.value)}
                  placeholder="Jane Doe"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
              <div>
                <label htmlFor="bug-email" className="block text-xs font-semibold text-slate-700">
                  Your Email (optional, for reply)
                </label>
                <input
                  id="bug-email"
                  type="email"
                  maxLength={160}
                  value={reporterEmail}
                  onChange={(e) => setReporterEmail(e.target.value)}
                  placeholder="name@cpointcc.com"
                  className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
              <button
                type="button"
                disabled={submitting}
                onClick={onClose}
                className="rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white transition hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-60"
              >
                {submitting ? "Sending Report..." : "Send Bug Report"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
