import type { Message } from "../i18n";
import type { AuditQuery, AuditRow, JsonObject } from "../models/dto";
import type { AuditModel } from "../models/officeRepositories";
import { RequestGate } from "./async";
import { BasePresenter } from "./BasePresenter";
import { toErrorMessage } from "./errors";
import { formatTimestamp } from "./formatting";
import { EMPTY_PAGER, type PagerState, toPager } from "./paging";

/** Entities the server writes audit records for. */
const AUDIT_ENTITIES = ["Order", "OrderException", "StockItem", "RiskRule", "SystemSetting", "Customer", "User"];

export interface AuditChange {
  key: string;
  before: string | null;
  after: string | null;
}

export interface AuditListRow {
  id: string;
  occurredAt: string;
  /** Null stands for the system itself. */
  actorName: string | null;
  entityName: string;
  entityId: string;
  action: string;
  correlationId: string | null;
  changes: AuditChange[];
}

export interface AuditState {
  loading: boolean;
  entities: readonly string[];
  entityName: string;
  search: string;
  /** The server lists searched records oldest first and everything else newest first. */
  oldestFirst: boolean;
  rows: AuditListRow[];
  pager: PagerState;
  error: Message | null;
}

/** Read-only by design: there is nothing here that could change a record (NFR-10). */
export class AuditPresenter extends BasePresenter<AuditState> {
  private readonly gate = new RequestGate();
  private page = 1;

  public constructor(
    private readonly model: AuditModel,
    search = "",
  ) {
    super({
      loading: true,
      entities: AUDIT_ENTITIES,
      entityName: "",
      search,
      oldestFirst: search !== "",
      rows: [],
      pager: EMPTY_PAGER,
      error: null,
    });
  }

  public async load(): Promise<void> {
    const isCurrent = this.gate.open();
    const { entityName, search } = this.getState();
    const query: AuditQuery = { page: this.page };
    if (entityName !== "") query.entityName = entityName;
    if (search.trim() !== "") query.search = search.trim();
    this.setState({ loading: true, error: null });
    try {
      const result = await this.model.list(query);
      if (!isCurrent()) return;
      this.setState({
        loading: false,
        rows: result.items.map(presentRow),
        pager: toPager(result),
        oldestFirst: query.search !== undefined,
      });
    } catch (error) {
      if (isCurrent()) this.setState({ loading: false, error: toErrorMessage(error) });
    }
  }

  public stop(): void {
    this.gate.close();
  }

  public async setEntityName(entityName: string): Promise<void> {
    this.setState({ entityName });
    await this.goToPage(1);
  }

  public setSearch(search: string): void {
    this.setState({ search });
  }

  public async applySearch(): Promise<void> {
    await this.goToPage(1);
  }

  public async goToPage(page: number): Promise<void> {
    this.page = Math.max(1, page);
    await this.load();
  }
}

function presentRow(row: AuditRow): AuditListRow {
  return {
    id: row.id,
    occurredAt: formatTimestamp(row.occurredAt),
    actorName: row.actorType === "SYSTEM" ? null : (row.actorName ?? "–"),
    entityName: row.entityName,
    entityId: row.entityId,
    action: row.action,
    correlationId: row.correlationId,
    changes: diffValues(row.oldValue, row.newValue),
  };
}

/** Lists what changed. Keys with the same value on both sides are left out. */
export function diffValues(before: JsonObject | null, after: JsonObject | null): AuditChange[] {
  const keys = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])];
  return keys
    .map((key) => ({ key, before: display(before, key), after: display(after, key) }))
    .filter((change) => change.before !== change.after);
}

function display(source: JsonObject | null, key: string): string | null {
  if (source === null || !Object.hasOwn(source, key)) return null;
  const value = source[key];
  return typeof value === "string" ? value : JSON.stringify(value);
}
