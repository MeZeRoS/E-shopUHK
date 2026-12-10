import type { Message } from "../i18n";
import type { CodSummary } from "../models/dto";
import type { CodModel } from "../models/officeRepositories";
import { RequestGate } from "./async";
import { BasePresenter } from "./BasePresenter";
import { hasCode, toErrorMessage } from "./errors";
import { formatDateTime, formatMoney } from "./formatting";

export interface CodConfirmState {
  phase: "loading" | "ready" | "confirmed" | "invalid" | "failed";
  orderNumber: string;
  amount: string;
  expiresAt: string;
  confirming: boolean;
  error: Message | null;
}

/** Opening the page only previews the order. The single-use token is spent by the click (FR-13). */
export class CodConfirmPresenter extends BasePresenter<CodConfirmState> {
  private readonly gate = new RequestGate();

  public constructor(
    private readonly model: CodModel,
    private readonly token: string,
  ) {
    super({ phase: "loading", orderNumber: "", amount: "", expiresAt: "", confirming: false, error: null });
  }

  public async load(): Promise<void> {
    const isCurrent = this.gate.open();
    this.setState({ phase: "loading", error: null });
    try {
      const summary = await this.model.preview(this.token);
      if (isCurrent()) this.setState({ phase: "ready", ...present(summary) });
    } catch (error) {
      if (!isCurrent()) return;
      if (hasCode(error, "cod_token_invalid")) this.setState({ phase: "invalid" });
      else this.setState({ phase: "failed", error: toErrorMessage(error) });
    }
  }

  public async confirm(): Promise<void> {
    const { phase, confirming } = this.getState();
    if (phase !== "ready" || confirming) return;
    this.setState({ confirming: true, error: null });
    try {
      const summary = await this.model.confirm(this.token);
      this.setState({ phase: "confirmed", confirming: false, ...present(summary) });
    } catch (error) {
      if (hasCode(error, "cod_token_invalid")) this.setState({ phase: "invalid", confirming: false });
      else this.setState({ confirming: false, error: toErrorMessage(error) });
    }
  }

  public stop(): void {
    this.gate.close();
  }
}

function present(summary: CodSummary): Pick<CodConfirmState, "orderNumber" | "amount" | "expiresAt"> {
  return {
    orderNumber: summary.orderNumber,
    amount: formatMoney(summary.amount),
    expiresAt: formatDateTime(summary.expiresAt),
  };
}
