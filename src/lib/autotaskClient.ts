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
  "https://webservices.autotask.net/ATServicesRest/V1.0/zoneInformation";
const MAX_PAGES = 200;
const MAX_RETRIES = 4;

class AutotaskHttpError extends Error {
  readonly status: number;
  readonly method: string;
  readonly endpoint: string;

  constructor(status: number, method: string, endpoint: string, detail?: string) {
    super(
      `Autotask API ${method} ${endpoint} failed with HTTP ${status}${detail ? `: ${detail}` : ""}`
    );
    this.name = "AutotaskHttpError";
    this.status = status;
    this.method = method;
    this.endpoint = endpoint;
  }
}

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

/**
 * Normalizes any Autotask zone or base URL (whether root host, /atservicesrest,
 * /atservicesrest/v1.0, or trailing slashes) to `<origin>/ATServicesRest/V1.0`
 * without doubling path segments.
 */
export function normalizeAutotaskBaseUrl(rawUrl: string): string {
  const validated = validateAutotaskUrl(rawUrl.trim());
  const cleanedPath = validated.pathname
    .replace(/\/+$/, "")
    .replace(/(?:\/atservicesrest|\/v1\.0)+$/i, "");

  return `${validated.origin}${cleanedPath}/ATServicesRest/V1.0`;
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

function sanitizeUrlForLog(parsed: URL): string {
  const safeQueryKeys = [...parsed.searchParams.keys()];
  const queryHint = safeQueryKeys.length > 0 ? `?keys=${safeQueryKeys.join(",")}` : "";
  return `${parsed.origin}${parsed.pathname}${queryHint}`;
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

  private authHeaders(includeJsonContentType = true): Record<string, string> {
    const headers: Record<string, string> = {
      ApiIntegrationCode: this.integrationCode,
      UserName: this.username,
      Secret: this.secret,
      Accept: "application/json",
    };
    if (includeJsonContentType) {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  }

  private async fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
    const parsedUrl = validateAutotaskUrl(url);
    const method = (init.method ?? "GET").toUpperCase();
    const safeUrl = sanitizeUrlForLog(parsedUrl);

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
            const backoffMs =
              Number.isFinite(retryAfter) && retryAfter > 0
                ? Math.min(retryAfter * 1000, 30_000)
                : Math.min(1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400), 20_000);
            await sleep(backoffMs);
            continue;
          }
        }

        let bodySnippet = "";
        try {
          const errText = (await res.text()).replace(/\s+/g, " ").trim();
          if (errText) {
            try {
              const parsed = JSON.parse(errText) as { errors?: unknown; message?: unknown };
              if (Array.isArray(parsed?.errors) && parsed.errors.length > 0) {
                bodySnippet = parsed.errors.map((e) => String(e)).join("; ").slice(0, 220);
              } else if (typeof parsed?.message === "string" && parsed.message) {
                bodySnippet = parsed.message.slice(0, 220);
              } else {
                bodySnippet = errText.slice(0, 220);
              }
            } catch {
              bodySnippet = errText.slice(0, 220);
            }
          }
        } catch {
          // ignore body read errors
        }

        console.warn(
          `[autotask] ${method} ${safeUrl} failed with HTTP ${res.status}${
            bodySnippet ? ` | body=${bodySnippet}` : ""
          }`
        );

        throw new AutotaskHttpError(res.status, method, parsedUrl.pathname, bodySnippet || undefined);
      } catch (err) {
        const isClientHttpError = err instanceof AutotaskHttpError && err.status >= 400 && err.status < 500;
        if (attempt < MAX_RETRIES && !isClientHttpError) {
          const backoffMs = Math.min(
            1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 400),
            15_000
          );
          await sleep(backoffMs);
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new AutotaskHttpError(lastStatus, method, parsedUrl.pathname, "exhausted retries");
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

  private resolveNextPageUrl(rawNextUrl: string, baseUrl: string): URL {
    const candidate = rawNextUrl.trim();
    const resolved = candidate.startsWith("/")
      ? new URL(candidate, baseUrl).toString()
      : candidate;
    return validateAutotaskUrl(resolved);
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
    const serializedPayload = JSON.stringify(payload);

    const items: T[] = [];
    let pageCount = 0;

    let res = await this.fetchWithRetry(queryUrl, {
      method: "POST",
      headers: this.authHeaders(true),
      body: serializedPayload,
    });

    while (pageCount < MAX_PAGES) {
      pageCount++;
      const data = (await res.json()) as AutotaskQueryResponse<T>;
      if (Array.isArray(data.items)) {
        items.push(...data.items);
      }

      const rawNextUrl = data.pageDetails?.nextPageUrl;
      if (!rawNextUrl || typeof rawNextUrl !== "string") {
        break;
      }

      const nextUrlObj = this.resolveNextPageUrl(rawNextUrl, baseUrl);
      const nextUrlStr = nextUrlObj.toString();

      // Autotask POST /query pagination returns .../query/next?paging=... which requires POST
      // with the original JSON filter payload; GET-style nextPageUrls include `search=` in query params.
      const preferGet = nextUrlObj.searchParams.has("search");

      try {
        res = await this.fetchWithRetry(
          nextUrlStr,
          preferGet
            ? { method: "GET", headers: this.authHeaders(false) }
            : { method: "POST", headers: this.authHeaders(true), body: serializedPayload }
        );
      } catch (err) {
        if (err instanceof AutotaskHttpError && err.status === 405) {
          res = await this.fetchWithRetry(
            nextUrlStr,
            preferGet
              ? { method: "POST", headers: this.authHeaders(true), body: serializedPayload }
              : { method: "GET", headers: this.authHeaders(false) }
          );
        } else {
          throw err;
        }
      }
    }

    return items;
  }

  async getEntityFields(entity: string): Promise<AutotaskFieldInfo[]> {
    const baseUrl = await this.resolveBaseUrl();
    const safeEntity = entity.replace(/^\/+|\/+$/g, "");
    const url = `${baseUrl}/${safeEntity}/entityInformation/fields`;

    const res = await this.fetchWithRetry(url, {
      method: "GET",
      headers: this.authHeaders(false),
    });
    const data = (await res.json()) as { fields?: AutotaskFieldInfo[] };
    return Array.isArray(data.fields) ? data.fields : [];
  }
}
