import type { RouteObject } from "react-router";
import {
  AdminConfigContainer,
  AuditContainer,
  ExceptionDetailContainer,
  ExceptionQueueContainer,
  KpiContainer,
  OrderDetailContainer,
  OrdersContainer,
} from "./officeContainers";
import { CodConfirmContainer, LoginContainer } from "./publicContainers";
import { HomeRedirect, NotFoundPage, OfficeLayout, RequireAccess, SessionGate, WarehouseLayout } from "./sessionContainers";
import { HandoverContainer, PackingContainer, PickingContainer, ReturnIntakeContainer } from "./warehouseContainers";

/** The public page stays outside SessionGate, so customers never trigger a login check. */
export const routes: RouteObject[] = [
  { path: "/cod/confirm/:token", element: <CodConfirmContainer /> },
  {
    element: <SessionGate />,
    children: [
      { path: "/login", element: <LoginContainer /> },
      {
        element: <RequireAccess />,
        children: [
          {
            element: <OfficeLayout />,
            children: [
              { path: "/exceptions", element: <ExceptionQueueContainer /> },
              { path: "/exceptions/:id", element: <ExceptionDetailContainer /> },
              { path: "/orders", element: <OrdersContainer /> },
              { path: "/orders/:id", element: <OrderDetailContainer /> },
              { path: "/kpi", element: <KpiContainer /> },
              { path: "/admin/config", element: <AdminConfigContainer /> },
              { path: "/admin/audit", element: <AuditContainer /> },
            ],
          },
          {
            element: <WarehouseLayout />,
            children: [
              { path: "/warehouse/picking", element: <PickingContainer /> },
              { path: "/warehouse/packing", element: <PackingContainer /> },
              { path: "/warehouse/handover", element: <HandoverContainer /> },
              { path: "/warehouse/returns", element: <ReturnIntakeContainer /> },
            ],
          },
        ],
      },
      { path: "/", element: <HomeRedirect /> },
    ],
  },
  { path: "*", element: <NotFoundPage /> },
];
