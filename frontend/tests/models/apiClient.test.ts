import { describe, expect, it, vi } from "vitest";
import { ApiClient, ApiError, type FetchLike } from "../../src/models/apiClient";
import { AuthRepository, ExceptionRepository, OrderRepository } from "../../src/models/officeRepositories";
import { PickingRepository } from "../../src/models/warehouseRepositories";

interface Call {
  url: string;
  init: RequestInit;
}

function respondWith(...responses: (Response | Error)[]): { api: ApiClient; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: FetchLike = (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (next === undefined) throw new Error(`Unexpected request ${url}`);
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  };
  return { api: new ApiClient(fetchFn), calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const problem = (status: number, code: string, errors?: unknown) =>
  new Response(JSON.stringify({ type: `urn:orderhub:${code}`, title: "x", status, detail: "x", code, errors }), {
    status,
    headers: { "Content-Type": "application/problem+json" },
  });

const session = { user: { id: "u", fullName: "A", email: "a@b.cz", role: "ADMIN" }, csrfToken: "token-1" };

async function errorOf(promise: Promise<unknown>): Promise<ApiError> {
  const error: unknown = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ApiError)) throw new Error("Expected an ApiError");
  return error;
}

describe("ApiClient", () => {
  it("NFR-07: sends the CSRF token from login with later writes, but not with reads", async () => {
    const { api, calls } = respondWith(json(session), json({}), json({}));
    await new AuthRepository(api).login("a@b.cz", "secret");
    await new ExceptionRepository(api).approve("e 1");
    await new ExceptionRepository(api).detail("e 1");

    expect(calls.map((call) => new Headers(call.init.headers).get("X-CSRF-Token"))).toEqual([null, "token-1", null]);
    expect(calls[1]?.url).toBe("/api/exceptions/e%201/approve");
  });

  it("parses an RFC 7807 problem with field errors", async () => {
    const { api } = respondWith(problem(422, "validation_failed", [{ field: "reason", message: "required" }, "junk"]));
    const error = await errorOf(new ExceptionRepository(api).reject("e-1", ""));
    expect(error).toMatchObject({ code: "validation_failed", status: 422 });
    expect(error.fieldErrors).toEqual([{ field: "reason", message: "required" }]);
  });

  it("turns a lost connection, a proxy error page and broken JSON into typed errors", async () => {
    const { api } = respondWith(
      new TypeError("Failed to fetch"),
      new Response("<html>Bad gateway</html>", { status: 502 }),
      new Response("<html>", { status: 200 }),
    );
    expect((await errorOf(api.get("/api/x"))).code).toBe("network");
    expect(await errorOf(api.get("/api/x"))).toMatchObject({ code: "server_error", status: 502 });
    expect((await errorOf(api.get("/api/x"))).code).toBe("invalid_response");
  });

  it("reports an expired session, but not a failed login or a signed-out `me`", async () => {
    const { api } = respondWith(
      problem(401, "unauthenticated"),
      problem(401, "unauthenticated"),
      problem(401, "unauthenticated"),
    );
    const onExpired = vi.fn();
    api.setUnauthenticatedHandler(onExpired);
    const auth = new AuthRepository(api);
    await errorOf(auth.me());
    await errorOf(auth.login("a@b.cz", "wrong"));
    expect(onExpired).not.toHaveBeenCalled();
    await errorOf(new OrderRepository(api).detail("o-1"));
    expect(onExpired).toHaveBeenCalledOnce();
  });

  it("reads 204 as an empty picking queue", async () => {
    const { api, calls } = respondWith(new Response(null, { status: 204 }));
    expect(await new PickingRepository(api).next("o-1")).toBeNull();
    expect(calls[0]?.url).toBe("/api/warehouse/picking/next?after=o-1");
  });

  it("AC-35.1: puts only the filters that are set into the query", async () => {
    const { api, calls } = respondWith(json({ items: [], total: 0, page: 1, pageSize: 50 }));
    await new OrderRepository(api).list({ status: "VYJIMKA", search: undefined, page: 2 });
    expect(calls[0]?.url).toBe("/api/orders?status=VYJIMKA&page=2");
  });
});
