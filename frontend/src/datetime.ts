const seoulDate = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  dateStyle: "long",
});
const seoulDateTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  dateStyle: "long",
  timeStyle: "short",
});

/** API의 UTC 시각을 한국 날짜로. 예: `2026년 12월 25일` */
export const formatDate = (iso: string) => seoulDate.format(new Date(iso));

/** 예: `2026년 12월 25일 오후 7:00` */
export const formatDateTime = (iso: string) => seoulDateTime.format(new Date(iso));
