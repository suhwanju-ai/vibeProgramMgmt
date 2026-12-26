import type { ReactNode } from "react";
import { NavLink } from "react-router";

import { type Me, roleNames } from "../features/auth/session";
import { Brand } from "./Brand";

interface MenuItem {
  to: string;
  label: string;
  icon: ReactNode;
  adminOnly?: true;
}

/** 관리자의 아래쪽 탭은 네 칸이 다 찼다. 더 늘리려면 탭을 다시 정한다(UX 스펙 2장). */
const menu: MenuItem[] = [
  {
    to: "/",
    label: "프로그램",
    icon: <path d="M4 4h6v6H4ZM14 4h6v6h-6ZM4 14h6v6H4ZM14 14h6v6h-6Z" />,
  },
  {
    to: "/my/programs",
    label: "내 프로그램",
    icon: <path d="M3 6h6l2 2h10v11H3Z" />,
  },
  {
    to: "/my/settings",
    label: "내 설정",
    icon: <path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 20c.8-3.6 4-5.5 8-5.5s7.2 1.9 8 5.5" />,
  },
  {
    to: "/admin/categories",
    label: "분류 관리",
    icon: <path d="M3 3h8l10 10-8 8L3 11ZM7.5 7.5h.01" />,
    adminOnly: true,
  },
];
const menuFor = (me: Me) => menu.filter(({ adminOnly }) => !adminOnly || me.role === "admin");

interface LogoutProps {
  loggingOut: boolean;
  onLogout: () => void;
}

function LogoutButton({ loggingOut, onLogout, className }: LogoutProps & { className: string }) {
  return (
    <button
      type="button"
      aria-disabled={loggingOut}
      className={`min-h-11 shrink-0 cursor-pointer rounded-control px-3 text-label transition-colors aria-disabled:cursor-default aria-disabled:opacity-70 ${className}`}
      onClick={() => {
        if (!loggingOut) onLogout();
      }}
    >
      {loggingOut ? "로그아웃 중…" : "로그아웃"}
    </button>
  );
}

/** 768px 이상 */
export function Sidebar({ me, ...logout }: { me: Me } & LogoutProps) {
  return (
    <header className="sticky top-0 hidden h-dvh w-62 shrink-0 flex-col gap-6 overflow-y-auto bg-side p-4 text-side-text md:flex">
      <Brand inverted />
      <nav aria-label="주 메뉴">
        <ul className="flex flex-col gap-1">
          {menuFor(me).map(({ to, label, adminOnly }) => (
            <li key={to} className={adminOnly && "mt-2 border-t border-side-active pt-3"}>
              <NavLink
                to={to}
                end={to === "/"}
                className="flex min-h-11 items-center rounded-control px-3 text-label transition-colors hover:text-white aria-[current=page]:bg-side-active aria-[current=page]:text-white"
              >
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="mt-auto flex flex-col gap-3">
        <div className="px-3">
          <p className="truncate text-label text-white">{me.name}</p>
          <p className="text-caption">{roleNames[me.role]}</p>
        </div>
        <LogoutButton
          {...logout}
          className="border border-side-text text-left text-white hover:bg-side-active"
        />
      </div>
    </header>
  );
}

/** 768px 미만의 위쪽 막대 */
export function MobileBar(logout: LogoutProps) {
  return (
    <header className="border-b border-line bg-surface md:hidden">
      <div className="flex min-h-14 items-center justify-between gap-4 px-4">
        <Brand />
        <LogoutButton {...logout} className="text-primary hover:bg-paper" />
      </div>
    </header>
  );
}

/** 768px 미만의 아래쪽 탭 */
export function MobileTabs({ me }: { me: Me }) {
  return (
    <nav
      aria-label="주 메뉴"
      className="fixed inset-x-0 bottom-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="flex h-16">
        {menuFor(me).map(({ to, label, icon }) => (
          <li key={to} className="flex-1">
            <NavLink
              to={to}
              end={to === "/"}
              className="flex h-full flex-col items-center justify-center gap-1 text-caption text-muted -outline-offset-2 aria-[current=page]:font-bold aria-[current=page]:text-primary"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                className="size-6 fill-none stroke-current stroke-2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                {icon}
              </svg>
              {label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
