import type { Message } from "../i18n";
import { BasePresenter } from "./BasePresenter";
import { toErrorMessage } from "./errors";

export interface LoginState {
  email: string;
  password: string;
  emailError: Message | null;
  passwordError: Message | null;
  error: Message | null;
  submitting: boolean;
}

export interface LoginPort {
  login(email: string, password: string): Promise<void>;
}

export class LoginPresenter extends BasePresenter<LoginState> {
  public constructor(private readonly session: LoginPort) {
    super({ email: "", password: "", emailError: null, passwordError: null, error: null, submitting: false });
  }

  public setEmail(email: string): void {
    this.setState({ email, emailError: null });
  }

  public setPassword(password: string): void {
    this.setState({ password, passwordError: null });
  }

  public async submit(): Promise<void> {
    const { email, password, submitting } = this.getState();
    if (submitting) return;
    const emailError: Message | null = email.trim() === "" ? { key: "login.emailRequired" } : null;
    const passwordError: Message | null = password === "" ? { key: "login.passwordRequired" } : null;
    this.setState({ emailError, passwordError, error: null });
    if (emailError || passwordError) return;

    this.setState({ submitting: true });
    try {
      await this.session.login(email.trim(), password);
      this.setState({ submitting: false, password: "" });
    } catch (error) {
      // A malformed e-mail address is answered with 422, which helps nobody more than "wrong credentials".
      const wrong = "login.wrongCredentials";
      this.setState({
        submitting: false,
        password: "",
        error: toErrorMessage(error, { unauthenticated: wrong, validation_failed: wrong }),
      });
    }
  }
}
