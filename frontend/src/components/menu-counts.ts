import type { Me } from "../features/auth/session";
import type { Alerts } from "../features/checks/alerts";

/** 메뉴의 숫자 하나. `label`은 낭독 이름에 들어가는 뜻이다. */
export interface MenuCount {
  label: string;
  count: number;
}

/** 메뉴의 경로마다 보일 건수 */
export type MenuCounts = Readonly<Record<string, MenuCount[] | undefined>>;

/** 6단계 UX 스펙 2장의 표 */
export function menuCounts(
  role: Me["role"],
  newFeedback: number,
  alerts: Alerts | undefined,
): MenuCounts {
  const down = { label: "접속 장애", count: alerts?.down_sites ?? 0 };
  const changed = { label: "저장소 변경", count: alerts?.changed_repositories ?? 0 };
  return {
    "/my/feedback": [{ label: "새 의견", count: newFeedback }],
    // 관리자의 장애 수는 본인 것까지 든 전체라서 프로그램 관리에서만 센다.
    ...(role === "admin"
      ? { "/my/programs": [changed], "/admin/programs": [down] }
      : { "/my/programs": [down, changed] }),
  };
}

export const sumCounts = (counts: MenuCount[] = []) =>
  counts.reduce((sum, { count }) => sum + count, 0);

/** 건수의 뜻을 더한 낭독 이름. 모두 0이면 보이는 이름 그대로라 `undefined`다. */
export function describeCounts(name: string, counts: MenuCount[] = []): string | undefined {
  const parts = counts
    .filter(({ count }) => count > 0)
    .map(({ label, count }) => `${label} ${count.toLocaleString("ko-KR")}건`);
  return parts.length > 0 ? [name, ...parts].join(", ") : undefined;
}
