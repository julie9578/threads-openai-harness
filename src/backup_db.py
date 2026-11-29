"""Back up the live SQLite DB with SQLite's online backup API.

Usage: python3 backup_db.py <source.sqlite3> <backup-dir> [keep=14]

Never copy a live SQLite file (or its -wal/-shm files) with cp: the copy can be torn.
The backup API takes a consistent snapshot even while the harness is writing.
"""
import datetime
import os
import sqlite3
import sys

# Messages are Korean; force UTF-8 so logs and callers do not depend on the console code page (e.g. cp949 on Windows).
for stream in (sys.stdout, sys.stderr):
    stream.reconfigure(encoding='utf-8')


def backup(source, dest_dir, keep=14):
    if not os.path.isfile(source):
        # sqlite3.connect would silently create an empty DB, which must never be backed up as if it were real.
        raise SystemExit(f'오류: DB 파일이 없습니다: {source}')
    os.makedirs(dest_dir, mode=0o700, exist_ok=True)
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d-%H%M%S')
    target = os.path.join(dest_dir, f'threads-{stamp}.sqlite3')
    partial = target + '.part'
    if os.path.exists(partial):
        os.remove(partial)
    src = sqlite3.connect(source)
    dst = sqlite3.connect(partial)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    check = sqlite3.connect(partial)
    try:
        result = check.execute('PRAGMA integrity_check').fetchone()[0]
        tables = {row[0] for row in check.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    finally:
        check.close()
    if result != 'ok' or not {'posts', 'pending'} <= tables:
        os.remove(partial)
        raise SystemExit(f'오류: 백업 검증에 실패했습니다 (integrity_check={result}, tables={sorted(tables)})')
    os.chmod(partial, 0o600)
    os.replace(partial, target)
    old = sorted(name for name in os.listdir(dest_dir) if name.startswith('threads-') and name.endswith('.sqlite3'))
    removed = old[:-keep] if keep > 0 else []
    for name in removed:
        os.remove(os.path.join(dest_dir, name))
    print(f'백업 완료: {target} ({os.path.getsize(target)} bytes), 보관 {len(old) - len(removed)}개, 정리 {len(removed)}개')
    return target


if __name__ == '__main__':
    if len(sys.argv) < 3:
        raise SystemExit('사용법: backup_db.py <source.sqlite3> <backup-dir> [keep]')
    backup(sys.argv[1], sys.argv[2], int(sys.argv[3]) if len(sys.argv) > 3 else 14)
