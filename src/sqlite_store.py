import json
import os
import sqlite3
import sys


def validate(state):
    if not isinstance(state, dict) or not isinstance(state.get('history'), list) or 'pending' not in state:
        raise ValueError('상태 파일이 올바르지 않습니다.')
    for item in state['history']:
        if not isinstance(item, dict) or item.get('status') not in ('draft', 'published') or not isinstance(item.get('date'), str) or not isinstance(item.get('text'), str) or not item['text'].strip():
            raise ValueError('상태 파일이 올바르지 않습니다.')
    if state['pending'] is not None and not isinstance(state['pending'], dict):
        raise ValueError('상태 파일이 올바르지 않습니다.')


def main():
    os.umask(0o077)
    request = json.load(sys.stdin)
    db = sqlite3.connect(sys.argv[1], timeout=30)
    try:
        db.execute('PRAGMA busy_timeout=30000')
        db.execute('PRAGMA journal_mode=WAL')
        db.executescript('''
            CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS posts (
                id INTEGER PRIMARY KEY,
                date TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('draft','published')),
                text TEXT NOT NULL,
                record_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS pending (singleton INTEGER PRIMARY KEY CHECK(singleton=1), record_json TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS comment_replies (
                comment_id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                record_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS comment_reply_metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS discovered_replies (
                media_id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                record_json TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS discovery_metadata (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );
        ''')
        operation = request['operation']
        marker = db.execute("SELECT value FROM metadata WHERE key='initialized'").fetchone()
        if operation == 'load' and marker is None:
            has_rows = db.execute('SELECT EXISTS(SELECT 1 FROM posts) OR EXISTS(SELECT 1 FROM pending)').fetchone()[0]
            if has_rows:
                raise ValueError('SQLite 초기화 상태가 올바르지 않습니다.')
        if operation == 'load':
            history = [json.loads(row[0]) for row in db.execute('SELECT record_json FROM posts ORDER BY id')]
            row = db.execute('SELECT record_json FROM pending WHERE singleton=1').fetchone()
            print(json.dumps({'history': history, 'pending': json.loads(row[0]) if row else None}, ensure_ascii=False))
        elif operation in ('save', 'migrate'):
            state = request['state']
            validate(state)
            db.execute('BEGIN IMMEDIATE')
            with db:
                if operation == 'migrate' and db.execute("SELECT value FROM metadata WHERE key='initialized'").fetchone():
                    print(json.dumps({'migrated': False}))
                    return
                db.execute('DELETE FROM posts')
                db.execute('DELETE FROM pending')
                for item in state['history']:
                    db.execute('INSERT INTO posts(date,status,text,record_json) VALUES(?,?,?,?)', (item['date'], item['status'], item['text'], json.dumps(item, ensure_ascii=False)))
                if state['pending'] is not None:
                    db.execute('INSERT INTO pending(singleton,record_json) VALUES(1,?)', (json.dumps(state['pending'], ensure_ascii=False),))
                db.execute("INSERT OR REPLACE INTO metadata(key,value) VALUES('initialized','1')")
            print(json.dumps({'migrated': operation == 'migrate'}))
        elif operation == 'load_comment_replies':
            records = [json.loads(row[0]) for row in db.execute('SELECT record_json FROM comment_replies ORDER BY rowid')]
            initialized = db.execute("SELECT value FROM comment_reply_metadata WHERE key='initialized'").fetchone()
            print(json.dumps({'records': records, 'initialized': bool(initialized)}, ensure_ascii=False))
        elif operation == 'insert_comment_reply':
            record = request['record']
            with db:
                db.execute('INSERT OR IGNORE INTO comment_replies(comment_id,status,record_json) VALUES(?,?,?)',
                           (record['commentId'], record['status'], json.dumps(record, ensure_ascii=False)))
                inserted = db.execute('SELECT changes()').fetchone()[0] == 1
            print(json.dumps({'inserted': inserted}))
        elif operation == 'save_comment_reply':
            record = request['record']
            with db:
                db.execute('INSERT INTO comment_replies(comment_id,status,record_json) VALUES(?,?,?) '
                           'ON CONFLICT(comment_id) DO UPDATE SET status=excluded.status,record_json=excluded.record_json',
                           (record['commentId'], record['status'], json.dumps(record, ensure_ascii=False)))
            print(json.dumps({'saved': True}))
        elif operation == 'initialize_comment_replies':
            records = request['records']
            db.execute('BEGIN IMMEDIATE')
            with db:
                for record in records:
                    db.execute('INSERT OR IGNORE INTO comment_replies(comment_id,status,record_json) VALUES(?,?,?)',
                               (record['commentId'], record['status'], json.dumps(record, ensure_ascii=False)))
                db.execute("INSERT OR IGNORE INTO comment_reply_metadata(key,value) VALUES('initialized','1')")
            print(json.dumps({'initialized': True, 'count': len(records)}))
        elif operation == 'load_discovery_state':
            records = [json.loads(row[0]) for row in db.execute('SELECT record_json FROM discovered_replies ORDER BY rowid')]
            initialized = db.execute("SELECT value FROM discovery_metadata WHERE key='initialized'").fetchone()
            print(json.dumps({'records': records, 'initialized': bool(initialized)}, ensure_ascii=False))
        elif operation == 'insert_discovered_reply':
            record = request['record']
            with db:
                db.execute('INSERT OR IGNORE INTO discovered_replies(media_id,status,record_json) VALUES(?,?,?)',
                           (record['mediaId'], record['status'], json.dumps(record, ensure_ascii=False)))
                inserted = db.execute('SELECT changes()').fetchone()[0] == 1
            print(json.dumps({'inserted': inserted}))
        elif operation == 'save_discovered_reply':
            record = request['record']
            with db:
                db.execute('INSERT INTO discovered_replies(media_id,status,record_json) VALUES(?,?,?) '
                           'ON CONFLICT(media_id) DO UPDATE SET status=excluded.status,record_json=excluded.record_json',
                           (record['mediaId'], record['status'], json.dumps(record, ensure_ascii=False)))
            print(json.dumps({'saved': True}))
        elif operation == 'initialize_discovery':
            records = request['records']
            with db:
                for record in records:
                    db.execute('INSERT OR IGNORE INTO discovered_replies(media_id,status,record_json) VALUES(?,?,?)',
                               (record['mediaId'], record['status'], json.dumps(record, ensure_ascii=False)))
                db.execute("INSERT OR IGNORE INTO discovery_metadata(key,value) VALUES('initialized','1')")
            print(json.dumps({'initialized': True, 'count': len(records)}))
        else:
            raise ValueError('알 수 없는 저장소 명령입니다.')
    finally:
        db.close()


if __name__ == '__main__':
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        stream.reconfigure(encoding='utf-8')
    try:
        main()
    except Exception as error:
        print('SQLite 저장소 오류: ' + str(error), file=sys.stderr)
        sys.exit(1)
