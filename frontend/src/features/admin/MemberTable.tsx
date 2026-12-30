import { useQuery } from "@tanstack/react-query";
import type { Ref } from "react";
import { Link } from "react-router";

import { buttonClass, textLinkClass } from "../../components/button-class";
import { formatDate } from "../../datetime";
import { roleNames } from "../auth/session";
import { programsPath, toSearch } from "../programs/conditions";
import { programCountQuery } from "../programs/program";
import { describeMember, type Member, type MemberStatus, memberStatusNames } from "./members";
import type { StatusAction } from "./MemberStatusDialog";

export type MemberAction = StatusAction | "reset-link";

const statusClasses: Record<MemberStatus, string> = {
  pending: "bg-warning-bg text-warning",
  active: "bg-success-bg text-success",
  suspended: "bg-danger-bg text-danger",
};

const buttons: Record<MemberAction, { label: string; variant: "secondary" | "danger" }> = {
  approve: { label: "승인", variant: "secondary" },
  reject: { label: "가입 거절", variant: "danger" },
  "reset-link": { label: "재설정 링크", variant: "secondary" },
  suspend: { label: "정지", variant: "danger" },
  restore: { label: "정지 해제", variant: "secondary" },
};

const actionsOf: Record<MemberStatus, MemberAction[]> = {
  pending: ["approve", "reject"],
  active: ["reset-link", "suspend"],
  suspended: ["restore"],
};

interface MemberTableProps {
  members: Member[];
  /** 로그인한 관리자. 본인에게는 `정지`를 그리지 않는다. */
  adminId: string;
  onAction: (action: MemberAction, member: Member) => void;
  ref: Ref<HTMLTableElement>;
}

/**
 * 회원 표. 1080px 미만에서는 줄을 쌓는다. display를 바꾸면 표의 의미를 잃는 브라우저가 있어 역할을 적는다.
 * 초점을 옮길 자리는 `data-id`와 `data-action`으로 찾는다. 이름은 `data-action="name"`이다.
 */
export function MemberTable({ members, adminId, onAction, ref }: MemberTableProps) {
  return (
    <div className="rounded-panel border border-line bg-surface px-4 lg:px-0">
      <table ref={ref} role="table" aria-label="회원" className="block w-full lg:table lg:table-fixed">
        <thead role="rowgroup" className="sr-only lg:not-sr-only">
          <tr role="row" className="text-left text-caption text-muted lg:bg-table-head">
            <th role="columnheader" scope="col" className="rounded-tl-panel p-3 lg:pl-4">
              회원
            </th>
            <th role="columnheader" scope="col" className="p-3 lg:w-35">
              가입일
            </th>
            <th role="columnheader" scope="col" className="p-3 lg:hidden xl:table-cell xl:w-24">
              프로그램
            </th>
            <th role="columnheader" scope="col" className="p-3 lg:w-27">
              상태
            </th>
            <th role="columnheader" scope="col" className="rounded-tr-panel p-3 lg:w-78">
              관리
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="block lg:table-row-group">
          {members.map((member) => (
            <MemberRow
              key={member.id}
              member={member}
              isSelf={member.id === adminId}
              onAction={(action) => onAction(action, member)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** 이 회원이 등록한 프로그램 수. 받지 못하면 비워 둔다. */
function OwnedCount({ memberId }: { memberId: string }) {
  const { data } = useQuery(programCountQuery(toSearch({ owner_id: memberId })));
  if (data === undefined) return null;
  return (
    <>
      <span aria-hidden="true" className="xl:hidden">
        · 프로그램{" "}
      </span>
      {data.toLocaleString("ko-KR")}개
    </>
  );
}

interface MemberRowProps {
  member: Member;
  isSelf: boolean;
  onAction: (action: MemberAction) => void;
}

const tagClass = "rounded-control bg-tile px-2 text-caption text-muted";
const cellClass = "block lg:table-cell lg:p-3 lg:align-middle lg:first:pl-4";

function MemberRow({ member, isSelf, onAction }: MemberRowProps) {
  const { id, name, email, role, status, created_at } = member;
  const subject = describeMember(member);
  return (
    // 쌓을 때는 상태를 가입일 앞에 둔다. 둘 다 글이라 초점 순서는 같다.
    <tr
      role="row"
      className="flex flex-wrap items-center gap-x-2 border-t border-line py-4 first:border-t-0 lg:table-row lg:first:border-t"
    >
      <td role="cell" className={`order-1 min-w-0 basis-full ${cellClass}`}>
        <p className="flex flex-wrap items-center gap-x-2">
          <span
            tabIndex={-1}
            data-id={id}
            data-action="name"
            className="min-w-0 scroll-mt-4 text-label"
          >
            <bdi>{name}</bdi>
          </span>
          {role === "admin" && <span className={tagClass}>{roleNames.admin}</span>}
          {isSelf && <span className={tagClass}>나</span>}
        </p>
        <p className="text-muted">{email}</p>
      </td>
      <td role="cell" className={`order-3 mt-2 text-muted lg:mt-0 lg:text-ink ${cellClass}`}>
        <span aria-hidden="true" className="lg:hidden">
          ·{" "}
        </span>
        {formatDate(created_at)}
        <span className="lg:hidden"> 가입</span>
      </td>
      {/* 1080~1279px에는 자리가 없어 `프로그램 보기`에서 확인한다. */}
      <td
        role="cell"
        className="order-3 mt-2 text-muted max-lg:empty:hidden lg:hidden xl:table-cell xl:p-3 xl:align-middle xl:text-ink"
      >
        {status !== "pending" && <OwnedCount memberId={id} />}
      </td>
      <td role="cell" className={`order-2 mt-2 lg:mt-0 ${cellClass}`}>
        <span className={`inline-block rounded-control px-3 py-1 text-caption ${statusClasses[status]}`}>
          {memberStatusNames[status]}
        </span>
      </td>
      <td role="cell" className={`order-4 mt-3 basis-full lg:mt-0 ${cellClass}`}>
        <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center">
          {actionsOf[status]
            .filter((action) => !(isSelf && action === "suspend"))
            .map((action) => (
              <button
                key={action}
                type="button"
                data-id={id}
                data-action={action}
                aria-label={`${subject} ${buttons[action].label}`}
                className={buttonClass(buttons[action].variant)}
                onClick={() => onAction(action)}
              >
                {buttons[action].label}
              </button>
            ))}
          {/* 승인 대기 회원은 등록한 적이 없다. */}
          {status !== "pending" && (
            <Link
              to={programsPath({ owner_id: id }, "admin")}
              aria-label={`${subject} 프로그램 보기`}
              className={`justify-center ${textLinkClass}`}
            >
              프로그램 보기
            </Link>
          )}
        </div>
      </td>
    </tr>
  );
}
