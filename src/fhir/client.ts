import { AppError, redactSecrets } from "../errors.js";
import { USER_AGENT } from "../paths.js";
import { normalizeResource } from "./normalize.js";
import type { Normalized } from "../types.js";

type FetchLike = typeof fetch;
type Json = Record<string, unknown>;

export type SearchResult = {
  items: Normalized[];
  truncated: boolean;
  usedClientDateFilter: boolean;
};

export class FhirReadClient {
  constructor(
    private readonly fhirBaseUrl: string,
    private readonly accessToken: string,
    private readonly clientId: string,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly allowHttp = false,
  ) {
    this.assertAllowedBase(fhirBaseUrl);
  }

  async search(input: {
    resourceType: string;
    params: URLSearchParams;
    limit: number;
    maxPages?: number;
  }): Promise<SearchResult> {
    assertResourceType(input.resourceType);
    const first = fhirUrl(this.fhirBaseUrl, input.resourceType, input.params);
    return this.follow(first, input.limit, input.maxPages ?? 20, false);
  }

  async read(resourceType: string, id: string): Promise<unknown> {
    assertResourceType(resourceType);
    assertResourceId(id);
    const url = fhirUrl(this.fhirBaseUrl, `${resourceType}/${encodeURIComponent(id)}`);
    return this.getJson(url);
  }

  private async follow(startUrl: string, limit: number, maxPages: number, usedClientDateFilter: boolean): Promise<SearchResult> {
    const items: Normalized[] = [];
    let url: string | undefined = startUrl;
    let pages = 0;
    let truncated = false;
    while (url && pages < maxPages && items.length < limit) {
      pages += 1;
      const bundle = await this.getJson(url);
      if (!isRecord(bundle) || bundle.resourceType !== "Bundle") {
        throw new AppError("FHIR search did not return a Bundle.", "FHIR");
      }
      const entries = Array.isArray(bundle.entry) ? bundle.entry : [];
      for (const entry of entries) {
        if (!isRecord(entry) || !isRecord(entry.resource)) continue;
        if (entry.resource.resourceType === "OperationOutcome") continue;
        const normalized = normalizeResource(entry.resource);
        if (!normalized) continue;
        items.push(normalized);
        if (items.length >= limit) {
          truncated = true;
          break;
        }
      }
      url = items.length >= limit ? undefined : nextLink(bundle, url);
    }
    if (url && items.length < limit) truncated = true;
    return { items, truncated, usedClientDateFilter };
  }

  async searchWithDateFallback(input: {
    resourceType: string;
    params: URLSearchParams;
    limit: number;
  }): Promise<SearchResult> {
    try {
      return await this.search(input);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== "FHIR_QUERY") throw error;
      const retry = new URLSearchParams(input.params);
      const hadDate = [...retry.keys()].some((key) =>
        ["date", "authoredon", "recorded-date", "onset-date"].includes(key),
      );
      if (!hadDate) throw error;
      for (const key of ["date", "authoredon", "recorded-date", "onset-date"]) retry.delete(key);
      const result = await this.search({ ...input, params: retry });
      return { ...result, usedClientDateFilter: true };
    }
  }

  private async getJson(url: string): Promise<unknown> {
    this.assertTokenTarget(url);
    const response = await this.fetchImpl(url, {
      method: "GET",
      headers: {
        accept: "application/fhir+json",
        authorization: `Bearer ${this.accessToken}`,
        "epic-client-id": this.clientId,
        "user-agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    let body: unknown = undefined;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = undefined;
      }
    }
    if (!response.ok) {
      const detail = outcomeMessage(body) || `HTTP ${response.status}`;
      const code = response.status === 400 ? "FHIR_QUERY" : response.status === 401 ? "REAUTH_REQUIRED" : "FHIR";
      throw new AppError(`FHIR read failed: ${redactSecrets(detail)}`, code);
    }
    return body;
  }

  private assertAllowedBase(url: string): void {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") return;
    if (this.allowHttp && parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")) {
      return;
    }
    throw new AppError("FHIR base URL must use https.", "FHIR");
  }

  private assertTokenTarget(url: string): void {
    const target = new URL(url);
    const base = new URL(this.fhirBaseUrl);
    const httpLoopback =
      this.allowHttp &&
      target.protocol === "http:" &&
      (target.hostname === "127.0.0.1" || target.hostname === "localhost");
    if (!httpLoopback && target.protocol !== "https:") {
      throw new AppError("Refusing to send the access token over a non-https URL.", "FHIR");
    }
    if (target.host !== base.host) {
      throw new AppError("Refusing to send the access token to a different host than the FHIR base URL.", "FHIR");
    }
  }
}

export function fhirUrl(base: string, resourcePath: string, params?: URLSearchParams): string {
  const root = base.replace(/\/+$/, "");
  const path = resourcePath.replace(/^\/+/, "");
  const url = new URL(`${root}/${path}`);
  if (params) url.search = params.toString();
  return url.toString();
}

function nextLink(bundle: Json, currentUrl: string): string | undefined {
  if (!Array.isArray(bundle.link)) return undefined;
  const next = bundle.link.find((item) => isRecord(item) && item.relation === "next" && typeof item.url === "string");
  if (!next || !isRecord(next) || typeof next.url !== "string") return undefined;
  return new URL(next.url, currentUrl).toString();
}

function outcomeMessage(body: unknown): string | undefined {
  if (!isRecord(body)) return undefined;
  if (body.resourceType !== "OperationOutcome" || !Array.isArray(body.issue)) {
    return typeof body.error_description === "string" ? body.error_description : undefined;
  }
  const parts = body.issue.filter(isRecord).map((issue) => {
    const details = isRecord(issue.details) ? stringOf(issue.details.text) : undefined;
    return stringOf(issue.diagnostics) || details || stringOf(issue.code);
  });
  return parts.filter(Boolean).join("; ") || undefined;
}

function assertResourceType(resourceType: string): void {
  if (!/^[A-Z][A-Za-z]+$/.test(resourceType)) {
    throw new AppError("Refusing a FHIR request that is not a plain resource read or search.", "FHIR");
  }
}

function assertResourceId(id: string): void {
  if (!id || id.includes("/") || id.includes("..") || id.includes("?") || id.includes("#")) {
    throw new AppError("Refusing a FHIR id that is not a single path segment.", "FHIR");
  }
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function isRecord(value: unknown): value is Json {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
