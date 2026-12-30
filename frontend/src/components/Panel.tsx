import { type ReactNode, type Ref, useId } from "react";

interface PanelProps {
  title: string;
  /** 제목 바로 아래의 짧은 설명 */
  description?: ReactNode;
  /** 코드로 초점을 옮길 때 쓴다. */
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}

export function Panel({ title, description, headingRef, children }: PanelProps) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="flex min-w-0 flex-col gap-5 rounded-panel border border-line bg-surface p-4 md:p-5.5"
    >
      <header className="flex flex-col gap-1">
        <h2 id={id} ref={headingRef} tabIndex={-1} className="text-heading">
          {title}
        </h2>
        {description && <div className="text-caption text-muted">{description}</div>}
      </header>
      {children}
    </section>
  );
}
