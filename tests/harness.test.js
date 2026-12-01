import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateCommentReply, generateGeminiPost, generatePost, loadState, rejectRepeats, saveState, run, similarity, validateText, validateThread, validateThreadParts, MIN_BODY_FOR_SUMMARY } from '../src/harness.js';
import { initializeCommentReplies, insertCommentReply, loadCommentReplyState, saveCommentReply } from '../src/store.js';

const config = { openaiKey: 'key', model: 'model', userId: '123', token: 'token', version: 'v1.0', publish: false };
const response = body => ({ ok: true, status: 200, json: async () => body });
// Bodies must total 200+ characters, otherwise the summary is intentionally omitted.
const pad = ' 구체적인 설명을 덧붙입니다.'.repeat(8);
const thread = { parts: [`첫 번째 관찰입니다.${pad}`, `다음으로 적용할 질문입니다.${pad}`], summary: '핵심 정리' };
const threadPosts = [`1/2\n첫 번째 관찰입니다.${pad}`, `2/2\n다음으로 적용할 질문입니다.${pad}`, '요약\n핵심 정리'];
const openai = () => response({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(thread) }] }] });
const noSleep = async () => {};
const gemini = () => response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(thread) }] } }] });
const date = new Date('2026-11-23T00:00:00Z');

async function tempDir(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'threads-harness-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('텍스트 길이와 빈 문자열을 검증한다', () => {
  assert.equal(validateText('  안녕  '), '안녕');
  assert.throws(() => validateText(' '));
  assert.equal(validateText('가'.repeat(500)), '가'.repeat(500));
  assert.throws(() => validateText('가'.repeat(501)));
  assert.throws(() => validateText('가'.repeat(497) + '😀'));
});

test('thread parts를 번호 매기고 malformed/count를 거부하며 모델이 붙인 번호는 떼고 다시 매긴다', () => {
  assert.deepEqual(validateThreadParts(thread), threadPosts.slice(0, 2));
  assert.deepEqual(validateThread(thread), threadPosts);
  assert.deepEqual(validateThreadParts({ parts: ['1/4 이미 번호', ' 2 / 4 둘'] }), ['1/2\n이미 번호', '2/2\n둘']);
  assert.deepEqual(validateThreadParts({ parts: [' 하나로 충분한 글 '] }), ['하나로 충분한 글']);
  assert.deepEqual(validateThreadParts({ parts: ['1/1 번호 붙은 한 글'] }), ['번호 붙은 한 글']);
  for (const value of [{ parts: ['1/2', '둘'] }, '{bad json}', { parts: ['', '둘'] }]) assert.throws(() => validateThreadParts(value));
  assert.throws(() => validateThreadParts({ parts: ['가'.repeat(500), '둘'] }));
});

test('OpenAI 요청에 자료와 최근 글을 넣고 응답을 추출한다', async () => {
  let request;
  const text = await generatePost({ apiKey: 'key', model: 'model', profile: '내 작업', recent: ['이전 글'], fetchImpl: async (url, options) => { request = { url, ...options }; return openai(); } });
  assert.deepEqual(text, threadPosts);
  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.match(request.body, /내 작업/);
  assert.match(request.body, /이전 글/);
});

test('Gemini 요청에 API 키 헤더와 지침을 넣고 응답을 추출한다', async () => {
  let request;
  const text = await generateGeminiPost({ apiKey: 'key', model: 'gemini-2.5-flash', profile: '내 작업', recent: ['이전 글'], fetchImpl: async (url, options) => { request = { url, ...options }; return gemini(); } });
  assert.deepEqual(text, threadPosts);
  assert.match(request.url, /models\/gemini-2\.5-flash:generateContent$/);
  assert.equal(request.options?.headers?.['x-goog-api-key'] ?? request.headers['x-goog-api-key'], 'key');
  assert.match(request.body, /내 작업/);
  assert.equal(JSON.parse(request.body).generationConfig.temperature, undefined);
});

test('댓글 답글 생성은 Gemini 5xx를 제한 재시도하고 구조화 결과를 반환한다', async () => {
  let calls = 0;
  const waits = [];
  const result = await generateCommentReply({
    provider: 'gemini', apiKey: 'key', model: 'gemini-flash', profile: '참고 자료',
    postText: '게시물', commentText: '질문', sleep: async ms => waits.push(ms),
    fetchImpl: async () => {
      calls++;
      if (calls === 1) return { ok: false, status: 503 };
      return response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ should_reply: true, reply: '짧은 답변입니다.' }) }] } }] });
    },
  });
  assert.deepEqual(result, { shouldReply: true, reply: '짧은 답변입니다.' });
  assert.equal(calls, 2);
  assert.deepEqual(waits, [5000]);
});

test('Gemini의 내부 생각 텍스트는 게시 글에서 제외한다', async () => {
  const fetchImpl = async () => response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: '내부 생각' }, { text: JSON.stringify({ parts: [`게시 글${pad}`, `게시 글${pad}`], summary: '정리' }) }] } }] });
  assert.deepEqual(await generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl }), [`1/2\n게시 글${pad}`, `2/2\n게시 글${pad}`, '요약\n정리']);
});

test('Gemini 글이 길면 한 번만 짧게 다시 생성한다', async () => {
  let calls = 0;
  const fetchImpl = async () => response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify(++calls === 1 ? { parts: ['가'.repeat(500), '둘'] } : thread) }] } }] });
  assert.deepEqual(await generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl }), threadPosts);
  assert.equal(calls, 2);
});

test('Gemini 글이 재작성 후에도 길면 게시하지 않는다', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ parts: ['가'.repeat(500), '둘'] }) }] } }] }); };
  await assert.rejects(generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl }), /500/);
  assert.equal(calls, 2);
});

test('Gemini의 일시적인 서버 오류는 제한적으로 재시도한다', async () => {
  let calls = 0;
  const waits = [];
  const fetchImpl = async () => ++calls < 3 ? { ok: false, status: 503 } : gemini();
  assert.deepEqual(await generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl, sleep: async ms => waits.push(ms) }), threadPosts);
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
  assert.deepEqual(result.posts, threadPosts);
  assert.equal(calls, 1);
  assert.equal((await loadState(dir)).history[0].status, 'draft');
});

test('게시 성공 시 두 단계 API와 상태 기록, 날짜별 중복 방지를 사용한다', async t => {
  const dir = await tempDir(t);
  const requests = [];
  const fetchImpl = async (url, options) => {
    if (url.includes('fields=status')) return response({ status: 'FINISHED' });
    requests.push({ url, options });
    if (url.includes('openai.com')) return openai();
    if (url.endsWith('/threads')) return response({ id: '100' });
    assert.equal((await loadState(dir)).pending.containerId, '100');
    return response({ id: '200' });
  };
  const published = { ...config, publish: true };
  const result = await run({ config: published, profile: '개발 작업', dir, now: date, fetchImpl, sleep: noSleep });
  assert.equal(result.id, '200');
  assert.equal(result.ids.length, 3);
  assert.equal(requests.length, 7);
  assert.equal(requests[1].options.body.get('media_type'), 'TEXT');
  assert.equal(requests[1].options.body.get('access_token'), 'token');
  assert.equal(requests[2].options.body.get('creation_id'), '100');
  assert.equal(requests[3].options.body.get('reply_to_id'), '200');
  assert.equal((await loadState(dir)).pending, null);
  await assert.rejects(run({ config: published, profile: '개발 작업', dir, now: date, fetchImpl }), /이미 게시/);
});

test('게시 결과 불확실 시 pending을 보존하고 자동 재시도를 막는다', async t => {
  const dir = await tempDir(t);
  let calls = 0;
  const fetchImpl = async url => {
    if (url.includes('fields=status')) return response({ status: 'FINISHED' });
    calls++;
    if (url.includes('openai.com')) return openai();
    if (url.endsWith('/threads')) return response({ id: '100' });
    throw new Error('timeout');
  };
  const published = { ...config, publish: true };
  await assert.rejects(run({ config: published, profile: '개발 작업', dir, now: date, fetchImpl }), /timeout/);
  assert.equal((await loadState(dir)).pending.containerId, '100');
  await assert.rejects(run({ config: published, profile: '개발 작업', dir, now: date, fetchImpl }), /불확실/);
  assert.equal(calls, 3);
  assert.equal((await readFile(path.join(dir, 'threads.sqlite3'))).subarray(0, 16).toString(), 'SQLite format 3\0');
});

test('미완료 OpenAI 응답을 거부한다', async () => {
  await assert.rejects(generatePost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl: async () => response({ status: 'incomplete', output: [] }) }), /완료되지/);
});

test('미완료 Gemini 응답을 거부한다', async () => {
  await assert.rejects(generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl: async () => response({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [] } }] }) }), /완료되지/);
});

test('요약은 마지막 댓글로 붙고 머리말은 정리하며 없거나 길면 거부한다', () => {
  const body = '가'.repeat(MIN_BODY_FOR_SUMMARY);
  assert.deepEqual(validateThread({ parts: [body], summary: '  핵심 한 줄  ' }), [body, '요약\n핵심 한 줄']);
  assert.deepEqual(validateThread({ parts: [body], summary: '요약: 핵심 한 줄' }), [body, '요약\n핵심 한 줄']);
  assert.deepEqual(validateThread({ parts: [body], summary: '정리' }), [body, '요약\n정리']);
  assert.deepEqual(validateThread(JSON.stringify({ parts: [body, '나'], summary: '끝' })), [`1/2\n${body}`, '2/2\n나', '요약\n끝']);
  for (const invalid of [{ parts: [body] }, { parts: [body], summary: '  ' }, { parts: [body], summary: 3 }, { parts: [body], summary: '가'.repeat(151) }]) {
    assert.throws(() => validateThread(invalid), /summary/);
  }
});

test('짧은 글은 요약을 생략하고 경계는 본문 200자부터 요약한다', () => {
  assert.deepEqual(validateThread({ parts: ['짧은 글'], summary: '쓰이지 않는 요약' }), ['짧은 글']);
  assert.deepEqual(validateThread({ parts: ['짧은 글'] }), ['짧은 글']);
  assert.deepEqual(validateThread({ parts: ['짧은 글'], summary: '' }), ['짧은 글']);
  const justUnder = '가'.repeat(MIN_BODY_FOR_SUMMARY - 1);
  assert.deepEqual(validateThread({ parts: [justUnder] }), [justUnder]);
  assert.equal(validateThread({ parts: [justUnder + '가'], summary: '요점' }).length, 2);
  // chains count the numbered posts together
  assert.equal(validateThread({ parts: ['가'.repeat(100), '나'.repeat(100)], summary: '요점' }).length, 3);
});

test('요약은 명사나 명사구로 끝나야 하고 서술형 어미는 거부한다', () => {
  const body = '가'.repeat(MIN_BODY_FOR_SUMMARY);
  const last = summary => validateThread({ parts: [body], summary }).at(-1);
  for (const ok of ['필요한 모듈 단위로 범위를 좁혀 전달하는 방법', '컨텍스트 범위 조절의 개요', '프로젝트별 설정 분리의 이점.', '작은 단위로 나누는 요령 …', '넓은 바다']) {
    assert.equal(last(ok), `요약\n${ok}`);
  }
  for (const bad of ['도움이 됩니다.', '도움이 돼요', '효율적이죠!', '좋은 방법이네요.', '도움이 된다.', '범위를 좁히는 것이 좋습니다', '이 방법이 핵심이에요', '설정이 필요하세요']) {
    assert.throws(() => last(bad), /명사/, bad);
  }
});

test('Gemini 요약이 서술형으로 끝나면 이유를 알려주고 한 번 다시 쓰게 한다', async () => {
  const bodyParts = [`첫 번째 관찰입니다.${pad}`, `다음으로 적용할 질문입니다.${pad}`];
  const prompts = [];
  let calls = 0;
  const fetchImpl = async (_url, options) => {
    prompts.push(JSON.parse(options.body).contents[0].parts[0].text);
    const summary = ++calls === 1 ? '도움이 됩니다.' : '범위를 좁혀 전달하는 방법';
    return response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ parts: bodyParts, summary }) }] } }] });
  };
  const posts = await generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl });
  assert.equal(posts.at(-1), '요약\n범위를 좁혀 전달하는 방법');
  assert.equal(calls, 2);
  assert.match(prompts[1], /명사나 명사구/);
});

test('번호 포함 500자 경계와 모든 parts 형식을 검증한다', () => {
  assert.deepEqual(validateThreadParts(JSON.stringify({ parts: ['가'.repeat(496), '끝'] })), [`1/2\n${'가'.repeat(496)}`, '2/2\n끝']);
  assert.deepEqual(validateThreadParts({ parts: ['가'.repeat(500)] }), ['가'.repeat(500)]);
  for (const invalid of [null, [], {}, { parts: [] }, { parts: Array(4).fill('글') }, { parts: ['글', 3] }, { parts: ['글', '  '] }, { parts: ['글', ' 2 / 2 '] }, { parts: ['가'.repeat(497), '끝'] }, { parts: ['가'.repeat(501)] }, { parts: ['가'.repeat(497) + '😀'] }]) {
    assert.throws(() => validateThreadParts(invalid));
  }
  assert.deepEqual(validateThreadParts({ parts: [' a ', 'b\n\nc', 'd'] }), ['1/3\na', '2/3\nb\n\nc', '3/3\nd']);
});

test('Gemini 잘못된 JSON은 한 번 재생성하고 미완료 응답은 재시도하지 않는다', async () => {
  let calls = 0;
  const fetchImpl = async () => ++calls === 1 ? response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'not json' }] } }] }) : gemini();
  assert.equal((await generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl })).length, 3);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', fetchImpl: async () => { calls++; return response({ candidates: [{ finishReason: 'MAX_TOKENS' }] }); } }), /완료되지/);
  assert.equal(calls, 1);
});

test('세 글 체인은 직전 게시물에 답글을 달고 각 게시 전에 pending을 디스크에 기록한다', async t => {
  const dir = await tempDir(t);
  const parts = ['첫 글', '중간 글', '마지막 글'].map(part => `${part}${pad}`);
  const posts = [...parts.map((part, i) => `${i + 1}/3\n${part}`), '요약\n세 글의 핵심 정리'];
  const containers = ['101', '102', '103', '104'];
  const ids = ['201', '202', '203', '204'];
  let created = 0;
  let published = 0;
  const fetchImpl = async (url, options) => {
    if (url.includes('fields=status')) return response({ status: 'FINISHED' });
    if (url.includes('openai.com')) return response({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ parts, summary: '세 글의 핵심 정리' }) }] }] });
    if (url.endsWith('/threads')) {
      const i = created++;
      assert.equal(options.body.get('text'), posts[i]);
      assert.equal(options.body.get('reply_to_id'), i ? ids[i - 1] : null);
      if (i) {
        const pending = (await loadState(dir)).pending;
        assert.deepEqual(pending.ids, ids.slice(0, i));
        assert.equal(pending.next, i);
        assert.equal(pending.containerId, null);
      }
      return response({ id: containers[i] });
    }
    const i = published++;
    const pending = (await loadState(dir)).pending;
    assert.equal(options.body.get('creation_id'), containers[i]);
    assert.equal(pending.containerId, containers[i]);
    assert.deepEqual(pending.ids, ids.slice(0, i));
    assert.deepEqual(pending.posts, posts);
    assert.equal(pending.next, i);
    return response({ id: ids[i] });
  };
  const result = await run({ config: { ...config, publish: true }, profile: '자료', dir, now: date, fetchImpl, sleep: noSleep });
  assert.deepEqual(result, { status: 'published', text: posts.join('\n\n'), posts, id: ids[0], ids });
  const state = await loadState(dir);
  assert.equal(state.pending, null);
  assert.deepEqual(state.history[0], { date: '2026-11-23', ...result });
});

test('컨테이너 처리가 끝날 때까지 상태를 확인한 뒤 게시한다', async t => {
  const dir = await tempDir(t);
  const order = [];
  let polls = 0;
  let creates = 0;
  let publishes = 0;
  const fetchImpl = async (url, options) => {
    if (url.includes('openai.com')) return openai();
    if (url.includes('fields=status')) {
      assert.equal(options.method, 'GET');
      const status = ++polls === 1 ? 'IN_PROGRESS' : 'FINISHED';
      order.push(status);
      return response({ status });
    }
    if (url.endsWith('/threads')) return response({ id: String(100 + ++creates) });
    order.push('publish');
    return response({ id: String(200 + ++publishes) });
  };
  const result = await run({ config: { ...config, publish: true }, profile: '자료', dir, now: date, fetchImpl, sleep: noSleep });
  assert.deepEqual(result.ids, ['201', '202', '203']);
  assert.deepEqual(order, ['IN_PROGRESS', 'FINISHED', 'publish', 'FINISHED', 'publish', 'FINISHED', 'publish']);
  assert.equal((await loadState(dir)).pending, null);
});

test('컨테이너가 ERROR 상태면 게시하지 않고 pending을 보존한다', async t => {
  const dir = await tempDir(t);
  let publishes = 0;
  const fetchImpl = async url => {
    if (url.includes('openai.com')) return openai();
    if (url.includes('fields=status')) return response({ status: 'ERROR' });
    if (url.endsWith('/threads')) return response({ id: '101' });
    publishes++;
    return response({ id: '201' });
  };
  await assert.rejects(run({ config: { ...config, publish: true }, profile: '자료', dir, now: date, fetchImpl, sleep: noSleep }), /ERROR/);
  assert.equal(publishes, 0);
  assert.equal((await loadState(dir)).pending.containerId, '101');
});

for (const failure of ['reply creation','reply publish timeout', 'reply publish malformed id']) {
  test(`${failure}: 확인된 게시와 불확실한 결과를 보존하고 재시도를 차단한다`, async t => {
    const dir = await tempDir(t);
    let creates = 0;
    let publishes = 0;
    let calls = 0;
    const fetchImpl = async url => {
      calls++;
      if (url.includes('fields=status')) return response({ status: 'FINISHED' });
      if (url.includes('openai.com')) return openai();
      if (url.endsWith('/threads')) {
        if (++creates === 2 && failure === 'reply creation') throw new Error('create failed');
        return response({ id: String(100 + creates) });
      }
      if (++publishes === 1) return response({ id: '201' });
      if (failure === 'reply publish timeout') throw new Error('timeout');
      return response({ id: 'not-numeric' });
    };
    const options = { config: { ...config, publish: true }, profile: '자료', dir, now: date, fetchImpl, sleep: noSleep };
    await assert.rejects(run(options));
    const state = await loadState(dir);
    assert.deepEqual(state.history, []);
    assert.deepEqual(state.pending.ids, ['201']);
    assert.equal(state.pending.next, 1);
    assert.equal(state.pending.containerId, failure === 'reply creation' ? null : '102');
    const beforeRetry = calls;
    await assert.rejects(run(options), /불확실/);
    assert.equal(calls, beforeRetry);
  });
}

test('이전 단일 글 이력은 최근 글로 사용하고 같은 날 게시를 막는다', async t => {
  const dir = await tempDir(t);
  const history = [{ date: '2026-11-22', status: 'published', text: '이전 단일 글', id: '42' }];
  await writeFile(path.join(dir, 'state.json'), JSON.stringify({ history, pending: null }));
  let request;
  await run({ config, profile: '자료', dir, now: date, fetchImpl: async (_url, options) => { request = options; return openai(); } });
  assert.match(request.body, /이전 단일 글/);
  assert.deepEqual((await loadState(dir)).history[0], history[0]);
  history[0].date = '2026-11-23';
  await saveState(dir, { history, pending: null });
  await assert.rejects(run({ config: { ...config, publish: true }, profile: '자료', dir, now: date, fetchImpl: () => { throw new Error('should not request'); } }), /이미 게시/);
});

test('기존 JSON의 초안과 미완료 게시를 SQLite로 옮기고 백업한다', async t => {
  const dir = await tempDir(t);
  const old = { history: [{ date: '2026-11-22', status: 'draft', text: '이전 초안' }], pending: { date: '2026-11-23', text: '불확실한 글', containerId: '123' } };
  await writeFile(path.join(dir, 'state.json'), JSON.stringify(old));
  assert.deepEqual(await loadState(dir), old);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'state.json.migrated'), 'utf8')), old);
  await assert.rejects(readFile(path.join(dir, 'state.json')), { code: 'ENOENT' });
  await assert.rejects(run({ config, profile: '자료', dir, fetchImpl: () => { throw new Error('unexpected network'); } }), /불확실/);
});

test('SQLite 저장 실패 시 기존 상태를 트랜잭션으로 보존한다', async t => {
  const dir = await tempDir(t);
  const initial = { history: [{ date: '2026-11-22', status: 'draft', text: '기존 초안' }], pending: null };
  await saveState(dir, initial);
  await assert.rejects(saveState(dir, { history: [{ date: '2026-11-22', status: 'invalid', text: '오류' }], pending: null }));
  assert.deepEqual(await loadState(dir), initial);
});

test('댓글 기준선·새 댓글·초안 상태를 SQLite에 커밋한다', async t => {
  const dir = await tempDir(t);
  const baseline = { commentId: '1001', status: 'baseline', commentText: '기존 댓글' };
  await initializeCommentReplies(dir, [baseline]);
  assert.deepEqual(await loadCommentReplyState(dir), { records: [baseline], initialized: true });

  const fresh = { commentId: '1002', status: 'new', commentText: '새 댓글' };
  assert.deepEqual(await insertCommentReply(dir, fresh), { inserted: true });
  assert.deepEqual(await insertCommentReply(dir, fresh), { inserted: false });
  fresh.status = 'dry_run';
  fresh.replyText = '초안';
  await saveCommentReply(dir, fresh);
  const state = await loadCommentReplyState(dir);
  assert.equal(state.records.find(record => record.commentId === '1002').status, 'dry_run');
  assert.equal(state.records.find(record => record.commentId === '1002').replyText, '초안');
});

test('서로 다른 SQLite 및 JSON 상태가 함께 있으면 JSON을 삭제하지 않고 중단한다', async t => {
  const dir = await tempDir(t);
  await saveState(dir, { history: [{ date: '2026-11-22', status: 'draft', text: 'DB 초안' }], pending: null });
  const legacy = { history: [{ date: '2026-11-22', status: 'draft', text: 'JSON 초안' }], pending: null };
  await writeFile(path.join(dir, 'state.json'), JSON.stringify(legacy));
  await assert.rejects(loadState(dir), /모두 존재/);
  assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8')), legacy);
});

test('마이그레이션 백업만 남고 DB가 없으면 새 빈 DB를 만들지 않는다', async t => {
  const dir = await tempDir(t);
  await writeFile(path.join(dir, 'state.json.migrated'), '{}');
  await assert.rejects(loadState(dir), /DB가 없습니다/);
});

test('구형 pending과 손상된 상태는 네트워크 요청 전에 차단한다', async t => {
  for (const state of [{ history: [], pending: { date: '2026-11-22', text: '이전 글', containerId: '123' } }, { history: [] }, { history: [null], pending: null }, { history: 'invalid', pending: null }]) {
    const dir = await tempDir(t);
    await writeFile(path.join(dir, 'state.json'), JSON.stringify(state));
    await assert.rejects(run({ config: { ...config, publish: true }, profile: '자료', dir, now: date, fetchImpl: () => { throw new Error('unexpected network call'); } }), /불확실|상태 파일/);
  }
});
test('최근 글과 거의 같은 글은 거부하고 다른 주제는 통과시킨다', () => {
  const recent = ['1/2\nAI 코딩 도구와 협업할 때 규칙 문서를 어떤 항목들로 구성하면 좋을지 궁금해집니다.', '2/2\n보통 규칙 문서에는 기술 스택이나 폴더 구조가 포함됩니다.'];
  const copy = ['AI 코딩 도구와 협업할 때 규칙 문서를 어떤 항목들로 구성하면 좋을지 궁금해집니다.'];
  assert.ok(similarity(copy[0], recent[0]) > 0.9);
  assert.throws(() => rejectRepeats(copy, recent), /비슷/);
  const fresh = ['Git 브랜치는 작업을 따로 떼어 실험할 수 있게 해 주는 갈래입니다. 실수해도 원래 코드는 그대로 남습니다.'];
  assert.deepEqual(rejectRepeats(fresh, recent), fresh);
});

test('Gemini가 최근 글을 반복하면 이유를 알려주고 한 번 다시 쓰게 한다', async () => {
  const recent = [thread.parts.join('\n\n')];
  const prompts = [];
  let calls = 0;
  const fetchImpl = async (_url, options) => {
    prompts.push(JSON.parse(options.body).contents[0].parts[0].text);
    return ++calls === 1 ? gemini() : response({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ parts: ['완전히 새로운 주제의 글입니다.'], summary: '새 주제 정리입니다.' }) }] } }] });
  };
  assert.deepEqual(await generateGeminiPost({ apiKey: 'x', model: 'x', profile: 'x', recent, fetchImpl }), ['완전히 새로운 주제의 글입니다.']);
  assert.equal(calls, 2);
  assert.match(prompts[1], /최근 글과 너무 비슷/);
});
