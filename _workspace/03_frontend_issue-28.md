# #28 즐겨찾기, 조회수와 다운로드 통계: 화면

- 기준: `02_ui-ux-reviewer_ux-spec_s5.md` 2~4장(D-22~D-24 기본값), `01_backend_api-contract_s5.md` 3장
- #29(의견함 메뉴와 탭, 의견 패널, 삭제 문구)는 만들지 않았다.

## 만든 것
| 화면 | 내용 | 파일 |
|---|---|---|
| `/my/favorites` | 카드 목록, 쪽 이동, 빈 상태, 오류 | `FavoritesPage`, `FavoriteList` |
| `/` | 카드의 별, 768px 미만의 `즐겨찾기` 링크 | `ProgramCard`, `ProgramList`, `ProgramsPage` |
| 상세 | 즐겨찾기 버튼, `이용 통계`, 조회 알림 | `ProgramPage`, `UsageStats` |
| `/my/programs` | 통계 한 줄 | `ProgramCard` |
| 메뉴 | 사이드바에만 `즐겨찾기` | `MemberNav`, `Icon`(`star`) |

- 켜고 끄기는 `favorites.ts`의 `useFavorite` 하나로 한다. 보내기 직전에 `assertSameMember`로 회원을 확인한다.
- 바꾸는 동안 진행 중이던 조회는 멈추고 다시 부른다. 받아 둔 즐겨찾기 목록은 다시 부르지 않아 방금 끈 카드가 바로 사라지지 않는다.

## 스펙에 없어 정한 것
- 카드에서 추가가 `404`면 그 카드가 곧 사라지므로 `볼 수 없는 프로그램입니다.`를 목록 위에 `role="alert"`로 남긴다. 초점이 사라진 카드에 있었으면 결과 수로 옮긴다(`/`도 같다).
- 즐겨찾기 화면에서 남은 카드를 모두 끄면 `프로그램 0개`이고, 새로 받은 뒤 빈 상태 안내로 바뀐다.

## 확인
| 명령 | 결과 |
|---|---|
| `tsc --noEmit` | 종료 코드 0 |
| `vitest run` | 파일 30개, 시험 820개 통과 |
| `vite build` (임시 폴더로) | 성공. `frontend/dist`는 건드리지 않았다 |
| 임시 빌드를 가짜 API 응답으로 열어 봄 (360px, 1280px, 네 화면) | 가로 넘침 없음, 별 버튼 44×44px |

- 새 시험은 `favorites-page.test.tsx`(20개)와 `my-programs-page.test.tsx`의 1개다. 메뉴가 늘어난 기존 시험 3개와 결과 수를 찾는 방법을 고쳤다.
- e2e `program-detail.spec.ts`의 패널 순서에 `이용 통계`를 더했다. 실행하지 않았다.

## 확인하지 않은 것
- 실제 백엔드와의 연결, Playwright 시험 전체
- 화면 낭독기, 실제 휴대폰, 200% 확대
