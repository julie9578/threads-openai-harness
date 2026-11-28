import { chown, open, readFile, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{80,}$/;

function parseEnv(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const index = line.indexOf('=');
    if (index > 0) values[line.slice(0, index)] = line.slice(index + 1);
  }
  return values;
}

async function getJson(fetchImpl, url, secrets) {
  const scrub = text => secrets.reduce((value, secret) => value.split(secret).join('***'), String(text));
  let response;
  try { response = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) }); }
  catch (error) { throw new Error(scrub(`요청 실패: ${error.message}`)); }
  const body = await response.text();
  if (!response.ok) throw new Error(scrub(`HTTP ${response.status}: ${body.slice(0, 300)}`));
  try { return JSON.parse(body); } catch { throw new Error('응답이 JSON이 아닙니다.'); }
}

// Refreshes the long-lived Threads token in an EnvironmentFile and replaces it atomically.
// The old token stays in place on any failure.
export async function refreshEnvFile(envPath, { fetchImpl = fetch, now = new Date() } = {}) {
  const original = await readFile(envPath, 'utf8');
  const env = parseEnv(original);
  const token = env.THREADS_ACCESS_TOKEN;
  const userId = env.THREADS_USER_ID;
  if (!token || !TOKEN_PATTERN.test(token)) throw new Error('THREADS_ACCESS_TOKEN이 비어 있거나 형식이 올바르지 않습니다.');
  if (!/^\d+$/.test(userId || '')) throw new Error('THREADS_USER_ID가 비어 있거나 숫자가 아닙니다.');

  const refreshed = await getJson(fetchImpl, `https://graph.threads.net/refresh_access_token?${new URLSearchParams({ grant_type: 'th_refresh_token', access_token: token })}`, [token]);
  const next = refreshed.access_token;
  const expiresIn = Number(refreshed.expires_in);
  if (typeof next !== 'string' || !TOKEN_PATTERN.test(next) || !(expiresIn > 0)) throw new Error('갱신 응답 형식이 올바르지 않습니다.');

  const me = await getJson(fetchImpl, `https://graph.threads.net/v1.0/me?${new URLSearchParams({ fields: 'id', access_token: next })}`, [token, next]);
  if (String(me.id) !== userId) throw new Error('갱신된 토큰의 사용자 ID가 THREADS_USER_ID와 다릅니다.');

  const updated = original.split(/(\r?\n)/).map(part => part.startsWith('THREADS_ACCESS_TOKEN=') ? `THREADS_ACCESS_TOKEN=${next}` : part).join('');
  const info = await stat(envPath);
  const temp = path.join(path.dirname(envPath), `.${path.basename(envPath)}.refresh-tmp`);
  const handle = await open(temp, 'w', info.mode & 0o777);
  try {
    await handle.writeFile(updated, 'utf8');
    await handle.sync();
  } finally { await handle.close(); }
  try {
    if (process.platform !== 'win32') await chown(temp, info.uid, info.gid);
    await rename(temp, envPath);
  } catch (error) { await rm(temp, { force: true }); throw error; }

  return { expiresAt: new Date(now.getTime() + expiresIn * 1000) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const envPath = process.argv[2] || '/etc/threads-harness.env';
  refreshEnvFile(envPath).then(
    ({ expiresAt }) => console.log(`Threads 토큰 갱신 완료. 새 만료 예정: ${expiresAt.toISOString()}`),
    error => { console.error(`Threads 토큰 갱신 실패 (기존 토큰 유지): ${error.message}`); process.exitCode = 1; },
  );
}
