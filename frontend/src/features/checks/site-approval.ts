import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";

import { api } from "../../api/client";
import { ApiError, isNotFound } from "../../api/errors";
import { assertSameMember, MemberChangedError } from "../auth/session";
import {
  fetchProgram,
  type Program,
  programPath,
  programQuery,
  type SiteApproval,
  type SiteCheck,
  storeSavedProgram,
} from "../programs/program";
import { refreshAlerts } from "./alerts";

/** 관리자가 화면에서 확인한 값 */
export type SiteTarget = Pick<SiteApproval, "website_url" | "ip">;

const approvalPath = (programId: string) =>
  `${programPath(programId)}/site-check/approval` as const;

/** 막힌 까닭이 사내 주소일 때만 관리자가 허용할 수 있다. 링크 로컬 같은 주소는 허용할 수 없다. */
export const isInternalBlocked = ({ state, error_code }: SiteCheck) =>
  state === "blocked" && error_code === "ADDRESS_INTERNAL";

const isApproved = ({ site_check }: Program, { website_url, ip }: SiteTarget) =>
  site_check?.approval?.approved === true &&
  site_check.approval.website_url === website_url &&
  site_check.approval.ip === ip;

/** 저장하기 전에 시작한 조회가 나중에 끝나 옛 상태로 되돌리지 않게 한다. */
async function store(queryClient: QueryClient, memberId: string, program: Program) {
  await queryClient.cancelQueries({ queryKey: programQuery(program.id).queryKey });
  storeSavedProgram(queryClient, memberId, program);
  refreshAlerts(queryClient);
}

/** 버튼 가까이에 보일 오류. `key`는 새 오류마다 다르다. 볼 수 없게 됐으면 상세가 404 화면으로 바뀐다. */
const failureOf = ({ error, submittedAt }: { error: unknown; submittedAt: number }) =>
  error === null || isNotFound(error) || error instanceof MemberChangedError
    ? undefined
    : { key: submittedAt, error };

/**
 * 사내 주소의 점검을 허용한다 (6단계 API 계약 6.2). 결과는 허용했는지다.
 * 그사이 주소나 IP가 바뀌었으면 허용하지 않고 새 내용을 불러온다.
 */
export function useSiteApproval(memberId: string, program: Program) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async (target: SiteTarget): Promise<{ approved: boolean }> => {
      await assertSameMember(queryClient, memberId);
      let latest: Program;
      try {
        const site_check = await api.put<SiteCheck>(approvalPath(program.id), {
          website_url: target.website_url,
          ip: target.ip,
        });
        const current = queryClient.getQueryData(programQuery(program.id).queryKey) ?? program;
        await store(queryClient, memberId, { ...current, site_check });
        return { approved: true };
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== "EDIT_CONFLICT") throw error;
        latest = await fetchProgram(queryClient, program.id);
      }
      await store(queryClient, memberId, latest);
      // 앞선 허용이 됐는데 응답만 잃은 것이다.
      return { approved: isApproved(latest, target) };
    },
    onError: (error) => {
      if (isNotFound(error)) {
        void queryClient.invalidateQueries({ queryKey: programQuery(program.id).queryKey });
      }
    },
  });
  return { ...mutation, failure: failureOf(mutation) };
}

/** 허용을 취소하고 상세를 다시 부른다. 이미 취소됐어도 성공이므로 실패하면 다시 눌러도 안전하다. */
export function useSiteApprovalRemoval(memberId: string, programId: string) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: async () => {
      await assertSameMember(queryClient, memberId);
      await api.delete(approvalPath(programId));
      await store(queryClient, memberId, await fetchProgram(queryClient, programId));
    },
    onError: (error) => {
      if (isNotFound(error)) {
        void queryClient.invalidateQueries({ queryKey: programQuery(programId).queryKey });
      }
    },
  });
  return { ...mutation, failure: failureOf(mutation) };
}
