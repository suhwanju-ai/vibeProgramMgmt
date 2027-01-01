# 시스템 아키텍처

구성 요소와 배치, 데이터 흐름을 설명합니다. 프로젝트 소개는 [API 설계](api-design.md), 설치와 운영은 [사용 설명서](user-guide.md)를 보세요.

## 한눈에 보기

서버 한 대에 서비스 셋(Caddy, 앱, MariaDB)이 돕니다. 앱 프로세스 **하나**가 API와 화면, 자동 정리, 주기 확인을 모두 맡습니다.

```mermaid
graph TB
    Browser["브라우저"]
    subgraph Server["운영 서버 - Ubuntu 24.04"]
        Caddy["portal-caddy\nHTTPS 80, 443"]
        subgraph App["portal-app - 프로세스 1개, 127.0.0.1:8000"]
            Web["FastAPI\nAPI와 React 화면"]
            Worker["자동 정리 작업자"]
            Checks["주기 확인\n저장소, 웹사이트"]
            Cleaner["파일 정리, 메일"]
        end
        DB[("portal-db\nMariaDB 127.0.0.1:3307")]
        Files[("파일 폴더\n/opt/portal/data")]
    end
    GitHub["GitHub REST API"]
    ModelDock["ModelDock\nOpenAI 호환 모델 서버"]
    Sites["등록한 웹사이트"]
    SMTP["메일 서버 - 선택"]

    Browser -->|"HTTPS"| Caddy
    Caddy -->|"HTTP"| Web
    Web --> DB
    Web --> Files
    Worker --> DB
    Worker --> GitHub
    Worker --> ModelDock
    Checks --> DB
    Checks --> GitHub
    Checks --> Sites
    Cleaner --> Files
    Cleaner -.->|"설정했을 때만"| SMTP
```

## 구성 요소

| 구성 요소 | 위치 | 역할 |
|---|---|---|
| Caddy | `deploy/windows/Caddyfile`(Ubuntu와 함께 씀. HTTP로 설치하면 `deploy/ubuntu/Caddyfile.http`) | HTTPS, 인증서, HSTS, 앱으로 전달. HTTP/1.1과 HTTP/2 |
| 앱의 시작 | `backend/app/serve.py` | 설정 검사, 마이그레이션, Uvicorn 작업자 1개 실행 |
| 라우터 11개 | `backend/app/routers/` | 엔드포인트 48개 |
| 권한 | `backend/app/access.py` | 볼 수 있는지, 고칠 수 있는지를 한곳에서 판단 |
| 서비스 25개 | `backend/app/services/` | 업무 규칙, 트랜잭션, 외부 연동 |
| 화면 제공 | `backend/app/spa.py` | 빌드한 `frontend/dist`와 보안 헤더 |
| 화면 | `frontend/src/` | React 단일 페이지 앱 |
| MariaDB | `backend/migrations/` | 테이블 18개. 자세한 내용은 [DB 설계](database-design.md) |
| 파일 폴더 | `DATA_DIR` | `files/`(저장된 파일), `tmp/`(올리는 중) |

### 앱 안에서 도는 작업

| 작업 | 스레드 | 하는 일 |
|---|---|---|
| `ImportWorker` | `IMPORT_WORKERS`(기본 2) | 대기 중인 자동 정리 처리 |
| `RepositoryChecker` | 1 | 하루에 한 번 저장소의 마지막 커밋 확인 |
| `SiteChecker` | 1과 점검용 4 | 10분마다 운영 중인 웹사이트 점검 |
| `FileCleaner` | 1 | 지운 지 24시간이 지난 파일과 남은 임시 파일 삭제 |
| `MailQueue` | 1 | 재설정 메일 |
| 이미지 변환 | 전용 풀 | WebP로 다시 저장 |

**앱 프로세스는 반드시 하나여야 합니다.** 작업자와 요청 횟수 제한이 메모리에 있기 때문입니다.

## 기술 선택

| 영역 | 기술 | 이유 |
|---|---|---|
| API | FastAPI 0.168, Pydantic 2.14, Uvicorn 0.58 | 입력 검증과 오류 형식을 한곳에서 정함 |
| DB | MariaDB 12.3.4, SQLAlchemy 2.1, Alembic 1.20 | 파일, 태그, 이력의 관계와 잠금이 필요함 |
| 비밀번호 | argon2-cffi 25.1 | Argon2id |
| 비밀 값 | cryptography 51 | Fernet으로 토큰과 API 키 암호화, 키 교체 지원 |
| 외부 호출 | httpx 0.29 | 시간과 크기 제한 |
| 이미지 | Pillow 13.0 | 다시 저장해 메타데이터와 숨은 내용 제거 |
| 화면 | React 19.3, React Router 8.5, TypeScript 7.1, Vite 8.4 | 단일 페이지 앱 |
| 화면의 데이터 | TanStack Query 5.108, React Hook Form 7.94, Zod 4.6 | 캐시, 양식, 검증 |
| Markdown | react-markdown 10.1, rehype-sanitize 6.0 | HTML을 허용하지 않고 표시 |
| 스타일 | Tailwind CSS 4.3 | |
| HTTPS | Caddy 2.11.9 | 사내 인증서와 공개 인증서를 모두 자동 처리 |
| 실행 환경 | Python 3.14, Node.js 26(빌드할 때만) | |

메시지 큐와 Redis는 쓰지 않습니다. 작업은 DB의 `import_jobs`에 남고 서버가 다시 시작하면 이어집니다.

## 데이터 흐름

### 화면 요청

1. Caddy가 HTTPS를 풀고 `127.0.0.1:8000`으로 보냅니다.
2. 미들웨어가 요청 ID, `Origin`, 본문 크기를 처리합니다.
3. 라우터가 세션 쿠키로 회원을 찾고 `access`로 권한을 확인합니다.
4. 서비스가 트랜잭션 안에서 행을 잠그고 권한을 한 번 더 확인한 뒤 저장합니다.
5. `/api/`로 시작하지 않는 주소에는 React 화면을 줍니다.

### 외부로 나가는 요청

| 대상 | 언제 | 보내는 것 | 지키는 것 |
|---|---|---|---|
| GitHub | 자동 정리, 저장소 확인 | 요청한 본인의 토큰. 확인에는 소유자가 허용한 토큰 | 정해진 주소와 `GET`만. 전체 20초 |
| ModelDock | 자동 정리, README 초안, 연결 시험 | 저장소 이름, 설명, 폴더 구조, README, 의존성 파일 | 비공개 저장소는 동의한 뒤에만. 기본 120초 |
| 등록한 웹사이트 | 접속 점검 | `GET` 요청 | 사내 IP는 관리자가 허용한 주소만. 10초 |
| 메일 서버 | 비밀번호 재설정 | 받는 주소와 링크 | TLS 필수 |

흐름별 그림은 [시퀀스 다이어그램](sequence-diagrams.md)에 있습니다.

## 배치

### 운영(Ubuntu)

Docker를 쓰지 않고 systemd 서비스로 설치합니다.

```mermaid
graph LR
    subgraph Boot["시작 순서"]
        D["portal-db"] --> A["portal-app"]
        A --> C["portal-caddy"]
    end
    T["portal-backup.timer\n매일 03시, 선택"] --> B["portal-backup.service"]
    B --> Backup[("백업 폴더")]
```

| 폴더 | 내용 |
|---|---|
| `/opt/portal/config` | `portal.env`와 비밀 값 |
| `/opt/portal/app` | 프로그램과 빌드한 화면 |
| `/opt/portal/tools` | 받은 Python, Node.js, MariaDB, Caddy |
| `/opt/portal/data` | 올린 파일 |
| `/opt/portal/mysql` | DB 데이터 |
| `/opt/portal/caddy` | 인증서 |

- 서비스마다 계정이 다릅니다(`portal-db`, `portal-app`, `portal-caddy`).
- 외부에는 80과 443만 엽니다. 앱과 DB는 `127.0.0.1`에서만 받습니다.
- 비정상으로 끝나면 5초 뒤에 다시 시작하고, 되풀이되면 간격을 1분까지 늘립니다.
- 끝낼 때 진행 중인 요청을 10초까지 기다리고 작업을 정리합니다. systemd는 30초까지 기다립니다.

### Windows

`deploy/windows`의 스크립트로도 설치할 수 있습니다. `C:\Portal`에 설치하고 서비스 `PortalDB`, `PortalApp`, `PortalCaddy`를 만듭니다. 프로그램 버전은 Ubuntu와 같습니다.

### 개발

| 구성 | 주소 |
|---|---|
| Vite 개발 서버 | `http://localhost`(80). `/api/`를 백엔드로 전달 |
| 백엔드 | `127.0.0.1:8000`. `/docs`가 열림 |
| 개발용 DB | `127.0.0.1:3399`. 컴퓨터의 다른 MariaDB와 분리 |

## 보안

| 위협 | 대책 |
|---|---|
| 비공개 프로그램 노출 | 볼 수 없으면 `404`. 목록, 상세, 파일이 같은 조건을 씀 |
| 세션 탈취 | `__Host-` 쿠키, `HttpOnly`, `Secure`. DB에는 SHA-256만 저장. HTTP로 설치하면(`--plain-http`) `Secure`가 없고 쿠키가 암호화되지 않음 |
| CSRF | `SameSite=Lax`와 `Origin` 확인 |
| XSS | Markdown의 HTML 제거, CSP `default-src 'self'` |
| 비밀번호 대입 | 계정과 IP별 횟수 제한, 없는 계정도 같은 시간 |
| 위험한 파일 | 확장자와 내용 대조, 이미지 다시 저장, 설치 파일은 내려받기만. **악성 코드 검사는 하지 않음** |
| 내부망 접근(SSRF) | GitHub 주소 고정. 접속 점검은 확인한 IP로만 연결하고 사내 IP는 관리자 허용 필요 |
| 비밀 값 유출 | 토큰과 키를 암호화하고 끝 4자리만 표시. 로그에 남기지 않음 |

## 비기능 요구

| 항목 | 기준 |
|---|---|
| 성능 | 프로그램 500개에서 목록과 검색의 95%가 1초 이내(TRD의 목표). 측정 도구는 `backend/tests/measure_list.py` |
| 용량 | 이미지 10MB, 설치 파일 500MB, 회원당 2GB(관리자가 변경) |
| 복구 | DB와 파일을 함께 백업하고 빈 포털에 복원 |
| 관찰 | 요청 ID가 있는 로그, `GET /api/health` |
| 접근성과 화면 | 키보드 사용, 360px 너비 |

### 알려진 한계

- 서버가 한 대라 멈추면 포털도 멈춥니다. 업데이트할 때 잠깐 끊깁니다.
- 한 회원이 동시에 올리는 파일 수를 제한하지 않습니다. 사내에서만 접속하게 두세요.
- 앱 프로세스를 늘리려면 횟수 제한과 작업자를 밖으로 옮겨야 합니다.

## 의존 관계

| 멈추면 | 영향 |
|---|---|
| MariaDB | 포털 전체. `GET /api/health`가 `503` |
| GitHub | 자동 정리 실패, 저장소 확인 미룸. 나머지는 정상 |
| ModelDock | 초안이 GitHub 기본 정보만으로 채워짐(`partial`) |
| 메일 서버 | 재설정 메일이 가지 않음. 메일 서버를 설정하지 않았으면 관리자가 링크를 만듦 |
| 인터넷 연결 | 위의 GitHub와 같고, 공인 웹사이트 점검 결과를 버림 |
