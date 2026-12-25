import { type ReactNode, type Ref, useId } from "react";

interface PanelProps {
  title: string;
  /** 코드로 초점을 옮길 때 쓴다. */
  headingRef?: Ref<HTMLHeadingElement>;
  children: ReactNode;
}

export function Panel({ title, headingRef, children }: PanelProps) {
  const id = useId();
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-6 rounded-panel border border-line bg-surface p-4 md:p-6"
    >
      <h2 id={id} ref={headingRef} tabIndex={-1} className="text-heading">
        {title}
      </h2>
      {children}
    </section>
  );
}
