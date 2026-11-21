import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateGeminiPost, generatePost, loadState, run, validateText } from '../src/harness.js';

const config = { openaiKey: 'key', model: 'model', userId: '123', token: 'token', version: 'v1.0', publish: false };
const response = body => ({ ok: true, status: 200, json: async () => body });
const openai = () => response({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '개발하면서 배운 점을 나눕니다.' }] }] });
const gemini = () => response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '개발하면서 배운 점을 나눕니다.' }] } }] });
const date = new Date('2026-11-23T00:00:00Z');

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'threads-harness-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('텍스트 길이와 빈 문자열을 검증한다', () => {
  assert.equal(validateText('  안녕  '), '안녕');
  assert.throws(() => validateText(' '));
  assert.throws(() => validateText('가'.repeat(167)));
});

test('OpenAI 요청에 자료와 최근 글을 넣고 응답을 추출한다', async () => {
  let request;
  const text = await generatePost({ apiKey: 'key', model: 'model', profile: '내 작업', recent: ['이전 글'], fetchImpl: async (url, options) => { request = { url, ...options }; return openai(); } });
  assert.equal(text, '개발하면서 배운 점을 나눕니다.');
  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.match(request.body, /내 작업/);
  assert.match(request.body, /이전 글/);
});

test('Gemini 요청에 API 키 헤더와 지침을 넣고 응답을 추출한다', async () => {
  let request;
  const text = await generateGeminiPost({ apiKey: 'key', model: 'gemini-2.5-flash', profile: '내 작업', recent: ['이전 글'], fetchImpl: async (url, options) => { request = { url, ...options }; return gemini(); } });
  assert.equal(text, '개발하면서 배운 점을 나눕니다.');
  assert.match(request.url, /models\/gemini-2\.5-flash:generateContent$/);
  assert.equal(request.options?.headers?.['x-goog-api-key'] ?? request.headers['x-goog-api-key'], 'key');
  assert.match(request.body, /내 작업/);
  assert.equal(JSON.parse(request.body).generationConfig.temperature, undefined);
});

test('Gemini의 내부 생각 텍스트는 게시 글에서 제외한다', async () => {
  const fetchImpl = async () => response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: '내부 생각' }, { text: '게시 글' }] } }] });
  assert.equal(await generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl }), '게시 글');
});

test('Gemini 글이 길면 한 번만 짧게 다시 생성한다', async () => {
  let calls = 0;
  const fetchImpl = async () => response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: ++calls === 1 ? '가'.repeat(167) : '짧은 글' }] } }] });
  assert.equal(await generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl }), '짧은 글');
  assert.equal(calls, 2);
});

test('Gemini 글이 재작성 후에도 길면 게시하지 않는다', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '가'.repeat(167) }] } }] }); };
  await assert.rejects(generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl }), /안전한 길이/);
  assert.equal(calls, 2);
});

test('Gemini의 일시적인 서버 오류는 제한적으로 재시도한다', async () => {
  let calls = 0;
  const waits = [];
  const fetchImpl = async () => ++calls < 3 ? { ok: false, status: 503 } : gemini();
  assert.equal(await generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl, sleep: async ms => waits.push(ms) }), '개발하면서 배운 점을 나눕니다.');
  assert.equal(calls, 3);
  assert.deepEqual(waits, [5000, 10000]);
});

test('Gemini 오류가 지속되면 세 번만 요청하고 실패한다', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: false, status: 500 }; };
  await assert.rejects(generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl, sleep: async () => {} }), /HTTP 500/);
  assert.equal(calls, 3);
});

test('Gemini 인증과 한도 오류는 재시도하지 않는다', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: false, status: 429 }; };
  await assert.rejects(generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl, sleep: async () => {} }), /HTTP 429/);
  assert.equal(calls, 1);
});

test('드라이런은 게시하지 않고 초안을 저장한다', async t => {
  const dir = await tempDir(t);
  let calls = 0;
  const result = await run({ config, profile: '개발 작업', dir, now: date, fetchImpl: async () => { calls++; return openai(); } });
  assert.equal(result.status, 'draft');
  assert.equal(calls, 1);
  assert.equal((await loadState(dir)).history[0].status, 'draft');
});

test('게시 성공 시 두 단계 API와 상태 기록, 날짜별 중복 방지를 사용한다', async t => {
  const dir = await tempDir(t);
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push({ url, options });
    if (url.includes('openai.com')) return openai();
    if (url.endsWith('/threads')) return response({ id: 'container' });
    assert.equal((await loadState(dir)).pending.containerId, 'container');
    return response({ id: 'post' });
  };
  const published = { ...config, publish: true };
  const result = await run({ config: published, profile: '개발 작업', dir, now: date, fetchImpl });
  assert.equal(result.id, 'post');
  assert.equal(requests.length, 3);
  assert.equal(requests[1].options.body.get('media_type'), 'TEXT');
  assert.equal(requests[1].options.body.get('access_token'), 'token');
  assert.equal(requests[2].options.body.get('creation_id'), 'container');
  assert.equal((await loadState(dir)).pending, null);
  await assert.rejects(run({ config: published, profile: '개발 작업', dir, now: date, fetchImpl }), /이미 게시/);
});

test('게시 결과 불확실 시 pending을 보존하고 자동 재시도를 막는다', async t => {
  const dir = await tempDir(t);
  let calls = 0;
  const fetchImpl = async url => {
    calls++;
    if (url.includes('openai.com')) return openai();
    if (url.endsWith('/threads')) return response({ id: 'container' });
    throw new Error('timeout');
  };
  const published = { ...config, publish: true };
  await assert.rejects(run({ config: published, profile: '개발 작업', dir, now: date, fetchImpl }), /timeout/);
  assert.equal((await loadState(dir)).pending.containerId, 'container');
  await assert.rejects(run({ config: published, profile: '개발 작업', dir, now: date, fetchImpl }), /불확실/);
  assert.equal(calls, 3);
  assert.ok((await readFile(path.join(dir, 'state.json'), 'utf8')).includes('container'));
});

test('미완료 OpenAI 응답을 거부한다', async () => {
  await assert.rejects(generatePost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl: async () => response({ status: 'incomplete', output: [] }) }), /완료되지/);
});

test('미완료 Gemini 응답을 거부한다', async () => {
  await assert.rejects(generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl: async () => response({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] }) }), /완료되지/);
});