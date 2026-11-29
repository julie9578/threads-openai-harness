import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MAX_REVIEW_ROUNDS, REVIEW_INSTRUCTIONS, loadState, parseReview, reviewLoop, reviewPost, run, saveState } from '../src/harness.js';

const response = body => ({ ok: true, status: 200, json: async () => body });
const geminiReply = body => response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(body) }] } }] });
const openaiReply = body => response({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(body) }] }] });
const isReviewRequest = options => JSON.parse(options.body).system_instruction?.parts?.[0]?.text === REVIEW_INSTRUCTIONS;
const approval = (overrides = {}) => ({ verdict: 'approve', issues: [], topic: '검토 주제', parts: [], summary: '', ...overrides });
// Bodies must total 200+ characters, otherwise the summary is intentionally omitted.
const pad = ' 구체적인 설명을 덧붙입니다.'.repeat(15);
const longBody = label => `${label}${pad}`;
const date = new Date('2026-11-23T00:00:00Z');

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'threads-review-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('검토 결과를 해석하고 잘못된 결과는 거부한다', () => {
  assert.deepEqual(parseReview(JSON.stringify(approval({ issues: [' 문제 ', '', 3] }))), { verdict: 'approve', issues: ['문제'], topic: '검토 주제', parts: [], summary: '' });
  assert.equal(parseReview(approval({ topic: '가'.repeat(60) })).topic.length, 40);
  for (const bad of ['not json', null, approval({ verdict: 'maybe' }), approval({ topic: '  ' }), { verdict: 'approve', issues: [] }]) {
    assert.throws(() => parseReview(bad));
  }
});

test('Gemini 검토 요청에 초안과 최근 글·주제를 넣고 결과를 해석한다', async () => {
  let request;
  const result = await reviewPost({
    provider: 'gemini', apiKey: 'k', model: 'm', profile: '내 자료', recent: ['이전 글'], topics: ['이전 주제'], posts: ['초안 본문', '요약\n초안 요약'],
    fetchImpl: async (url, options) => { request = { url, body: JSON.parse(options.body) }; return geminiReply(approval()); },
  });
  assert.equal(result.verdict, 'approve');
  assert.match(request.url, /models\/m:generateContent$/);
  assert.equal(request.body.system_instruction.parts[0].text, REVIEW_INSTRUCTIONS);
  const prompt = request.body.contents[0].parts[0].text;
  for (const expected of ['내 자료', '이전 글', '이전 주제', '초안 본문', '초안 요약']) assert.ok(prompt.includes(expected), expected);
  assert.deepEqual(request.body.generationConfig.responseSchema.required, ['verdict', 'issues', 'topic', 'parts', 'summary']);
});

test('OpenAI 검토 요청은 검토 지침과 구조화 응답 형식을 쓴다', async () => {
  let request;
  const result = await reviewPost({
    provider: 'openai', apiKey: 'k', model: 'm', profile: '자료', posts: ['초안'],
    fetchImpl: async (url, options) => { request = { url, body: JSON.parse(options.body) }; return openaiReply(approval({ verdict: 'revise', issues: ['고침'], parts: ['고친 글'] })); },
  });
  assert.equal(result.verdict, 'revise');
  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.equal(request.body.instructions, REVIEW_INSTRUCTIONS);
  assert.equal(request.body.text.format.name, 'review');
  assert.ok(request.body.input.includes('초안'));
  await assert.rejects(reviewPost({ provider: 'openai', apiKey: '', model: 'm', profile: 'x', posts: ['x'] }), /API 키/);
});

test('Gemini 검토 요청의 일시적인 서버 오류는 다시 시도한다', async () => {
  let calls = 0;
  const waits = [];
  const fetchImpl = async () => ++calls < 3 ? { ok: false, status: 503 } : geminiReply(approval());
  const result = await reviewPost({ provider: 'gemini', apiKey: 'k', model: 'm', profile: 'x', posts: ['x'], fetchImpl, sleep: async ms => waits.push(ms) });
  assert.equal(result.verdict, 'approve');
  assert.deepEqual(waits, [5000, 10000]);
  await assert.rejects(reviewPost({ provider: 'gemini', apiKey: 'k', model: 'm', profile: 'x', posts: ['x'], fetchImpl: async () => ({ ok: false, status: 429 }) }), /HTTP 429/);
});

test('검토에서 바로 승인되면 초안을 그대로 쓴다', async () => {
  const posts = ['본문', '요약\n정리'];
  let calls = 0;
  const result = await reviewLoop({ posts, review: async () => { calls++; return { verdict: 'approve', issues: [], topic: '주제', parts: ['무시됨'], summary: '무시됨' }; } });
  assert.deepEqual(result, { posts, topic: '주제', rounds: 1, issues: [] });
  assert.equal(calls, 1);
});

test('수정 요청이 오면 수정본을 검증해 다시 검토하고 승인되면 수정본을 쓴다', async () => {
  const seen = [];
  const results = [
    { verdict: 'revise', issues: ['단정 표현을 고침'], topic: '첫 주제', parts: [longBody('고친 글')], summary: '고친 요약' },
    { verdict: 'approve', issues: [], topic: '최종 주제', parts: [], summary: '' },
  ];
  const result = await reviewLoop({ posts: ['원본'], review: async current => { seen.push(current); return results.shift(); } });
  assert.deepEqual(result.posts, [longBody('고친 글'), '요약\n고친 요약']);
  assert.equal(result.topic, '최종 주제');
  assert.equal(result.rounds, 2);
  assert.deepEqual(result.issues, ['단정 표현을 고침']);
  assert.deepEqual(seen, [['원본'], [longBody('고친 글'), '요약\n고친 요약']]);
});

test('검증에 실패한 수정본은 버리고 원본으로 다시 검토한다', async () => {
  const results = [
    { verdict: 'revise', issues: ['길이 문제'], topic: '주제', parts: ['가'.repeat(600)], summary: '' },
    { verdict: 'approve', issues: [], topic: '주제', parts: [], summary: '' },
  ];
  const seen = [];
  const result = await reviewLoop({ posts: ['원본'], review: async current => { seen.push(current); return results.shift(); } });
  assert.deepEqual(result.posts, ['원본']);
  assert.deepEqual(seen, [['원본'], ['원본']]);
  assert.ok(result.issues.some(item => item.startsWith('수정본 검증 실패')));
});

test('최근 글과 거의 같은 수정본은 거부한다', async () => {
  const results = [
    { verdict: 'revise', issues: ['고침'], topic: '주제', parts: [longBody('고친 글')], summary: '요점' },
    { verdict: 'approve', issues: [], topic: '주제', parts: [], summary: '' },
  ];
  const result = await reviewLoop({ posts: ['원본'], recent: [longBody('고친 글')], review: async () => results.shift() });
  assert.deepEqual(result.posts, ['원본']);
  assert.ok(result.issues.some(item => item.includes('최근 글과 너무 비슷')));
});

test('검토가 끝내 승인하지 않으면 게시하지 않고 마지막 지적을 알려준다', async () => {
  let calls = 0;
  const review = async () => { calls++; return { verdict: 'revise', issues: [`지적 ${calls}`], topic: '주제', parts: [longBody('수정')], summary: '요점' }; };
  await assert.rejects(reviewLoop({ posts: ['원본'], review }), error => error.message.includes('승인되지 않아 게시하지 않았습니다') && error.message.includes('지적 3'));
  assert.equal(calls, MAX_REVIEW_ROUNDS);
});

const generated = { parts: [longBody('생성된 글')], summary: '생성된 핵심' };

test('검토를 켜면 수정본과 주제·검토 내역을 저장하고 미리보기 초안은 최근 글에서 제외한다', async t => {
  const dir = await tempDir(t);
  await saveState(dir, { pending: null, history: [
    { date: '2026-11-20', status: 'published', text: '실제로 올린 글 본문', posts: ['실제로 올린 글 본문'], topic: '이미 다룬 주제' },
    { date: '2026-11-22', status: 'draft', text: '미리보기만 한 초안', posts: ['미리보기만 한 초안'], topic: '초안 주제' },
  ] });
  const generationPrompts = [];
  const reviews = [
    approval({ verdict: 'revise', issues: ['도구 기능 단정을 일반 표현으로 고침'], topic: '수정 후 주제', parts: [longBody('수정된 글')], summary: '수정된 핵심' }),
    approval({ topic: '수정 후 주제' }),
  ];
  const fetchImpl = async (_url, options) => {
    if (isReviewRequest(options)) return geminiReply(reviews.shift());
    generationPrompts.push(JSON.parse(options.body).contents[0].parts[0].text);
    return geminiReply(generated);
  };
  const result = await run({ config: { provider: 'gemini', apiKey: 'k', model: 'm', publish: false, review: true }, profile: '자료', dir, now: date, fetchImpl, sleep: async () => {} });
  assert.equal(result.status, 'draft');
  assert.deepEqual(result.posts, [longBody('수정된 글'), '요약\n수정된 핵심']);
  assert.equal(result.topic, '수정 후 주제');
  assert.deepEqual(result.review, { rounds: 2, issues: ['도구 기능 단정을 일반 표현으로 고침'] });
  assert.equal(generationPrompts.length, 1);
  assert.ok(generationPrompts[0].includes('실제로 올린 글 본문'));
  assert.ok(generationPrompts[0].includes('이미 다룬 주제'));
  assert.ok(!generationPrompts[0].includes('미리보기만 한 초안'));
  assert.ok(!generationPrompts[0].includes('초안 주제'));
  const saved = (await loadState(dir)).history.at(-1);
  assert.equal(saved.topic, '수정 후 주제');
  assert.deepEqual(saved.posts, result.posts);
});

test('검토가 승인하지 않으면 run은 저장하지 않고 실패한다', async t => {
  const dir = await tempDir(t);
  const fetchImpl = async (_url, options) => isReviewRequest(options)
    ? geminiReply(approval({ verdict: 'revise', issues: ['고칠 수 없음'], parts: ['가'.repeat(600)] }))
    : geminiReply(generated);
  await assert.rejects(run({ config: { provider: 'gemini', apiKey: 'k', model: 'm', publish: true, review: true, userId: '1', token: 't', version: 'v1.0' }, profile: '자료', dir, now: date, fetchImpl, sleep: async () => {} }), /승인되지 않아 게시하지 않았습니다/);
  const state = await loadState(dir);
  assert.equal(state.history.length, 0);
  assert.equal(state.pending, null);
});

test('reviewModel을 지정하면 검토만 그 모델로 호출하고, 없으면 생성 모델을 그대로 쓴다', async t => {
  for (const [reviewModel, expected] of [['strong-model', 'strong-model'], [undefined, 'gen-model']]) {
    const dir = await tempDir(t);
    const used = { generate: [], review: [] };
    const fetchImpl = async (url, options) => {
      const model = decodeURIComponent(/models\/([^:]+):/.exec(url)[1]);
      if (isReviewRequest(options)) { used.review.push(model); return geminiReply(approval()); }
      used.generate.push(model);
      return geminiReply(generated);
    };
    await run({ config: { provider: 'gemini', apiKey: 'k', model: 'gen-model', reviewModel, publish: false, review: true }, profile: '자료', dir, now: date, fetchImpl, sleep: async () => {} });
    assert.deepEqual(used.generate, ['gen-model']);
    assert.deepEqual(used.review, [expected]);
  }
});

test('검토를 끄면 검토 요청 없이 기존처럼 동작한다', async t => {
  const dir = await tempDir(t);
  let reviewCalls = 0;
  const fetchImpl = async (_url, options) => { if (isReviewRequest(options)) reviewCalls++; return geminiReply(generated); };
  const result = await run({ config: { provider: 'gemini', apiKey: 'k', model: 'm', publish: false, review: false }, profile: '자료', dir, now: date, fetchImpl });
  assert.deepEqual(result.posts, [longBody('생성된 글'), '요약\n생성된 핵심']);
  assert.equal(result.review, undefined);
  assert.equal(result.topic, undefined);
  assert.equal(reviewCalls, 0);
});
