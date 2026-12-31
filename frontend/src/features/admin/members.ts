import { type QueryClient, queryOptions } from "@tanstack/react-query";

import { api } from "../../api/client";
import { ApiError, isNotFound, isOutcomeUnknown } from "../../api/errors";
import { assertSameMember, type Me } from "../auth/session";
import { MAX_QUERY, oneOf, parsePage, parseQuery } from "../programs/conditions";

export const memberStatuses = ["pending", "active", "suspended"] as const;
export type MemberStatus = (typeof memberStatuses)[number];

/** 가입을 거절한 회원도 `suspended`이며 정지한 회원과 구분되지 않는다. */
export const memberStatusNames: Record<MemberStatus, string> = {
  pending: "승인 대기",
  active: "활성",
  suspended: "정지",
};

/** 4단계 API 계약 3.1의 항목 */
export interface Member extends Pick<Me, "id" | "email" | "name" | "role" | "created_at"> {
  status: MemberStatus;
}

interface MemberPage {
  items: Member[];
  total: number;
  page: number;
  size: number;
}

/** 이름이 같은 회원을 구분하도록 이메일을 함께 쓴다. */
export const describeMember = ({ name, email }: Member) => `${name}(${email})`;

/** 목록의 조건. 주소 쿼리가 원본이고 이름은 API와 같다. */
export interface MemberConditions {
  q: string;
  status: MemberStatus | "";
  page: number;
}

export const noMemberConditions: MemberConditions = { q: "", status: "", page: 1 };

/** 틀린 값은 없는 것으로 본다. */
export const parseMemberConditions = (params: URLSearchParams): MemberConditions => ({
  q: parseQuery(params),
  status: oneOf(memberStatuses, params.get("status")),
  page: parsePage(params),
});

/** 주소와 API가 함께 쓰는 쿼리. 기본값은 뺀다. */
export function toMemberSearch({ q, status, page }: MemberConditions): string {
  const params = new URLSearchParams();
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  if (page > 1) params.set("page", String(page));
  return params.size > 0 ? `?${params}` : "";
}

export const membersPath = (conditions: MemberConditions) =>
  `/admin/members${toMemberSearch(conditions)}`;

const USERS = "/api/admin/users";
export const membersKey = ["admin-users"];
const memberListKey = [...membersKey, "list"];

export const membersQuery = (conditions: MemberConditions) => {
  const search = toMemberSearch(conditions);
  return queryOptions({
    queryKey: [...memberListKey, search],
    queryFn: ({ signal }) => api.get<MemberPage>(`${USERS}${search}`, signal),
  });
};

export const pendingCountQuery = queryOptions({
  queryKey: [...membersKey, "pending-count"],
  queryFn: ({ signal }) => api.get<MemberPage>(`${USERS}?status=pending&size=1`, signal),
  select: ({ total }) => total,
});

export const memberCountQuery = queryOptions({
  queryKey: [...membersKey, "count"],
  queryFn: ({ signal }) => api.get<MemberPage>(`${USERS}?size=1`, signal),
  select: ({ total }) => total,
});

/** 바뀐 상태를 받아 둔 목록에 바로 반영한다. 목록을 다시 부르는 일은 따로 한다. */
export function storeMember(queryClient: QueryClient, member: Member) {
  queryClient.setQueriesData<MemberPage>(
    { queryKey: memberListKey },
    (list) =>
      list && {
        ...list,
        items: list.items.map((item) => (item.id === member.id ? member : item)),
      },
  );
}

const userPath = (id: string) => `${USERS}/${encodeURIComponent(id)}` as const;

/** 상태를 바꾸는 요청의 응답을 잃었고, 바뀌었는지도 확인하지 못했다. 처음 오류는 `cause`에 있다. */
export class UnconfirmedError extends Error {}

/** 회원 한 명을 주는 API가 없어 이메일로 찾고 ID를 비교한다. */
async function findMember({ id, email }: Member): Promise<Member | undefined> {
  const q = [...email].slice(0, MAX_QUERY).join("");
  const { items } = await api.get<MemberPage>(`${USERS}?${new URLSearchParams({ q, size: "100" })}`);
  return items.find((item) => item.id === id);
}

/** 바뀐 회원을 준다. 없는 회원이면 `undefined`다. */
export async function changeMemberStatus(
  queryClient: QueryClient,
  adminId: string,
  member: Member,
  status: "active" | "suspended",
): Promise<Member | undefined> {
  await assertSameMember(queryClient, adminId);
  try {
    return await api.patch<Member>(userPath(member.id), { status });
  } catch (error) {
    if (isNotFound(error)) return undefined;
    if (!isOutcomeUnknown(error)) throw error;
    // 응답만 잃고 바뀌었을 수 있다.
    let found: Member | undefined;
    try {
      found = await findMember(member);
    } catch (reason) {
      // 그사이 로그인이 끝났으면 로그인 화면으로 가야 한다.
      if (reason instanceof ApiError && reason.code === "UNAUTHENTICATED") throw reason;
    }
    if (!found) throw new UnconfirmedError(undefined, { cause: error });
    if (found.status === status) return found;
    throw error;
  }
}

/** 비밀 값이다. 화면의 상태에만 두고 캐시, 주소, 저장소, 로그에 넣지 않는다. */
export interface ResetLink {
  url: string;
  expires_at: string;
}

export async function createResetLink(
  queryClient: QueryClient,
  adminId: string,
  member: Member,
): Promise<ResetLink | undefined> {
  await assertSameMember(queryClient, adminId);
  try {
    return await api.post<ResetLink>(`${userPath(member.id)}/reset-link`);
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}
