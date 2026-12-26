import { useState } from "react";

import { filePath } from "./program";

const firstLetter = (name: string) =>
  [...new Intl.Segmenter("ko").segment(name)][0]?.segment.toUpperCase();

const sizes = {
  list: "size-12 text-heading",
  detail: "size-14 text-title-sm md:size-18",
};

interface ProgramIconProps {
  iconId: string | null;
  name: string;
  /** 목록은 48px, 상세는 72px(좁은 화면에서 56px) */
  size?: keyof typeof sizes;
}

/** 이름이 바로 옆에 있으므로 낭독하지 않는다. */
export function ProgramIcon({ iconId, name, size = "list" }: ProgramIconProps) {
  const [brokenId, setBrokenId] = useState<string>();

  if (iconId === null || iconId === brokenId) {
    return (
      <span
        aria-hidden="true"
        className={`grid shrink-0 place-items-center rounded-control bg-side text-accent ${sizes[size]}`}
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
      className={`shrink-0 rounded-control object-contain ${sizes[size]}`}
      onError={() => setBrokenId(iconId)}
    />
  );
}
