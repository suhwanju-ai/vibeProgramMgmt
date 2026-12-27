import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { matchPath, NavLink, useLocation } from "react-router";

import { type Me, roleNames } from "../features/auth/session";
import { Brand } from "./Brand";

const memberMenu = [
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
];

/** 사이드바에는 그대로, 아래쪽 탭에는 `관리` 하나로 묶어 둔다(3단계 UX 스펙 2장). */
const adminMenu = [
  { to: "/admin/members", label: "회원 관리" },
  { to: "/admin/programs", label: "프로그램 관리" },
  { to: "/admin/categories", label: "분류 관리" },
  { to: "/admin/integrations", label: "연동과 한도" },
];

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
  const link = ({ to, label }: { to: string; label: string }) => (
    <NavLink
      to={to}
      end={to === "/"}
      className="flex min-h-11 items-center rounded-control px-3 text-label transition-colors hover:text-white aria-[current=page]:bg-side-active aria-[current=page]:text-white"
    >
      {label}
    </NavLink>
  );
  return (
    <header className="sticky top-0 hidden h-dvh w-62 shrink-0 flex-col gap-6 overflow-y-auto bg-side p-4 text-side-text md:flex">
      <Brand inverted />
      <nav aria-label="주 메뉴">
        <ul className="flex flex-col gap-1">
          {memberMenu.map((item) => (
            <li key={item.to}>{link(item)}</li>
          ))}
          {me.role === "admin" &&
            adminMenu.map((item, index) => (
              <li
                key={item.to}
                className={index === 0 ? "mt-2 border-t border-side-active pt-3" : undefined}
              >
                {link(item)}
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

const tabClass =
  "flex h-full w-full flex-col items-center justify-center gap-1 text-caption -outline-offset-2";

function TabIcon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-6 fill-none stroke-current stroke-2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

/** 관리자 메뉴를 탭 바로 위에 펼치는 버튼 */
function AdminTab() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const ref = useRef<HTMLLIElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    }
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  return (
    <li ref={ref} className="flex-1">
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        className={`${tabClass} cursor-pointer ${
          matchPath("/admin/*", pathname) ? "font-bold text-primary" : "text-muted"
        }`}
        onClick={() => setOpen(!open)}
      >
        <TabIcon>
          <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4" />
        </TabIcon>
        관리
      </button>
      <ul
        id={listId}
        hidden={!open}
        className="absolute right-2 bottom-full mb-2 w-48 rounded-panel border border-line-strong bg-surface p-2 shadow-dialog"
      >
        {adminMenu.map(({ to, label }) => (
          <li key={to}>
            <NavLink
              to={to}
              className="flex min-h-11 items-center rounded-control px-3 text-label hover:bg-paper aria-[current=page]:bg-success-bg aria-[current=page]:font-bold aria-[current=page]:text-primary"
              onClick={() => {
                // 저장하지 않은 내용이 있어 이동을 멈추면 사라진 링크 대신 버튼으로 초점이 돌아온다.
                buttonRef.current?.focus();
                setOpen(false);
              }}
            >
              {label}
            </NavLink>
          </li>
        ))}
      </ul>
    </li>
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
        {memberMenu.map(({ to, label, icon }) => (
          <li key={to} className="flex-1">
            <NavLink
              to={to}
              end={to === "/"}
              className={`${tabClass} text-muted aria-[current=page]:font-bold aria-[current=page]:text-primary`}
            >
              <TabIcon>{icon}</TabIcon>
              {label}
            </NavLink>
          </li>
        ))}
        {me.role === "admin" && <AdminTab />}
      </ul>
    </nav>
  );
}
