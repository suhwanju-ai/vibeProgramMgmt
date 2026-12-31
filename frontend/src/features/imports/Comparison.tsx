import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useNavigate } from "react-router";

import { ApiError, isOutcomeUnknown } from "../../api/errors";
import { buttonClass, textLinkClass } from "../../components/button-class";
import { Choice, FieldGroup } from "../../components/ChoiceGroup";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { FormAlert } from "../../components/FormAlert";
import { InlineAlert } from "../../components/InlineAlert";
import { RegionError } from "../../components/RegionError";
import { useSlow } from "../../components/use-slow";
import { setPageNotice } from "../../page-notice";
import { assertSameMember, MemberChangedError } from "../auth/session";
import { refreshAlerts } from "../checks/alerts";
import { DismissButton } from "../checks/DismissButton";
import { DISMISSED_MESSAGE, useDismissal } from "../checks/repository-check";
import { DuplicateAlert } from "../programs/DuplicateAlert";
import {
  describeLostProgram,
  fetchProgram,
  findDuplicates,
  needsPrivateSourceConfirm,
  type Program,
  storeSavedProgram,
  updateProgram,
  visibilityNames,
} from "../programs/program";
import { fieldLabels, fieldListWithParticle } from "../programs/program-form";
import { newVersionPath, newVersionState } from "../versions/versions";
import {
  changesOf,
  compareDraft,
  type CompareKey,
  type CompareSource,
  findChangedRows,
  findTypeBlock,
  isApplied,
  isReadme,
  keepSelectable,
  needsVersionMode,
  needsWebsiteUrl,
  type Selection,
  valuesToCompare,
} from "./compare";
import { CompareRow } from "./CompareRow";

/** 적용하는 동안 새 정리를 시작하지 않게 화면이 지켜본다. */
export const applyImportKey = (programId: string) => ["apply-import", programId];

/** `EDIT_CONFLICT`. 최신 내용을 받지 못했으면 `latest`가 없다. */
class ConflictError extends Error {
  readonly latest: Program | undefined;
  constructor(latest: Program | undefined, cause: unknown) {
    super("EDIT_CONFLICT", { cause });
    this.latest = latest;
  }
}

type VersionMode = "new" | "rename";

/** 새 버전으로 남기면 이름은 새 버전 화면이 보낸다. 지금 파일에 새 이름이 붙지 않게 한다. */
const keysToSend = ({ keys, versionMode }: ApplyRequest) =>
  versionMode === "new" ? keys.filter((key) => key !== "version") : keys;

interface ApplyRequest {
  keys: CompareKey[];
  /** 버전을 골랐을 때 새 버전으로 남길지. 그러면 버전은 빼고 적용한 뒤 새 버전 화면으로 간다. */
  versionMode: VersionMode | undefined;
  /** 같은 GitHub 주소를 써도 된다고 확인했는지 */
  duplicateConfirmed: boolean;
  /** 비공개 저장소의 내용을 더해도 된다고 확인했는지 */
  privateConfirmed: boolean;
}

const versionModes: { value: VersionMode; label: string; help: string }[] = [
  {
    value: "new",
    label: "새 버전으로 기록",
    help: "다른 항목을 적용한 뒤 새 버전 화면으로 갑니다. 지금 설치 파일은 이전 버전으로 보관됩니다.",
  },
  {
    value: "rename",
    label: "이름만 고치기",
    help: "지금 설치 파일에 새 이름이 붙습니다.",
  },
];

const hasFields = (error: unknown): error is ApiError =>
  error instanceof ApiError && ["VALIDATION_ERROR", "GITHUB_URL_INVALID"].includes(error.code);

/** 비교에 없는 항목의 오류는 알림에 그 문구를 보여 준다. */
function findAlert(error: unknown, rows: CompareKey[]): unknown {
  if (error === null || error instanceof MemberChangedError) return null;
  if (needsPrivateSourceConfirm(error) || findDuplicates(error)) return null;
  if (error instanceof ConflictError) return error.cause;
  if (!hasFields(error)) return describeLostProgram(error);
  const fields = Object.entries(error.fields);
  const others = fields.filter(([key]) => !(rows as string[]).includes(key));
  if (fields.length > 0 && others.length === 0) return null;
  return new ApiError({
    status: error.status,
    code: error.code,
    message: others.map(([, message]) => message).join(" ") || error.message,
  });
}

/** 비공개 저장소의 내용을 더하면 누가 보게 되는지. `private`이면 소유자가 아닌 관리자가 적용할 때다. */
function describePrivateSource(visibility: Program["visibility"]): string {
  if (visibility === "private") {
    return "이 프로그램은 비공개이지만 소유자는 볼 수 있습니다. 적용하면 내 GitHub 토큰으로 읽은 비공개 저장소에서 정리한 내용을 소유자도 볼 수 있습니다.";
  }
  const viewers = visibility === "public" ? "로그인하지 않은 사람도" : "로그인한 회원이";
  return `이 프로그램은 ${visibilityNames[visibility]}입니다. 적용하면 ${viewers} 비공개 저장소에서 정리한 내용을 볼 수 있습니다.`;
}

interface UnchangedResultProps {
  memberId: string;
  source: CompareSource;
  program: Program;
  locked: boolean;
}

/**
 * 달라진 항목이 없을 때 (6단계 UX 스펙 4.3). 적용할 것이 없어 저장소 변경 알림이 남으므로 여기서 넘기게 한다.
 * 빈 `PATCH`는 비공개 저장소의 공개 확인을 받게 하므로 쓰지 않는다.
 */
function UnchangedResult({ memberId, source, program, locked }: UnchangedResultProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const dismissal = useDismissal(memberId, program.id);
  const [check, setCheck] = useState(program.repository_check);
  const newerRef = useRef<HTMLParagraphElement>(null);
  const changed = !isReadme(source) && check?.state === "changed" ? check : undefined;
  // 정리를 시작한 뒤에 알아차린 커밋은 이 비교에 없을 수 있다. 보지 못한 변경을 넘기게 하지 않는다.
  const isNewer =
    changed !== undefined &&
    !isReadme(source) &&
    Date.parse(changed.changed_at) > Date.parse(source.created_at);
  const detailPath = `/programs/${program.id}`;

  function dismiss(changedAt: string) {
    dismissal.dismiss(changedAt, (result) => {
      if (result?.state === "changed") {
        // 누른 버튼이 사라진다.
        flushSync(() => setCheck(result));
        newerRef.current?.focus();
        return;
      }
      setPageNotice(queryClient, { memberId, message: DISMISSED_MESSAGE });
      void navigate(detailPath, { replace: true });
    });
  }

  return (
    <div className="flex flex-col gap-3">
      {changed &&
        (isNewer ? (
          <p ref={newerRef} tabIndex={-1}>
            이 정리를 시작한 뒤에 저장소가 또 바뀌었습니다. 다시 정리하면 새 변경까지 비교합니다.
          </p>
        ) : (
          <p>저장소는 바뀌었지만 프로그램 정보에서 달라진 것은 없습니다.</p>
        ))}
      <div className="flex flex-col gap-3 md:flex-row">
        {changed && !isNewer && program.is_owner && (
          <DismissButton
            dismissal={dismissal}
            variant="primary"
            blocked={locked}
            onClick={() => dismiss(changed.changed_at)}
          />
        )}
        <Link to={detailPath} className={buttonClass("secondary")}>
          프로그램으로 돌아가기
        </Link>
      </div>
      {dismissal.failure && (
        <InlineAlert key={dismissal.failure.key} error={dismissal.failure.error} />
      )}
    </div>
  );
}

interface ComparisonProps {
  memberId: string;
  source: CompareSource;
  /** 새 정리를 시작하는 중 */
  locked: boolean;
}

/** 끝난 뒤의 프로그램을 다시 읽어 비교한다. 읽지 못해도 정리를 다시 할 필요는 없다. */
export function Comparison({
  programId,
  ...props
}: ComparisonProps & { programId: string }) {
  const { source } = props;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { data, error, errorUpdatedAt, refetch } = useQuery({
    queryKey: ["program-to-compare", programId, source.id],
    queryFn: ({ client, signal }) => fetchProgram(client, programId, signal),
    // 저절로 바뀌면 남의 수정을 말없이 덮어쓰게 된다.
    staleTime: Infinity,
    gcTime: 0,
  });
  const slow = useSlow(!data && !error);

  if (data) return <CompareForm {...props} program={data} />;
  return (
    <section className="flex flex-col gap-4">
      <h2 ref={headingRef} tabIndex={-1} className="text-heading">
        지금 내용과 비교
      </h2>
      {error ? (
        <RegionError
          key={errorUpdatedAt}
          error={describeLostProgram(error)}
          onRetry={() => {
            // 누른 버튼이 사라진다.
            headingRef.current?.focus();
            void refetch();
          }}
        />
      ) : (
        <p role="status" className="min-h-6 text-muted">
          {slow && "불러오는 중…"}
        </p>
      )}
    </section>
  );
}

function CompareForm({
  memberId,
  source,
  locked,
  program: loaded,
}: ComparisonProps & { program: Program }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  /** 비교의 기준. 충돌했을 때만 최신 내용으로 바꾼다. */
  const [program, setProgram] = useState(loaded);
  const [selected, setSelected] = useState<Selection>(new Set());
  /** 충돌한 뒤 기존 값이 바뀐 항목. 충돌한 적이 없으면 없다. */
  const [justChanged, setJustChanged] = useState<CompareKey[]>();
  const [problem, setProblem] = useState<"nothing" | "website_url" | "version">();
  const [versionMode, setVersionMode] = useState<VersionMode>();
  /** 종류를 고르거나 풀어 비교 항목이 바뀐 것 */
  const [rowChange, setRowChange] = useState("");
  const [asksType, setAsksType] = useState(false);
  const [privateQuestion, setPrivateQuestion] = useState<ApplyRequest>();

  const headingRef = useRef<HTMLHeadingElement>(null);
  const conflictRef = useRef<HTMLParagraphElement>(null);
  const versionModeRef = useRef<HTMLDivElement>(null);
  const applyRef = useRef<HTMLButtonElement>(null);
  const checkboxes = useRef(new Map<CompareKey, HTMLInputElement>());
  /** 다시 그리기 전에 연달아 눌러도 한 번만 보낸다. 적용한 뒤에는 옮길 때까지 풀지 않는다. */
  const sending = useRef(false);

  // 이 화면에는 다른 입력이 없으므로 결과로 바로 옮긴다.
  useEffect(() => headingRef.current?.focus(), []);

  const mutation = useMutation({
    mutationKey: applyImportKey(program.id),
    mutationFn: async (request: ApplyRequest): Promise<Program> => {
      const { duplicateConfirmed, privateConfirmed } = request;
      const keys = keysToSend(request);
      await assertSameMember(queryClient, memberId);
      try {
        return await updateProgram(program.id, {
          ...changesOf(program, source, keys),
          ...(duplicateConfirmed && { confirm_duplicate: true as const }),
          ...(privateConfirmed && { confirm_private_source: true as const }),
          // README 초안은 서버에 작업이 없다.
          ...(!isReadme(source) && { import_job_id: source.id }),
          expected_updated_at: program.updated_at,
        });
      } catch (error) {
        const isConflict = error instanceof ApiError && error.code === "EDIT_CONFLICT";
        if (!isConflict && !isOutcomeUnknown(error)) throw error;
        let latest: Program;
        try {
          latest = await fetchProgram(queryClient, program.id);
        } catch (reason) {
          if (!isConflict) throw error;
          throw isOutcomeUnknown(reason) ? new ConflictError(undefined, error) : reason;
        }
        // 적용됐는데 응답만 잃은 것이다. 바꾼 값이 없으면 알 수 없으므로 다시 보내게 한다.
        if (keys.length > 0 && isApplied(latest, source, keys)) return latest;
        throw isConflict ? new ConflictError(latest, error) : error;
      }
    },
    onSuccess: (result) => {
      storeSavedProgram(queryClient, memberId, result);
      // 정리한 커밋까지 확인한 것으로 보므로 저장소 변경이 사라질 수 있다.
      refreshAlerts(queryClient);
    },
  });
  const pending = mutation.isPending || mutation.isSuccess;
  const blocked = pending || locked;

  const { rows, untouched, erased } = compareDraft(program, source, selected);
  const { saved, drafted } = valuesToCompare(program, source);
  const typeBlock = findTypeBlock(program, source);
  const asksVersion = selected.has("version") && needsVersionMode(program);
  const makesVersion = asksVersion && versionMode === "new";
  const editPath = `/programs/${program.id}/edit`;

  function focusRow(key: CompareKey | undefined) {
    if (key) checkboxes.current.get(key)?.focus();
  }

  function select(next: Selection) {
    setSelected(next);
    // 풀었다가 다시 고르면 새로 정한다.
    if (!next.has("version")) setVersionMode(undefined);
    setProblem(undefined);
    // 앞의 안내와 확인은 고치기 전의 선택에 관한 것이다.
    if (!mutation.isPending) mutation.reset();
  }

  function toggle(key: CompareKey) {
    if (blocked) return;
    const next = new Set(selected);
    if (!next.delete(key)) next.add(key);
    const kept = keepSelectable(program, source, next);
    const after = compareDraft(program, source, kept).rows;
    const added = after.filter((row) => !rows.includes(row));
    const removed = rows.filter((row) => !after.includes(row));
    const particles = ["을", "를"] as const;
    setRowChange(
      [
        added.length > 0 && `${fieldListWithParticle(added, particles)} 비교에 더했습니다.`,
        removed.length > 0 && `${fieldListWithParticle(removed, particles)} 비교에서 뺐습니다.`,
      ]
        .filter(Boolean)
        .join(" "),
    );
    select(kept);
  }

  function send(request: ApplyRequest) {
    if (sending.current || locked) return;
    sending.current = true;
    // 누른 버튼이나 체크 상자가 사라지거나 막혀도 초점을 잃지 않게 한다.
    applyRef.current?.focus();
    mutation.mutate(request, {
      onSuccess: (result) => {
        if (request.versionMode === "new") {
          const count = keysToSend(request).length;
          setPageNotice(queryClient, {
            memberId,
            message: `${count > 0 ? `고른 항목 ${count}개를 적용했습니다. ` : ""}이어서 새 버전을 만들어 주세요.`,
          });
          void navigate(newVersionPath(result.id), {
            replace: true,
            state: newVersionState(drafted.version ?? ""),
          });
          return;
        }
        setPageNotice(queryClient, {
          memberId,
          message: `고른 항목 ${request.keys.length}개를 적용했습니다.`,
        });
        void navigate(`/programs/${result.id}`, { replace: true });
      },
      onError: (error) => {
        sending.current = false;
        if (needsPrivateSourceConfirm(error)) setPrivateQuestion(request);
        else if (error instanceof ConflictError && error.latest) rebase(error.latest);
      },
    });
  }

  /** 최신 내용으로 비교를 새로 만든다. 저절로 다시 보내지 않는다. */
  function rebase(latest: Program) {
    const changed = findChangedRows(program, latest);
    const kept = keepSelectable(
      latest,
      source,
      new Set([...selected].filter((key) => !changed.includes(key))),
    );
    flushSync(() => {
      setProgram(latest);
      setSelected(kept);
      if (!kept.has("version")) setVersionMode(undefined);
      setJustChanged(changed);
      setRowChange("");
      mutation.reset();
    });
    conflictRef.current?.focus();
  }

  function apply() {
    if (blocked || sending.current) return;
    const keys = rows.filter((key) => selected.has(key));
    const issue =
      keys.length === 0
        ? "nothing"
        : needsWebsiteUrl(program, source, selected)
          ? "website_url"
          : asksVersion && !versionMode
            ? "version"
            : undefined;
    // 오류가 설명으로 읽히도록 그린 뒤에 초점을 옮긴다.
    flushSync(() => {
      setProblem(issue);
      if (issue) mutation.reset();
    });
    if (issue === "nothing") {
      focusRow(rows.find((key) => !(key === "type" && typeBlock)));
    } else if (issue === "version") {
      versionModeRef.current?.querySelector("input")?.focus();
    } else if (issue) {
      focusRow(issue);
    } else if (selected.has("type") && erased.length > 0) {
      setAsksType(true);
    } else {
      sendSelected();
    }
  }

  function sendSelected() {
    send({
      keys: rows.filter((key) => selected.has(key)),
      versionMode: asksVersion ? versionMode : undefined,
      duplicateConfirmed: false,
      privateConfirmed: false,
    });
  }

  function closeTypeDialog() {
    // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
    flushSync(() => setAsksType(false));
    applyRef.current?.focus();
  }

  function closePrivateDialog() {
    flushSync(() => setPrivateQuestion(undefined));
    applyRef.current?.focus();
  }

  const { error } = mutation;
  const duplicates = findDuplicates(error);
  const alert = findAlert(error, rows);

  // 보내는 동안 막힌 체크 상자가 풀린 뒤에 옮긴다. 알림이 함께 나오면 초점은 알림이 받는다.
  const invalidRow =
    alert === null && hasFields(error) ? rows.find((key) => error.fields[key]) : undefined;
  useEffect(() => {
    if (invalidRow) checkboxes.current.get(invalidRow)?.focus();
  }, [invalidRow, error]);

  function errorOf(key: CompareKey): string | undefined {
    if (key === "website_url" && problem === "website_url") {
      return "웹사이트로 바꾸려면 접속 주소도 함께 골라 주세요.";
    }
    return hasFields(error) ? error.fields[key] : undefined;
  }

  return (
    <section className="flex max-w-240 flex-col gap-4">
      <h2 ref={headingRef} tabIndex={-1} className="text-heading">
        {rows.length > 0 ? `달라진 항목 ${rows.length}개` : "달라진 항목이 없습니다."}
      </h2>
      {justChanged && (
        <p
          ref={conflictRef}
          role="alert"
          tabIndex={-1}
          className="rounded-control border border-warning bg-warning-bg p-4 text-warning"
        >
          그 사이에 다른 곳에서 내용이 바뀌었습니다. 새 비교를 확인한 뒤 다시 적용해 주세요.
        </p>
      )}
      {duplicates && (
        <DuplicateAlert
          key={mutation.submittedAt}
          programs={duplicates}
          editing
          confirmLabel="그래도 적용"
          fixLabel="GitHub 주소는 바꾸지 않기"
          onConfirm={() => send({ ...mutation.variables!, duplicateConfirmed: true })}
          onFix={() => {
            const next = new Set(selected);
            next.delete("github_url");
            flushSync(() => select(next));
            focusRow("github_url");
          }}
        />
      )}
      {alert !== null && (
        <FormAlert key={mutation.submittedAt} error={alert}>
          {error instanceof ConflictError && (
            <p className="mt-2">
              최신 내용을 불러오지 못했습니다. 고른 항목은 그대로 있습니다. 다시 적용해 주세요.
            </p>
          )}
        </FormAlert>
      )}
      {isReadme(source) && program.repository_check?.state === "changed" && (
        <p>
          README.md로 정리하면 저장소 변경 알림은 남습니다.
          {program.is_owner && " 프로그램 상세에서 넘길 수 있습니다."}
        </p>
      )}
      {rows.length > 0 && (
        <p>바꿀 항목을 골라 주세요. 고르지 않은 항목은 그대로 둡니다.</p>
      )}
      <p role="status" className="sr-only">
        {rowChange}
      </p>
      {rows.map((key) => (
        <CompareRow
          key={key}
          name={key}
          saved={saved}
          drafted={drafted}
          checked={selected.has(key)}
          disabled={blocked || (key === "type" && typeBlock !== undefined)}
          justChanged={justChanged?.includes(key) ?? false}
          error={errorOf(key)}
          onChange={() => toggle(key)}
          checkboxRef={(element) => {
            if (element) checkboxes.current.set(key, element);
            else checkboxes.current.delete(key);
          }}
          note={
            key === "type"
              ? (typeBlock ??
                (selected.has("type") &&
                  erased.length > 0 &&
                  `적용하면 ${fieldListWithParticle(erased)} 지워집니다.`))
              : key === "github_url" && "저장소 이름이 바뀌었거나 저장된 주소가 수정되었을 수 있습니다."
          }
          action={
            key === "type" &&
            typeBlock && (
              <Link to={editPath} className={textLinkClass}>
                수정 화면으로
              </Link>
            )
          }
        >
          {key === "version" && asksVersion && (
            <div ref={versionModeRef}>
              <FieldGroup
                legend="버전을 어떻게 바꿀까요?"
                required
                radio
                error={
                  problem === "version" ? "버전을 어떻게 바꿀지 골라 주세요." : undefined
                }
              >
                {versionModes.map(({ value, label, help }) => (
                  <Choice
                    key={value}
                    type="radio"
                    name="version_mode"
                    value={value}
                    label={label}
                    help={help}
                    checked={versionMode === value}
                    disabled={blocked}
                    onChange={() => {
                      setVersionMode(value);
                      setProblem(undefined);
                      // 앞의 안내와 확인은 고치기 전의 선택에 관한 것이다.
                      if (!mutation.isPending) mutation.reset();
                    }}
                  />
                ))}
              </FieldGroup>
            </div>
          )}
        </CompareRow>
      ))}
      {untouched.length > 0 && (
        <p className="text-muted">
          {isReadme(source) ? "README" : "저장소"}에서 확인하지 못해 그대로 두는 항목:{" "}
          {untouched.map((key) => fieldLabels[key]).join(", ")}
        </p>
      )}
      {rows.length === 0 ? (
        <UnchangedResult
          memberId={memberId}
          source={source}
          program={program}
          locked={locked}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <p>{selected.size}개를 골랐습니다.</p>
          <p role="status" className={problem === "nothing" ? "text-danger" : "sr-only"}>
            {problem === "nothing" && "바꿀 항목을 골라 주세요."}
            {pending && "적용 중…"}
          </p>
          <div className="flex flex-col gap-3 md:flex-row">
            <button
              ref={applyRef}
              type="button"
              aria-disabled={blocked}
              className={`${buttonClass("primary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
              onClick={apply}
            >
              {pending ? "적용 중…" : makesVersion ? "적용하고 새 버전 만들기" : "고른 항목 적용"}
            </button>
            <Link to={`/programs/${program.id}`} className={buttonClass("secondary")}>
              적용하지 않고 돌아가기
            </Link>
          </div>
        </div>
      )}
      {asksType && (
        <ConfirmDialog
          title="종류를 바꿔 적용할까요?"
          description={`${fieldListWithParticle(erased)} 지워지며 되돌릴 수 없습니다.`}
          confirmLabel="바꿔서 적용"
          onConfirm={() => {
            closeTypeDialog();
            sendSelected();
          }}
          onCancel={closeTypeDialog}
        />
      )}
      {privateQuestion && (
        <ConfirmDialog
          title="비공개 저장소의 내용을 더할까요?"
          description={describePrivateSource(program.visibility)}
          confirmLabel="확인하고 적용"
          onConfirm={() => {
            closePrivateDialog();
            send({ ...privateQuestion, privateConfirmed: true });
          }}
          onCancel={() => {
            closePrivateDialog();
            mutation.reset();
          }}
        />
      )}
    </section>
  );
}
