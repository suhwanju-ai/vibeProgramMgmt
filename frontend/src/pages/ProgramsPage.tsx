import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";

import { buttonClass } from "../components/button-class";
import { ErrorScreen } from "../components/ErrorScreen";
import { PageHeading } from "../components/PageHeading";
import { isPlainClick, Pagination } from "../components/Pagination";
import { RegionError } from "../components/RegionError";
import { StatusNotice } from "../components/StatusNotice";
import { TextField } from "../components/TextField";
import { useSlow } from "../components/use-slow";
import { useRecheckMember, useSession } from "../features/auth/session";
import {
  addTag,
  type Conditions,
  noConditions,
  parseConditions,
  programsPath,
  toSearch,
} from "../features/programs/conditions";
import { programsQuery } from "../features/programs/program";
import { ProgramCard } from "../features/programs/ProgramCard";
import { AppliedConditions, ProgramFilters } from "../features/programs/ProgramFilters";
import { useSearchText } from "../features/programs/use-search-text";
import { usePageNotice } from "../page-notice";

function ProgramList({ isMember }: { isMember: boolean }) {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const conditions = useMemo(() => parseConditions(searchParams), [searchParams]);
  const resultRef = useRef<HTMLParagraphElement>(null);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [tagProblem, setTagProblem] = useState<string>();

  const query = useQuery({
    ...programsQuery(toSearch(conditions)),
    placeholderData: keepPreviousData,
  });
  const { data, isPending, isError, isPlaceholderData } = query;
  const slow = useSlow(isPending || isPlaceholderData || (isError && query.isFetching));

  // 옮긴 주소가 화면에 반영되기 전에 또 바꿔도(검색 직후의 필터 등) 앞의 변경을 잃지 않게 한다.
  const latest = useRef(conditions);
  useEffect(() => {
    latest.current = conditions;
  }, [conditions]);

  function change(patch: Partial<Conditions>, { replace = false } = {}) {
    setTagProblem(undefined);
    latest.current = { ...latest.current, page: 1, ...patch };
    void navigate(programsPath(latest.current), {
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
    return programsPath({ ...conditions, page: 1, ...("tags" in result ? result : {}) });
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

  const { q, type, status, category_id, tags } = conditions;
  const hasConditions = Boolean(q || type || status || category_id || tags.length > 0);

  function describeResult(): string {
    if (slow) return "불러오는 중…";
    if (!data) return "";
    if (data.items.length > 0) return `프로그램 ${data.total.toLocaleString("ko-KR")}개`;
    if (data.total > 0) return "이 쪽에는 프로그램이 없습니다.";
    if (hasConditions) return "조건에 맞는 프로그램이 없습니다.";
    return isMember ? "아직 등록된 프로그램이 없습니다." : "공개된 프로그램이 없습니다.";
  }

  function emptyAction(total: number) {
    if (total > 0) {
      return (
        <Link
          to={programsPath({ ...conditions, page: 1 })}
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
    return (
      <Link to={isMember ? "/programs/new" : "/login"} className={buttonClass("primary")}>
        {isMember ? "프로그램 등록" : "로그인"}
      </Link>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <form
        role="search"
        noValidate
        className="md:max-w-settings"
        onSubmit={(event) => {
          event.preventDefault();
          search.search();
        }}
      >
        <TextField
          type="search"
          label="이름 또는 한 줄 소개 검색"
          enterKeyHint="search"
          autoComplete="off"
          {...search.inputProps}
        />
      </form>
      <ProgramFilters
        conditions={conditions}
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        onChange={change}
        problem={tagProblem}
        onProblem={setTagProblem}
        tagInputRef={tagInputRef}
      />
      <AppliedConditions
        conditions={conditions}
        onChange={change}
        onClear={clearAll}
        onFocusLost={focusResult}
      />
      <p
        ref={resultRef}
        role="status"
        tabIndex={-1}
        className="min-h-6 scroll-mt-4 text-label"
      >
        {describeResult()}
      </p>
      {isPending && (
        <div aria-hidden="true" className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="h-60 rounded-panel border border-line bg-surface" />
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
      {data && (
        <div aria-busy={isPlaceholderData} className="flex flex-col gap-6">
          {data.items.length > 0 ? (
            <ul aria-label="프로그램" className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {data.items.map((program) => (
                <ProgramCard
                  key={program.id}
                  program={program}
                  showVisibility={isMember}
                  tagPath={tagPath}
                  onTagClick={onTagClick}
                />
              ))}
            </ul>
          ) : (
            <div>{emptyAction(data.total)}</div>
          )}
          {data.items.length > 0 && data.total > data.size && (
            <Pagination
              page={data.page}
              pageCount={Math.ceil(data.total / data.size)}
              pathOf={(page) => programsPath({ ...conditions, page })}
              onLinkClick={(event, page) => follow(event, { page })}
            />
          )}
        </div>
      )}
    </div>
  );
}

/** 프로그램 목록 (UX 스펙 4장). 방문자도 쓴다. */
export function ProgramsPage() {
  const { search } = useLocation();
  // 조건만 바꿔도 목록을 새로 부르므로, 그때마다 방문자용 결과가 온 것은 아닌지 확인한다.
  useRecheckMember(search);
  const session = useSession();
  const notice = usePageNotice();

  if (session.status === "loading") return null;
  // 방문자용 목록인지 회원용 목록인지 말할 수 없으므로 먼저 확인한다.
  if (session.status === "unknown") {
    return <ErrorScreen error={session.error} onRetry={session.retry} />;
  }
  const isMember = session.status === "member";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-4 md:flex-row md:flex-wrap md:items-center md:justify-between">
        <PageHeading screenName="프로그램">프로그램</PageHeading>
        {isMember ? (
          <Link to="/programs/new" className={buttonClass("primary")}>
            프로그램 등록
          </Link>
        ) : (
          <p className="text-muted md:basis-full">
            웹사이트, 로컬 프로그램, 앱을 찾아보세요. 로그인하면 회원 공개 프로그램도 볼 수
            있습니다.
          </p>
        )}
      </div>
      {notice && <StatusNotice tone={notice.tone}>{notice.message}</StatusNotice>}
      {/* 사람이 바뀌면 새로 만들어 이전 사람의 카드와 입력하던 글을 남기지 않는다. */}
      <ProgramList key={isMember ? session.me.id : "visitor"} isMember={isMember} />
    </div>
  );
}
