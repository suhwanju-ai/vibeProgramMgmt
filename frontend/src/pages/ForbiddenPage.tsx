import { Link } from "react-router";

import { buttonClass } from "../components/button-class";
import { MessageScreen } from "../components/MessageScreen";

/** 볼 수는 있지만 고칠 수 없는 프로그램의 수정 화면 등에 쓴다. 볼 수 없는 프로그램에는 이 화면이 아니라 404를 쓴다. */
export function ForbiddenPage({ focusOnMount }: { focusOnMount?: boolean }) {
  return (
    <MessageScreen
      focusOnMount={focusOnMount}
      title="이 페이지를 볼 권한이 없습니다"
      description={<p>필요한 권한이 있다면 관리자에게 문의해 주세요.</p>}
      actions={
        <Link to="/" className={buttonClass("primary")}>
          홈으로
        </Link>
      }
    />
  );
}
