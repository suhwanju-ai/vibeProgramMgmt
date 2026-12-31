import { useState } from "react";

import { firstLetter } from "../../components/Avatar";
import { filePath } from "./program";

const backgrounds = [
  "bg-icon-1",
  "bg-icon-2",
  "bg-icon-3",
  "bg-icon-4",
  "bg-icon-5",
  "bg-icon-6",
];

/** 같은 이름은 어느 화면에서나 같은 바탕이다. */
const backgroundOf = (name: string) =>
  backgrounds[[...name].reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % backgrounds.length];

const sizes = {
  list: "size-10.5 text-heading",
  detail: "size-14 text-title-sm md:size-18",
};

interface ProgramIconProps {
  iconId: string | null;
  name: string;
  /** 목록은 42px, 상세는 72px(좁은 화면에서 56px) */
  size?: keyof typeof sizes;
}

/** 이름이 바로 옆에 있으므로 낭독하지 않는다. */
export function ProgramIcon({ iconId, name, size = "list" }: ProgramIconProps) {
  const [brokenId, setBrokenId] = useState<string>();

  if (iconId === null || iconId === brokenId) {
    return (
      <span
        aria-hidden="true"
        className={`grid shrink-0 place-items-center rounded-panel text-side ${backgroundOf(name)} ${sizes[size]}`}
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
      className={`shrink-0 rounded-panel object-contain ${sizes[size]}`}
      onError={() => setBrokenId(iconId)}
    />
  );
}
