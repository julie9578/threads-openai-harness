import { copyFile, mkdir, readFile, stat, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const helper = fileURLToPath(new URL('./sqlite_store.py', import.meta.url));

async function call(dir, request) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), [helper, path.join(dir, 'threads.sqlite3')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = ''; let errorOutput = '';
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', data => { output += data; }); child.stderr.on('data', data => { errorOutput += data; });
    child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(errorOutput.trim() || `SQLite 저장소 프로세스 실패 (${code})`));
      try { resolve(JSON.parse(output)); } catch (error) { reject(error); }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(request));
  });
}

export async function migrateJsonState(dir) {
  const source = path.join(dir, 'state.json');
  let text;
  try { text = await readFile(source, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    let hasBackup = false;
    try { await stat(path.join(dir, 'state.json.migrated')); hasBackup = true; }
    catch (backupError) { if (backupError.code !== 'ENOENT') throw backupError; }
    if (hasBackup) {
      try { await stat(path.join(dir, 'threads.sqlite3')); }
      catch (dbError) { if (dbError.code === 'ENOENT') throw new Error('SQLite DB가 없습니다. 기존 JSON 백업을 확인하세요.'); throw dbError; }
    }
    return;
  }
  const backup = path.join(dir, 'state.json.migrated');
  const state = JSON.parse(text);
  const result = await call(dir, { operation: 'migrate', state });
  if (!result.migrated) {
    const current = await call(dir, { operation: 'load' });
    if (JSON.stringify(current) !== JSON.stringify(state)) throw new Error('기존 JSON과 SQLite DB가 모두 존재합니다. 보존된 이력을 확인한 뒤 수동으로 정리하세요.');
  }
  try { await copyFile(source, backup, constants.COPYFILE_EXCL); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (await readFile(backup, 'utf8') !== text) throw new Error('기존 JSON 백업이 현재 파일과 다릅니다. 수동으로 확인하세요.');
  }
  await unlink(source);
}

export async function loadSqliteState(dir) {
  await migrateJsonState(dir);
  return call(dir, { operation: 'load' });
}

export async function saveSqliteState(dir, state) {
  return call(dir, { operation: 'save', state });
}

export async function loadCommentReplyState(dir) {
  return call(dir, { operation: 'load_comment_replies' });
}

export async function insertCommentReply(dir, record) {
  return call(dir, { operation: 'insert_comment_reply', record });
}

export async function saveCommentReply(dir, record) {
  return call(dir, { operation: 'save_comment_reply', record });
}

export async function initializeCommentReplies(dir, records) {
  return call(dir, { operation: 'initialize_comment_replies', records });
}

export async function loadDiscoveryState(dir) {
  return call(dir, { operation: 'load_discovery_state' });
}

export async function insertDiscoveredReply(dir, record) {
  return call(dir, { operation: 'insert_discovered_reply', record });
}

export async function saveDiscoveredReply(dir, record) {
  return call(dir, { operation: 'save_discovered_reply', record });
}

export async function initializeDiscovery(dir, records) {
  return call(dir, { operation: 'initialize_discovery', records });
}
