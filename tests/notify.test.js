import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_ALERT_LENGTH, buildMessage, scrub, sendAlert } from '../src/notify.js';

const URL_OK = 'https://discord.com/api/webhooks/123456789/abcdefghijklmnop';

test('알림 메시지에 실패한 서비스와 최근 로그를 담는다', () => {
  const text = buildMessage({ unit: 'threads-harness.service', host: 'srv', log: '오류: 검토를 3회 거쳐도 승인되지 않아 게시하지 않았습니다.\n\n', env: {} });
  assert.match(text, /^\[Threads 하네스\] threads-harness\.service 실패 \(srv\)/);
  assert.ok(text.includes('오류: 검토를 3회 거쳐도 승인되지 않아 게시하지 않았습니다.'));
  assert.ok(text.includes('```'));
});

test('로그를 가져오지 못하면 확인 방법을 안내한다', () => {
  const text = buildMessage({ unit: 'threads-token-refresh.service', host: 'srv', log: '', env: {} });
  assert.ok(text.includes('journalctl -u threads-token-refresh.service'));
});

test('토큰, API 키, 웹훅 주소는 메시지에서 가린다', () => {
  const env = { THREADS_ACCESS_TOKEN: 'THREADSTOKEN12345', GEMINI_API_KEY: 'GEMINIKEY12345', OPENAI_API_KEY: 'sk-openai-secret', ALERT_WEBHOOK_URL: URL_OK };
  const log = `요청 실패 THREADSTOKEN12345 and GEMINIKEY12345 and sk-openai-secret via ${URL_OK}\nurl?access_token=abc.def-ghi&x=1 key=zzzzzzzz ${'A'.repeat(70)}`;
  const text = buildMessage({ unit: 'u.service', host: 'h', log, env });
  for (const secret of ['THREADSTOKEN12345', 'GEMINIKEY12345', 'sk-openai-secret', URL_OK, 'abc.def-ghi', 'zzzzzzzz', 'A'.repeat(70)]) {
    assert.ok(!text.includes(secret), `leaked: ${secret}`);
  }
  assert.ok(text.includes('***'));
  assert.equal(scrub('짧은 값 abc', { GEMINI_API_KEY: 'abc' }), '짧은 값 abc');
});

test('긴 로그는 앞부분과 끝부분을 남기고 길이를 제한한다', () => {
  const log = Array.from({ length: 200 }, (_, i) => `줄 ${i} ${'가'.repeat(30)}`).join('\n');
  const text = buildMessage({ unit: 'u.service', host: 'h', log, env: {} });
  assert.ok(text.length <= MAX_ALERT_LENGTH + 20);
  assert.ok(text.includes('중략'));
  assert.ok(text.startsWith('[Threads 하네스] u.service 실패'));
  assert.ok(text.includes('줄 199'));
});

test('Discord와 Slack이 모두 읽는 형식으로 웹훅에 보낸다', async () => {
  let request;
  await sendAlert({ url: URL_OK, text: '실패 알림', fetchImpl: async (url, options) => { request = { url, ...options }; return { ok: true, status: 204 }; } });
  assert.equal(request.url, URL_OK);
  assert.equal(request.method, 'POST');
  assert.equal(request.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(request.body), { content: '실패 알림', text: '실패 알림' });
});

test('웹훅이 없거나 잘못됐거나 실패하면 알림을 보내지 못했다고 알린다', async () => {
  const never = async () => { throw new Error('호출되면 안 됩니다.'); };
  await assert.rejects(sendAlert({ url: '', text: 'x', fetchImpl: never }), /ALERT_WEBHOOK_URL이 설정되지 않아/);
  await assert.rejects(sendAlert({ url: 'not a url', text: 'x', fetchImpl: never }), /올바른 URL/);
  await assert.rejects(sendAlert({ url: 'http://example.com/hook', text: 'x', fetchImpl: never }), /https/);
  await assert.rejects(sendAlert({ url: URL_OK, text: 'x', fetchImpl: async () => ({ ok: false, status: 404 }) }), /HTTP 404/);
});
