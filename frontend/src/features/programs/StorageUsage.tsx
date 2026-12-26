import type { Storage } from "../auth/session";
import { formatBytes } from "./file-rules";

/** 본인의 저장 공간 (UX 스펙 9.2). 막대는 장식이고 정보는 글자로 준다. */
export function StorageUsage({ storage }: { storage: Storage }) {
  const { used_bytes: used, quota_bytes: quota } = storage;
  const full = used >= quota;
  const nearlyFull = !full && used >= quota * 0.9;
  const percent = full ? 100 : (used / quota) * 100;
  const color = full ? "text-danger" : nearlyFull ? "text-warning" : "text-ink";

  return (
    <div className={`flex flex-col gap-2 ${color}`}>
      <p className="flex flex-wrap gap-x-4">
        <span className="text-label">저장 공간</span>
        <span>
          {formatBytes(used)} / {formatBytes(quota)} 사용
        </span>
      </p>
      <div aria-hidden className="h-2 overflow-hidden rounded-control bg-line">
        <div
          className={`h-full ${full ? "bg-danger" : nearlyFull ? "bg-warning" : "bg-primary"}`}
          style={{ width: `${percent}%` }}
        />
      </div>
      <p className="text-caption">
        {full ? (
          "저장 공간이 가득 찼습니다. 쓰지 않는 파일을 지워야 새로 올릴 수 있습니다."
        ) : (
          <>
            {nearlyFull && "저장 공간이 거의 찼습니다. "}
            남은 공간 {formatBytes(quota - used)}. 올린 이미지와 설치 파일의 합계입니다.
          </>
        )}
      </p>
    </div>
  );
}
