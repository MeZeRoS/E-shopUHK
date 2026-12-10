import type { Message } from "../i18n";
import { ApiError } from "../models/apiClient";
import type { User } from "../models/dto";
import type { AuthModel } from "../models/officeRepositories";
import { RequestGate } from "./async";
import { BasePresenter } from "./BasePresenter";
import { toErrorMessage } from "./errors";

export interface SessionState {
  status: "loading" | "anonymous" | "authenticated" | "unavailable";
  user: User | null;
  /** The session ended without the user asking for it. */
  expired: boolean;
  loggingOut: boolean;
  error: Message | null;
}

const ANONYMOUS: SessionState = { status: "anonymous", user: null, expired: false, loggingOut: false, error: null };

/** Knows who is signed in. One instance lives as long as the application. */
export class SessionPresenter extends BasePresenter<SessionState> {
  private readonly gate = new RequestGate();

  public constructor(private readonly auth: AuthModel) {
    super({ ...ANONYMOUS, status: "loading" });
  }

  public async restore(): Promise<void> {
    if (this.getState().status === "authenticated") return;
    const isCurrent = this.gate.open();
    this.setState({ status: "loading", error: null });
    try {
      const { user } = await this.auth.me();
      if (isCurrent()) this.setState({ ...ANONYMOUS, status: "authenticated", user });
    } catch (error) {
      if (!isCurrent()) return;
      if (error instanceof ApiError && error.status === 401) this.setState({ ...ANONYMOUS });
      else this.setState({ ...ANONYMOUS, status: "unavailable", error: toErrorMessage(error) });
    }
  }

  /** Rejects with the ApiError, which the login form explains. */
  public async login(email: string, password: string): Promise<void> {
    const { user } = await this.auth.login(email, password);
    this.gate.close();
    this.setState({ ...ANONYMOUS, status: "authenticated", user });
  }

  public async logout(): Promise<void> {
    if (this.getState().loggingOut) return;
    this.setState({ loggingOut: true, error: null });
    try {
      await this.auth.logout();
      this.setState({ ...ANONYMOUS });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) this.setState({ ...ANONYMOUS });
      else this.setState({ loggingOut: false, error: { key: "session.logoutFailed" } });
    }
  }

  /** Any request was answered with 401. */
  public expire(): void {
    if (this.getState().status === "authenticated") this.setState({ ...ANONYMOUS, expired: true });
  }
}
