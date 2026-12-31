import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useNavigate, useSearchParams } from "react-router";

import { buttonClass } from "../../components/button-class";
import { isPlainClick, Pagination } from "../../components/Pagination";
import { RegionError } from "../../components/RegionError";
import { type Notice, NoticeRegion } from "../../components/StatusNotice";
import { SearchField } from "../../components/SearchField";
import { useAnnouncer } from "../../components/use-announcer";
import { useLastPage } from "../../components/use-last-page";
import { useListNotice } from "../../components/use-list-notice";
import { useRemovedFocus } from "../../components/use-removed-focus";
import { useSlow } from "../../components/use-slow";
import {
  addTag,
  type Attention,
  type Conditions,
  noConditions,
  parseConditions,
  programsPath,
  toSearch,
} from "./conditions";
import { DeleteListedProgram } from "./DeleteListedProgram";
import { favoriteMessages, type FavoriteResult } from "./favorites";
import { GoneAlert } from "./GoneAlert";
import { type ListScope, type ProgramItem, programsQuery } from "./program";
import { cardGridClass, CardPlaceholders, ProgramCard } from "./ProgramCard";
import { AppliedConditions, ProgramFilters } from "./ProgramFilters";
import { ProgramTable } from "./ProgramTable";
import type { DeletionOutcome } from "./use-program-deletion";
import { useSearchText } from "./use-search-text";

/** 알림 조건만 걸었는데 비었을 때 */
const noAttention: Record<Attention, string> = {
  site_down: "접속 장애인 프로그램이 없습니다.",
  repository_changed: "저장소가 바뀐 프로그램이 없습니다.",
  site_blocked: "허용을 기다리는 사내 주소가 없습니다.",
};

interface ProgramListProps {
  scope: ListScope;
  isMember: boolean;
  /** 프로그램 관리에서만. 목록에서 바로 지우는 관리자다. */
  adminId?: string;
  /** 프로그램 관리로 옮겨 오며 받은 알림. 다른 화면은 제목 아래에 직접 보여 준다. */
  initialNotice?: Notice;
}

/**
 * 검색, 조건, 결과 수, 카드나 표, 쪽 이동 (2단계 UX 스펙 4장, 9.1, 4단계 4장). 보는 사람이 바뀌면 새로 만들어야
 * 이전 사람의 카드가 남지 않는다.
 */
export function ProgramList({ scope, isMember, adminId, initialNotice }: ProgramListProps) {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const conditions = useMemo(
    () => parseConditions(searchParams, scope),
    [searchParams, scope],
  );
  const resultRef = useRef<HTMLParagraphElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const [deleting, setDeleting] = useState<ProgramItem>();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [tagProblem, setTagProblem] = useState<string>();

  const query = useQuery({
    ...programsQuery(scope, toSearch(conditions)),
    placeholderData: keepPreviousData,
  });
  const { data, isPending, isError, isPlaceholderData } = query;
  const slow = useSlow(isPending || isPlaceholderData || (isError && query.isFetching));

  const notice = useListNotice(toSearch({ ...conditions, page: 1 }), initialNotice);
  const { leaving, markRemoved } = useLastPage(data, isPlaceholderData, (page) => {
    void navigate(programsPath({ ...conditions, page }, scope), {
      replace: true,
      preventScrollReset: true,
    });
  });

  // 옮긴 주소가 화면에 반영되기 전에 또 바꿔도(검색 직후의 필터 등) 앞의 변경을 잃지 않게 한다.
  const latest = useRef(conditions);
  useEffect(() => {
    latest.current = conditions;
  }, [conditions]);

  function change(patch: Partial<Conditions>, { replace = false } = {}) {
    setTagProblem(undefined);
    notice.clear();
    latest.current = { ...latest.current, page: 1, ...patch };
    void navigate(programsPath(latest.current, scope), {
      replace,
      preventScrollReset: true,
    });
  }
  const search = useSearchText(conditions.q, (q) => change({ q }, { replace: true }));

  function clearAll() {
    search.clear();
    change({ ...noConditions, sort: latest.current.sort });
  }
  const focusResult = () => resultRef.current?.focus({ preventScroll: true });
  const focusProps = useRemovedFocus(data?.items, focusResult);

  const canFavorite = scope === "all" && isMember;
  const { announce, region } = useAnnouncer();
  function onFavorite(result: FavoriteResult) {
    if (result === "gone") {
      notice.show({ message: favoriteMessages.gone });
    } else {
      notice.clear();
      announce(favoriteMessages[result]);
    }
  }

  /** 링크를 그냥 누르면 직접 옮기고 결과 수로 간다. 새 탭으로 여는 동작은 브라우저에 맡긴다. */
  function follow(event: MouseEvent, patch: Partial<Conditions>) {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    change(patch);
    focusResult();
    resultRef.current?.scrollIntoView({ block: "start" });
  }

  function tagPath(tag: string) {
    const result = addTag(conditions.tags, tag);
    return programsPath(
      { ...conditions, page: 1, ...("tags" in result ? result : {}) },
      scope,
    );
  }
  function onTagClick(event: MouseEvent, tag: string) {
    const result = addTag(latest.current.tags, tag);
    if ("problem" in result) {
      event.preventDefault();
      // 접혀 있던 입력란이 나타나야 초점을 받을 수 있다.
      flushSync(() => {
        setTagProblem(result.problem);
        setFiltersOpen(true);
      });
      tagInputRef.current?.focus();
    } else {
      follow(event, result);
    }
  }

  function cancelDelete({ id }: ProgramItem) {
    // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
    flushSync(() => setDeleting(undefined));
    const button = [...(tableRef.current?.querySelectorAll("button") ?? [])].find(
      ({ dataset }) => dataset.id === id,
    );
    (button ?? resultRef.current)?.focus();
  }
  function finishDelete({ name }: ProgramItem, outcome: DeletionOutcome) {
    flushSync(() => {
      setDeleting(undefined);
      notice.show(
        outcome === "deleted"
          ? { message: `${name} 프로그램을 삭제했습니다.` }
          : { message: "이미 삭제된 프로그램입니다.", tone: "info" },
      );
    });
    markRemoved();
    notice.focus();
  }

  const { q, type, status, visibility, category_id, owner_id, attention, tags } = conditions;
  const hasOtherConditions = Boolean(
    q || type || status || visibility || category_id || tags.length > 0,
  );
  const hasConditions = hasOtherConditions || Boolean(owner_id || attention);

  function describeResult(): string {
    if (slow) return "불러오는 중…";
    if (!data || leaving) return "";
    if (data.items.length > 0) return `프로그램 ${data.total.toLocaleString("ko-KR")}개`;
    if (data.total > 0) return "이 쪽에는 프로그램이 없습니다.";
    if (attention && !owner_id && !hasOtherConditions) return noAttention[attention];
    if (owner_id && !attention && !hasOtherConditions) return "선택한 회원이 등록한 프로그램이 없습니다.";
    if (hasConditions) return "조건에 맞는 프로그램이 없습니다.";
    if (scope === "mine") return "아직 등록한 프로그램이 없습니다.";
    return isMember ? "아직 등록된 프로그램이 없습니다." : "공개된 프로그램이 없습니다.";
  }

  function emptyAction(total: number) {
    if (total > 0) {
      return (
        <Link
          to={programsPath({ ...conditions, page: 1 }, scope)}
          className={buttonClass("secondary")}
          onClick={(event) => follow(event, { page: 1 })}
        >
          첫 쪽으로
        </Link>
      );
    }
    if (hasConditions) {
      return (
        <button
          type="button"
          className={buttonClass("secondary")}
          onClick={() => {
            focusResult();
            clearAll();
          }}
        >
          조건 모두 지우기
        </button>
      );
    }
    if (scope === "admin") return null;
    return (
      <Link to={isMember ? "/programs/new" : "/login"} className={buttonClass("primary")}>
        {isMember ? "프로그램 등록" : "로그인"}
      </Link>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <ProgramFilters
        scope={scope}
        search={
          <form
            role="search"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              search.search();
            }}
          >
            <SearchField label="이름 또는 한 줄 소개 검색" {...search.inputProps} />
          </form>
        }
        conditions={conditions}
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        onChange={change}
        problem={tagProblem}
        onProblem={setTagProblem}
        tagInputRef={tagInputRef}
      />
      {scope === "admin" && (
        <p className="text-caption text-muted">
          등록자로 찾으려면{" "}
          <Link to="/admin/members" className="text-primary underline underline-offset-4">
            회원 관리
          </Link>
          에서 '프로그램 보기'를 누르세요.
        </p>
      )}
      <AppliedConditions
        conditions={conditions}
        // 이전 조건의 결과에는 다른 회원의 이름이 있을 수 있다.
        ownerName={isPlaceholderData ? undefined : data?.items[0]?.owner.name}
        onChange={change}
        onClear={clearAll}
        onFocusLost={focusResult}
      />
      <div className="flex flex-col gap-2">
        {scope === "admin" && <NoticeRegion notice={notice.notice} ref={notice.ref} />}
        {canFavorite && notice.notice && <GoneAlert>{notice.notice.message}</GoneAlert>}
        <p
          ref={resultRef}
          role="status"
          tabIndex={-1}
          className="min-h-6 scroll-mt-4 text-label"
        >
          {describeResult()}
        </p>
      </div>
      {isPending && scope === "admin" && (
        <div
          aria-hidden="true"
          className="divide-y divide-line rounded-panel border border-line bg-surface"
        >
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-44 lg:h-18" />
          ))}
        </div>
      )}
      {isPending && scope !== "admin" && <CardPlaceholders />}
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
          {data.items.length > 0 && scope === "admin" && (
            <ProgramTable
              ref={tableRef}
              programs={data.items}
              onDelete={(program) => {
                notice.clear();
                setDeleting(program);
              }}
            />
          )}
          {data.items.length > 0 && scope !== "admin" && (
            <ul aria-label="프로그램" className={cardGridClass} {...focusProps}>
              {data.items.map((program) => (
                <ProgramCard
                  key={program.id}
                  program={program}
                  showVisibility={isMember}
                  mine={scope === "mine"}
                  tagPath={tagPath}
                  onTagClick={onTagClick}
                  onFavorite={canFavorite ? onFavorite : undefined}
                />
              ))}
            </ul>
          )}
          {data.items.length === 0 && <div>{emptyAction(data.total)}</div>}
          {data.items.length > 0 && data.total > data.size && (
            <Pagination
              page={data.page}
              pageCount={Math.ceil(data.total / data.size)}
              pathOf={(page) => programsPath({ ...conditions, page }, scope)}
              onLinkClick={(event, page) => follow(event, { page })}
            />
          )}
        </div>
      )}
      {canFavorite && region}
      {deleting && adminId !== undefined && (
        <DeleteListedProgram
          key={deleting.id}
          adminId={adminId}
          program={deleting}
          onDone={(outcome) => finishDelete(deleting, outcome)}
          onCancel={() => cancelDelete(deleting)}
        />
      )}
    </div>
  );
}
