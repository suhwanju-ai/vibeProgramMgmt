/** 이름의 첫 글자. 이모지처럼 여러 부호로 된 글자도 하나로 센다. */
export const firstLetter = (name: string) =>
  [...new Intl.Segmenter("ko").segment(name)][0]?.segment.toUpperCase();

/** 이름이 옆에 있거나 사이드바에 있으므로 낭독하지 않는다. */
export function Avatar({ name }: { name: string }) {
  return (
    <span
      aria-hidden="true"
      className="grid size-8.5 shrink-0 place-items-center rounded-full bg-avatar text-label text-side-active"
    >
      {firstLetter(name)}
    </span>
  );
}
