import { createContext, useContext } from "react";
import { ApiClient } from "../models/apiClient";
import { type AudioFeedbackPort, WebAudioFeedback } from "../models/audioFeedback";
import type { User } from "../models/dto";
import { BrowserLanguageStore } from "../models/languageStore";
import {
  AuditRepository,
  AuthRepository,
  CodRepository,
  ConfigRepository,
  ExceptionRepository,
  KpiRepository,
  OrderRepository,
} from "../models/officeRepositories";
import { WarehouseKeyboard, type WarehouseInputPort } from "../models/warehouseKeyboard";
import {
  HandoverRepository,
  PackingRepository,
  PickingRepository,
  ReturnsRepository,
} from "../models/warehouseRepositories";
import { SessionPresenter } from "../presenters/SessionPresenter";

/** The composition root: the only place where models are created. */
export function createServices(api = new ApiClient()) {
  const session = new SessionPresenter(new AuthRepository(api));
  api.setUnauthenticatedHandler(() => session.expire());
  const audio: AudioFeedbackPort = new WebAudioFeedback();
  const warehouseInput: WarehouseInputPort = new WarehouseKeyboard();
  return {
    session,
    audio,
    warehouseInput,
    languageStore: new BrowserLanguageStore(),
    cod: new CodRepository(api),
    exceptions: new ExceptionRepository(api),
    orders: new OrderRepository(api),
    kpi: new KpiRepository(api),
    config: new ConfigRepository(api),
    audit: new AuditRepository(api),
    picking: new PickingRepository(api),
    packing: new PackingRepository(api),
    handover: new HandoverRepository(api),
    returns: new ReturnsRepository(api),
  };
}

export type Services = ReturnType<typeof createServices>;

export const ServicesContext = createContext<Services | null>(null);
export const UserContext = createContext<User | null>(null);

export function useServices(): Services {
  const services = useContext(ServicesContext);
  if (!services) throw new Error("ServicesContext is missing");
  return services;
}

/** Only for screens behind the login. */
export function useCurrentUser(): User {
  const user = useContext(UserContext);
  if (!user) throw new Error("This screen needs a signed-in user");
  return user;
}
