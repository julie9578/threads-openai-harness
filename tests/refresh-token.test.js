import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { refreshEnvFile } from '../src/refresh-token.js';

const OLD = 'THold' + 'a'.repeat(100);
const NEW = 'THnew' + 'b'.repeat(100);
const ENV = `AI_PROVIDER=gemini\nTHREADS_USER_ID=123\nTHREADS_ACCESS_TOKEN=${OLD}\nPUBLISH_ENABLED=false\n`;
const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });

async function envFile(t, text = ENV) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'threads-refresh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'threads-harness.env');
  await writeFile(file, text);
  return file;
}

test('토큰을 갱신하고 다른 줄은 그대로 둔다', async t => {
  const file = await envFile(t);
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    return url.includes('refresh_access_token') ? json({ access_token: NEW, token_type: 'bearer', expires_in: 5184000 }) : json({ id: '123' });
  };
  const { expiresAt } = await refreshEnvFile(file, { fetchImpl, now: new Date('2026-11-28T00:00:00Z') });
  assert.equal(await readFile(file, 'utf8'), ENV.replace(OLD, NEW));
  assert.equal(expiresAt.toISOString(), '2027-01-27T00:00:00.000Z');
  assert.match(urls[0], /grant_type=th_refresh_token/);
  assert.match(urls[1], new RegExp(`access_token=${NEW}`));
  assert.deepEqual(await readdir(path.dirname(file)), ['threads-harness.env']);
});

test('실패하면 기존 토큰을 유지하고 오류에 토큰을 노출하지 않는다', async t => {
  const cases = [
    async () => json({ error: { message: `bad ${OLD}` } }, 400),
    async () => json({ access_token: 'short', expires_in: 10 }),
    async url => url.includes('refresh_access_token') ? json({ access_token: NEW, expires_in: 100 }) : json({ id: '999' }),
    async () => { throw new Error(`network ${OLD}`); },
  ];
  for (const fetchImpl of cases) {
    const file = await envFile(t);
    await assert.rejects(refreshEnvFile(file, { fetchImpl }), error => !error.message.includes(OLD) && !error.message.includes(NEW));
    assert.equal(await readFile(file, 'utf8'), ENV);
  }
});

test('토큰이나 사용자 ID가 없으면 네트워크 요청 없이 실패한다', async t => {
  for (const text of [ENV.replace(OLD, ''), ENV.replace('THREADS_USER_ID=123', 'THREADS_USER_ID=')]) {
    const file = await envFile(t, text);
    await assert.rejects(refreshEnvFile(file, { fetchImpl: async () => assert.fail('요청하면 안 됨') }));
  }
});
