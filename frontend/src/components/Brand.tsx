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
        className={`grid size-8.5 shrink-0 place-items-center rounded-control text-label ${
          inverted ? "bg-accent text-side" : "bg-side text-accent"
        }`}
      >
        W
      </span>
      <span className="leading-tight">
        {PORTAL_NAME}
        {inverted && (
          <span
            aria-hidden="true"
            className="block font-mono text-caption font-normal tracking-wide text-side-label"
          >
            PROGRAM LIBRARY
          </span>
        )}
      </span>
    </Link>
  );
}
