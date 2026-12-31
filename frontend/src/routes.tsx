import type { RouteObject } from "react-router";

import { AppShell } from "./components/AppShell";
import { LoadingScreen } from "./components/LoadingScreen";
import { GuestOnly, OpenToAll, RequireAdmin, RequireMember } from "./features/auth/guards";
import { CrashPage } from "./pages/CrashPage";
import { LoginPage } from "./pages/LoginPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { ProgramsPage } from "./pages/ProgramsPage";

/*
 * 로그인이 끝나면 회원 화면은 비고 로그인 화면으로 옮긴다. 그 사이가 벌어지지 않게 로그인 화면은 바로 받는다.
 * 첫 화면인 목록도 바로 받는다. 양식이 있는 나머지 화면은 열 때 받는다. 받은 뒤에 경로가 바뀌므로 h1로 초점을 옮기는 AppShell의 동작은 같다.
 * 재설정 링크의 토큰은 화면이 아니라 main.tsx가 받아 두므로 화면을 늦게 받아도 잃지 않는다.
 */
export const routes: RouteObject[] = [
  {
    Component: AppShell,
    // 틀 자체가 멈췄을 때
    ErrorBoundary: CrashPage,
    children: [
      {
        // 화면만 멈추면 틀은 남긴다.
        ErrorBoundary: CrashPage,
        // 처음 연 화면을 받는 동안에도 틀은 보여 준다.
        HydrateFallback: LoadingScreen,
        children: [
          {
            Component: GuestOnly,
            children: [
              {
                path: "signup",
                lazy: async () => ({
                  Component: (await import("./pages/SignupPage")).SignupPage,
                }),
              },
              { path: "login", Component: LoginPage },
            ],
          },
          {
            path: "reset-password",
            lazy: async () => ({
              Component: (await import("./pages/ResetPasswordPage")).ResetPasswordPage,
            }),
          },
          {
            Component: RequireMember,
            children: [
              {
                path: "my/favorites",
                lazy: async () => ({
                  Component: (await import("./pages/FavoritesPage")).FavoritesPage,
                }),
              },
              {
                path: "my/programs",
                lazy: async () => ({
                  Component: (await import("./pages/MyProgramsPage")).MyProgramsPage,
                }),
              },
              {
                path: "my/feedback",
                lazy: async () => ({
                  Component: (await import("./pages/FeedbackPage")).FeedbackPage,
                }),
              },
              {
                path: "my/settings",
                lazy: async () => ({
                  Component: (await import("./pages/SettingsPage")).SettingsPage,
                }),
              },
              {
                path: "programs/new",
                lazy: async () => ({
                  Component: (await import("./pages/NewProgramPage")).NewProgramPage,
                }),
              },
              {
                path: "programs/:id/edit",
                lazy: async () => ({
                  Component: (await import("./pages/EditProgramPage")).EditProgramPage,
                }),
              },
              {
                path: "programs/:id/reimport",
                lazy: async () => ({
                  Component: (await import("./pages/ReimportPage")).ReimportPage,
                }),
              },
              {
                path: "programs/:id/versions/new",
                lazy: async () => ({
                  Component: (await import("./pages/NewVersionPage")).NewVersionPage,
                }),
              },
              {
                Component: RequireAdmin,
                children: [
                  {
                    path: "admin/members",
                    lazy: async () => ({
                      Component: (await import("./pages/MembersPage")).MembersPage,
                    }),
                  },
                  {
                    path: "admin/programs",
                    lazy: async () => ({
                      Component: (await import("./pages/AdminProgramsPage")).AdminProgramsPage,
                    }),
                  },
                  {
                    path: "admin/categories",
                    lazy: async () => ({
                      Component: (await import("./pages/CategoriesPage")).CategoriesPage,
                    }),
                  },
                  {
                    path: "admin/integrations",
                    lazy: async () => ({
                      Component: (await import("./pages/IntegrationsPage")).IntegrationsPage,
                    }),
                  },
                ],
              },
            ],
          },
          {
            Component: OpenToAll,
            children: [
              { index: true, Component: ProgramsPage },
              {
                path: "programs/:id",
                lazy: async () => ({
                  Component: (await import("./pages/ProgramPage")).ProgramPage,
                }),
              },
            ],
          },
          { path: "*", Component: NotFoundPage },
        ],
      },
    ],
  },
];
