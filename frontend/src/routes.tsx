import type { RouteObject } from "react-router";

import { AppShell } from "./components/AppShell";
import { CrashPage } from "./pages/CrashPage";
import { HomePage } from "./pages/HomePage";
import { NotFoundPage } from "./pages/NotFoundPage";

export const routes: RouteObject[] = [
  {
    Component: AppShell,
    // 틀 자체가 멈췄을 때
    ErrorBoundary: CrashPage,
    children: [
      {
        // 화면만 멈추면 틀은 남긴다.
        ErrorBoundary: CrashPage,
        children: [
          { index: true, Component: HomePage },
          { path: "*", Component: NotFoundPage },
        ],
      },
    ],
  },
];
