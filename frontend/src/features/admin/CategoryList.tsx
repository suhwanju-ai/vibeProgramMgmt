import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { buttonClass } from "../../components/button-class";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Panel } from "../../components/Panel";
import { RegionError } from "../../components/RegionError";
import { useSlow } from "../../components/use-slow";
import { categoriesQuery, type Category } from "../programs/category";
import { toSearch } from "../programs/conditions";
import { programCountQuery } from "../programs/program";
import { goneNotice, type Notice } from "./category-admin";
import { DeleteCategoryDialog } from "./DeleteCategoryDialog";
import { EditCategoryForm, type EditState } from "./EditCategoryForm";

interface CategoryListProps {
  memberId: string;
  onNotice: (notice: Notice | undefined) => void;
}

/** 분류 목록 패널. 한 번에 한 행만 고친다. */
export function CategoryList({ memberId, onNotice }: CategoryListProps) {
  const { data, error, isPending, errorUpdatedAt, refetch } = useQuery(categoriesQuery);
  const slow = useSlow(isPending);
  const [editing, setEditing] = useState<Category>();
  /** 고치던 내용을 버리고 고칠지 묻는 중인 행 */
  const [next, setNext] = useState<Category>();
  const [deleting, setDeleting] = useState<Category>();
  const editState = useRef<EditState>({ dirty: false, saving: false });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);

  /** 행의 버튼으로 돌아간다. 행이 사라졌으면 제목으로 간다. */
  function focusRow(id: string, action: "edit" | "delete") {
    const button = [...(tableRef.current?.querySelectorAll("button") ?? [])].find(
      ({ dataset }) => dataset.id === id && dataset.action === action,
    );
    (button ?? headingRef.current)?.focus();
  }

  function startEdit(category: Category) {
    onNotice(undefined);
    setEditing(category);
  }

  function requestEdit(category: Category) {
    if (editing && editState.current.saving) return;
    if (editing && editState.current.dirty) setNext(category);
    else startEdit(category);
  }

  function closeEdit(id: string, notice?: Notice) {
    // 저장을 기다리는 동안 다른 곳으로 옮긴 초점은 그대로 둔다.
    const active = document.activeElement;
    const moveFocus = active === document.body || tableRef.current?.contains(active);
    flushSync(() => {
      setEditing(undefined);
      onNotice(notice);
    });
    if (!moveFocus) return;
    if (notice === goneNotice) headingRef.current?.focus();
    else focusRow(id, "edit");
  }

  // 고치던 분류를 다른 관리자가 지웠으면 행이 사라지므로 이유를 알린다.
  const vanished =
    editing !== undefined && data !== undefined && !data.some(({ id }) => id === editing.id);
  useEffect(() => {
    if (!vanished) return;
    setEditing(undefined);
    setNext(undefined);
    onNotice(goneNotice);
    if (document.activeElement === document.body) headingRef.current?.focus();
  }, [vanished, onNotice]);

  return (
    <Panel title="분류 목록" headingRef={headingRef}>
      {isPending && (
        <div>
          <p role="status" className="min-h-6 text-muted">
            {slow && "불러오는 중…"}
          </p>
          <div aria-hidden="true" className="mt-4 h-40 rounded-control bg-paper" />
        </div>
      )}
      {error && !data && (
        <RegionError
          key={errorUpdatedAt}
          error={error}
          onRetry={() => {
            // 누른 버튼이 사라진다.
            headingRef.current?.focus();
            void refetch();
          }}
        />
      )}
      {data?.length === 0 && (
        <p className="text-muted">아직 분류가 없습니다. 위에서 추가해 주세요.</p>
      )}
      {data && data.length > 0 && (
        // 좁은 화면에서는 줄을 쌓는다. display를 바꾸면 표의 의미를 잃는 브라우저가 있어 역할을 적는다.
        <table ref={tableRef} role="table" className="block w-full md:table md:table-fixed">
          <thead role="rowgroup" className="sr-only md:not-sr-only">
            <tr role="row" className="text-left text-caption text-muted md:bg-table-head">
              <th role="columnheader" scope="col" className="rounded-l-control p-3">
                이름
              </th>
              <th role="columnheader" scope="col" className="p-3 md:w-28">
                등록 프로그램
              </th>
              <th role="columnheader" scope="col" className="p-3 md:w-20">
                순서
              </th>
              <th role="columnheader" scope="col" className="rounded-r-control p-3 md:w-40">
                관리
              </th>
            </tr>
          </thead>
          <tbody role="rowgroup" className="block md:table-row-group">
            {data.map((category) =>
              category.id === editing?.id ? (
                <tr
                  key={category.id}
                  role="row"
                  className="block border-t border-line md:table-row"
                >
                  <td role="cell" colSpan={4} className="block py-4 md:table-cell">
                    <EditCategoryForm
                      memberId={memberId}
                      category={editing}
                      editState={editState}
                      onSubmit={() => onNotice(undefined)}
                      onClose={(notice) => closeEdit(category.id, notice)}
                    />
                  </td>
                </tr>
              ) : (
                <CategoryRow
                  key={category.id}
                  category={category}
                  onEdit={() => requestEdit(category)}
                  onDelete={() => setDeleting(category)}
                />
              ),
            )}
          </tbody>
        </table>
      )}
      {next && (
        <ConfirmDialog
          title="저장하지 않고 나갈까요?"
          description="입력한 내용이 사라집니다."
          cancelLabel="계속 작성"
          confirmLabel="나가기"
          onConfirm={() => {
            // 대화 상자가 닫혀야 새 입력란이 초점을 받을 수 있다.
            flushSync(() => setNext(undefined));
            startEdit(next);
          }}
          onCancel={() => {
            flushSync(() => setNext(undefined));
            focusRow(next.id, "edit");
          }}
        />
      )}
      {deleting && (
        <DeleteCategoryDialog
          memberId={memberId}
          category={deleting}
          onDeleted={(notice) => {
            flushSync(() => {
              setDeleting(undefined);
              onNotice(notice);
            });
            headingRef.current?.focus();
          }}
          onCancel={() => {
            flushSync(() => setDeleting(undefined));
            focusRow(deleting.id, "delete");
          }}
        />
      )}
    </Panel>
  );
}

interface CategoryRowProps {
  category: Category;
  onEdit: () => void;
  onDelete: () => void;
}

function CategoryRow({ category: { id, name, sort_order }, onEdit, onDelete }: CategoryRowProps) {
  const { data: count } = useQuery(programCountQuery(toSearch({ category_id: id })));
  return (
    <tr role="row" className="block border-t border-line py-4 md:table-row">
      <td role="cell" className="block md:table-cell md:p-3">
        <bdi>{name}</bdi>
      </td>
      <td role="cell" className="block text-muted empty:hidden md:table-cell md:p-3 md:text-ink">
        {count !== undefined && (
          <>
            <span aria-hidden="true" className="md:hidden">
              프로그램{" "}
            </span>
            {count.toLocaleString("ko-KR")}개
          </>
        )}
      </td>
      <td role="cell" className="block text-muted md:table-cell md:p-3 md:text-ink">
        <span aria-hidden="true" className="md:hidden">
          순서{" "}
        </span>
        {sort_order}
      </td>
      <td role="cell" className="mt-3 block md:table-cell md:p-3">
        <div className="flex gap-3">
          <button
            type="button"
            data-id={id}
            data-action="edit"
            aria-label={`${name} 수정`}
            className={buttonClass("secondary")}
            onClick={onEdit}
          >
            수정
          </button>
          <button
            type="button"
            data-id={id}
            data-action="delete"
            aria-label={`${name} 삭제`}
            className={buttonClass("danger")}
            onClick={onDelete}
          >
            삭제
          </button>
        </div>
      </td>
    </tr>
  );
}
