import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../src/models/apiClient";
import type { ExceptionDetail, ExceptionRow, NewContact, Page } from "../../src/models/dto";
import type { ExceptionModel } from "../../src/models/officeRepositories";
import { ExceptionDetailPresenter } from "../../src/presenters/ExceptionDetailPresenter";
import { ExceptionQueuePresenter, QUEUE_REFRESH_MS } from "../../src/presenters/ExceptionQueuePresenter";
import { ADDRESS, ADMIN, defer, exceptionDetail, exceptionRow, MANAGER, orderDetail, pageOf } from "../support/fixtures";

const NOW = Date.parse("2026-12-10T10:00:00Z");
const conflict = () => new ApiError("conflict", 409);

/** One exception with the server's rules: versioned claims, and only the assignee may act. */
class FakeExceptions implements ExceptionModel {
  public rows: ExceptionRow[] | null = null;
  public requests: string[] = [];

  public constructor(public detailDto: ExceptionDetail = exceptionDetail()) {}

  public list(page: number): Promise<Page<ExceptionRow>> {
    return Promise.resolve(pageOf(this.rows ?? [this.detailDto], { page }));
  }

  public detail(): Promise<ExceptionDetail> {
    return Promise.resolve(this.detailDto);
  }

  public claim(_: string, version: number): Promise<ExceptionDetail> {
    if (version !== this.detailDto.version || this.detailDto.status !== "OTEVRENA") return Promise.reject(conflict());
    return this.change("claim", { status: "V_RESENI", assigneeId: MANAGER.id, assigneeName: MANAGER.fullName });
  }

  public claimBySomebodyElse(): void {
    this.detailDto = {
      ...this.detailDto,
      status: "V_RESENI",
      assigneeId: "other",
      assigneeName: "Petr Svoboda",
      version: this.detailDto.version + 1,
    };
  }

  public release(): Promise<ExceptionDetail> {
    return this.change("release", { status: "OTEVRENA", assigneeId: null, assigneeName: null }, true);
  }

  public addContact(_: string, contact: NewContact): Promise<ExceptionDetail> {
    const entry = { ...contact, timestamp: "2026-12-10T10:00:00Z", author: MANAGER.fullName };
    return this.change("contact", { contacts: [...this.detailDto.contacts, entry] }, true);
  }

  public approve(): Promise<ExceptionDetail> {
    return this.change("approve", { status: "SCHVALENA", resolvedAt: "2026-12-10T10:00:00Z" }, true);
  }

  public reject(_: string, reason: string): Promise<ExceptionDetail> {
    if (reason.length < 3) {
      return Promise.reject(new ApiError("validation_failed", 422, [{ field: "reason", message: "too short" }]));
    }
    return this.change("reject", { status: "ZAMITNUTA", rejectionReason: reason }, true);
  }

  private change(name: string, patch: Partial<ExceptionDetail>, needsClaim = false): Promise<ExceptionDetail> {
    this.requests.push(name);
    if (needsClaim && this.detailDto.assigneeId !== MANAGER.id) return Promise.reject(conflict());
    this.detailDto = { ...this.detailDto, ...patch, version: this.detailDto.version + 1 };
    return Promise.resolve(this.detailDto);
  }
}

describe("ExceptionQueuePresenter", () => {
  const queue = (model: ExceptionModel, now = NOW, user = MANAGER) =>
    new ExceptionQueuePresenter(model, user, () => now);

  it("AC-15.1: lists the exception from 10:00 before the one from 10:30", async () => {
    const model = new FakeExceptions();
    model.rows = [
      exceptionRow({ id: "later", createdAt: "2026-12-10T09:30:00Z" }),
      exceptionRow({ id: "earlier", createdAt: "2026-12-10T09:00:00+00:00" }),
    ];
    const presenter = queue(model);
    await presenter.refresh();
    expect(presenter.getState().rows.map((row) => row.id)).toEqual(["earlier", "later"]);
    expect(presenter.getState().rows[0]).toMatchObject({ age: "1 h 0 min", total: "1 234,50 Kč" });
  });

  it("AC-20.1: an exception from 09:00 turns red at 13:01, even before the server says so", async () => {
    const model = new FakeExceptions();
    // 09:00 and 13:00 in Prague
    model.rows = [exceptionRow({ createdAt: "2026-12-10T08:00:00Z", slaDueAt: "2026-12-10T12:00:00Z" })];
    let now = Date.parse("2026-12-10T12:00:00Z");
    const presenter = new ExceptionQueuePresenter(model, MANAGER, () => now);
    await presenter.refresh();
    expect(presenter.getState()).toMatchObject({ breachedCount: 0, rows: [{ slaBreached: false }] });

    now = Date.parse("2026-12-10T12:01:00Z");
    await presenter.refresh();
    expect(presenter.getState()).toMatchObject({ breachedCount: 1, rows: [{ slaBreached: true }] });
  });

  it("claims a free exception", async () => {
    const model = new FakeExceptions();
    const presenter = queue(model);
    await presenter.refresh();
    expect(await presenter.claim("e-1")).toBe(true);
    await presenter.refresh();
    expect(presenter.getState().rows[0]).toMatchObject({ isMine: true, canClaim: false });
  });

  it("shows who was faster when the claim comes too late", async () => {
    const model = new FakeExceptions();
    const presenter = queue(model);
    await presenter.refresh();
    model.claimBySomebodyElse();
    expect(await presenter.claim("e-1")).toBe(false);
    expect(presenter.getState()).toMatchObject({
      error: { key: "queue.claimConflict" },
      claimingId: null,
      rows: [{ assigneeName: "Petr Svoboda", canClaim: false, isMine: false }],
    });
  });

  it("is read-only for the administrator", async () => {
    const model = new FakeExceptions();
    const presenter = queue(model, NOW, ADMIN);
    await presenter.refresh();
    expect(presenter.getState()).toMatchObject({ readOnly: true, rows: [{ canClaim: false }] });
    expect(await presenter.claim("e-1")).toBe(false);
    expect(model.requests).toEqual([]);
  });

  it("goes back to the last page when the open one disappears", async () => {
    const model = new FakeExceptions();
    vi.spyOn(model, "list").mockImplementation((page) =>
      Promise.resolve(pageOf(page === 1 ? [exceptionRow()] : [], { total: 1, page })),
    );
    const presenter = queue(model);
    await presenter.goToPage(2);
    expect(presenter.getState()).toMatchObject({ pager: { page: 1 }, rows: [{ id: "e-1" }] });
  });

  describe("auto-refresh", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("keeps refreshing after a dispose and a new start, and stops when told to", async () => {
      const model = new FakeExceptions();
      const list = vi.spyOn(model, "list");
      const presenter = queue(model);
      // React StrictMode mounts, unmounts and mounts again.
      presenter.start();
      presenter.dispose();
      presenter.stop();
      const listener = vi.fn();
      presenter.subscribe(listener);
      presenter.start();
      await vi.advanceTimersByTimeAsync(0);
      expect(listener).toHaveBeenCalled();
      list.mockClear();

      await vi.advanceTimersByTimeAsync(QUEUE_REFRESH_MS * 2);
      expect(list).toHaveBeenCalledTimes(2);
      presenter.stop();
      await vi.advanceTimersByTimeAsync(QUEUE_REFRESH_MS * 3);
      expect(list).toHaveBeenCalledTimes(2);
    });

    it("keeps the last known rows when a refresh fails", async () => {
      const model = new FakeExceptions();
      const presenter = queue(model);
      await presenter.refresh();
      vi.spyOn(model, "list").mockRejectedValueOnce(new ApiError("network", 0));
      await presenter.refresh();
      expect(presenter.getState()).toMatchObject({ error: { key: "error.network" }, rows: [{ id: "e-1" }] });
    });
  });

  it("ignores an older answer that arrives after a newer one", async () => {
    const model = new FakeExceptions();
    const slow = defer<Page<ExceptionRow>>();
    vi.spyOn(model, "list").mockReturnValueOnce(slow.promise);
    const presenter = queue(model);
    const first = presenter.refresh();
    await presenter.refresh();
    slow.resolve(pageOf([exceptionRow({ id: "stale" })]));
    await first;
    expect(presenter.getState().rows.map((row) => row.id)).toEqual(["e-1"]);
  });
});

describe("ExceptionDetailPresenter", () => {
  async function open(patch: Partial<ExceptionDetail> = {}, user = MANAGER) {
    const model = new FakeExceptions(exceptionDetail(patch));
    const presenter = new ExceptionDetailPresenter(model, "e-1", user, () => NOW);
    await presenter.load();
    return { model, presenter };
  }

  const claimed = { status: "V_RESENI", assigneeId: MANAGER.id, assigneeName: MANAGER.fullName } as const;

  it("AC-11.1: lists all three matched rules with points that add up to 80", async () => {
    const { presenter } = await open({
      order: orderDetail({
        risk: {
          score: 80,
          routingPath: "VYJIMKA",
          rulesVersion: 1,
          appliedRules: [
            { code: "R1", description: "Nový zákazník", points: 20 },
            { code: "R4", description: "Nevyzvednutá dobírka", points: 35 },
            { code: "R6", description: "Jednorázový e-mail", points: 25 },
          ],
        },
      }),
    });
    const risk = presenter.getState().exception?.order.risk;
    expect(risk?.rules.map((rule) => [rule.code, rule.points])).toEqual([
      ["R1", "+20"],
      ["R4", "+35"],
      ["R6", "+25"],
    ]);
    expect(risk).toMatchObject({ pointsTotal: 80, score: 80, capped: false });
  });

  it("AC-11.1: explains a score that is lower than the sum of its points", async () => {
    const appliedRules = [
      { code: "R4", description: "", points: 105 },
      { code: "R1", description: "", points: 20 },
    ];
    const { presenter } = await open({
      order: orderDetail({ risk: { score: 100, routingPath: "VYJIMKA", rulesVersion: 1, appliedRules } }),
    });
    expect(presenter.getState().exception?.order.risk).toMatchObject({ pointsTotal: 125, capped: true });
  });

  it("AC-16.1: shows 3 completed orders and 1 unclaimed COD", async () => {
    const { presenter } = await open({
      customerHistory: { completedOrders: 3, unclaimedCod12m: 1, isBlacklisted: false },
    });
    expect(presenter.getState().exception).toMatchObject({ completedOrders: 3, unclaimedCod: 1 });
  });

  it("highlights only real differences between the addresses", async () => {
    const { presenter } = await open({
      order: orderDetail({
        shippingAddress: { ...ADDRESS, street: " dlouhá  1", postalCode: "110 00" },
        billingAddress: { ...ADDRESS, city: "Brno" },
      }),
    });
    const order = presenter.getState().exception?.order;
    expect(order?.addresses.filter((row) => row.differs).map((row) => row.field)).toEqual(["city"]);
    expect(order?.addressesDiffer).toBe(true);
  });

  it("AC-17.1: saves a contact with its time and author and empties the form", async () => {
    const { presenter } = await open(claimed);
    presenter.setContact({ channel: "PHONE", outcome: "CUSTOMER_CONFIRMED", note: "  Převezme v pátek " });
    await presenter.addContact();
    expect(presenter.getState().exception?.contacts).toMatchObject([
      {
        channel: "PHONE",
        outcome: "CUSTOMER_CONFIRMED",
        note: "Převezme v pátek",
        author: "Olga Malá",
        timestamp: "10. 12. 2026 11:00",
      },
    ]);
    expect(presenter.getState().contact.note).toBe("");
  });

  it("AC-19.1: blocks a rejection without a reason and marks the field", async () => {
    const { model, presenter } = await open(claimed);
    presenter.setReason("   ");
    await presenter.reject();
    expect(presenter.getState().reasonError).toEqual({ key: "detail.reasonRequired" });
    expect(model.requests).toEqual([]);

    presenter.setReason("Zákazník objednávku nepotvrdil");
    expect(presenter.getState().reasonError).toBeNull();
    await presenter.reject();
    expect(presenter.getState().exception).toMatchObject({
      status: "ZAMITNUTA",
      rejectionReason: "Zákazník objednávku nepotvrdil",
    });
  });

  it("AC-19.1: marks the field as well when the server refuses the reason", async () => {
    const { presenter } = await open(claimed);
    presenter.setReason("x");
    await presenter.reject();
    expect(presenter.getState()).toMatchObject({
      reasonError: { key: "detail.reasonRequired" },
      error: null,
      pending: null,
    });
  });

  it("is read-only until this user claims it", async () => {
    const { model, presenter } = await open();
    presenter.setReason("důvod");
    await Promise.all([presenter.approve(), presenter.reject(), presenter.addContact(), presenter.release()]);
    expect(model.requests).toEqual([]);
    expect(presenter.getState()).toMatchObject({ canDecide: false, canClaim: true });

    await presenter.claim();
    expect(presenter.getState()).toMatchObject({ canDecide: true, canClaim: false, readOnlyReason: null });
    await presenter.approve();
    expect(presenter.getState()).toMatchObject({
      canDecide: false,
      readOnlyReason: { key: "detail.readOnlyResolved" },
      notice: { key: "detail.approved" },
    });
  });

  it("names the colleague who works on it, also when they were faster", async () => {
    const { model, presenter } = await open();
    model.claimBySomebodyElse();
    await presenter.claim();
    expect(presenter.getState()).toMatchObject({
      canDecide: false,
      canClaim: false,
      error: { key: "queue.claimConflict" },
      readOnlyReason: { key: "detail.readOnlyOther", params: { name: "Petr Svoboda" } },
    });
  });

  it("lets the administrator only look", async () => {
    const { presenter } = await open({}, ADMIN);
    expect(presenter.getState()).toMatchObject({
      canClaim: false,
      canDecide: false,
      readOnlyReason: { key: "detail.readOnlyRole" },
    });
  });

  it("returns the exception to the queue and sends a double click once", async () => {
    const { model, presenter } = await open(claimed);
    const results = await Promise.all([presenter.release(), presenter.release()]);
    expect(results).toEqual([true, false]);
    expect(model.requests).toEqual(["release"]);
    expect(presenter.getState().canClaim).toBe(true);
  });
});
