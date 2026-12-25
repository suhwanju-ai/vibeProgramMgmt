import { Link } from "react-router";

import { PORTAL_NAME } from "../brand";

/** `inverted`는 어두운 배경용 */
export function Brand({ inverted = false }: { inverted?: boolean }) {
  return (
    <Link
      to="/"
      className={`flex min-h-11 items-center gap-3 text-heading ${inverted ? "text-white" : ""}`}
    >
      <span
        aria-hidden="true"
        className={`grid size-8 shrink-0 place-items-center rounded-control text-label ${
          inverted ? "bg-accent text-side" : "bg-side text-accent"
        }`}
      >
        W
      </span>
      {PORTAL_NAME}
    </Link>
  );
}
