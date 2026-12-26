import { useState } from "react";

import { filePath } from "./program";

const firstLetter = (name: string) =>
  [...new Intl.Segmenter("ko").segment(name)][0]?.segment.toUpperCase();

/** 목록의 48px 아이콘. 이름이 바로 옆에 있으므로 낭독하지 않는다. */
export function ProgramIcon({ iconId, name }: { iconId: string | null; name: string }) {
  const [brokenId, setBrokenId] = useState<string>();

  if (iconId === null || iconId === brokenId) {
    return (
      <span
        aria-hidden="true"
        className="grid size-12 shrink-0 place-items-center rounded-control bg-side text-heading text-accent"
      >
        {firstLetter(name)}
      </span>
    );
  }
  return (
    <img
      src={filePath(iconId)}
      alt=""
      loading="lazy"
      width={48}
      height={48}
      className="size-12 shrink-0 rounded-control object-contain"
      onError={() => setBrokenId(iconId)}
    />
  );
}
