import { type QueryClient, queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { api } from "../../api/client";
import { ApiError, isNotFound, isOutcomeUnknown } from "../../api/errors";
import { maxCharacters, requiredText } from "../auth/fields";
import { assertSameMember, isCurrentMember } from "../auth/session";
import { oneOf, parseId, parsePage } from "../programs/conditions";
import { programPath } from "../programs/program";

export const feedbackKinds = ["opinion", "improvement"] as const;
export const feedbackStatuses = ["open", "in_progress", "done", "declined"] as const;
const feedbackBoxes = ["received", "sent", "all"] as const;

export type FeedbackKind = (typeof feedbackKinds)[number];
export type FeedbackStatus = (typeof feedbackStatuses)[number];
/** 받은 의견, 보낸 의견, 전체(관리자만) */
export type FeedbackBox = (typeof feedbackBoxes)[number];

export const kindNames: Record<FeedbackKind, string> = {
  opinion: "의견",
  improvement: "개선 요청",
};
export const feedbackStatusNames: Record<FeedbackStatus, string> = {
  open: "접수",
  in_progress: "검토 중",
  done: "반영함",
  declined: "반영하지 않음",
};

/** 5단계 API 계약 4.1. `body`와 `reply`는 해석하지 않는 일반 글이다. */
export interface Feedback {
  id: string;
  program: { id: string; name: string };
  kind: FeedbackKind;
  body: string;
  status: FeedbackStatus;
  reply: string | null;
  author: { name: string };
  is_author: boolean;
  can_respond: boolean;
  can_delete: boolean;
  created_at: string;
  /** 상태나 답변이 바뀐 때. 바뀐 적이 없으면 `created_at`과 같다. */
  updated_at: string;
}

interface FeedbackPage {
  items: Feedback[];
  total: number;
  page: number;
  size: number;
}

/** 의견함의 조건. 주소 쿼리가 원본이고 이름은 API와 같다. */
export interface FeedbackConditions {
  box: FeedbackBox;
  status: FeedbackStatus | "";
  kind: FeedbackKind | "";
  program_id: string;
  page: number;
}

const noConditions: FeedbackConditions = {
  box: "received",
  status: "",
  kind: "",
  program_id: "",
  page: 1,
};

/** 틀린 값과, 관리자가 아닌 회원의 `전체`는 없는 것으로 본다. */
export function parseFeedbackConditions(
  params: URLSearchParams,
  isAdmin: boolean,
): FeedbackConditions {
  const box = oneOf(feedbackBoxes, params.get("box")) || "received";
  return {
    box: box === "all" && !isAdmin ? "received" : box,
    status: oneOf(feedbackStatuses, params.get("status")),
    kind: oneOf(feedbackKinds, params.get("kind")),
    program_id: parseId(params.get("program_id")),
    page: parsePage(params),
  };
}

/** 주소와 API가 함께 쓰는 쿼리. 기본값은 뺀다. */
export function toFeedbackSearch(conditions: Partial<FeedbackConditions>): string {
  const { box, status, kind, program_id, page } = { ...noConditions, ...conditions };
  const params = new URLSearchParams();
  if (box !== "received") params.set("box", box);
  if (status) params.set("status", status);
  if (kind) params.set("kind", kind);
  if (program_id) params.set("program_id", program_id);
  if (page > 1) params.set("page", String(page));
  return params.size > 0 ? `?${params}` : "";
}

export const feedbackPath = (conditions: Partial<FeedbackConditions> = {}) =>
  `/my/feedback${toFeedbackSearch(conditions)}`;

const FEEDBACK = "/api/feedback";
const feedbackKey = ["feedback"];
/** 의견을 담은 목록. 개수만 세는 조회와 나눈다. */
const listKey = [...feedbackKey, "list"];

export const feedbackListQuery = (conditions: FeedbackConditions) => {
  const search = toFeedbackSearch(conditions);
  return queryOptions({
    queryKey: [...listKey, conditions.box, search],
    queryFn: ({ signal }) => api.get<FeedbackPage>(`${FEEDBACK}${search}`, signal),
  });
};

/** 상세에 보이는 내가 남긴 의견의 수 */
const SHOWN_SENT = 3;

export const sentToProgramQuery = (programId: string) => {
  const search = toFeedbackSearch({ box: "sent", program_id: programId });
  return queryOptions({
    queryKey: [...listKey, "program", programId],
    queryFn: ({ signal }) =>
      api.get<FeedbackPage>(`${FEEDBACK}${search}&size=${SHOWN_SENT}`, signal),
  });
};

/** 한 프로그램이 받은 의견의 수. 소유자가 아닌 관리자는 `all`로 센다. */
export const programFeedbackCountQuery = (box: "received" | "all", programId: string) => {
  const search = toFeedbackSearch({ box, program_id: programId });
  return queryOptions({
    queryKey: [...feedbackKey, "count", box, programId],
    queryFn: ({ signal }) => api.get<FeedbackPage>(`${FEEDBACK}${search}&size=1`, signal),
    select: ({ total }) => total,
  });
};

/** 메뉴의 새 의견 수. 관리자도 본인 프로그램의 것만 센다. */
export const newFeedbackQuery = queryOptions({
  queryKey: [...feedbackKey, "new-count"],
  queryFn: ({ signal }) =>
    api.get<FeedbackPage>(`${FEEDBACK}?box=received&status=open&size=1`, signal),
  select: ({ total }) => total,
});

/** 열려 있는 목록과 수를 다시 부른다. 메뉴의 수도 들어 있다. */
export function refreshFeedback(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: feedbackKey });
}

function changeLists(queryClient: QueryClient, change: (page: FeedbackPage) => FeedbackPage) {
  queryClient.setQueriesData<FeedbackPage>(
    { queryKey: listKey },
    (page) => page && change(page),
  );
}

const TEXT_LIMIT = 2000;
export const TEXT_LIMIT_LABEL = TEXT_LIMIT.toLocaleString("ko-KR");

/** 서버와 같은 방법으로 다듬는다. 줄바꿈은 `\n`으로 맞춘다. */
export const cleanText = (value: string) =>
  value.replace(/\r\n?/g, "\n").trim().normalize("NFC");

/** 문구는 5단계 API 계약 4.2, 4.4와 같다. */
export const newFeedbackSchema = z.object({
  kind: z.enum(feedbackKinds, { error: "의견과 개선 요청 중 하나를 골라 주세요." }),
  body: requiredText("내용을 입력해 주세요.").check(maxCharacters(TEXT_LIMIT)),
});
export const responseSchema = z.object({
  status: z.enum(feedbackStatuses, { error: "상태를 골라 주세요." }),
  reply: z.string().trim().check(maxCharacters(TEXT_LIMIT)),
});
export type NewFeedback = z.infer<typeof newFeedbackSchema>;
export type ResponseValues = z.infer<typeof responseSchema>;

/** 보냈지만 답을 잃었고, 보내졌는지도 확인하지 못했다. 처음 오류는 `cause`에 있다. */
export class UnconfirmedFeedbackError extends Error {}

/** 답을 잃은 의견이 저장됐는지 찾는다. 보내기 전의 목록과 견줘 새로 생긴 것만 본다. */
async function findSent(
  queryClient: QueryClient,
  programId: string,
  { kind, body }: NewFeedback,
  before: FeedbackPage | undefined,
  cause: unknown,
): Promise<Feedback | undefined> {
  let after: FeedbackPage;
  try {
    after = await queryClient.fetchQuery({ ...sentToProgramQuery(programId), retry: false });
  } catch (reason) {
    // 그사이 로그인이 끝났으면 로그인 화면으로 가야 한다.
    if (reason instanceof ApiError && reason.code === "UNAUTHENTICATED") throw reason;
    throw new UnconfirmedFeedbackError(undefined, { cause });
  }
  const same = after.items.filter((item) => item.kind === kind && cleanText(item.body) === body);
  if (same.length === 0) return undefined;
  // 보내기 전의 목록을 모르면 전에 쓴 같은 글인지 가릴 수 없다.
  if (!before) throw new UnconfirmedFeedbackError(undefined, { cause });
  const latest = before.items[0]?.created_at ?? "";
  // 다른 것이 지워져 뒤에서 올라온 옛 의견은 새것이 아니다.
  return same.find(
    ({ id, created_at }) => created_at >= latest && before.items.every((old) => old.id !== id),
  );
}

export async function sendFeedback(
  queryClient: QueryClient,
  memberId: string,
  programId: string,
  values: NewFeedback,
): Promise<Feedback> {
  const input = { kind: values.kind, body: cleanText(values.body) };
  await assertSameMember(queryClient, memberId);
  const before = queryClient.getQueryData(sentToProgramQuery(programId).queryKey);
  try {
    return await api.post<Feedback>(`${programPath(programId)}/feedback`, input);
  } catch (error) {
    if (!isOutcomeUnknown(error)) throw error;
    const sent = await findSent(queryClient, programId, input, before, error);
    if (!sent) throw error;
    return sent;
  }
}

/** 보낸 의견을 상세의 목록 맨 앞에 더한다. */
export function storeSentFeedback(queryClient: QueryClient, memberId: string, sent: Feedback) {
  if (!isCurrentMember(queryClient, memberId)) return;
  queryClient.setQueryData(sentToProgramQuery(sent.program.id).queryKey, (page) =>
    page && page.items.every(({ id }) => id !== sent.id)
      ? {
          ...page,
          items: [sent, ...page.items].slice(0, SHOWN_SENT),
          total: page.total + 1,
        }
      : page,
  );
  refreshFeedback(queryClient);
}

/** 바꿀 항목만 담는다. */
export interface FeedbackChanges {
  status?: FeedbackStatus;
  reply?: string | null;
}

/**
 * 연 때의 값과 달라진 항목. 보냈지만 답을 잃은 항목(`unconfirmed`)은 서버의 값을 알 수 없으므로 같아도 담는다.
 */
export function changesFor(
  { status, reply }: Pick<Feedback, "status" | "reply">,
  values: ResponseValues,
  unconfirmed: FeedbackChanges = {},
): FeedbackChanges {
  const nextReply = cleanText(values.reply) || null;
  return {
    ...((values.status !== status || "status" in unconfirmed) && { status: values.status }),
    ...((nextReply !== reply || "reply" in unconfirmed) && { reply: nextReply }),
  };
}

const itemPath = (id: string) => `${FEEDBACK}/${encodeURIComponent(id)}` as const;

/** `onUnknown`은 보냈지만 답을 잃어 저장됐는지 모를 때 부른다. 보내기 전에 실패하면 부르지 않는다. */
export async function respondToFeedback(
  queryClient: QueryClient,
  memberId: string,
  id: string,
  changes: FeedbackChanges,
  onUnknown: () => void,
): Promise<Feedback> {
  await assertSameMember(queryClient, memberId);
  try {
    return await api.patch<Feedback>(itemPath(id), changes);
  } catch (error) {
    if (isOutcomeUnknown(error)) onUnknown();
    throw error;
  }
}

/** 바뀐 의견을 받아 둔 목록에 바로 반영하고 다시 부른다. */
export function storeResponse(queryClient: QueryClient, memberId: string, changed: Feedback) {
  if (!isCurrentMember(queryClient, memberId)) return;
  changeLists(queryClient, (page) => ({
    ...page,
    items: page.items.map((item) => (item.id === changed.id ? changed : item)),
  }));
  refreshFeedback(queryClient);
}

/** `gone`은 이미 없거나 볼 수 없는 의견이다. 서버는 둘을 구분해 주지 않는다. */
export type FeedbackDeletion = "deleted" | "gone";

export async function deleteFeedback(
  queryClient: QueryClient,
  memberId: string,
  id: string,
): Promise<FeedbackDeletion> {
  await assertSameMember(queryClient, memberId);
  try {
    await api.delete(itemPath(id));
    return "deleted";
  } catch (error) {
    if (isNotFound(error)) return "gone";
    throw error;
  }
}

/** 다시 부르는 동안 지운 의견이 남지 않게 먼저 뺀다. */
export function dropFeedback(queryClient: QueryClient, memberId: string, id: string) {
  if (!isCurrentMember(queryClient, memberId)) return;
  changeLists(queryClient, (page) => {
    const items = page.items.filter((item) => item.id !== id);
    return items.length === page.items.length ? page : { ...page, items, total: page.total - 1 };
  });
  refreshFeedback(queryClient);
}

export const deletionNotices = {
  deleted: { message: "의견을 삭제했습니다." },
  gone: { message: "삭제되었거나 볼 수 없는 의견입니다.", tone: "info" },
} as const;
