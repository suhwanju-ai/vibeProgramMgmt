# shellcheck shell=bash disable=SC2034  # 다른 스크립트가 쓰는 변수가 있다.
# 여러 스크립트가 함께 쓰는 함수. 직접 실행하지 않는다.
# 비밀 값은 명령 인자로 넘기지 않는다. 다른 프로세스에 보이기 때문이다. printf와 [[ ]]는 bash 안에서 실행되어 보이지 않는다.
set -euo pipefail
export LC_ALL=C.UTF-8 PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset CDPATH
umask 022

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
SCRIPT=$HERE/${0##*/}  # $0은 상대 경로일 수 있어 아래의 cd 뒤에는 열 수 없다.
CALLER_DIR=$PWD
cd /  # 서비스 계정이 들어갈 수 없는 폴더에서 실행해도 되게 한다.

ROOT=/opt/portal
SERVICES=(portal-db portal-app portal-caddy)  # 서비스의 이름이고 그 계정의 이름이다.
GROUP=portal-services  # 세 계정만 들어 있는 그룹. 설치 폴더를 지나가는 데 쓴다.
UNITS=/etc/systemd/system
MARKER=.portal  # install.sh가 만든 폴더라는 표시
RESTORE_MARKER=config/restore-unfinished  # 있으면 복원하다 멈춘 것이라 DB와 파일이 온전하지 않다. app/serve.py도 보고 시작하지 않는다.
BACKUP_TIMER=portal-backup.timer  # backup-timer.sh가 만드는 예약 백업
UFW_PROFILE=ProgramPortal
DB_ACCOUNT=/root/portal-db.env  # create-db.sh가 만든 DB 계정. install.sh --external-db가 읽는다.
EXTERNAL_DB=''  # 1이면 서버에 이미 있는 MariaDB를 쓴다. 그 서버를 켜거나 끄거나 설정을 바꾸지 않는다.
DB_ENV=''  # database가 접속 정보를 읽을 파일. 비어 있으면 portal.env

# 설치 폴더 아래의 주인과 권한. set_permissions가 정하고 verify.sh가 확인한다.
# portal.env는 root와 앱만, db-root.txt는 root만 읽는다.
PERMISSIONS=(
    ". root:$GROUP 750"
    "$MARKER root:root 600"  # 읽을 수 있는 계정은 잠글 수도 있어 백업과 업데이트를 막을 수 있다.
    "config root:$GROUP 750"
    "tools root:$GROUP 750"
    "app root:portal-app 750"
    "data portal-app:portal-app 700"
    "mysql portal-db:portal-db 700"
    "caddy portal-caddy:portal-caddy 700"
    "config/my.cnf root:portal-db 640"
    "config/portal.env root:portal-app 640"
    "config/Caddyfile root:portal-caddy 640"
    "config/caddy.env root:portal-caddy 640"
    "config/app-port.txt root:root 600"
    "config/db-root.txt root:root 600"
)

say() { printf '%s\n' "$*"; }
die() { printf '오류: %s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,/^[^#]/s/^# \{0,1\}//p' "$SCRIPT"; exit "${1:-0}"; }
need_value() { [[ $# -ge 2 && $2 ]] || die "$1 뒤에 값이 필요합니다."; }

require_root() { ((EUID == 0)) || die "sudo로 실행하세요."; }

# --- 폴더 ---

set_root() {
    # ProtectHome과 PrivateTmp 때문에 서비스가 볼 수 없는 곳은 받지 않는다.
    [[ $1 =~ ^(/[A-Za-z0-9_-][A-Za-z0-9._-]*)+$ ]] || die "설치 폴더는 영문, 숫자, _, -, .으로 된 전체 경로여야 합니다: $1"
    [[ ! $1/ =~ ^/(home|root|run|tmp|var/tmp|dev|proc|sys)/ ]] || die "이 위치에는 설치할 수 없습니다. /opt나 /srv 아래를 쓰세요: $1"
    ROOT=$1
}

assert_safe_folder() {
    # 이 폴더의 프로그램을 root로 실행하므로, 다른 사용자가 만들었거나 고칠 수 있는 폴더는 쓰지 않는다.
    # 권한만 고쳐 쓰면 이미 넣어 둔 파일이 남으므로 고치지 않고 멈춘다. 아직 없는 폴더는 있는 데까지 본다.
    # ACL로 준 쓰기 권한도 그룹의 w로 보인다.
    local folder=$1 checked='' type
    while true; do
        [[ ! -L $folder ]] || die "링크인 폴더는 쓰지 않습니다: $folder"
        if [[ -e $folder ]]; then
            [[ -d $folder ]] || die "폴더가 아닙니다: $folder"
            if [[ ! $checked ]]; then
                checked=1
                type=$(findmnt -no FSTYPE -T "$folder") || die "드라이브의 종류를 확인하지 못했습니다: $folder"
                [[ ! $type =~ ^(vfat|msdos|exfat|ntfs.*|fuse.*|cifs|smb.*|nfs.*|9p)$ ]] || die "폴더 권한을 믿을 수 없는 드라이브나 네트워크 경로입니다($type): $folder"
            fi
            [[ $(stat -c %u "$folder") == 0 ]] || die "폴더의 주인이 root가 아닙니다. 쓰지 않습니다: $folder"
            (((8#$(stat -c %a "$folder") & 8#22) == 0)) || die "root가 아닌 계정이 바꿀 수 있는 폴더입니다. 쓰지 않습니다: $folder"
        fi
        [[ $folder != / ]] || break
        folder=$(dirname "$folder")
    done
}

assert_portal() {
    [[ -f $ROOT/$MARKER ]] || die "포털이 설치된 폴더가 아닙니다: $ROOT"
    assert_safe_folder "$ROOT"
    load_db_mode
}

load_db_mode() {
    # 어느 MariaDB를 쓰는지는 portal.env에 적혀 있다. 이전 버전이 만든 파일에는 없고, 그때는 전용 DB뿐이었다.
    # 전용 DB는 portal.env보다 my.cnf를 먼저 만든다. 줄도 my.cnf도 없으면 줄이 지워진 것이라 짐작해서 계속하지 않는다.
    local file=$ROOT/config/portal.env value
    [[ -f $file ]] || return 0
    value=$(env_value "$file" DB_EXTERNAL)
    [[ $value || -f $ROOT/config/my.cnf ]] || die "portal.env에 DB_EXTERNAL이 없습니다. 이미 있는 MariaDB로 설치했으면(--external-db) 'DB_EXTERNAL=on' 줄을 더하고 다시 하세요: $file"
    case ${value:-off} in
        on) use_external_db ;;
        off) ;;
        *) die "DB_EXTERNAL은 on이나 off여야 합니다: $file" ;;
    esac
}

use_external_db() {
    # 서비스는 둘이고 전용 DB의 폴더와 설정이 없다.
    local item permissions=()
    EXTERNAL_DB=1
    SERVICES=(portal-app portal-caddy)
    for item in "${PERMISSIONS[@]}"; do
        [[ $item =~ ^(mysql|config/my\.cnf|config/db-root\.txt)\  ]] || permissions+=("$item")
    done
    PERMISSIONS=("${permissions[@]}")
}

assert_installed() {
    # 서비스는 하나뿐이다. 옮겨 둔 이전 폴더를 잘못 적었을 때 쓰고 있는 포털을 바꾸지 않게 한다.
    local name
    services_exist || die "설치된 서비스가 없습니다. install.sh를 먼저 실행하세요."
    for name in "${SERVICES[@]}"; do
        grep -qF "=$ROOT/" "$UNITS/$name.service" || die "지금 설치된 포털은 $ROOT 가 아닙니다. 아무것도 바꾸지 않았습니다."
    done
}

backup_folder() {
    # 백업할 폴더의 전체 경로를 출력한다. 쓸 수 없는 폴더면 멈춘다. 아직 없어도 된다.
    # 다른 계정(앱의 서비스 계정도)이 고칠 수 있는 폴더면 가짜 백업을 넣거나 백업을 숨길 수 있다.
    local folder
    # $(...) 안에서 불리면 set -e가 꺼져 있으므로 실패를 직접 확인한다. 실행한 폴더가 그사이 지워졌을 수 있다.
    folder=$([[ $CALLER_DIR == /* ]] && cd "$CALLER_DIR" && realpath -ms -- "$1") ||
        die "지금 있는 폴더를 열 수 없습니다. 다른 폴더로 옮긴 뒤 다시 실행하세요: $CALLER_DIR"
    [[ $folder != / ]] || die "폴더를 적으세요(예: /srv/portal-backup)."
    [[ $folder/ != "$ROOT"/* ]] || die "설치 폴더 밖에 백업하세요. 포털을 지울 때 함께 지워집니다: $folder"
    assert_safe_folder "$folder"
    printf '%s' "$folder"
}

backup_unit_unedited() {
    # backup_unit_unedited 단위파일 새내용. 경로와 날수 말고는 직접 고친 것이 없는가.
    # ExecStart는 여러 줄을 쓸 수 있으므로 backup.sh를 실행하는 한 줄뿐인지 본다. --dir은 이전 README의 줄에 없다.
    local commands root='(/[A-Za-z0-9._-]+)+' folder="/[^[:space:]\"'\\%\$;]*"
    commands=$(grep '^ExecStart=' "$1") || return 1
    [[ $commands =~ ^ExecStart=$root/app/deploy/ubuntu/backup\.sh\ $folder(\ --keep-days\ [0-9]+)?(\ --dir\ $root)?$ ]] || return 1
    # DB 서비스의 이름은 어느 MariaDB를 쓰는지에 따라 스크립트가 정한다.
    local same='/^ExecStart=/d; s/^After=mariadb\.service$/After=portal-db.service/'
    diff -q <(sed "$same" <<<"$2") <(sed "$same" "$1") >/dev/null
}

lock_portal() {
    # 백업 중의 업데이트처럼 두 스크립트가 함께 도는 것을 막는다. 끝나면 저절로 풀린다.
    exec 9<"$ROOT/$MARKER"
    flock -n 9 || die "다른 설치, 업데이트, 백업, 복원이 진행 중입니다. 끝난 뒤 다시 하세요."
}

write_file() {
    # write_file 경로 주인:그룹 권한 < 내용. 처음부터 잠긴 권한으로 만들고 한 번에 바꾼다.
    (umask 077 && cat >"$1.new")
    chown "$2" "$1.new"
    chmod "$3" "$1.new"
    mv -f "$1.new" "$1"
}

ensure_accounts() {
    # 비밀번호가 없고 로그인할 수 없는 서비스별 계정
    local name shell
    getent group "$GROUP" >/dev/null || groupadd --system "$GROUP"
    for name in "${SERVICES[@]}"; do
        if ! id -u "$name" >/dev/null 2>&1; then
            useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin "$name"
        fi
        shell=$(getent passwd "$name" | cut -d: -f7)
        [[ $(id -u "$name") -lt 1000 && $(id -u "$name") -ne 0 && $shell == /usr/sbin/nologin ]] ||
            die "이미 있는 계정 $name 은 포털이 만든 것이 아닙니다. 이름을 바꾸거나 지운 뒤 다시 하세요."
        usermod -aG "$GROUP" "$name"
    done
    # 전용 DB로 설치했던 서버에 남은 계정은 이제 설치 폴더에 들어올 까닭이 없다.
    if [[ $EXTERNAL_DB && " $(id -Gn portal-db 2>/dev/null) " == *" $GROUP "* ]]; then gpasswd -d portal-db "$GROUP" >/dev/null; fi
}

set_permissions() {
    local path owner mode
    while read -r path owner mode; do
        [[ -e $ROOT/$path ]] || continue
        chown -h "$owner" "$ROOT/$path"
        chmod "$mode" "$ROOT/$path"
    done < <(printf '%s\n' "${PERMISSIONS[@]}")
}

# --- 설정 읽기 ---

env_value() {
    # env_value 파일 이름. 앱이 쓰는 python-dotenv와 같게 읽는다: 등호 옆의 빈칸, 따옴표, 빈칸 뒤의 # 설명. 없으면 빈 값
    local line text value='' pattern="^[[:space:]]*(export[[:space:]]+)?$2[[:space:]]*=[[:space:]]*(.*)$"
    local single="^'([^']*)'" double='^"([^"]*)"'
    while IFS= read -r line || [[ $line ]]; do
        [[ ${line%$'\r'} =~ $pattern ]] || continue
        text=${BASH_REMATCH[2]}
        if [[ $text =~ $single || $text =~ $double ]]; then
            value=${BASH_REMATCH[1]}
        else
            [[ $text != \#* ]] || text=''
            value=${text%%[[:space:]]#*}
            value=${value%"${value##*[![:space:]]}"}
        fi
    done <"$1"
    printf '%s' "$value"
}

fill_env_example() {
    # fill_env_example .env.example. 연관 배열 values의 값을 채워 출력한다. 예시에 없는 이름도 빠뜨리지 않고 끝에 더한다.
    local line name
    local -A left=()
    for name in "${!values[@]}"; do left[$name]=1; done
    while IFS= read -r line || [[ $line ]]; do
        line=${line%$'\r'}
        name=${line%%=*}
        if [[ $line == [A-Z]*=* && ${values[$name]+x} ]]; then
            line=$name=${values[$name]}
            unset "left[$name]"
        fi
        printf '%s\n' "$line"
    done <"$1"
    for name in "${!left[@]}"; do printf '%s=%s\n' "$name" "${values[$name]}"; done
}

load_config() {
    # portal.env에서 Caddy에 줄 값을 읽고 검사한다. 아무것도 바꾸지 않으므로 서비스를 멈추기 전에 부른다.
    local file=$ROOT/config/portal.env
    ORIGIN=$(env_value "$file" PUBLIC_ORIGIN)
    TLS=$(env_value "$file" CADDY_TLS)
    HSTS=$(env_value "$file" HSTS_MAX_AGE)
    TLS=${TLS:-internal}
    HSTS=${HSTS:-31536000}
    # http는 CADDY_TLS=off와 함께일 때만 받는다. 주소를 잘못 적은 것만으로 암호화가 꺼지지 않게 한다.
    if [[ $TLS == off ]]; then
        [[ $ORIGIN =~ ^http://[a-z0-9.-]+(:([0-9]+))?$ ]] || die "CADDY_TLS=off(암호화하지 않음)이면 PUBLIC_ORIGIN은 http://192.0.2.10:8443 형식의 소문자 주소여야 합니다: $file"
        ORIGIN_PORT=${BASH_REMATCH[2]:-80}
    else
        [[ $ORIGIN =~ ^https://[a-z0-9.-]+(:([0-9]+))?$ ]] || die "PUBLIC_ORIGIN은 https://portal.example.com 형식의 소문자 주소여야 합니다. 암호화하지 않는 http 주소를 쓰려면 CADDY_TLS=off도 적습니다(README.md의 2번): $file"
        ORIGIN_PORT=${BASH_REMATCH[2]:-443}
    fi
    local mail='^[^[:space:]@"{}]+@[^[:space:]@"{}]+$'
    [[ $TLS == internal || $TLS == off || $TLS =~ $mail ]] || die "CADDY_TLS는 internal, off, 메일 주소 중 하나여야 합니다: $file"
    [[ $HSTS =~ ^[0-9]+$ ]] || die "HSTS_MAX_AGE는 숫자여야 합니다: $file"
    local http
    http=$(env_value "$file" CADDY_HTTP)
    http=${http:-on}
    [[ $http == on || $http == off ]] || die "CADDY_HTTP는 on이나 off여야 합니다: $file"
    AUTO_HTTPS='' CADDY_PORTS=80
    [[ $ORIGIN_PORT == 80 ]] || CADDY_PORTS=80,$ORIGIN_PORT
    if [[ $TLS == off ]]; then
        CADDY_PORTS=$ORIGIN_PORT  # 넘겨줄 https가 없으므로 CADDY_HTTP와 관계없이 이 포트만 연다.
    elif [[ $http == off ]]; then
        # 공개 인증서를 받는 데에는 80이나 443이 필요하다.
        [[ $TLS == internal && $ORIGIN_PORT != 80 ]] || die "CADDY_HTTP=off는 CADDY_TLS=internal일 때만 씁니다: $file"
        AUTO_HTTPS='auto_https disable_redirects' CADDY_PORTS=$ORIGIN_PORT
    fi
}

# --- 받기와 빌드 ---

tool_version() { awk -v name="$1" '$1 == name { print $2 }' "$HERE/tools.conf"; }

mariadb_dir() { sed -n 's/^basedir=//p' "$ROOT/config/my.cnf"; }  # DB를 만든 버전

install_tool() {
    # 받아서 SHA-256을 확인한 것만 쓰고 그 폴더를 출력한다. 버전마다 폴더가 달라 실행 중인 프로그램을 덮어쓰지 않는다.
    local name=$1 version url sha256 work file items target
    read -r version url sha256 < <(awk -v name="$name" '$1 == name { print $2, $3, $4 }' "$HERE/tools.conf")
    target=$ROOT/tools/$name-$version
    if [[ ! -d $target ]]; then
        say "$name $version 받는 중" >&2
        work=$ROOT/build/$name
        rm -rf "${work:?}"
        mkdir -p "$work/out"
        file=$work/$(basename "$url")
        curl -fsSL --retry 3 --connect-timeout 20 -o "$file" "$url" || die "받지 못했습니다: $url"
        sha256sum --check --status <<<"$sha256  $file" || die "SHA-256이 다릅니다: $url"
        # MariaDB의 시험 자료(약 300MB)는 쓰지 않는다.
        tar -xzf "$file" -C "$work/out" --no-same-owner --no-same-permissions --exclude='*/mariadb-test' --exclude='*/sql-bench'
        # 폴더 하나로 묶인 압축 파일은 그 안을 쓴다.
        items=("$work/out"/*)
        if [[ ${#items[@]} == 1 && -d ${items[0]} ]]; then mv "${items[0]}" "$target"; else mv "$work/out" "$target"; fi
        rm -rf "${work:?}"
    fi
    printf '%s' "$target"
}

source_version() {
    # 백업에 남길 앱 버전. git으로 받은 저장소면 커밋도 적는다.
    local version commit
    version=$(sed -n 's/^version = "\(.*\)".*/\1/p' "$1/backend/pyproject.toml" | head -n 1)
    if commit=$(git -C "$1" rev-parse HEAD 2>/dev/null); then version+=" ($commit)"; fi
    printf '%s' "$version"
}

build_app() {
    # $ROOT/app.new에 화면을 빌드하고 백엔드와 의존성을 설치한다. 실행 중인 앱은 건드리지 않는다.
    local source=$1 new=$ROOT/app.new web=$ROOT/build/frontend uv node item
    uv=$(install_tool uv)
    node=$(install_tool node)
    rm -rf "${new:?}" "${web:?}"
    mkdir -m 700 "$new"
    mkdir -p "$web" "$ROOT/build/home" "$new/backend" "$new/frontend" "$new/deploy" "$new/documents"
    for item in package.json package-lock.json index.html vite.config.ts tsconfig.json public src; do cp -r "$source/frontend/$item" "$web"; done
    (
        cd "$web"
        # npm은 임시 폴더에 둔 코드 캐시를 읽는다. 누구나 쓸 수 있는 /tmp를 쓰지 않는다.
        export HOME=$ROOT/build/home TMPDIR=$ROOT/build/home PATH=$node/bin:$PATH
        export npm_config_update_notifier=false
        npm ci --ignore-scripts --no-audit --no-fund
        npm run build
    )
    cp -r "$web/dist" "$new/frontend"
    for item in pyproject.toml uv.lock .python-version alembic.ini app migrations; do cp -r "$source/backend/$item" "$new/backend"; done
    find "$new/backend" -name __pycache__ -prune -exec rm -rf {} +
    # AI 도움말이 읽는 안내. 원본은 저장소에만 둔다. 화면 폴더에 넣으면 누구나 받을 수 있다.
    for item in getting-started.html user-guide.md; do cp "$source/documents/$item" "$new/documents"; done
    # backup.sh와 restore.sh를 root만 고칠 수 있는 곳에서, 설치된 앱과 같은 버전으로 실행하게 한다.
    cp -r "$source/deploy/ubuntu" "$new/deploy"
    source_version "$source" >"$new/version.txt"
    # Python을 root의 홈이 아니라 서비스 계정이 읽을 수 있는 곳에 설치한다.
    HOME=$ROOT/build/home TMPDIR=$ROOT/build/home UV_NO_CONFIG=1 UV_PYTHON_INSTALL_DIR=$ROOT/tools/python UV_PYTHON_INSTALL_BIN=0 UV_PYTHON_PREFERENCE=only-managed \
        UV_PYTHON=$(tool_version python) UV_CACHE_DIR=$ROOT/build/uv-cache UV_LINK_MODE=copy \
        "$uv/uv" sync --locked --no-dev --compile-bytecode --directory "$new/backend"
    lock_programs
}

remove_programs() {
    rm -rf "${ROOT:?}/app" "${ROOT:?}/app.new" "${ROOT:?}/app.old" "${ROOT:?}/tools" "${ROOT:?}/build"
}

lock_programs() {
    # 받기와 빌드가 끝난 뒤에 부른다. 압축 파일과 저장소에 있던 권한을 쓰지 않는다. 프로그램은 root만 고칠 수 있다.
    chown -Rh root:root "$ROOT/app.new" "$ROOT/tools"
    chmod -R u=rwX,go=rX "$ROOT/app.new" "$ROOT/tools"
    chown root:portal-app "$ROOT/app.new"
    chmod 750 "$ROOT/app.new"
    chown "root:$GROUP" "$ROOT/tools"
    chmod 750 "$ROOT/tools"
    rm -rf "${ROOT:?}/build"
}

check_app_config() {
    # check_app_config app.new|app. 그 앱이 portal.env를 받아들이는지 앱의 계정으로 본다. DB에는 접속하지 않는다.
    # 새로 빌드한 앱은 안내 문서까지 본다. 설치된 앱은 문서가 없어도 켤 수 있어야 한다(도움말만 안 된다).
    local options=()
    [[ $1 == app.new ]] || options=(--skip-documents)
    (cd "$ROOT/$1/backend" && runuser -u portal-app -- env PYTHONUTF8=1 PYTHONDONTWRITEBYTECODE=1 \
        .venv/bin/python -m app.serve "$ROOT/config/portal.env" --check ${options[@]+"${options[@]}"}) || die "앱이 설정을 받아들이지 않습니다: $ROOT/config/portal.env"
}

# --- 서비스 ---

write_service_config() {
    # 서비스 설정을 다시 만든다. Caddy의 계정은 비밀 값이 있는 portal.env를 읽지 못하므로 필요한 값만 따로 쓴다.
    # Caddyfile은 Windows와 함께 쓴다. 암호화하지 않을 때만 Ubuntu의 것을 쓴다.
    local source=$1 app_port=$2 name text mariadb='' caddy caddyfile=windows/Caddyfile
    [[ $TLS != off ]] || caddyfile=ubuntu/Caddyfile.http
    [[ $EXTERNAL_DB ]] || mariadb=$(mariadb_dir)
    caddy=$(install_tool caddy)
    write_file "$ROOT/config/Caddyfile" root:portal-caddy 640 <"$source/deploy/$caddyfile"
    write_file "$ROOT/config/caddy.env" root:portal-caddy 640 <<<"PUBLIC_ORIGIN=$ORIGIN
CADDY_TLS=$TLS
CADDY_AUTO_HTTPS=$AUTO_HTTPS
HSTS_MAX_AGE=$HSTS
APP_PORT=$app_port
CADDY_STORAGE=$ROOT/caddy"
    write_file "$ROOT/config/app-port.txt" root:root 600 <<<"$app_port"
    for name in "${SERVICES[@]}"; do
        text=$(<"$HERE/$name.service")
        text=${text//'{{ROOT}}'/$ROOT}
        text=${text//'{{APP_PORT}}'/$app_port}
        text=${text//'{{MARIADB}}'/$mariadb}
        text=${text//'{{CADDY}}'/$caddy/caddy}
        text=$(fill_db_unit "$text")
        write_file "$UNITS/$name.service" root:root 644 <<<"$text"
    done
    systemctl daemon-reload
}

fill_db_unit() {
    # 이미 있는 MariaDB는 순서(After)만 맞춘다. Wants를 쓰면 꺼 둔 서버를 포털이 켠다.
    local text=$1
    if [[ $EXTERNAL_DB ]]; then
        text=${text//'{{DB_WANTS}}'/}
        text=${text//'{{DB_AFTER}}'/mariadb.service}
    else
        text=${text//'{{DB_WANTS}}'/portal-db.service}
        text=${text//'{{DB_AFTER}}'/portal-db.service}
    fi
    printf '%s' "$text"
}

start_database() {
    # 전용 DB는 켜고, 이미 있는 MariaDB는 접속되는지만 본다.
    if [[ $EXTERNAL_DB ]]; then assert_external_db; else systemctl start portal-db; fi
}

services_exist() {
    # 포털의 서비스가 모두 있는가
    local name
    for name in "${SERVICES[@]}"; do [[ -f $UNITS/$name.service ]] || return 1; done
}

wait_app() {
    local port=$1 deadline=$((SECONDS + 180))
    until curl -fsS --noproxy '*' -m 5 -o /dev/null "http://127.0.0.1:$port/api/health" 2>/dev/null; do
        ((SECONDS < deadline)) || die "앱이 시작되지 않았습니다. 로그: journalctl -u portal-app$([[ $EXTERNAL_DB ]] || printf ' -u portal-db') -n 100"
        sleep 1
    done
}

set_curl_args() {
    # 이 서버에서 Caddy에 접속할 때의 curl 인자. DNS가 아직 없어도 되도록 127.0.0.1로 잇는다.
    CURL_ARGS=(-sS -f -m 10 --noproxy '*')
    # https 주소가 IP면 Caddy가 접속받은 IP로 인증서를 고르므로 그 IP에 바로 접속한다.
    [[ $ORIGIN =~ ^https://[0-9.]+(:[0-9]+)?$ ]] || CURL_ARGS+=(--connect-to '::127.0.0.1:')
    [[ $TLS != internal ]] || CURL_ARGS+=(--cacert "$ROOT/caddy/pki/authorities/local/root.crt")
}

wait_caddy() {
    # Caddy에 실제로 접속해 (https면 인증서와) 응답을 확인한다. 공개 인증서는 받는 데 시간이 걸린다.
    local message deadline=$((SECONDS + 120))
    set_curl_args
    until message=$(curl "${CURL_ARGS[@]}" -o /dev/null "$ORIGIN/api/health" 2>&1); do
        ((SECONDS < deadline)) || die "$ORIGIN 에 접속되지 않습니다. 로그: journalctl -u portal-caddy -n 100. $message"
        sleep 1
    done
}

ufw_active() { command -v ufw >/dev/null && [[ $(ufw status) == 'Status: active'* ]]; }

set_firewall() {
    # Caddy만 연다. 앱과 DB는 127.0.0.1에서만 듣는다. 꺼진 방화벽을 켜면 SSH가 끊길 수 있어 켜지 않는다.
    if ! command -v ufw >/dev/null; then
        say "방화벽 ufw가 없습니다. 서버나 클라우드의 방화벽에서 TCP $CADDY_PORTS 만 여세요."
        return
    fi
    printf '[%s]\ntitle=Program portal\ndescription=Program portal (Caddy)\nports=%s/tcp\n' "$UFW_PROFILE" "$CADDY_PORTS" |
        write_file /etc/ufw/applications.d/programportal root:root 644
    if ufw_active; then
        ufw allow "$UFW_PROFILE" >/dev/null
        ufw app update "$UFW_PROFILE" >/dev/null  # 포트를 바꿨으면 규칙에 적용한다.
        say "방화벽 ufw에서 TCP $CADDY_PORTS 을 열었습니다."
    else
        say "방화벽 ufw가 꺼져 있어 그대로 두었습니다. 켜려면 SSH부터 허용하세요(README.md의 2번):"
        say "  sudo ufw allow OpenSSH && sudo ufw allow $UFW_PROFILE && sudo ufw enable"
    fi
}

# --- DB와 앱의 명령 ---

database() {
    # database 프로그램 인자... 앱의 DB 계정으로 mariadb나 mariadb-dump를 실행한다. 이 계정은 포털의 DB만 바꿀 수 있다.
    # 이 서버 안의 연결이라 인증서를 확인하지 않는다.
    local program=$1 file=${DB_ENV:-$ROOT/config/portal.env}
    shift
    if [[ $EXTERNAL_DB ]]; then program=/usr/bin/$program; else program=$(mariadb_dir)/bin/$program; fi
    MYSQL_PWD=$(env_value "$file" DB_PASSWORD) "$program" --no-defaults --protocol=tcp --skip-ssl-verify-server-cert \
        --host="$(env_value "$file" DB_HOST)" --port="$(env_value "$file" DB_PORT)" --user="$(env_value "$file" DB_USER)" \
        --default-character-set=utf8mb4 "$@"
}

database_name() {
    local name file=${DB_ENV:-$ROOT/config/portal.env}
    name=$(env_value "$file" DB_NAME)
    [[ $name =~ ^[A-Za-z0-9_]+$ ]] || die "DB_NAME을 쓸 수 없습니다: $name"
    printf '%s' "$name"
}

empty_database() {
    # 포털의 DB 하나만 비우고 다시 만든다. 계정의 권한은 DB 이름에 걸려 있어 그대로 남는다.
    database mariadb -e "DROP DATABASE IF EXISTS $1; CREATE DATABASE $1 CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_as_ci"
}

count_tables() { database mariadb -N -B -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '$1'"; }

external_db_settings() {
    # external_db_settings 오류|주의. 이미 있는 MariaDB의 설정 가운데 맞지 않는 것을 한 줄씩 출력한다. 읽기만 한다.
    # 문자셋과 정렬은 테이블마다, sql_mode, 시간대, 격리 수준은 앱과 mariadb-dump가 연결마다 정하므로 서버의 값과 관계없다.
    local version packet log_bin format read_only tls connections used per_user flush off='^(0|OFF)$'
    IFS='|' read -r version packet log_bin format read_only tls connections used per_user flush < <(
        database mariadb -N -B -e "SELECT CONCAT_WS('|', VERSION(), @@global.max_allowed_packet, @@global.log_bin, @@global.binlog_format,
            @@global.read_only, @@global.require_secure_transport, @@global.max_connections,
            (SELECT variable_value FROM information_schema.global_status WHERE variable_name = 'MAX_USED_CONNECTIONS'),
            @@global.max_user_connections, @@global.innodb_flush_log_at_trx_commit)"
    ) || true
    if [[ ! $flush ]]; then
        [[ $1 == 주의 ]] || echo "설정을 읽지 못했습니다"
        return
    fi
    if [[ $1 == 오류 ]]; then
        [[ $version == *MariaDB* && $version =~ ^([0-9]+)\.([0-9]+)\. ]] && ((BASH_REMATCH[1] * 1000 + BASH_REMATCH[2] >= 10011)) ||
            echo "MariaDB 10.11 이상이 필요합니다: $version"
        # 앱은 READ COMMITTED로 쓴다. 이 형식의 바이너리 로그는 그 쓰기를 거절한다.
        [[ $log_bin =~ $off || $format != STATEMENT ]] || echo "binlog_format=STATEMENT이면 포털이 저장할 수 없습니다. MIXED나 ROW여야 합니다"
        [[ $read_only =~ $off ]] || echo "read_only가 켜져 있어 포털이 저장할 수 없습니다"
        [[ $tls =~ $off ]] || echo "require_secure_transport가 켜져 있습니다. 앱은 서버 안에서 TLS 없이 접속합니다"
        return
    fi
    ((packet >= 16777216)) || echo "max_allowed_packet이 16M보다 작습니다($packet). 긴 글의 저장이나 복원이 실패할 수 있습니다"
    ((connections - used >= 20)) || echo "연결의 여유가 적습니다. 포털은 20개까지 씁니다: max_connections $connections, 지금까지 가장 많이 쓴 수 $used"
    ((per_user == 0 || per_user >= 25)) || echo "max_user_connections가 25보다 작습니다($per_user). 포털은 20개까지 쓰고 백업도 접속합니다"
    ((flush == 1)) || echo "innodb_flush_log_at_trx_commit이 1이 아닙니다($flush). 정전되면 마지막에 저장한 내용을 잃을 수 있습니다"
}

assert_external_db() {
    # 이미 있는 MariaDB에 포털의 계정으로 접속되고 쓸 수 있는 설정인지 본다. 서비스를 멈추거나 바꾸기 전에 부른다.
    local file=${DB_ENV:-$ROOT/config/portal.env} name problems program
    name=$(database_name) || exit 1
    for program in mariadb mariadb-dump; do
        [[ -x /usr/bin/$program ]] || die "/usr/bin/$program 이 없습니다. 쓰고 있는 MariaDB와 같은 곳에서 클라이언트(mariadb-client)를 설치하세요."
    done
    [[ $(env_value "$file" DB_HOST) == 127.0.0.1 ]] || die "DB_HOST는 127.0.0.1이어야 합니다: $file"
    database mariadb -e 'DO 0' "$name" ||
        die "MariaDB에 포털의 계정으로 접속하지 못했습니다(127.0.0.1:$(env_value "$file" DB_PORT), DB $name). 포털은 이 MariaDB를 켜거나 끄지 않습니다. 확인: sudo systemctl status mariadb, 접속 정보: $file"
    problems=$(external_db_settings 오류)
    [[ ! $problems ]] || die "이미 있는 MariaDB의 설정이 맞지 않습니다. 다른 프로그램도 쓰는 서버이므로 포털이 바꾸지 않습니다."$'\n'"$problems"
}

app_cli() {
    # app_cli 계정 인자... 설치된 앱의 관리 명령. 종료 코드 3은 없거나 내용이 다른 파일이 있다는 뜻이다.
    local user=$1
    shift
    (cd "$ROOT/app/backend" && exec runuser -u "$user" -- env PYTHONUTF8=1 PYTHONDONTWRITEBYTECODE=1 \
        .venv/bin/python -m app.cli --env-file "$ROOT/config/portal.env" "$@")
}

dump_complete() {
    # mariadb-dump는 끝까지 쓴 파일의 마지막 줄에만 이 말을 적는다.
    [[ $(tail -c 200 "$1" | tr -d '\0') == *'-- Dump completed'* ]]
}

file_sha256() { sha256sum <"$1" | cut -d' ' -f1; }
