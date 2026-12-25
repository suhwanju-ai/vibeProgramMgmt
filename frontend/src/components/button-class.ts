const base =
  "inline-flex min-h-11 w-full cursor-pointer items-center justify-center rounded-control px-4 text-label transition-colors md:w-auto";

const variants = {
  primary: "bg-primary text-white hover:bg-primary-hover",
  secondary: "border border-line-strong bg-surface text-ink hover:bg-paper",
  danger: "border border-danger bg-surface text-danger hover:bg-danger-bg",
};

/** 버튼과 버튼 모양 링크가 같은 모양을 쓴다. */
export function buttonClass(variant: keyof typeof variants): string {
  return `${base} ${variants[variant]}`;
}

/** 문장 옆에 두는 링크. 누르기 쉽게 높이를 둔다. */
export const textLinkClass =
  "inline-flex min-h-11 items-center text-label text-primary underline underline-offset-4 hover:text-primary-hover";
