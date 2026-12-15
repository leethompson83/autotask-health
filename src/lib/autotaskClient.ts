export interface AutotaskConfig {
  integrationCode: string;
  username: string;
  secret: string;
  baseUrl?: string;
}

export interface AutotaskQueryFilter {
  op: string;
  field?: string;
  value?: string | number | boolean | (string | number)[];
  items?: AutotaskQueryFilter[];
}

interface AutotaskPageDetails {
  count?: number;
  requestCount?: number;
  prevPageUrl?: string | null;
  nextPageUrl?: string | null;
}

interface AutotaskQueryResponse<T> {
  items?: T[];
  pageDetails?: AutotaskPageDetails;
}

export interface AutotaskPicklistValue {
  value: string;
  label: string;
  isDefaultValue?: boolean;
  isActive?: boolean;
}

export interface AutotaskFieldInfo {
  name: string;
  isPickList?: boolean;
  picklistValues?: AutotaskPicklistValue[];
}

const ZONE_DISCOVERY_URL =
  "https://webservices.autotask.net/atservicesrest/v1.0/zoneInformation";
const MAX_PAGES = 200;
const MAX_RETRIES = 4;

/**
 * Validates that an Autotask REST endpoint URL uses HTTPS and targets an *.autotask.net host
 * to prevent SSRF or credential leakage to untrusted destinations.
 */
export function validateAutotaskUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid Autotask URL format");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Autotask URL must use HTTPS");
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "autotask.net" && !host.endsWith(".autotask.net")) {
    throw new Error("Autotask URL host must belong to autotask.net");
  }

  if (parsed.username || parsed.password) {
    throw new Error("Autotask URL must not contain embedded credentials");
  }

  return parsed;
}

export function normalizeAutotaskBaseUrl(rawUrl: string): string {
  const validated = validateAutotaskUrl(rawUrl.trim());
  let normalized = validated.toString().replace(/\/+$/, "");
  if (!/\/v1\.0$/i.test(normalized)) {
    if (/\/atservicesrest$/i.test(normalized)) {
      normalized = `${normalized}/V1.0`;
    } else {
      normalized = `${normalized}/ATServicesRest/V1.0`;
    }
  }
  return normalized;
}

export function getAutotaskConfigFromEnv(): AutotaskConfig | null {
  const integrationCode = process.env.AUTOTASK_API_INTEGRATION_CODE?.trim();
  const username = process.env.AUTOTASK_USERNAME?.trim();
  const secret = process.env.AUTOTASK_SECRET?.trim();
  const baseUrl = process.env.AUTOTASK_BASE_URL?.trim();

  if (!integrationCode || !username || !secret) {
    return null;
  }

  return {
    integrationCode,
    username,
    secret,
    baseUrl: baseUrl || undefined,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class AutotaskClient {
  private readonly integrationCode: string;
  private readonly username: string;
  private readonly secret: string;
  private resolvedBaseUrl: string | null;

  constructor(config: AutotaskConfig) {
    this.integrationCode = config.integrationCode;
    this.username = config.username;
    this.secret = config.secret;
    this.resolvedBaseUrl = config.baseUrl ? normalizeAutotaskBaseUrl(config.baseUrl) : null;
  }

  private authHeaders(): Record<string, string> {
    return {
      ApiIntegrationCode: this.integrationCode,
      UserName: this.username,
      Secret: this.secret,
      "Content-Type": "application/json",
      Accept: "application/json",
    };
  }

  private async fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
    validateAutotaskUrl(url);

    let lastStatus = 0;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        lastStatus = res.status;

        if (res.ok) {
          return res;
        }

        if (res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504) {
          if (attempt < MAX_RETRIES) {
            const retryAfter = Number(res.headers.get("retry-after"));
            const backoffMs = Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter * 1000, 30_000)
              : Math.min(1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400), 20_000);
            await sleep(backoffMs);
            continue;
          }
        }

        let apiErrorDetail = "";
        try {
          const errText = await res.text();
          if (errText) {
            const parsed = JSON.parse(errText) as { errors?: unknown };
            if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
              apiErrorDetail = `: ${parsed.errors
                .map((e) => String(e))
                .join("; ")
                .slice(0, 180)}`;
            }
          }
        } catch {
          // ignore unparseable error body
        }

        throw new Error(`Autotask API request failed with HTTP ${res.status}${apiErrorDetail}`);
      } catch (err) {
        if (attempt < MAX_RETRIES && !(err instanceof Error && err.message.includes("HTTP 4"))) {
          const backoffMs = Math.min(1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400), 15_000);
          await sleep(backoffMs);
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error(`Autotask API request exhausted retries (last HTTP ${lastStatus})`);
  }

  async resolveBaseUrl(): Promise<string> {
    if (this.resolvedBaseUrl) {
      return this.resolvedBaseUrl;
    }

    const discoveryUrl = `${ZONE_DISCOVERY_URL}?user=${encodeURIComponent(this.username)}`;
    const res = await this.fetchWithRetry(discoveryUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
    });
    const data = (await res.json()) as { url?: string };
    if (!data.url || typeof data.url !== "string") {
      throw new Error("Autotask zone discovery did not return a valid base URL");
    }

    this.resolvedBaseUrl = normalizeAutotaskBaseUrl(data.url);
    return this.resolvedBaseUrl;
  }

  async queryAll<T = Record<string, unknown>>(
    entity: string,
    filter: AutotaskQueryFilter[],
    options?: { includeFields?: string[]; maxRecords?: number }
  ): Promise<T[]> {
    const baseUrl = await this.resolveBaseUrl();
    const safeEntity = entity.replace(/^\/+|\/+$/g, "");
    const queryUrl = `${baseUrl}/${safeEntity}/query`;

    const payload: Record<string, unknown> = { filter };
    if (options?.includeFields?.length) {
      payload.IncludeFields = options.includeFields;
    }
    if (options?.maxRecords) {
      payload.MaxRecords = options.maxRecords;
    }

    const items: T[] = [];
    let pageCount = 0;

    let res = await this.fetchWithRetry(queryUrl, {
      method: "POST",
      headers: this.authHeaders(),
      body: JSON.stringify(payload),
    });

    while (pageCount < MAX_PAGES) {
      pageCount++;
      const data = (await res.json()) as AutotaskQueryResponse<T>;
      if (Array.isArray(data.items)) {
        items.push(...data.items);
      }

      const nextUrl = data.pageDetails?.nextPageUrl;
      if (!nextUrl || typeof nextUrl !== "string") {
        break;
      }

      validateAutotaskUrl(nextUrl);
      res = await this.fetchWithRetry(nextUrl, {
        method: "GET",
        headers: this.authHeaders(),
      });
    }

    return items;
  }

  async getEntityFields(entity: string): Promise<AutotaskFieldInfo[]> {
    const baseUrl = await this.resolveBaseUrl();
    const safeEntity = entity.replace(/^\/+|\/+$/g, "");
    const url = `${baseUrl}/${safeEntity}/entityInformation/fields`;

    const res = await this.fetchWithRetry(url, {
      method: "GET",
      headers: this.authHeaders(),
    });
    const data = (await res.json()) as { fields?: AutotaskFieldInfo[] };
    return Array.isArray(data.fields) ? data.fields : [];
  }
}
