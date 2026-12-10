import type { Message } from "../i18n";
import type { ExceptionRow, User } from "../models/dto";
import type { ExceptionModel } from "../models/officeRepositories";
import { Poller, RequestGate } from "./async";
import { BasePresenter } from "./BasePresenter";
import { toErrorMessage } from "./errors";
import { type Clock, formatAge, formatDateTime, formatMoney, formatTime } from "./formatting";
import { EMPTY_PAGER, type PagerState, toPager } from "./paging";

export const QUEUE_REFRESH_MS = 15_000;

export interface ExceptionQueueRow {
  id: string;
  orderNumber: string;
  total: string;
  riskScore: string;
  type: string;
  status: string;
  assigneeName: string | null;
  isMine: boolean;
  canClaim: boolean;
  age: string;
  createdAt: string;
  slaDueAt: string;
  slaBreached: boolean;
}

export interface ExceptionQueueState {
  loading: boolean;
  rows: ExceptionQueueRow[];
  breachedCount: number;
  pager: PagerState;
  refreshedAt: string | null;
  readOnly: boolean;
  claimingId: string | null;
  error: Message | null;
}

export class ExceptionQueuePresenter extends BasePresenter<ExceptionQueueState> {
  private readonly gate = new RequestGate();
  private readonly poller = new Poller(() => this.refresh(), QUEUE_REFRESH_MS);
  private source: ExceptionRow[] = [];
  private page = 1;

  public constructor(
    private readonly model: ExceptionModel,
    private readonly user: User,
    private readonly clock: Clock = Date.now,
  ) {
    super({
      loading: true,
      rows: [],
      breachedCount: 0,
      pager: EMPTY_PAGER,
      refreshedAt: null,
      readOnly: user.role !== "ORDER_MANAGER",
      claimingId: null,
      error: null,
    });
  }

  public start(): void {
    void this.refresh();
    this.poller.start();
  }

  public stop(): void {
    this.poller.stop();
    this.gate.close();
  }

  public async goToPage(page: number): Promise<void> {
    this.page = Math.max(1, page);
    await this.refresh();
  }

  public async refresh(): Promise<void> {
    const isCurrent = this.gate.open();
    try {
      const result = await this.model.list(this.page);
      if (!isCurrent()) return;
      const pager = toPager(result);
      if (this.page > pager.pageCount) {
        // The last page emptied while it was open.
        await this.goToPage(pager.pageCount);
        return;
      }
      this.source = result.items;
      this.setState({ ...this.presentRows(), pager, loading: false, refreshedAt: formatTime(this.clock()), error: null });
    } catch (error) {
      // The last known rows stay visible, but their age and SLA keep moving.
      if (isCurrent()) this.setState({ ...this.presentRows(), loading: false, error: toErrorMessage(error) });
    }
  }

  /** Resolves to true when the exception now belongs to this user. */
  public async claim(id: string): Promise<boolean> {
    const row = this.source.find((item) => item.id === id);
    if (!row || this.getState().claimingId !== null || !this.canClaim(row)) return false;
    this.setState({ claimingId: id, error: null });
    try {
      await this.model.claim(id, row.version);
      this.setState({ claimingId: null });
      return true;
    } catch (error) {
      await this.refresh();
      this.setState({ claimingId: null, error: toErrorMessage(error, { conflict: "queue.claimConflict" }) });
      return false;
    }
  }

  private canClaim(row: ExceptionRow): boolean {
    return this.user.role === "ORDER_MANAGER" && row.status === "OTEVRENA";
  }

  private presentRows(): Pick<ExceptionQueueState, "rows" | "breachedCount"> {
    const now = this.clock();
    const rows = [...this.source]
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .map(
        (row): ExceptionQueueRow => ({
          id: row.id,
          orderNumber: row.orderNumber,
          total: formatMoney(row.totalAmount),
          riskScore: row.riskScore === null ? "–" : String(row.riskScore),
          type: row.exceptionType,
          status: row.status,
          assigneeName: row.assigneeName,
          isMine: row.assigneeId === this.user.id,
          canClaim: this.canClaim(row),
          age: formatAge(row.createdAt, now),
          createdAt: formatDateTime(row.createdAt),
          slaDueAt: formatDateTime(row.slaDueAt),
          slaBreached: isSlaBreached(row, now),
        }),
      );
    return { rows, breachedCount: rows.filter((row) => row.slaBreached).length };
  }
}

/** The server's flag may be a refresh old, so the deadline itself is checked as well. */
export function isSlaBreached(row: Pick<ExceptionRow, "slaBreached" | "slaDueAt">, now: number): boolean {
  return row.slaBreached || now > Date.parse(row.slaDueAt);
}
