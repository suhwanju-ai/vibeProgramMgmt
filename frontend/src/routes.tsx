import type { RouteObject } from "react-router";

import { AppShell } from "./components/AppShell";
import { GuestOnly } from "./features/auth/guards";
import { CrashPage } from "./pages/CrashPage";
import { HomePage } from "./pages/HomePage";
import { LoginPage } from "./pages/LoginPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { ResetPasswordPage } from "./pages/ResetPasswordPage";
import { SignupPage } from "./pages/SignupPage";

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
          {
            Component: GuestOnly,
            children: [
              { path: "signup", Component: SignupPage },
              { path: "login", Component: LoginPage },
            ],
          },
          { path: "reset-password", Component: ResetPasswordPage },
          // 회원 화면은 RequireMember 아래에 둔다. 첫 화면은 #6의 내 설정이다.
          { path: "*", Component: NotFoundPage },
        ],
      },
    ],
  },
];
