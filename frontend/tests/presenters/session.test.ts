import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/models/apiClient";
import type { Session } from "../../src/models/dto";
import type { AuthModel } from "../../src/models/officeRepositories";
import { canAccess, homePath, pathAfterLogin, warehousePathFor } from "../../src/presenters/access";
import { LanguagePresenter } from "../../src/presenters/LanguagePresenter";
import { LoginPresenter } from "../../src/presenters/LoginPresenter";
import { SessionPresenter } from "../../src/presenters/SessionPresenter";
import { defer, MANAGER } from "../support/fixtures";

const unauthenticated = new ApiError("unauthenticated", 401);

/** Knows one account, like the server. */
class FakeAuth implements AuthModel {
  public signedIn = false;
  public failure: ApiError | null = null;

  public me(): Promise<Session> {
    if (this.failure) return Promise.reject(this.failure);
    return this.signedIn ? Promise.resolve({ user: MANAGER, csrfToken: "t" }) : Promise.reject(unauthenticated);
  }

  public login(email: string, password: string): Promise<Session> {
    if (this.failure) return Promise.reject(this.failure);
    this.signedIn = email === MANAGER.email && password === "correct";
    return this.me();
  }

  public logout(): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    this.signedIn = false;
    return Promise.resolve();
  }
}

function setup() {
  const auth = new FakeAuth();
  const session = new SessionPresenter(auth);
  return { auth, session, login: new LoginPresenter(session) };
}

describe("SessionPresenter", () => {
  it("restores a running session and recognizes a missing one", async () => {
    const { auth, session } = setup();
    await session.restore();
    expect(session.getState()).toMatchObject({ status: "anonymous", expired: false });
    auth.signedIn = true;
    await session.restore();
    expect(session.getState()).toMatchObject({ status: "authenticated", user: MANAGER });
  });

  it("does not mistake an unreachable server for being signed out", async () => {
    const { auth, session } = setup();
    auth.failure = new ApiError("network", 0);
    await session.restore();
    expect(session.getState()).toMatchObject({ status: "unavailable", error: { key: "error.network" } });
  });

  it("ignores a late `me` answer after a login", async () => {
    const { auth, session } = setup();
    const slow = defer<Session>();
    vi.spyOn(auth, "me").mockReturnValueOnce(slow.promise);
    const restoring = session.restore();
    await session.login(MANAGER.email, "correct");
    slow.reject(unauthenticated);
    await restoring;
    expect(session.getState().status).toBe("authenticated");
  });

  it("says so when the session expires, and keeps the user signed in when logout fails", async () => {
    const { auth, session } = setup();
    await session.login(MANAGER.email, "correct");
    auth.failure = new ApiError("network", 0);
    await session.logout();
    expect(session.getState()).toMatchObject({
      status: "authenticated",
      loggingOut: false,
      error: { key: "session.logoutFailed" },
    });
    session.expire();
    expect(session.getState()).toMatchObject({ status: "anonymous", expired: true, user: null });
  });
});

describe("LoginPresenter", () => {
  it("asks for missing values without calling the server", async () => {
    const { auth, login } = setup();
    const request = vi.spyOn(auth, "login");
    await login.submit();
    expect(login.getState()).toMatchObject({
      emailError: { key: "login.emailRequired" },
      passwordError: { key: "login.passwordRequired" },
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("explains wrong credentials, forgets the password and then lets the right one in", async () => {
    const { session, login } = setup();
    login.setEmail(` ${MANAGER.email} `);
    login.setPassword("wrong");
    await login.submit();
    expect(login.getState()).toMatchObject({ password: "", error: { key: "login.wrongCredentials" } });
    login.setPassword("correct");
    await login.submit();
    expect(session.getState().user).toEqual(MANAGER);
  });

  it("explains the login rate limit", async () => {
    const { auth, login } = setup();
    auth.failure = new ApiError("rate_limited", 429);
    login.setEmail("a@b.cz");
    login.setPassword("x");
    await login.submit();
    expect(login.getState().error).toEqual({ key: "error.rate_limited" });
  });
});

describe("access", () => {
  it("NFR-07: keeps each role on its own screens", () => {
    expect(canAccess("SKLADNIK", "/warehouse/picking")).toBe(true);
    expect(canAccess("SKLADNIK", "/exceptions")).toBe(false);
    expect(canAccess("SKLADNIK", "/orders/1")).toBe(false);
    expect(canAccess("ORDER_MANAGER", "/exceptions/1")).toBe(true);
    expect(canAccess("ORDER_MANAGER", "/admin/config")).toBe(false);
    expect(canAccess("ADMIN", "/exceptions/1")).toBe(true);
    expect(canAccess("ADMIN", "/warehouse/packing")).toBe(false);
    expect(canAccess("ORDER_MANAGER", "/ordersX")).toBe(false);
  });

  it("returns to the requested page after login, unless it belongs to another role", () => {
    expect(pathAfterLogin("ORDER_MANAGER", "/orders?status=VYJIMKA")).toBe("/orders?status=VYJIMKA");
    expect(pathAfterLogin("SKLADNIK", "/orders")).toBe(homePath("SKLADNIK"));
    expect(pathAfterLogin("ADMIN", "https://evil.example/orders")).toBe(homePath("ADMIN"));
  });

  it("NFR-09: Alt+1 to Alt+4 open the four warehouse screens", () => {
    expect((["Alt+1", "Alt+2", "Alt+3", "Alt+4", "F2"] as const).map(warehousePathFor)).toEqual([
      "/warehouse/picking",
      "/warehouse/packing",
      "/warehouse/handover",
      "/warehouse/returns",
      null,
    ]);
  });
});

describe("LanguagePresenter", () => {
  it("NFR-11: starts in Czech and remembers a change", () => {
    let stored: string | null = "xx";
    const store = { read: () => stored, write: (value: string) => void (stored = value) };
    const presenter = new LanguagePresenter(store);
    expect(presenter.getState().language).toBe("cs");
    presenter.setLanguage("en");
    expect(new LanguagePresenter(store).getState().language).toBe("en");
  });
});
