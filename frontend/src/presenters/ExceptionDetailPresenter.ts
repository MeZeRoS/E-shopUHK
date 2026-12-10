import type { Message, MessageKey } from "../i18n";
import type { ContactChannel, ExceptionDetail, User } from "../models/dto";
import type { ExceptionModel } from "../models/officeRepositories";
import { RequestGate } from "./async";
import { BasePresenter } from "./BasePresenter";
import { hasCode, hasFieldError, toErrorMessage } from "./errors";
import { isSlaBreached } from "./ExceptionQueuePresenter";
import { type Clock, formatAge, formatDateTime } from "./formatting";
import { type OrderViewModel, presentOrder } from "./orderViewModel";

/** The API stores the outcome as text. These codes are translated for display, other text is shown as it is. */
export const CONTACT_OUTCOMES = ["CUSTOMER_CONFIRMED", "CUSTOMER_DECLINED", "NOT_REACHED", "OTHER"] as const;

export interface ExceptionViewModel {
  type: string;
  status: string;
  assigneeName: string | null;
  createdAt: string;
  age: string | null;
  slaDueAt: string;
  slaBreached: boolean;
  resolvedAt: string | null;
  rejectionReason: string | null;
  contacts: { key: string; channel: string; outcome: string; note: string; timestamp: string; author: string }[];
  integrationErrors: { jobType: string; lastError: string | null; attempts: number }[];
  completedOrders: number;
  unclaimedCod: number;
  isBlacklisted: boolean;
  order: OrderViewModel;
}

export type ExceptionAction = "claim" | "release" | "contact" | "approve" | "reject";

export interface ContactDraft {
  channel: ContactChannel;
  outcome: string;
  note: string;
}

export interface ExceptionDetailState {
  loading: boolean;
  exception: ExceptionViewModel | null;
  /** Why the decision form is missing, or null when this user may decide. */
  readOnlyReason: Message | null;
  canClaim: boolean;
  canDecide: boolean;
  pending: ExceptionAction | null;
  outcomes: readonly string[];
  contact: ContactDraft;
  reason: string;
  reasonError: Message | null;
  notice: Message | null;
  error: Message | null;
}

const EMPTY_CONTACT: ContactDraft = { channel: "PHONE", outcome: CONTACT_OUTCOMES[0], note: "" };

export class ExceptionDetailPresenter extends BasePresenter<ExceptionDetailState> {
  private readonly gate = new RequestGate();
  private source: ExceptionDetail | null = null;

  public constructor(
    private readonly model: ExceptionModel,
    private readonly id: string,
    private readonly user: User,
    private readonly clock: Clock = Date.now,
  ) {
    super({
      loading: true,
      exception: null,
      readOnlyReason: null,
      canClaim: false,
      canDecide: false,
      pending: null,
      outcomes: CONTACT_OUTCOMES,
      contact: EMPTY_CONTACT,
      reason: "",
      reasonError: null,
      notice: null,
      error: null,
    });
  }

  public async load(): Promise<void> {
    const isCurrent = this.gate.open();
    this.setState({ loading: true, error: null });
    try {
      const detail = await this.model.detail(this.id);
      if (isCurrent()) this.show(detail);
    } catch (error) {
      if (isCurrent()) this.setState({ loading: false, error: toErrorMessage(error) });
    }
  }

  public stop(): void {
    this.gate.close();
    this.setState({ pending: null });
  }

  public setContact(patch: Partial<ContactDraft>): void {
    this.setState({ contact: { ...this.getState().contact, ...patch } });
  }

  public setReason(reason: string): void {
    this.setState({ reason, reasonError: null });
  }

  public async claim(): Promise<void> {
    const version = this.source?.version;
    if (version === undefined || !this.getState().canClaim) return;
    await this.run("claim", () => this.model.claim(this.id, version), "detail.claimed", "queue.claimConflict");
  }

  /** Resolves to true when the exception went back to the queue. */
  public async release(): Promise<boolean> {
    if (!this.getState().canDecide) return false;
    return this.run("release", () => this.model.release(this.id), "detail.released");
  }

  public async addContact(): Promise<void> {
    if (!this.getState().canDecide) return;
    const { contact } = this.getState();
    const entry = { ...contact, note: contact.note.trim() };
    const saved = await this.run("contact", () => this.model.addContact(this.id, entry), "detail.contactSaved");
    if (saved) this.setState({ contact: EMPTY_CONTACT });
  }

  public async approve(): Promise<void> {
    if (!this.getState().canDecide) return;
    await this.run("approve", () => this.model.approve(this.id), "detail.approved");
  }

  public async reject(): Promise<void> {
    if (!this.getState().canDecide) return;
    const reason = this.getState().reason.trim();
    if (reason === "") {
      this.setState({ reasonError: { key: "detail.reasonRequired" }, notice: null, error: null });
      return;
    }
    await this.run("reject", () => this.model.reject(this.id, reason), "detail.rejected");
  }

  private async run(
    action: ExceptionAction,
    request: () => Promise<ExceptionDetail>,
    success: MessageKey,
    conflict: MessageKey = "detail.conflict",
  ): Promise<boolean> {
    if (this.getState().pending !== null) return false;
    const isCurrent = this.gate.open();
    this.setState({ pending: action, notice: null, error: null, reasonError: null });
    try {
      const detail = await request();
      if (!isCurrent()) return false;
      this.show(detail);
      this.setState({ pending: null, notice: { key: success } });
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      if (action === "reject" && hasFieldError(error, "reason")) {
        this.setState({ pending: null, reasonError: { key: "detail.reasonRequired" } });
        return false;
      }
      // Somebody else changed the exception, so show what it looks like now.
      if (hasCode(error, "conflict") || hasCode(error, "invalid_state_transition")) await this.load();
      this.setState({ pending: null, error: toErrorMessage(error, { conflict }) });
      return false;
    }
  }

  private show(detail: ExceptionDetail): void {
    this.source = detail;
    const isOpen = detail.status === "OTEVRENA" || detail.status === "V_RESENI";
    const isManager = this.user.role === "ORDER_MANAGER";
    const canDecide = isManager && detail.status === "V_RESENI" && detail.assigneeId === this.user.id;
    const now = this.clock();
    this.setState({
      loading: false,
      canDecide,
      canClaim: isManager && detail.status === "OTEVRENA",
      readOnlyReason: canDecide ? null : explainReadOnly(detail, isManager),
      exception: {
        type: detail.exceptionType,
        status: detail.status,
        assigneeName: detail.assigneeName,
        createdAt: formatDateTime(detail.createdAt),
        age: isOpen ? formatAge(detail.createdAt, now) : null,
        slaDueAt: formatDateTime(detail.slaDueAt),
        slaBreached: isOpen ? isSlaBreached(detail, now) : detail.slaBreached,
        resolvedAt: detail.resolvedAt === null ? null : formatDateTime(detail.resolvedAt),
        rejectionReason: detail.rejectionReason,
        contacts: detail.contacts.map((entry, index) => ({
          ...entry,
          key: `${index}-${entry.timestamp}`,
          timestamp: formatDateTime(entry.timestamp),
        })),
        integrationErrors: detail.integrationErrors,
        completedOrders: detail.customerHistory.completedOrders,
        unclaimedCod: detail.customerHistory.unclaimedCod12m,
        isBlacklisted: detail.customerHistory.isBlacklisted,
        order: presentOrder(detail.order),
      },
    });
  }
}

function explainReadOnly(detail: ExceptionDetail, isManager: boolean): Message {
  if (detail.status === "SCHVALENA" || detail.status === "ZAMITNUTA") return { key: "detail.readOnlyResolved" };
  if (detail.status === "V_RESENI") {
    return { key: "detail.readOnlyOther", params: { name: detail.assigneeName ?? "–" } };
  }
  return { key: isManager ? "detail.readOnlyUnclaimed" : "detail.readOnlyRole" };
}
