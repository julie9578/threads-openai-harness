import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../src/backup_db.py', import.meta.url));
const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');

function py(code, ...args) { return execFileSync(python, ['-c', code, ...args], { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } }); }
function makeDb(file) {
  py('import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("create table posts(id integer primary key, text text)"); c.execute("create table pending(id integer)"); c.execute("insert into posts(text) values (?)", ("본문",)); c.commit()', file);
}

test('백업은 일관된 사본을 만들고 내용이 같다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'backup-'));
  try {
    const db = path.join(dir, 'threads.sqlite3');
    makeDb(db);
    const out = path.join(dir, 'backups');
    const result = spawnSync(python, [script, db, out, '14'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const files = readdirSync(out);
    assert.equal(files.length, 1);
    assert.match(files[0], /^threads-\d{8}-\d{6}\.sqlite3$/);
    assert.equal(py('import sqlite3,sys; print(sqlite3.connect(sys.argv[1]).execute("select text from posts").fetchone()[0])', path.join(out, files[0])).trim(), '본문');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('보관 개수를 넘는 오래된 백업만 지운다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'backup-'));
  try {
    const db = path.join(dir, 'threads.sqlite3');
    makeDb(db);
    const out = path.join(dir, 'backups');
    py('import os,sys; os.makedirs(sys.argv[1], exist_ok=True)', out);
    for (const name of ['threads-20200101-000000.sqlite3', 'threads-20200102-000000.sqlite3', 'threads-20200103-000000.sqlite3']) writeFileSync(path.join(out, name), 'old');
    writeFileSync(path.join(out, 'notes.txt'), '관계없는 파일');
    const result = spawnSync(python, [script, db, out, '2'], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const files = readdirSync(out).sort();
    assert.equal(files.length, 3);
    assert.ok(files.includes('notes.txt'));
    assert.ok(!files.includes('threads-20200101-000000.sqlite3'));
    assert.ok(!files.includes('threads-20200102-000000.sqlite3'));
    assert.ok(files.some(name => name > 'threads-2021'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('원본 DB가 없으면 빈 DB를 만들어 백업하지 않고 실패한다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'backup-'));
  try {
    const db = path.join(dir, 'missing.sqlite3');
    const result = spawnSync(python, [script, db, path.join(dir, 'backups')], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DB 파일이 없습니다/);
    assert.ok(!existsSync(db), '원본 경로에 빈 DB가 생기면 안 됩니다.');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('필요한 테이블이 없는 DB는 백업으로 인정하지 않는다', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'backup-'));
  try {
    const db = path.join(dir, 'other.sqlite3');
    py('import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute("create table x(a)"); c.commit()', db);
    const out = path.join(dir, 'backups');
    const result = spawnSync(python, [script, db, out], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /검증에 실패/);
    assert.deepEqual(readdirSync(out), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
