import type { MessageKey } from "../i18n";
import type { Role } from "../models/dto";
import type { Shortcut } from "../models/warehouseKeyboard";

export interface NavItem {
  path: string;
  label: MessageKey;
}

const EXCEPTIONS: NavItem = { path: "/exceptions", label: "nav.exceptions" };
const ORDERS: NavItem = { path: "/orders", label: "nav.orders" };
const KPI: NavItem = { path: "/kpi", label: "nav.kpi" };

/** The first entry of each role is its home screen. */
const NAVIGATION: Record<Role, readonly NavItem[]> = {
  ORDER_MANAGER: [EXCEPTIONS, ORDERS, KPI],
  ADMIN: [
    { path: "/admin/config", label: "nav.config" },
    { path: "/admin/audit", label: "nav.audit" },
    EXCEPTIONS,
    ORDERS,
    KPI,
  ],
  SKLADNIK: [
    { path: "/warehouse/picking", label: "nav.picking" },
    { path: "/warehouse/packing", label: "nav.packing" },
    { path: "/warehouse/handover", label: "nav.handover" },
    { path: "/warehouse/returns", label: "nav.returns" },
  ],
};

export function navigationFor(role: Role): readonly NavItem[] {
  return NAVIGATION[role];
}

export function homePath(role: Role): string {
  return NAVIGATION[role][0]?.path ?? "/login";
}

/** Only hides screens. The server enforces the roles (NFR-07). */
export function canAccess(role: Role, path: string): boolean {
  return NAVIGATION[role].some((item) => path === item.path || path.startsWith(`${item.path}/`));
}

/** Where to go after login: the page that asked for it, unless it belongs to another role. */
export function pathAfterLogin(role: Role, requested: string | null): string {
  if (requested === null) return homePath(role);
  const pathname = requested.split(/[?#]/, 1)[0] ?? "";
  return canAccess(role, pathname) ? requested : homePath(role);
}

/** Alt+1 to Alt+4 switch between the warehouse screens. */
export function warehousePathFor(shortcut: Shortcut): string | null {
  const index = /^Alt\+(\d)$/.exec(shortcut)?.[1];
  return index === undefined ? null : (NAVIGATION.SKLADNIK[Number(index) - 1]?.path ?? null);
}
