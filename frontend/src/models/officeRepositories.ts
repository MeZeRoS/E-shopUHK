import type { ApiClient } from "./apiClient";
import type {
  AuditQuery,
  AuditRow,
  CodSummary,
  Config,
  ExceptionDetail,
  ExceptionRow,
  Kpi,
  NewContact,
  OrderDetail,
  OrderQuery,
  OrderRow,
  Page,
  RuleUpdate,
  Session,
  Settings,
} from "./dto";

const id = encodeURIComponent;

export interface AuthModel {
  me(): Promise<Session>;
  login(email: string, password: string): Promise<Session>;
  logout(): Promise<void>;
}

export class AuthRepository implements AuthModel {
  public constructor(private readonly api: ApiClient) {}

  public async me(): Promise<Session> {
    return this.remember(await this.api.get<Session>("/api/auth/me", undefined, { expects401: true }));
  }

  public async login(email: string, password: string): Promise<Session> {
    return this.remember(await this.api.post<Session>("/api/auth/login", { email, password }, { expects401: true }));
  }

  public async logout(): Promise<void> {
    await this.api.postVoid("/api/auth/logout", undefined, { expects401: true });
    this.api.setCsrfToken(null);
  }

  private remember(session: Session): Session {
    this.api.setCsrfToken(session.csrfToken);
    return session;
  }
}

export interface CodModel {
  preview(token: string): Promise<CodSummary>;
  confirm(token: string): Promise<CodSummary>;
}

export class CodRepository implements CodModel {
  public constructor(private readonly api: ApiClient) {}

  public preview(token: string): Promise<CodSummary> {
    return this.api.get(`/api/cod/confirm/${id(token)}`);
  }

  public confirm(token: string): Promise<CodSummary> {
    return this.api.post(`/api/cod/confirm/${id(token)}`);
  }
}

export interface ExceptionModel {
  list(page: number): Promise<Page<ExceptionRow>>;
  detail(exceptionId: string): Promise<ExceptionDetail>;
  claim(exceptionId: string, version: number): Promise<ExceptionDetail>;
  release(exceptionId: string): Promise<ExceptionDetail>;
  addContact(exceptionId: string, contact: NewContact): Promise<ExceptionDetail>;
  approve(exceptionId: string): Promise<ExceptionDetail>;
  reject(exceptionId: string, reason: string): Promise<ExceptionDetail>;
}

export class ExceptionRepository implements ExceptionModel {
  public constructor(private readonly api: ApiClient) {}

  public list(page: number): Promise<Page<ExceptionRow>> {
    return this.api.get("/api/exceptions", { page });
  }

  public detail(exceptionId: string): Promise<ExceptionDetail> {
    return this.api.get(`/api/exceptions/${id(exceptionId)}`);
  }

  public claim(exceptionId: string, version: number): Promise<ExceptionDetail> {
    return this.api.post(`/api/exceptions/${id(exceptionId)}/claim`, { version });
  }

  public release(exceptionId: string): Promise<ExceptionDetail> {
    return this.api.post(`/api/exceptions/${id(exceptionId)}/release`);
  }

  public addContact(exceptionId: string, contact: NewContact): Promise<ExceptionDetail> {
    return this.api.post(`/api/exceptions/${id(exceptionId)}/contacts`, contact);
  }

  public approve(exceptionId: string): Promise<ExceptionDetail> {
    return this.api.post(`/api/exceptions/${id(exceptionId)}/approve`);
  }

  public reject(exceptionId: string, reason: string): Promise<ExceptionDetail> {
    return this.api.post(`/api/exceptions/${id(exceptionId)}/reject`, { reason });
  }
}

export interface OrderModel {
  list(query: OrderQuery): Promise<Page<OrderRow>>;
  detail(orderId: string): Promise<OrderDetail>;
  invoiceUrl(orderId: string): string;
}

export class OrderRepository implements OrderModel {
  public constructor(private readonly api: ApiClient) {}

  public list(query: OrderQuery): Promise<Page<OrderRow>> {
    return this.api.get("/api/orders", { ...query });
  }

  public detail(orderId: string): Promise<OrderDetail> {
    return this.api.get(`/api/orders/${id(orderId)}`);
  }

  public invoiceUrl(orderId: string): string {
    return `/api/orders/${id(orderId)}/invoice.pdf`;
  }
}

export interface KpiModel {
  load(dateFrom: string, dateTo: string): Promise<Kpi>;
}

export class KpiRepository implements KpiModel {
  public constructor(private readonly api: ApiClient) {}

  public load(dateFrom: string, dateTo: string): Promise<Kpi> {
    return this.api.get("/api/kpi", { dateFrom, dateTo });
  }
}

export interface ConfigModel {
  load(): Promise<Config>;
  saveRule(code: string, update: RuleUpdate): Promise<Config>;
  /** `rulesVersion` is the version the settings were loaded with. An outdated one is a conflict. */
  saveSettings(settings: Settings, rulesVersion: number): Promise<Config>;
}

export class ConfigRepository implements ConfigModel {
  public constructor(private readonly api: ApiClient) {}

  public load(): Promise<Config> {
    return this.api.get("/api/admin/config");
  }

  public saveRule(code: string, update: RuleUpdate): Promise<Config> {
    return this.api.put(`/api/admin/config/rules/${id(code)}`, update);
  }

  public saveSettings(settings: Settings, rulesVersion: number): Promise<Config> {
    return this.api.put("/api/admin/config/settings", { ...settings, rulesVersion });
  }
}

/** The audit log is append-only, so this model can only read (NFR-10). */
export interface AuditModel {
  list(query: AuditQuery): Promise<Page<AuditRow>>;
}

export class AuditRepository implements AuditModel {
  public constructor(private readonly api: ApiClient) {}

  public list(query: AuditQuery): Promise<Page<AuditRow>> {
    return this.api.get("/api/admin/audit", { ...query });
  }
}
