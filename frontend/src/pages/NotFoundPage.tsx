import { Link } from "react-router";

import { buttonClass } from "../components/button-class";
import { MessageScreen } from "../components/MessageScreen";

export function NotFoundPage({ focusOnMount }: { focusOnMount?: boolean }) {
  return (
    <MessageScreen
      focusOnMount={focusOnMount}
      title="페이지를 찾을 수 없습니다"
      description={<p>주소가 바뀌었거나 볼 수 없는 페이지입니다.</p>}
      actions={
        <Link to="/" className={buttonClass("primary")}>
          홈으로
        </Link>
      }
    />
  );
}
