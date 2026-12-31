import type { Ref } from "react";
import { Link } from "react-router";

import { buttonClass } from "../../components/button-class";
import { formatDate } from "../../datetime";
import { Badge, StatusBadge, SuspendedOwnerBadge, VisibilityBadge } from "./badges";
import { type ProgramItem, typeNames } from "./program";
import { ProgramIcon } from "./ProgramIcon";

interface ProgramTableProps {
  programs: ProgramItem[];
  onDelete: (program: ProgramItem) => void;
  ref: Ref<HTMLTableElement>;
}

/**
 * 프로그램 관리의 표 (4단계 UX 스펙 4.2). 1080px 미만에서는 줄을 쌓는다.
 * display를 바꾸면 표의 의미를 잃는 브라우저가 있어 역할을 적는다.
 */
export function ProgramTable({ programs, onDelete, ref }: ProgramTableProps) {
  return (
    <div className="rounded-panel border border-line bg-surface px-4 lg:px-0">
      <table
        ref={ref}
        role="table"
        aria-label="프로그램"
        className="block w-full lg:table lg:table-fixed"
      >
        <thead role="rowgroup" className="sr-only lg:not-sr-only">
          <tr role="row" className="text-left text-caption text-muted lg:bg-table-head">
            <th role="columnheader" scope="col" className="rounded-tl-panel p-3 lg:pl-4">
              프로그램
            </th>
            <th role="columnheader" scope="col" className="p-3 lg:w-24">
              등록자
            </th>
            <th role="columnheader" scope="col" className="p-3 lg:w-26">
              상태
            </th>
            <th role="columnheader" scope="col" className="p-3 lg:w-36">
              공개 범위
            </th>
            <th role="columnheader" scope="col" className="p-3 lg:w-26">
              수정일
            </th>
            <th role="columnheader" scope="col" className="rounded-tr-panel p-3 lg:w-39">
              관리
            </th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="block lg:table-row-group">
          {programs.map((program) => (
            <ProgramRow
              key={program.id}
              program={program}
              onDelete={() => onDelete(program)}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

const cellClass = "block lg:table-cell lg:p-3 lg:align-middle lg:first:pl-4";

function ProgramRow({ program, onDelete }: { program: ProgramItem; onDelete: () => void }) {
  const { id, name, type, status, visibility, owner, updated_at } = program;
  return (
    // 쌓을 때는 상태와 공개 범위를 등록자 앞에 둔다. 모두 글이라 초점 순서는 같다.
    <tr
      role="row"
      className="flex flex-wrap items-start gap-x-2 border-t border-line py-4 first:border-t-0 lg:table-row lg:first:border-t"
    >
      <td role="cell" className={`order-1 min-w-0 basis-full ${cellClass}`}>
        <div className="flex items-center gap-3">
          <ProgramIcon iconId={program.icon_id} name={name} />
          <div className="min-w-0">
            <Link
              to={`/programs/${id}`}
              className="text-label text-primary underline underline-offset-4 hover:text-primary-hover"
            >
              <bdi>{name}</bdi>
            </Link>
            <p className="text-caption text-muted">{typeNames[type]}</p>
          </div>
        </div>
      </td>
      <td role="cell" className={`order-4 mt-2 min-w-0 lg:mt-0 ${cellClass}`}>
        <span aria-hidden="true" className="text-muted lg:hidden">
          등록자{" "}
        </span>
        <bdi>{owner.name}</bdi>
        <span aria-hidden="true" className="text-muted lg:hidden">
          {" "}
          ·
        </span>
      </td>
      <td role="cell" className={`order-2 mt-3 lg:mt-0 ${cellClass}`}>
        <div className="flex flex-col items-start gap-1.5">
          <StatusBadge status={status} />
          {/* 저장소 변경은 소유자가 할 일이라 여기에는 두지 않는다. */}
          {program.alerts?.site_down && <Badge tone="danger">접속 장애</Badge>}
        </div>
      </td>
      {/* 너비를 차지해 등록자가 다음 줄에서 시작하게 한다. */}
      <td
        role="cell"
        className={`order-3 mt-3 min-w-0 flex-1 basis-[calc(100%-7rem)] lg:mt-0 ${cellClass}`}
      >
        <div className="flex flex-wrap gap-2">
          <VisibilityBadge visibility={visibility} />
          {owner.suspended && <SuspendedOwnerBadge />}
        </div>
      </td>
      <td role="cell" className={`order-5 mt-2 text-muted lg:mt-0 lg:text-ink ${cellClass}`}>
        {formatDate(updated_at)}
        <span className="lg:hidden"> 수정</span>
      </td>
      <td role="cell" className={`order-6 mt-3 basis-full lg:mt-0 ${cellClass}`}>
        {/* 좁은 화면에서는 잘못 누르지 않게 떨어뜨린다. */}
        <div className="flex flex-col gap-6 md:flex-row md:gap-2">
          <Link
            to={`/programs/${id}/edit`}
            aria-label={`${name} 수정`}
            className={buttonClass("secondary")}
          >
            수정
          </Link>
          <button
            type="button"
            data-id={id}
            aria-label={`${name} 삭제`}
            className={buttonClass("danger")}
            onClick={onDelete}
          >
            삭제
          </button>
        </div>
      </td>
    </tr>
  );
}
