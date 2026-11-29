import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMissedMessage, checkPosted, findProblem, seoulDate } from '../src/check-posted.js';

const SILENT = { log() {}, error() {} };
const ENV = { PUBLISH_ENABLED: 'true', ALERT_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/status' };

test('한국 날짜 기준으로 오늘 날짜를 계산한다', () => {
  assert.equal(seoulDate(new Date('2026-11-29T00:30:00Z')), '2026-11-29');
  assert.equal(seoulDate(new Date('2026-11-28T15:30:00Z')), '2026-11-29');
});

test('오늘 게시 기록이 있으면 문제가 없고, 초안만 있으면 누락으로 본다', () => {
  assert.equal(findProblem({ history: [{ date: '2026-11-29', status: 'published' }], pending: null }, '2026-11-29'), null);
  assert.match(findProblem({ history: [{ date: '2026-11-29', status: 'draft' }, { date: '2026-11-28', status: 'published' }], pending: null }, '2026-11-29'), /기록에 없습니다/);
  assert.match(findProblem({ history: [], pending: { date: '2026-11-29' } }, '2026-11-29'), /pending/);
});

test('게시가 확인되면 알림을 보내지 않는다', async () => {
  const result = await checkPosted({ dir: 'd', env: ENV, now: new Date('2026-11-29T01:00:00Z'), load: async () => ({ history: [{ date: '2026-11-29', status: 'published' }], pending: null }), send: async () => { throw new Error('호출되면 안 됩니다.'); }, log: SILENT });
  assert.equal(result, 'ok');
});

test('게시가 없으면 상태 채널로 누락 알림을 보낸다', async () => {
  let sent;
  const result = await checkPosted({ dir: 'd', env: ENV, now: new Date('2026-11-29T01:00:00Z'), load: async () => ({ history: [], pending: null }), send: async args => { sent = args; }, log: SILENT });
  assert.equal(result, 'alerted');
  assert.equal(sent.url, ENV.ALERT_WEBHOOK_URL);
  assert.match(sent.text, /2026-11-29 게시가 확인되지 않았습니다/);
});

test('자동 게시가 꺼져 있으면 점검하지 않는다', async () => {
  const never = async () => { throw new Error('호출되면 안 됩니다.'); };
  assert.equal(await checkPosted({ dir: 'd', env: { ...ENV, PUBLISH_ENABLED: 'false' }, load: never, send: never, log: SILENT }), 'skipped');
});

test('누락 알림에서도 비밀 값은 가린다', () => {
  const text = buildMissedMessage({ date: '2026-11-29', reason: `토큰 THREADSTOKEN12345 노출`, host: 'srv', env: { THREADS_ACCESS_TOKEN: 'THREADSTOKEN12345' } });
  assert.ok(!text.includes('THREADSTOKEN12345'));
});
