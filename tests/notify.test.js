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

import { buildSuccessMessage, buildSummaryMessage, fetchPermalink, notifyPublished, pickSummary } from '../src/notify.js';

const PERMALINK = 'https://www.threads.com/@codenote.dev/post/ABC123';
const SILENT = { log() {}, error() {} };

test('요약 답글이 있으면 머리말을 빼고 요약만 쓰고, 없으면 본문을 쓴다', () => {
  assert.equal(pickSummary(['본문입니다.', '요약\n범위를 좁혀 지시하는 방법']), '범위를 좁혀 지시하는 방법');
  assert.equal(pickSummary(['짧은 본문입니다.']), '짧은 본문입니다.');
});

test('성공 알림과 요약 알림 메시지를 만든다', () => {
  assert.equal(buildSuccessMessage({ topic: '범위 설정', host: 'srv', env: {} }), '[Threads 하네스] ✅ 게시 성공 (srv)\n주제: 범위 설정');
  const text = buildSummaryMessage({ date: '2026-11-29', topic: '범위 설정', posts: ['본문', '요약\n좁혀서 지시하는 방법'], permalink: PERMALINK, env: {} });
  assert.equal(text, `📌 2026-11-29 Threads 게시 요약\n주제: 범위 설정\n요약: 좁혀서 지시하는 방법\n🔗 ${PERMALINK}`);
  assert.ok(buildSummaryMessage({ date: 'd', posts: ['본문'], env: {} }).includes('링크를 가져오지 못했습니다'));
});

test('게시물 링크를 Threads API로 조회한다', async () => {
  let requested;
  const permalink = await fetchPermalink({ id: '1', token: 'tok', version: 'v1.0', fetchImpl: async url => { requested = new URL(url); return { ok: true, json: async () => ({ permalink: PERMALINK }) }; } });
  assert.equal(permalink, PERMALINK);
  assert.equal(requested.pathname, '/v1.0/1');
  assert.equal(requested.searchParams.get('fields'), 'permalink');
  await assert.rejects(fetchPermalink({ id: '1', token: 't', version: 'v1.0', fetchImpl: async () => ({ ok: false, status: 400 }) }), /HTTP 400/);
  await assert.rejects(fetchPermalink({ id: '1', token: 't', version: 'v1.0', fetchImpl: async () => ({ ok: true, json: async () => ({ permalink: 'javascript:x' }) }) }), /올바르지 않습니다/);
});

test('게시 성공 시 상태 채널에는 성공 알림, 새 채널에는 요약과 링크를 보낸다', async () => {
  const sent = [];
  const env = { ALERT_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/status', SUMMARY_WEBHOOK_URL: 'https://discord.com/api/webhooks/2/summary' };
  const fetchImpl = async (url, options) => {
    if (url.startsWith('https://graph.threads.com/')) return { ok: true, json: async () => ({ permalink: PERMALINK }) };
    sent.push({ url, content: JSON.parse(options.body).content });
    return { ok: true, status: 204 };
  };
  await notifyPublished({ result: { id: '1', topic: '범위 설정', posts: ['본문', '요약\n좁혀서 지시하는 방법'] }, date: '2026-11-29', config: { token: 't', version: 'v1.0' }, env, host: 'srv', fetchImpl, log: SILENT });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].url, env.ALERT_WEBHOOK_URL);
  assert.match(sent[0].content, /게시 성공/);
  assert.equal(sent[1].url, env.SUMMARY_WEBHOOK_URL);
  assert.ok(sent[1].content.includes(PERMALINK) && sent[1].content.includes('좁혀서 지시하는 방법'));
});

test('링크 조회가 실패해도 요약은 보내고, 알림 실패는 예외로 번지지 않는다', async () => {
  const sent = [];
  const errors = [];
  const env = { ALERT_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/status', SUMMARY_WEBHOOK_URL: 'https://discord.com/api/webhooks/2/summary' };
  const fetchImpl = async (url, options) => {
    if (url.startsWith('https://graph.threads.com/')) return { ok: false, status: 500 };
    if (url === env.ALERT_WEBHOOK_URL) return { ok: false, status: 404 };
    sent.push(JSON.parse(options.body).content);
    return { ok: true, status: 204 };
  };
  await notifyPublished({ result: { id: '1', posts: ['본문'] }, date: '2026-11-29', config: { token: 't', version: 'v1.0' }, env, host: 'srv', fetchImpl, log: { log() {}, error: message => errors.push(message) } });
  assert.equal(sent.length, 1);
  assert.ok(sent[0].includes('링크를 가져오지 못했습니다'));
  assert.ok(errors.some(message => message.includes('성공 알림 전송 실패')));
});

test('웹훅이 하나도 없으면 아무것도 보내지 않고 넘어간다', async () => {
  await notifyPublished({ result: { id: '1', posts: ['본문'] }, date: 'd', config: {}, env: {}, fetchImpl: async () => { throw new Error('호출되면 안 됩니다.'); }, log: SILENT });
});
