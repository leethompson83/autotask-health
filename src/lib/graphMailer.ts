export interface GraphMailConfig {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  senderEmail: string;
}

export interface SendGraphMailParams {
  to: string;
  subject: string;
  htmlBody: string;
  replyToEmail?: string | null;
  replyToName?: string | null;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

declare global {
  // eslint-disable-next-line no-var
  var __autotaskGraphTokenCache: CachedToken | undefined;
}

const TENANT_ID_PATTERN = /^[a-zA-Z0-9.-]{3,128}$/;
const EMAIL_PATTERN = /^[^\s@<>(),;:"\\[\]]+@[^\s@<>(),;:"\\[\]]+\.[^\s@<>(),;:"\\[\]]+$/;

export function getGraphMailConfigFromEnv(): GraphMailConfig | null {
  const tenantId = process.env.GRAPH_TENANT_ID?.trim();
  const clientId = process.env.GRAPH_CLIENT_ID?.trim();
  const clientSecret = process.env.GRAPH_CLIENT_SECRET?.trim();
  const senderEmail = process.env.GRAPH_SENDER_EMAIL?.trim();

  if (!tenantId || !clientId || !clientSecret || !senderEmail) {
    return null;
  }

  if (!TENANT_ID_PATTERN.test(tenantId)) {
    throw new Error("GRAPH_TENANT_ID contains invalid characters");
  }
  if (!EMAIL_PATTERN.test(senderEmail)) {
    throw new Error("GRAPH_SENDER_EMAIL is not a valid email address");
  }

  return { tenantId, clientId, clientSecret, senderEmail };
}

export function isGraphMailConfigured(): boolean {
  try {
    return getGraphMailConfigFromEnv() !== null;
  } catch {
    return false;
  }
}

async function acquireGraphAccessToken(config: GraphMailConfig): Promise<string> {
  const cached = globalThis.__autotaskGraphTokenCache;
  if (cached && cached.expiresAtMs - Date.now() > 60_000) {
    return cached.accessToken;
  }

  const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`;
  const form = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    scope: "https://graph.microsoft.com/.default",
    grant_type: "client_credentials",
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      signal: controller.signal,
    });

    if (!res.ok) {
      let errCode = `HTTP_${res.status}`;
      try {
        const body = (await res.json()) as { error?: string };
        if (typeof body?.error === "string" && body.error) {
          errCode = `${res.status}:${body.error}`;
        }
      } catch {
        // ignore body parse failure
      }
      console.error(`[graph-mail] Token acquisition failed (${errCode})`);
      throw new Error(`Microsoft Graph token request failed (${errCode})`);
    }

    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (!data.access_token || typeof data.access_token !== "string") {
      throw new Error("Microsoft Graph token response did not include an access token");
    }

    const expiresInSec = typeof data.expires_in === "number" && data.expires_in > 0 ? data.expires_in : 3600;
    globalThis.__autotaskGraphTokenCache = {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    };

    return data.access_token;
  } finally {
    clearTimeout(timeout);
  }
}

export async function sendGraphMail(params: SendGraphMailParams): Promise<void> {
  const config = getGraphMailConfigFromEnv();
  if (!config) {
    throw new Error("GRAPH_MAIL_NOT_CONFIGURED");
  }

  const recipient = params.to.trim();
  if (!EMAIL_PATTERN.test(recipient)) {
    throw new Error("Invalid recipient email address");
  }

  const cleanSubject = params.subject.replace(/[\r\n]+/g, " ").trim().slice(0, 200);
  const accessToken = await acquireGraphAccessToken(config);

  const sendUrl = `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(config.senderEmail)}/sendMail`;
  const message: Record<string, unknown> = {
    subject: cleanSubject,
    body: {
      contentType: "HTML",
      content: params.htmlBody,
    },
    toRecipients: [
      {
        emailAddress: {
          address: recipient,
        },
      },
    ],
  };

  if (params.replyToEmail && EMAIL_PATTERN.test(params.replyToEmail.trim())) {
    message.replyTo = [
      {
        emailAddress: {
          address: params.replyToEmail.trim(),
          ...(params.replyToName?.trim()
            ? { name: params.replyToName.replace(/[\r\n]+/g, " ").trim().slice(0, 100) }
            : {}),
        },
      },
    ];
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(sendUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        message,
        saveToSentItems: true,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      let errCode = `HTTP_${res.status}`;
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } };
        if (body?.error?.code) {
          errCode = `${res.status}:${body.error.code}`;
        }
      } catch {
        // ignore body parse failure
      }
      console.error(`[graph-mail] sendMail failed (${errCode})`);
      throw new Error(`Microsoft Graph sendMail failed (${errCode})`);
    }
  } finally {
    clearTimeout(timeout);
  }
}
