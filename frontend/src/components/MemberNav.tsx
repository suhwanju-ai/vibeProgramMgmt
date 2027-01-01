import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Link, matchPath, NavLink, useLocation } from "react-router";

import { PORTAL_NAME } from "../brand";
import { type Me, roleNames } from "../features/auth/session";
import { HelpButton } from "../features/help/HelpButton";
import { formatBytes } from "../features/programs/file-rules";
import { Avatar } from "./Avatar";
import { Brand } from "./Brand";
import { Icon, type IconName } from "./Icon";
import { describeCounts, type MenuCounts, sumCounts } from "./menu-counts";

interface MenuItem {
  to: string;
  label: string;
  icon: IconName;
  sidebarOnly?: boolean;
}

const memberMenu: MenuItem[] = [
  { to: "/", label: "프로그램", icon: "grid" },
  // 좁은 화면에는 자리가 모자라 탭 대신 프로그램 화면 위의 링크로 연다(5단계 UX 스펙 2장).
  { to: "/my/favorites", label: "즐겨찾기", icon: "star", sidebarOnly: true },
  { to: "/my/programs", label: "내 프로그램", icon: "folder" },
  { to: "/my/feedback", label: "의견함", icon: "message" },
  { to: "/my/settings", label: "내 설정", icon: "person" },
];

/** 사이드바에는 그대로, 아래쪽 탭에는 `관리` 하나로 묶어 둔다(3단계 UX 스펙 2장). */
const adminMenu: MenuItem[] = [
  { to: "/admin/members", label: "회원 관리", icon: "people" },
  { to: "/admin/programs", label: "프로그램 관리", icon: "desktop" },
  { to: "/admin/categories", label: "분류 관리", icon: "tag" },
  { to: "/admin/integrations", label: "연동과 한도", icon: "sliders" },
];

/** 메뉴에 없는 화면의 이름. 위쪽 막대의 현재 위치에 쓴다. */
const otherScreens: [path: string, label: string][] = [
  ["/programs/new", "프로그램 등록"],
  ["/programs/:id/edit", "프로그램 수정"],
  ["/programs/:id/reimport", "다시 정리"],
  ["/programs/:id/versions/new", "새 버전"],
  ["/programs/:id", "프로그램 상세"],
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
      className={`min-h-11 shrink-0 cursor-pointer rounded-control px-2 text-caption font-semibold transition-colors aria-disabled:cursor-default aria-disabled:opacity-70 ${className}`}
      onClick={() => {
        if (!loggingOut) onLogout();
      }}
    >
      {loggingOut ? "로그아웃 중…" : "로그아웃"}
    </button>
  );
}

function Meter({ used, limit }: { used: number; limit: number }) {
  const percent = limit > 0 ? Math.min(100, (used / limit) * 100) : 100;
  return (
    <div aria-hidden="true" className="h-1 overflow-hidden rounded-control bg-side-line">
      <div className="h-full bg-accent" style={{ width: `${percent}%` }} />
    </div>
  );
}

function UsageRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <p className="flex flex-wrap justify-between gap-x-2">
      {label}
      <b className="font-mono font-normal text-accent">{children}</b>
    </p>
  );
}

/** 본인의 오늘 자동 정리 횟수와 파일 용량. 관리자는 횟수 제한이 없다. */
function UsageBox({ me: { imports, storage } }: { me: Me }) {
  return (
    <section
      aria-label="내 사용량"
      className="mx-1 flex flex-col gap-2 rounded-panel border border-side-line p-3.5 text-caption"
    >
      {imports.daily_limit === null ? (
        <p className="flex justify-between gap-2">
          오늘 자동 정리 <span className="text-accent">제한 없음</span>
        </p>
      ) : (
        <>
          <UsageRow label="오늘 자동 정리">
            {imports.daily_limit - imports.remaining_today} / {imports.daily_limit}
          </UsageRow>
          <Meter
            used={imports.daily_limit - imports.remaining_today}
            limit={imports.daily_limit}
          />
        </>
      )}
      <UsageRow label="파일 용량">
        {formatBytes(storage.used_bytes)} / {formatBytes(storage.quota_bytes)}
      </UsageRow>
      <Meter used={storage.used_bytes} limit={storage.quota_bytes} />
    </section>
  );
}

/** 뜻은 메뉴의 낭독 이름이 전한다. */
function CountBadge({ count, className }: { count: number; className: string }) {
  return (
    <span
      aria-hidden="true"
      className={`min-w-5 rounded-full whitespace-nowrap bg-accent px-1 text-center text-caption font-bold text-side ${className}`}
    >
      {count > 99 ? "99+" : count}
    </span>
  );
}

interface MenuGroupProps {
  title: string;
  label: string;
  items: MenuItem[];
  counts: MenuCounts;
}

function MenuGroup({ title, label, items, counts }: MenuGroupProps) {
  return (
    <div>
      <p
        aria-hidden="true"
        className="mb-2 px-3 font-mono text-caption tracking-widest text-side-label"
      >
        {title}
      </p>
      <ul aria-label={label} className="flex flex-col gap-1">
        {items.map(({ to, label, icon }) => {
          const count = sumCounts(counts[to]);
          return (
            <li key={to}>
              <NavLink
                to={to}
                end={to === "/"}
                aria-label={describeCounts(label, counts[to])}
                className="group flex min-h-11 items-center gap-3 rounded-control px-3 text-label transition-colors hover:bg-side-active hover:text-white aria-[current=page]:bg-side-active aria-[current=page]:text-white"
              >
                <Icon name={icon} />
                {label}
                {count > 0 ? (
                  <CountBadge count={count} className="ml-auto" />
                ) : (
                  <span
                    aria-hidden="true"
                    className="ml-auto hidden size-1.5 rounded-full bg-accent group-aria-[current=page]:block"
                  />
                )}
              </NavLink>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** 768px 이상 */
export function Sidebar({ me, counts, ...logout }: { me: Me; counts: MenuCounts } & LogoutProps) {
  return (
    <aside
      aria-label="메뉴와 내 계정"
      className="sticky top-0 hidden h-dvh w-62 shrink-0 flex-col gap-6 overflow-y-auto bg-side px-4 py-6 text-side-text md:flex"
    >
      <div className="px-2">
        <Brand inverted />
      </div>
      <nav aria-label="주 메뉴" className="flex flex-1 flex-col justify-between gap-6">
        <MenuGroup title="WORKSPACE" label="작업 공간" items={memberMenu} counts={counts} />
        {me.role === "admin" && (
          <MenuGroup title="MANAGE" label="운영 관리" items={adminMenu} counts={counts} />
        )}
      </nav>
      <div className="flex flex-col gap-4">
        <UsageBox me={me} />
        <div className="flex items-center gap-2.5 border-t border-side-line px-2 pt-4">
          <Avatar name={me.name} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-label text-white">{me.name}</p>
            <p className="text-caption">{roleNames[me.role]}</p>
          </div>
          <LogoutButton {...logout} className="hover:bg-side-active hover:text-white" />
        </div>
      </div>
    </aside>
  );
}

function findScreenName(pathname: string): string | undefined {
  const item = [...memberMenu, ...adminMenu].find(({ to }) => matchPath(to, pathname));
  return item?.label ?? otherScreens.find(([path]) => matchPath(path, pathname))?.[1];
}

/** 현재 위치. 768px 미만에서는 사이드바 대신 로그아웃도 여기에 둔다. */
export function TopBar({ me, ...logout }: { me: Me } & LogoutProps) {
  const { pathname } = useLocation();
  const screenName = findScreenName(pathname);
  return (
    <header className="border-b border-line bg-topbar">
      <div className="flex min-h-14 items-center justify-between gap-3 px-4 md:min-h-17.5 md:px-7 xl:px-10.5">
        <div className="flex min-w-0 items-center gap-2 text-caption text-muted">
          <Link to="/" className="inline-flex min-h-11 shrink-0 items-center hover:text-primary">
            {PORTAL_NAME}
          </Link>
          {/* 바로 아래의 제목과 메뉴의 현재 표시가 같은 말을 한다. */}
          {screenName && (
            <p aria-hidden="true" className="flex min-w-0 gap-2">
              /<b className="truncate text-ink">{screenName}</b>
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <HelpButton />
          <LogoutButton {...logout} className="text-primary hover:bg-surface md:hidden" />
          <Avatar name={me.name} />
        </div>
      </div>
    </header>
  );
}

const tabClass =
  "flex h-full w-full flex-col items-center justify-center gap-0.5 rounded-control text-caption -outline-offset-2 transition-colors";

/** 글자의 너비를 쓰지 않게 숫자를 아이콘에 겹친다. */
function TabIcon({ name, count }: { name: IconName; count: number }) {
  return (
    <span className="relative">
      <Icon name={name} />
      {count > 0 && <CountBadge count={count} className="absolute -top-1 left-3 leading-4" />}
    </span>
  );
}

/** 관리자 메뉴를 탭 바로 위에 펼치는 버튼 */
function AdminTab({ counts }: { counts: MenuCounts }) {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const ref = useRef<HTMLLIElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const allCounts = adminMenu.flatMap(({ to }) => counts[to] ?? []);

  useEffect(() => {
    if (!open) return;
    function handlePointerDown(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // 도움말 패널이 함께 닫히지 않게 한다.
      event.preventDefault();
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
        aria-label={describeCounts("관리", allCounts)}
        aria-expanded={open}
        aria-controls={listId}
        className={`${tabClass} cursor-pointer ${
          matchPath("/admin/*", pathname) ? "bg-side-active font-bold text-white" : ""
        }`}
        onClick={() => setOpen(!open)}
      >
        <TabIcon name="sliders" count={sumCounts(allCounts)} />
        관리
      </button>
      <ul
        id={listId}
        hidden={!open}
        className="absolute right-2 bottom-full mb-2 w-48 rounded-panel border border-line-strong bg-surface p-2 text-ink shadow-dialog"
      >
        {adminMenu.map(({ to, label }) => (
          <li key={to}>
            <NavLink
              to={to}
              aria-label={describeCounts(label, counts[to])}
              className="flex min-h-11 items-center rounded-control px-3 text-label hover:bg-paper aria-[current=page]:bg-success-bg aria-[current=page]:font-bold aria-[current=page]:text-primary"
              onClick={() => {
                // 저장하지 않은 내용이 있어 이동을 멈추면 사라진 링크 대신 버튼으로 초점이 돌아온다.
                buttonRef.current?.focus();
                setOpen(false);
              }}
            >
              {label}
              {sumCounts(counts[to]) > 0 && (
                <CountBadge count={sumCounts(counts[to])} className="ml-auto" />
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </li>
  );
}

/** 768px 미만의 아래쪽 탭 */
export function MobileTabs({ me, counts }: { me: Me; counts: MenuCounts }) {
  return (
    <nav
      aria-label="주 메뉴"
      className="fixed inset-x-0 bottom-0 z-1 border-t border-side-line bg-side pb-[env(safe-area-inset-bottom)] text-side-text md:hidden"
    >
      <ul className="flex h-16 gap-1 p-1.5">
        {memberMenu.filter(({ sidebarOnly }) => !sidebarOnly).map(({ to, label, icon }) => (
          <li key={to} className="flex-1">
            <NavLink
              to={to}
              end={to === "/"}
              aria-label={describeCounts(label, counts[to])}
              className={`${tabClass} aria-[current=page]:bg-side-active aria-[current=page]:font-bold aria-[current=page]:text-white`}
            >
              <TabIcon name={icon} count={sumCounts(counts[to])} />
              {label}
            </NavLink>
          </li>
        ))}
        {me.role === "admin" && <AdminTab counts={counts} />}
      </ul>
    </nav>
  );
}
