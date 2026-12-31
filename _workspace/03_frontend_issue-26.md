# #26 웹사이트 접속 점검: 화면

- 기준: `02_ui-ux-reviewer_ux-spec_s6.md` 2장, 4.1, 4.2, 5장(D-27, D-32, D-34, D-35), `01_backend_api-contract_s6.md` 6장, 7장
- #30에서 만든 메뉴 건수, `확인할 일`, `자동 확인`, 요약에 더했다.

## 만든 것
| 화면 | 내용 | 파일 (`frontend/src/`) |
|---|---|---|
| 상세 | `확인할 일`의 접속 장애(저장소 변경보다 먼저), `자동 확인`의 웹사이트 접속 | `features/checks/`의 `ProgramTodos`, `ChecksPanel`, `SiteRow`, `CheckRow` |
| 상세(관리자) | 사내 주소 점검 허용과 취소 | `features/checks/site-approval.ts`, `ChecksPanel`, `SiteRow` |
| 내 프로그램 | 요약의 접속 장애(관리자에게는 없음), 카드 배지 | `MyProgramsPage`, `ProgramCard` |
| 프로그램 관리 | 요약(접속 장애, 점검 허용 대기), 표의 배지. 배지가 한 줄에 들어가게 상태 칸을 8px 넓혔다 | `AdminProgramsPage`, `ProgramTable` |
| 목록 조건 | `site_down`(내 프로그램, 프로그램 관리), `site_blocked`(프로그램 관리만) | `conditions.ts`, `ProgramList` |
| 등록, 수정 | `접속 주소` 도움말 | `ProgramForm` |

- 상태의 뜻은 모두 글자에 있고 색은 보조다. 메일에 관한 화면은 없다.
- 사내 IP와 버튼은 `role`이 관리자일 때만 그린다. 서버가 소유자에게 `approval`을 잘못 주어도 나오지 않는다.
- 허용 대기의 수는 목록의 `total`로 센다. 메뉴의 건수에는 넣지 않는다.

## 스펙에 없어 정한 것
- 허용이 `409`이면 알림으로, 취소에 성공하면 패널 제목으로 초점을 옮긴다. 허용의 성공은 스펙대로 패널 제목이다.
- 허용의 응답을 잃고 다시 눌러 `409`가 오면 상세를 다시 불러, 같은 주소와 IP가 이미 허용되어 있으면 성공으로 알린다.
- `409` 뒤 웹사이트가 아니게 되어 확인할 것이 없어져도 알림이 있는 동안 패널을 남긴다.
- `점검 안 함`(막힌 주소)에는 시각을 두지 않는다. 스펙의 표에 없다.

## 확인
| 명령 | 결과 |
|---|---|
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run --maxWorkers=4` | 파일 35개, 시험 992개 통과. 새 파일 `pages/site-checks.test.tsx` |
| `vite build` | 성공 |
| e2e `site-checks` (새 파일) | 시험 6개를 360px과 1280px에서 통과 |
| e2e `repository-changes`, `program-detail`, `program-detail-check`, `my-programs`, `program-crud`, `program-list`, `program-list-conditions`, `admin-screens-check`, `favorites-stats` | 84개 통과, 1개 건너뜀(360px 전용) |
| e2e `duplicate-url`, `full-flow`, `private-source`, `visibility`, `files`, `versions`, `reimport`, `reimport-check` | 모두 통과 |
| e2e `admin-categories`, `admin-integrations`, `admin-members`, `feedback`, `markdown-limits`, `import`, `import-limits`, `stage3-scenarios` | 모두 통과. 이때 `site-checks`도 다시 통과 |

- e2e는 설치된 Chrome으로, 커밋하지 않은 작업 중의 백엔드에 대고 실행했다. 백엔드가 더 바뀌면 `site-checks`를 다시 실행한다.
- 가짜 API로 360px, 640px, 1280px의 화면을 열었다. 2,048자 주소, 긴 IPv6, `99+`에서 가로 넘침이 없다. 그림은 360px의 상세(장애), 내 프로그램, 허용 창, 프로그램 관리와 1280px의 상세(막힘), 프로그램 관리만 눈으로 봤다.
- 기존 시험은 `접속 주소`의 설명에 도움말이 더해진 한 곳과 새 필드의 값, 알림 조건 시험을 맞췄다.
- `e2e/README.md`에 `/__site_check` 설명을 더했다.

## 확인하지 않은 것
- 이름은 그대로이고 IP만 바뀐 때의 화면은 Vitest로만 봤다. 가짜 DNS의 IP는 고정이다. e2e는 주소가 바뀐 때를 본다.
- 실제 화면 낭독기, 실제 휴대폰, 브라우저의 200% 확대(640px 너비로 넘침만 봤다), 실제 사이트의 점검

## 계약에 관한 것
- 바꿀 것은 없다. be-26이 6.1과 6.2에 더한 내용(`off`에서도 허용이 보이고 취소할 수 있음)과 맞는다.
