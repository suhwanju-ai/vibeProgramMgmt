/** 화면을 떠나기 전에 저장하지 않은 입력이 있는지 묻는다. */
export interface FormHandle {
  isDirty: () => boolean;
}

export type SaveNoticeKind = "saved" | "unchanged";

/** 저장 버튼 아래의 결과. 글이 바뀔 때 읽히도록 자리는 항상 둔다. */
export function SaveNotice({ kind }: { kind: SaveNoticeKind | undefined }) {
  return (
    <div role="status" className="empty:hidden">
      {kind === "saved" && (
        <p className="rounded-control border border-success bg-success-bg p-4 text-success">
          저장했습니다.
        </p>
      )}
      {kind === "unchanged" && <p className="text-muted">바뀐 내용이 없습니다.</p>}
    </div>
  );
}
