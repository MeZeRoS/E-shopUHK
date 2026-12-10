import { describe, expect, it } from "vitest";
import { translate } from "../../src/i18n";
import { ApiError } from "../../src/models/apiClient";
import type { CodSummary } from "../../src/models/dto";
import type { CodModel } from "../../src/models/officeRepositories";
import { CodConfirmPresenter } from "../../src/presenters/CodConfirmPresenter";

/** A single-use token, like on the server. */
class FakeCod implements CodModel {
  public confirmations = 0;
  public failure: ApiError | null = null;
  private used = false;

  public preview(token: string): Promise<CodSummary> {
    if (this.failure) return Promise.reject(this.failure);
    if (token !== "valid" || this.used) return Promise.reject(new ApiError("cod_token_invalid", 410));
    return Promise.resolve({ orderNumber: "2026-000001", amount: "3200.00", expiresAt: "2026-12-10T14:00:00Z" });
  }

  public async confirm(token: string): Promise<CodSummary> {
    const summary = await this.preview(token);
    this.used = true;
    this.confirmations += 1;
    return summary;
  }
}

describe("CodConfirmPresenter", () => {
  it("AC-13.1: previews without spending the token and thanks after one confirmation", async () => {
    const cod = new FakeCod();
    const presenter = new CodConfirmPresenter(cod, "valid");
    await presenter.load();
    expect(presenter.getState()).toMatchObject({ phase: "ready", orderNumber: "2026-000001" });
    expect(presenter.getState().amount).toBe("3 200,00 Kč");
    expect(cod.confirmations).toBe(0);

    await Promise.all([presenter.confirm(), presenter.confirm()]);
    expect(presenter.getState().phase).toBe("confirmed");
    expect(cod.confirmations).toBe(1);
    expect(translate("cs", "cod.thanks")).toBe("Děkujeme, vaše objednávka byla potvrzena");
  });

  it("AC-13.2: shows that a used or unknown link is no longer valid and sends nothing", async () => {
    const cod = new FakeCod();
    const first = new CodConfirmPresenter(cod, "valid");
    await first.load();
    await first.confirm();

    for (const token of ["valid", "unknown"]) {
      const presenter = new CodConfirmPresenter(cod, token);
      await presenter.load();
      await presenter.confirm();
      expect(presenter.getState().phase).toBe("invalid");
    }
    expect(cod.confirmations).toBe(1);
    expect(translate("cs", "cod.invalid")).toBe("Odkaz již neplatí");
  });

  it("AC-13.2: shows the same when the link expires between opening and clicking", async () => {
    const cod = new FakeCod();
    const presenter = new CodConfirmPresenter(cod, "valid");
    await presenter.load();
    cod.failure = new ApiError("cod_token_invalid", 410);
    await presenter.confirm();
    expect(presenter.getState().phase).toBe("invalid");
  });

  it("keeps the button after a lost connection, so the customer can try again", async () => {
    const cod = new FakeCod();
    const presenter = new CodConfirmPresenter(cod, "valid");
    await presenter.load();
    cod.failure = new ApiError("network", 0);
    await presenter.confirm();
    expect(presenter.getState()).toMatchObject({ phase: "ready", confirming: false, error: { key: "error.network" } });
    cod.failure = null;
    await presenter.confirm();
    expect(presenter.getState().phase).toBe("confirmed");
  });
});
