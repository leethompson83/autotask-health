import { NextResponse } from "next/server";
import { isGraphMailConfigured, sendGraphMail } from "@/lib/graphMailer";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const DEFAULT_BUG_REPORT_RECIPIENT = "lthompson@cpointcc.com";
const ALLOWED_CATEGORIES = new Set([
  "Dashboard / UI",
  "Ticket Sync / Data",
  "Flags & Rules",
  "Scorecards / Export",
  "Other",
]);
const ALLOWED_SEVERITIES = new Set(["Low", "Normal", "High"]);
const EMAIL_PATTERN = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/;

const RATE_LIMIT_WINDOW_MS = 10 * 60_000;
const RATE_LIMIT_MAX_REQUESTS = 5;

declare global {
  // eslint-disable-next-line no-var
  var __autotaskBugReportRateLimit: Map<string, number[]> | undefined;
}

function getBugReportRecipient(): string {
  const configured = process.env.BUG_REPORT_RECIPIENT?.trim();
  if (configured && EMAIL_PATTERN.test(configured)) {
    return configured;
  }
  return DEFAULT_BUG_REPORT_RECIPIENT;
}

function getClientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim().slice(0, 64) || "unknown";
  }
  return request.headers.get("x-real-ip")?.trim().slice(0, 64) || "unknown";
}

function isRateLimited(clientKey: string): boolean {
  if (!globalThis.__autotaskBugReportRateLimit) {
    globalThis.__autotaskBugReportRateLimit = new Map();
  }
  const now = Date.now();
  const store = globalThis.__autotaskBugReportRateLimit;
  const recent = (store.get(clientKey) ?? []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (recent.length >= RATE_LIMIT_MAX_REQUESTS) {
    store.set(clientKey, recent);
    return true;
  }
  recent.push(now);
  store.set(clientKey, recent);

  // Prevent unbounded memory growth
  if (store.size > 500) {
    for (const [k, timestamps] of store.entries()) {
      const valid = timestamps.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
      if (valid.length === 0) store.delete(k);
    }
  }
  return false;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizeLine(val: unknown, maxLen: number): string {
  if (typeof val !== "string") return "";
  return val.replace(/[\r\n]+/g, " ").trim().slice(0, maxLen);
}

function sanitizeMultiline(val: unknown, maxLen: number): string {
  if (typeof val !== "string") return "";
  return val.replace(/\r\n/g, "\n").trim().slice(0, maxLen);
}

export async function GET() {
  return NextResponse.json(
    {
      configured: isGraphMailConfigured(),
      recipient: getBugReportRecipient(),
    },
    { headers: { "Cache-Control": "no-store, max-age=0" } }
  );
}

export async function POST(request: Request) {
  const clientKey = getClientKey(request);
  if (isRateLimited(clientKey)) {
    return NextResponse.json(
      { error: "Too many bug reports submitted recently. Please wait a few minutes and try again." },
      { status: 429 }
    );
  }

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return NextResponse.json({ error: "Invalid request payload" }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const summary = sanitizeLine(body.summary, 160);
  const description = sanitizeMultiline(body.description, 4000);
  const stepsToReproduce = sanitizeMultiline(body.stepsToReproduce, 2000);
  const category = sanitizeLine(body.category, 60) || "Dashboard / UI";
  const severity = sanitizeLine(body.severity, 20) || "Normal";
  const ticketNumber = sanitizeLine(body.ticketNumber, 40);
  const reporterName = sanitizeLine(body.reporterName, 100);
  const reporterEmail = sanitizeLine(body.reporterEmail, 160);
  const pageContext = sanitizeLine(body.pageContext, 120);

  if (summary.length < 5) {
    return NextResponse.json(
      { error: "Please provide a brief summary (at least 5 characters)." },
      { status: 400 }
    );
  }
  if (description.length < 10) {
    return NextResponse.json(
      { error: "Please describe the issue (at least 10 characters)." },
      { status: 400 }
    );
  }
  if (!ALLOWED_CATEGORIES.has(category)) {
    return NextResponse.json({ error: "Invalid bug category." }, { status: 400 });
  }
  if (!ALLOWED_SEVERITIES.has(severity)) {
    return NextResponse.json({ error: "Invalid severity level." }, { status: 400 });
  }
  if (reporterEmail && !EMAIL_PATTERN.test(reporterEmail)) {
    return NextResponse.json({ error: "Please enter a valid email address." }, { status: 400 });
  }

  if (!isGraphMailConfigured()) {
    return NextResponse.json(
      {
        error:
          "Email delivery is not configured on this server. Set GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET, and GRAPH_SENDER_EMAIL in the server environment.",
      },
      { status: 503 }
    );
  }

  const recipient = getBugReportRecipient();
  const submittedAt = new Date().toLocaleString("en-US", {
    timeZone: process.env.BUSINESS_TZ?.trim() || "America/Chicago",
    dateStyle: "medium",
    timeStyle: "short",
  });
  const dashboardUrl = process.env.DASHBOARD_BASE_URL?.trim() || "";
  const safeDashboardHref =
    dashboardUrl.startsWith("https://") || dashboardUrl.startsWith("http://") ? dashboardUrl : "";

  const subjectPrefix = ticketNumber
    ? `[Autotask Health Bug][${severity}][${ticketNumber}]`
    : `[Autotask Health Bug][${severity}]`;
  const subject = `${subjectPrefix} ${summary}`;

  const htmlBody = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #0f172a; max-width: 680px; line-height: 1.5;">
      <div style="background: #0f172a; color: #ffffff; padding: 16px 20px; border-radius: 8px 8px 0 0;">
        <div style="font-size: 12px; color: #94a3b8; text-transform: uppercase; letter-spacing: 0.05em;">Autotask Ticket Health · Bug Report</div>
        <h2 style="margin: 4px 0 0 0; font-size: 18px; font-weight: 700;">${escapeHtml(summary)}</h2>
      </div>
      <div style="border: 1px solid #e2e8f0; border-top: none; padding: 20px; border-radius: 0 0 8px 8px; background: #ffffff;">
        <table style="width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 16px;">
          <tr>
            <td style="padding: 6px 10px 6px 0; color: #64748b; width: 150px; font-weight: 600;">Severity</td>
            <td style="padding: 6px 0; color: #0f172a;"><strong>${escapeHtml(severity)}</strong></td>
          </tr>
          <tr>
            <td style="padding: 6px 10px 6px 0; color: #64748b; font-weight: 600;">Category</td>
            <td style="padding: 6px 0; color: #0f172a;">${escapeHtml(category)}</td>
          </tr>
          ${
            ticketNumber
              ? `<tr>
                  <td style="padding: 6px 10px 6px 0; color: #64748b; font-weight: 600;">Related Ticket #</td>
                  <td style="padding: 6px 0; color: #1d4ed8; font-weight: 600;">${escapeHtml(ticketNumber)}</td>
                </tr>`
              : ""
          }
          ${
            pageContext
              ? `<tr>
                  <td style="padding: 6px 10px 6px 0; color: #64748b; font-weight: 600;">Dashboard View</td>
                  <td style="padding: 6px 0; color: #0f172a;">${escapeHtml(pageContext)}</td>
                </tr>`
              : ""
          }
          <tr>
            <td style="padding: 6px 10px 6px 0; color: #64748b; font-weight: 600;">Reported By</td>
            <td style="padding: 6px 0; color: #0f172a;">${
              reporterName || reporterEmail
                ? `${escapeHtml(reporterName || "Dashboard User")}${reporterEmail ? ` &lt;${escapeHtml(reporterEmail)}&gt;` : ""}`
                : "Not provided"
            }</td>
          </tr>
          <tr>
            <td style="padding: 6px 10px 6px 0; color: #64748b; font-weight: 600;">Submitted</td>
            <td style="padding: 6px 0; color: #0f172a;">${escapeHtml(submittedAt)} CT</td>
          </tr>
        </table>

        <div style="border-top: 1px solid #e2e8f0; padding-top: 14px; margin-top: 10px;">
          <div style="font-size: 12px; font-weight: 700; color: #475569; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 6px;">Issue Description</div>
          <div style="white-space: pre-wrap; font-size: 14px; color: #0f172a; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px;">${escapeHtml(description)}</div>
        </div>

        ${
          stepsToReproduce
            ? `<div style="padding-top: 14px;">
                <div style="font-size: 12px; font-weight: 700; color: #475569; text-transform: uppercase; letter-spacing: 0.04em; margin-bottom: 6px;">Steps to Reproduce / Expected Behavior</div>
                <div style="white-space: pre-wrap; font-size: 14px; color: #0f172a; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; padding: 12px;">${escapeHtml(stepsToReproduce)}</div>
              </div>`
            : ""
        }

        ${
          safeDashboardHref
            ? `<div style="margin-top: 18px; font-size: 12px; color: #64748b;">
                Dashboard: <a href="${escapeHtml(safeDashboardHref)}" style="color: #2563eb;">${escapeHtml(safeDashboardHref)}</a>
              </div>`
            : ""
        }
      </div>
    </div>
  `.trim();

  try {
    await sendGraphMail({
      to: recipient,
      subject,
      htmlBody,
      replyToEmail: reporterEmail || null,
      replyToName: reporterName || null,
    });

    return NextResponse.json(
      { status: "sent", recipient },
      { status: 200, headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (err) {
    console.error(
      `[api/bug-report] Failed to send bug report email: ${err instanceof Error ? err.message : "unknown"}`
    );
    return NextResponse.json(
      { error: "Unable to send the bug report email right now. Please try again or check server mail settings." },
      { status: 502 }
    );
  }
}
