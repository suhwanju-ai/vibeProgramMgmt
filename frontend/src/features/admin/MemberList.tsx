import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useNavigate, useSearchParams } from "react-router";

import { buttonClass, textLinkClass } from "../../components/button-class";
import { isPlainClick, Pagination } from "../../components/Pagination";
import { RegionError } from "../../components/RegionError";
import { SelectField } from "../../components/SelectField";
import { NoticeRegion } from "../../components/StatusNotice";
import { TextField } from "../../components/TextField";
import { useLastPage } from "../../components/use-last-page";
import { useListNotice } from "../../components/use-list-notice";
import { useSlow } from "../../components/use-slow";
import { useSearchText } from "../programs/use-search-text";
import {
  type Member,
  type MemberConditions,
  type MemberStatus,
  membersKey,
  membersPath,
  membersQuery,
  noMemberConditions,
  parseMemberConditions,
  pendingCountQuery,
  toMemberSearch,
} from "./members";
import { MemberStatusDialog } from "./MemberStatusDialog";
import { type MemberAction, MemberTable } from "./MemberTable";
import { ResetLinkDialog } from "./ResetLinkDialog";

const goneMessage = { message: "찾을 수 없는 회원입니다.", tone: "info" } as const;

/** 승인 대기 안내, 검색과 상태, 결과, 회원, 쪽 이동 (4단계 UX 스펙 3장) */
export function MemberList({ adminId }: { adminId: string }) {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const conditions = useMemo(() => parseMemberConditions(searchParams), [searchParams]);
  const { q, status } = conditions;
  const resultRef = useRef<HTMLParagraphElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [target, setTarget] = useState<{ action: MemberAction; member: Member }>();

  const query = useQuery({ ...membersQuery(conditions), placeholderData: keepPreviousData });
  const { data, isPending, isError, isPlaceholderData } = query;
  const slow = useSlow(isPending || isPlaceholderData || (isError && query.isFetching));
  const { data: pendingCount = 0 } = useQuery(pendingCountQuery);

  const notice = useListNotice(toMemberSearch({ ...conditions, page: 1 }));
  const { leaving, markRemoved } = useLastPage(data, isPlaceholderData, (page) => {
    void navigate(membersPath({ ...conditions, page }), {
      replace: true,
      preventScrollReset: true,
    });
  });

  // 옮긴 주소가 화면에 반영되기 전에 또 바꿔도(검색 직후의 상태 선택) 앞의 변경을 잃지 않게 한다.
  const latest = useRef(conditions);
  useEffect(() => {
    latest.current = conditions;
  }, [conditions]);

  function change(patch: Partial<MemberConditions>, { replace = false } = {}) {
    notice.clear();
    latest.current = { ...latest.current, page: 1, ...patch };
    void navigate(membersPath(latest.current), { replace, preventScrollReset: true });
  }
  const search = useSearchText(q, (next) => change({ q: next }, { replace: true }));

  const focusResult = () => resultRef.current?.focus({ preventScroll: true });
  /** 링크를 그냥 누르면 직접 옮기고 결과 수로 간다. 새 탭으로 여는 동작은 브라우저에 맡긴다. */
  function follow(event: MouseEvent, patch: Partial<MemberConditions>) {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    if (patch.q === "") search.clear();
    change(patch);
    focusResult();
    resultRef.current?.scrollIntoView({ block: "start" });
  }

  function findInRow(id: string, action: MemberAction | "name") {
    return [...(tableRef.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [])].find(
      ({ dataset }) => dataset.id === id && dataset.action === action,
    );
  }

  function closeDialog({ action, member }: NonNullable<typeof target>) {
    // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
    flushSync(() => setTarget(undefined));
    // 그사이 목록이 바뀌어 버튼이 사라졌을 수 있다.
    const place = findInRow(member.id, action) ?? findInRow(member.id, "name");
    (place ?? resultRef.current)?.focus();
  }

  function finish(message: Parameters<typeof notice.show>[0], changed?: Member) {
    flushSync(() => {
      setTarget(undefined);
      notice.show(message);
    });
    markRemoved();
    // 조건에서 빠질 줄이면 알림으로 간다. 저절로 다음 사람의 버튼으로 가지 않는다.
    const stays = changed && (!status || status === changed.status);
    const name = stays && findInRow(changed.id, "name");
    if (name) name.focus();
    else notice.focus();
  }

  function finishGone() {
    void queryClient.invalidateQueries({ queryKey: membersKey });
    finish(goneMessage);
  }

  function describeResult(): string {
    if (slow) return "불러오는 중…";
    if (!data || leaving) return "";
    if (data.items.length > 0) return `회원 ${data.total.toLocaleString("ko-KR")}명`;
    if (data.total > 0) return "이 쪽에는 회원이 없습니다.";
    if (status === "pending" && !q) return "승인을 기다리는 회원이 없습니다.";
    return "조건에 맞는 회원이 없습니다.";
  }

  function emptyAction(total: number) {
    if (total > 0) {
      return (
        <Link
          to={membersPath({ ...conditions, page: 1 })}
          className={buttonClass("secondary")}
          onClick={(event) => follow(event, { page: 1 })}
        >
          첫 쪽으로
        </Link>
      );
    }
    return (
      <button
        type="button"
        className={buttonClass("secondary")}
        onClick={() => {
          focusResult();
          search.clear();
          change(noMemberConditions);
        }}
      >
        {status === "pending" && !q ? "모든 회원 보기" : "조건 모두 지우기"}
      </button>
    );
  }

  const pendingOnly = { ...noMemberConditions, status: "pending" as const };
  const onlyPending = status === "pending" && !q;

  return (
    <div className="flex flex-col gap-4">
      {pendingCount > 0 && !onlyPending && (
        <p className="flex flex-col items-start md:flex-row md:items-center md:gap-3">
          승인을 기다리는 회원이 {pendingCount.toLocaleString("ko-KR")}명 있습니다.
          <Link
            to={membersPath(pendingOnly)}
            className={textLinkClass}
            onClick={(event) => follow(event, pendingOnly)}
          >
            승인 대기만 보기
          </Link>
        </p>
      )}
      <form
        role="search"
        noValidate
        className="flex flex-col gap-3 md:max-w-settings md:flex-row md:items-start"
        onSubmit={(event) => {
          event.preventDefault();
          search.search();
        }}
      >
        <div className="md:flex-1">
          <TextField
            type="search"
            label="이름 또는 이메일 검색"
            enterKeyHint="search"
            autoComplete="off"
            {...search.inputProps}
          />
        </div>
        <div className="md:w-56">
          <SelectField
            label="상태"
            value={status}
            onChange={(event) => change({ status: event.target.value as MemberStatus | "" })}
          >
            <option value="">모든 상태</option>
            <option value="pending">승인 대기</option>
            <option value="active">활성</option>
            <option value="suspended">정지 (가입 거절 포함)</option>
          </SelectField>
        </div>
      </form>
      <div className="flex flex-col gap-2">
        <NoticeRegion notice={notice.notice} ref={notice.ref} />
        <p
          ref={resultRef}
          role="status"
          tabIndex={-1}
          className="min-h-6 scroll-mt-4 text-label"
        >
          {describeResult()}
        </p>
      </div>
      {isPending && (
        <div
          aria-hidden="true"
          className="divide-y divide-line rounded-panel border border-line bg-surface"
        >
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-36 lg:h-17" />
          ))}
        </div>
      )}
      {!data && isError && (
        <RegionError
          key={query.errorUpdateCount}
          error={query.error}
          onRetry={() => {
            focusResult();
            void query.refetch();
          }}
        />
      )}
      {data && !leaving && (
        <div aria-busy={isPlaceholderData} className="flex flex-col gap-6">
          {data.items.length > 0 ? (
            <MemberTable
              ref={tableRef}
              members={data.items}
              adminId={adminId}
              onAction={(action, member) => {
                notice.clear();
                setTarget({ action, member });
              }}
            />
          ) : (
            <div>{emptyAction(data.total)}</div>
          )}
          {data.items.length > 0 && data.total > data.size && (
            <Pagination
              page={data.page}
              pageCount={Math.ceil(data.total / data.size)}
              pathOf={(page) => membersPath({ ...conditions, page })}
              onLinkClick={(event, page) => follow(event, { page })}
            />
          )}
        </div>
      )}
      {target?.action === "reset-link" && (
        <ResetLinkDialog
          adminId={adminId}
          member={target.member}
          onClose={() => closeDialog(target)}
          onGone={finishGone}
        />
      )}
      {target && target.action !== "reset-link" && (
        <MemberStatusDialog
          adminId={adminId}
          member={target.member}
          action={target.action}
          onDone={(changed, message) => finish(changed ? { message } : goneMessage, changed)}
          onCancel={() => closeDialog(target)}
        />
      )}
    </div>
  );
}
