import { Panel } from "../../components/Panel";
import type { Program } from "./program";

/** 이용 통계 (5단계 UX 스펙 4장). 볼 수 있는 사람에게만 서버가 값을 준다. */
export function UsageStats({ program: { stats, installers } }: { program: Program }) {
  if (!stats) return null;
  const rows = [
    { name: "조회", count: stats.view_count, unit: "회" },
    // 외부 다운로드 주소는 세지 않는다. 0회라고 하면 아무도 받지 않은 것으로 읽힌다.
    ...(installers.length > 0 || stats.download_count > 0
      ? [{ name: "다운로드", count: stats.download_count, unit: "회" }]
      : []),
    { name: "즐겨찾기", count: stats.favorite_count, unit: "명" },
  ];
  return (
    <Panel title="이용 통계" description="소유자와 관리자에게만 보입니다.">
      <dl className="flex flex-col divide-y divide-line">
        {rows.map(({ name, count, unit }) => (
          <div
            key={name}
            className="flex flex-wrap items-baseline justify-between gap-x-4 py-2.5 first:pt-0 last:pb-0"
          >
            <dt className="text-caption text-muted">{name}</dt>
            <dd>
              {count.toLocaleString("ko-KR")}
              {unit}
            </dd>
          </div>
        ))}
      </dl>
      <p className="text-caption text-muted">
        기록을 시작한 뒤의 누적 합계입니다. 같은 사람은 24시간에 한 번만 세고, 소유자와 관리자는
        조회와 다운로드에서 빠집니다.
      </p>
    </Panel>
  );
}
