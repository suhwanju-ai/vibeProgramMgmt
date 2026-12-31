import { useQuery } from "@tanstack/react-query";
import { NavLink } from "react-router";

import { PageHeader } from "../../components/PageHeader";
import { PageHeading } from "../../components/PageHeading";
import { StatCards } from "../../components/StatCards";
import { programCountQuery } from "../programs/program";
import { integrationsQuery, isConfigured } from "./integrations";
import { memberCountQuery, pendingCountQuery } from "./members";

const tabs = [
  { to: "/admin/members", label: "회원 관리" },
  { to: "/admin/programs", label: "프로그램" },
  { to: "/admin/categories", label: "분류" },
  { to: "/admin/integrations", label: "연동과 한도" },
];

function AdminStats() {
  const pending = useQuery(pendingCountQuery);
  const members = useQuery(memberCountQuery);
  const programs = useQuery(programCountQuery());
  // 연결되는지는 확인하지 않으므로 저장해 두었는지만 말한다. 설정 화면이 받은 값을 곧바로 다시 부르지 않는다.
  const modelDock = useQuery({
    ...integrationsQuery,
    select: ({ modeldock }) => (isConfigured(modeldock) ? "설정됨" : "설정 안 됨"),
    refetchOnMount: false,
  });
  return (
    <StatCards
      label="운영 현황"
      stats={[
        { label: "승인 대기 회원", icon: "clock", unit: "명", query: pending },
        { label: "전체 회원", icon: "people", unit: "명", query: members },
        { label: "전체 프로그램", icon: "grid", unit: "개", query: programs },
        { label: "ModelDock 설정", icon: "link", query: modelDock },
      ]}
    />
  );
}

/** 관리자 화면 네 곳이 함께 쓰는 제목, 요약, 탭 */
export function AdminHeader({ title, description }: { title: string; description: string }) {
  return (
    <>
      <PageHeader eyebrow="ADMIN CONSOLE · SYSTEM" description={description}>
        <PageHeading screenName={title}>{title}</PageHeading>
      </PageHeader>
      <AdminStats />
      <nav aria-label="운영 관리 탭" className="border-b border-line">
        <ul className="flex gap-1">
          {tabs.map(({ to, label }) => (
            <li key={to}>
              <NavLink
                to={to}
                className="-mb-px flex min-h-11 min-w-11 items-center justify-center border-b-2 border-transparent px-2.5 text-label font-normal text-muted transition-colors hover:text-primary aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-primary md:px-3"
              >
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </>
  );
}
