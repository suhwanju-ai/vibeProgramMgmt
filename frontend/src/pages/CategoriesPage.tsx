import { useState } from "react";

import { PageHeading } from "../components/PageHeading";
import { Panel } from "../components/Panel";
import { StatusNotice } from "../components/StatusNotice";
import { AddCategoryForm } from "../features/admin/AddCategoryForm";
import type { Notice } from "../features/admin/category-admin";
import { CategoryList } from "../features/admin/CategoryList";
import { useRecheckMember, useSession } from "../features/auth/session";

export function CategoriesPage() {
  const session = useSession();
  const [notice, setNotice] = useState<Notice>();
  useRecheckMember();
  // RequireAdmin 아래에서만 연다.
  if (session.status !== "member") return null;
  const memberId = session.me.id;

  return (
    <div className="flex max-w-settings flex-col gap-6">
      <div className="flex flex-col gap-2">
        <PageHeading screenName="분류 관리">분류 관리</PageHeading>
        <p className="text-muted">
          분류는 순서가 작은 것부터, 순서가 같으면 이름순으로 표시됩니다.
        </p>
      </div>
      {notice && <StatusNotice tone={notice.tone}>{notice.message}</StatusNotice>}
      <Panel title="분류 추가">
        <AddCategoryForm memberId={memberId} onNotice={setNotice} />
      </Panel>
      <CategoryList memberId={memberId} onNotice={setNotice} />
    </div>
  );
}
