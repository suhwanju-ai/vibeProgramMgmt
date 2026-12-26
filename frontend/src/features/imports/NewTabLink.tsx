import { textLinkClass } from "../../components/button-class";

/** 양식의 입력을 잃지 않게 포털의 다른 화면을 새 탭으로 연다. */
export function NewTabLink({ to, children }: { to: `/${string}`; children: string }) {
  return (
    <div>
      <a href={to} target="_blank" rel="noopener noreferrer" className={textLinkClass}>
        {children}(새 탭)
      </a>
    </div>
  );
}
