export interface FieldError {
  field: string;
  message: string;
}

/**
 * Every failed request ends up as this type. `code` is the RFC 7807 extension
 * member of the contract, or one of the client-side codes `network`,
 * `server_error`, `http_error` and `invalid_response`.
 */
export class ApiError extends Error {
  public override readonly name = "ApiError";

  public constructor(
    public readonly code: string,
    public readonly status: number,
    public readonly fieldErrors: readonly FieldError[] = [],
  ) {
    super(`${code} (${status})`);
  }
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;
export type QueryParams = Record<string, string | number | undefined>;

interface RequestOptions {
  body?: unknown;
  query?: QueryParams;
  /** A 401 here is an answer, not an expired session. */
  expects401?: boolean;
}

type Method = "GET" | "POST" | "PUT";

export class ApiClient {
  private csrfToken: string | null = null;
  private onUnauthenticated: () => void = () => undefined;

  public constructor(private readonly fetchFn: FetchLike = (url, init) => fetch(url, init)) {}

  public setCsrfToken(token: string | null): void {
    this.csrfToken = token;
  }

  public setUnauthenticatedHandler(handler: () => void): void {
    this.onUnauthenticated = handler;
  }

  public get<T>(path: string, query?: QueryParams, options: Pick<RequestOptions, "expects401"> = {}): Promise<T> {
    return this.requireBody<T>("GET", path, { ...options, query });
  }

  /** For endpoints that answer 204 when there is nothing to return. */
  public getOptional<T>(path: string, query?: QueryParams): Promise<T | null> {
    return this.request<T>("GET", path, { query });
  }

  public post<T>(path: string, body?: unknown, options: Pick<RequestOptions, "expects401"> = {}): Promise<T> {
    return this.requireBody<T>("POST", path, { ...options, body });
  }

  public async postVoid(path: string, body?: unknown, options: Pick<RequestOptions, "expects401"> = {}): Promise<void> {
    await this.request("POST", path, { ...options, body });
  }

  public put<T>(path: string, body: unknown): Promise<T> {
    return this.requireBody<T>("PUT", path, { body });
  }

  private async requireBody<T>(method: Method, path: string, options: RequestOptions): Promise<T> {
    const result = await this.request<T>(method, path, options);
    if (result === null) throw new ApiError("invalid_response", 204);
    return result;
  }

  private async request<T>(method: Method, path: string, options: RequestOptions): Promise<T | null> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && this.csrfToken !== null) headers["X-CSRF-Token"] = this.csrfToken;

    let response: Response;
    try {
      response = await this.fetchFn(path + toQueryString(options.query), {
        method,
        headers,
        credentials: "same-origin",
        cache: "no-store",
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
      });
    } catch {
      throw new ApiError("network", 0);
    }

    if (!response.ok) {
      const error = await parseProblem(response);
      if (error.status === 401 && options.expects401 !== true) this.onUnauthenticated();
      throw error;
    }
    if (response.status === 204) return null;
    try {
      return (await response.json()) as T;
    } catch {
      throw new ApiError("invalid_response", response.status);
    }
  }
}

/** Skips undefined and empty values, so cleared filters disappear from the URL. */
export function toQueryString(query: QueryParams = {}): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

async function parseProblem(response: Response): Promise<ApiError> {
  const fallback = response.status >= 500 ? "server_error" : "http_error";
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return new ApiError(fallback, response.status);
  }
  if (!isRecord(body)) return new ApiError(fallback, response.status);
  const code = typeof body.code === "string" ? body.code : fallback;
  const errors = Array.isArray(body.errors) ? body.errors.filter(isFieldError) : [];
  return new ApiError(code, response.status, errors);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFieldError(value: unknown): value is FieldError {
  return isRecord(value) && typeof value.field === "string" && typeof value.message === "string";
}
