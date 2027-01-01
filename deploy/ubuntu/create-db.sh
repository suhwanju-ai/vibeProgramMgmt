#!/usr/bin/env bash
# 서버에 이미 있는 MariaDB에 포털의 데이터베이스와 계정을 만든다. install.sh --external-db 전에 한 번 실행한다.
#   sudo deploy/ubuntu/create-db.sh
# 만드는 것은 데이터베이스 portal과, 이 서버 안에서만 접속할 수 있는 계정 portal뿐이다. 계정은 그 데이터베이스만 쓸 수 있다.
# 다른 데이터베이스, 계정, 서버 설정은 바꾸지 않는다. portal이라는 데이터베이스나 계정이 이미 있으면 아무것도 바꾸지 않고 멈춘다.
# MariaDB의 root 비밀번호는 mariadb 명령이 직접 물으며 저장하지 않는다. 비밀번호 없이 접속되는 서버면 묻지 않는다.
# 포털 계정의 비밀번호는 새로 만들어 root만 읽을 수 있는 /root/portal-db.env에 적는다. 화면에는 보이지 않는다.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

while (($#)); do
    case $1 in
        -h | --help) usage ;;
        *) usage 1 >&2 ;;
    esac
done
require_root
[[ -x /usr/bin/mariadb ]] || die "/usr/bin/mariadb가 없습니다. 이미 있는 MariaDB를 쓸 때만 필요한 스크립트입니다. 없으면 install.sh를 --external-db 없이 실행하세요."
[[ ! -e $DB_ACCOUNT && ! -L $DB_ACCOUNT ]] || die "이미 만들었습니다: $DB_ACCOUNT. 이 계정으로 install.sh --external-db를 실행하세요."
assert_safe_folder "$(dirname "$DB_ACCOUNT")"

# 이 서버의 소켓으로만 접속하므로 인증서는 확인하지 않는다. 소켓의 위치는 서버의 설정 파일(/etc/mysql)에서 읽는다.
root_client=(/usr/bin/mariadb --protocol=socket --skip-ssl-verify-server-cert --user=root --default-character-set=utf8mb4 --batch --skip-column-names)
if ! "${root_client[@]}" -e 'DO 0' </dev/null >/dev/null 2>&1; then
    # 터미널이 없으면 mariadb가 아래 SQL의 첫 줄을 비밀번호로 읽는다.
    { : </dev/tty; } 2>/dev/null || die "MariaDB의 root 비밀번호를 입력할 터미널이 필요합니다."
    say "MariaDB의 root 비밀번호를 입력하세요(Ubuntu의 비밀번호가 아닙니다)."
    root_client+=(--password)
fi

password=$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')
# 서버에는 해시(mysql_native_password)만 보낸다. 비밀번호를 보내면 서버의 쿼리 로그와 바이너리 로그에 그대로 남는다.
sha1_bytes() { sha1sum | sed 's/ .*//; s/../\\x&/g'; }
# shellcheck disable=SC2059  # 형식 문자열로 바이트를 만든다.
hash=$(printf "$(printf '%s' "$password" | sha1_bytes)" | sha1sum | cut -d' ' -f1)
hash="*${hash^^}"
trap 'rm -f "$DB_ACCOUNT.new" "$DB_ACCOUNT.error"' EXIT
trap 'exit 1' INT TERM HUP
(umask 077 && : >"$DB_ACCOUNT.new" && : >"$DB_ACCOUNT.error")  # 만든 뒤에 비밀번호를 적지 못하는 일이 없게 먼저 확인한다.

# SQL은 표준 입력으로만 넘긴다. 검사하는 블록이 실패하면 mariadb가 뒤의 문장을 실행하지 않고 끝난다.
# IF NOT EXISTS를 쓰지 않는다. 그사이 누가 만들었으면 고치지 않고 실패해야 한다.
# user, database: 어디까지 만들었는지의 표시. 오류에는 실행한 문장이 모두 함께 나오므로 ERROR 줄만 보여 준다.
code=0
output=$("${root_client[@]}" 2>"$DB_ACCOUNT.error" <<SQL
SET SESSION sql_mode = 'TRADITIONAL';
DELIMITER //
BEGIN NOT ATOMIC
    DECLARE address TEXT DEFAULT REPLACE(COALESCE(@@global.bind_address, ''), ' ', '');
    IF VERSION() NOT LIKE '%MariaDB%' OR SUBSTRING_INDEX(VERSION(), '.', 1) * 1000 + SUBSTRING_INDEX(SUBSTRING_INDEX(VERSION(), '.', 2), '.', -1) < 10011 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'MariaDB 10.11 이상이 필요합니다.';
    END IF;
    IF EXISTS (SELECT 1 FROM information_schema.schemata WHERE schema_name = 'portal') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '데이터베이스 portal이 이미 있습니다.';
    END IF;
    IF EXISTS (SELECT 1 FROM mysql.global_priv WHERE User = 'portal') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '계정 portal이 이미 있습니다.';
    END IF;
    IF @@global.skip_networking OR NOT (address IN ('', '*', '0.0.0.0', '::') OR FIND_IN_SET('127.0.0.1', address) OR FIND_IN_SET('localhost', address)) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '127.0.0.1에서 접속을 받지 않는 서버입니다(bind-address, skip-networking).';
    END IF;
    IF @@global.strict_password_validation AND EXISTS (SELECT 1 FROM information_schema.plugins WHERE plugin_type = 'PASSWORD VALIDATION' AND plugin_status = 'ACTIVE') THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '비밀번호 규칙 플러그인이 해시로 계정 만들기를 막습니다(strict_password_validation).';
    END IF;
END//
DELIMITER ;
CREATE USER 'portal'@'localhost' IDENTIFIED BY PASSWORD '$hash', 'portal'@'127.0.0.1' IDENTIFIED BY PASSWORD '$hash' PASSWORD EXPIRE NEVER;
SELECT 'user';
CREATE DATABASE portal CHARACTER SET utf8mb4 COLLATE utf8mb4_uca1400_as_ci;
SELECT 'database';
GRANT ALL PRIVILEGES ON portal.* TO 'portal'@'localhost';
GRANT ALL PRIVILEGES ON portal.* TO 'portal'@'127.0.0.1';
SELECT @@global.port;
SQL
) || code=$?
if ((code)); then
    grep -E '^(ERROR|[a-z/]*mariadb:)' "$DB_ACCOUNT.error" >&2 || true
    [[ $output == *user* ]] || die "만들지 못했습니다. 아무것도 바꾸지 않았습니다."
    remains="DROP USER 'portal'@'localhost', 'portal'@'127.0.0.1';"
    [[ $output != *database* ]] || remains="DROP DATABASE portal; $remains"
    die "끝까지 만들지 못했습니다. sudo mariadb -u root -p 로 접속해 방금 만든 것을 지운 뒤 다시 하세요: $remains"
fi
port=${output##*$'\n'}

write_file "$DB_ACCOUNT" root:root 600 <<CONF
# create-db.sh가 만든 포털의 DB 계정. 비밀이다. install.sh --external-db가 읽는다.
DB_HOST=127.0.0.1
DB_PORT=$port
DB_NAME=portal
DB_USER=portal
DB_PASSWORD=$password
CONF
say "데이터베이스 portal과 계정 portal을 만들었습니다. 접속 정보: $DB_ACCOUNT"

use_external_db
DB_ENV=$DB_ACCOUNT
assert_external_db
while IFS= read -r line; do say "주의: 이미 있는 MariaDB의 $line"; done < <(external_db_settings 주의)
say "이제 install.sh를 --external-db와 함께 실행하세요."
