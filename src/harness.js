import { loadSqliteState, saveSqliteState } from './store.js';

export const INSTRUCTIONS = `당신은 개인 브랜딩을 위한 한국어 Threads 글쓰기 도우미입니다.
제공된 작업 참고 자료를 바탕으로 Cline으로 개발 작업을 지시하거나 개발 개념을 질문하며 배운 내용을 우선 다루세요. 참고 자료에 새로운 내용이 부족하거나 최근 글이 개발 지식보다는 Cline 사용법에 치우쳤다면 일반적인 개발·AI 개념과 활용 주제로 보완하세요. 특정 도구 홍보보다 학습에 도움이 되는 내용을 우선하세요.
최근 글은 이미 쓴 글입니다. 최근 글에서 다룬 주제를 다시 다루거나 그 문장을 고쳐 쓰지 말고, 아직 다루지 않은 새로운 개념을 고르세요.
독자는 Cline과 개발을 배우는 사람입니다. 생소한 용어는 쉬운 말로 설명하고 한 체인에 하나의 핵심 개념만 다루세요. 궁금한 점 또는 작업 맥락으로 시작해 핵심 설명과 간단한 예시, 필요하면 다음에 알아볼 점으로 마무리하세요. 세부적인 경험과 기술적 효과를 단정하지 말고 근거가 부족한 내용은 일반적인 제안으로 표현하세요. 가능하면 게시물 하나에 모두 담으세요. 내용이 한 게시물에 들어가지 않을 때만 2~3개로 나누고, 짧은 문장을 여러 게시물로 쪼개지 마세요.
참고 자료에 없는 개인 경험, 프로젝트, 성과, 수치, 인용을 사실처럼 만들어내지 마세요. 근거가 부족하면 일반적인 관점으로 쓰고 개인 경험이라고 주장하지 마세요.
실제로 한 일처럼 보이는 1인칭 경험담이나 성과를 쓰지 마세요. 모든 글은 일반적인 관찰, 질문, 아이디어로 작성하세요.
최근 작성한 글과 비슷한 주제나 문구를 피하세요. 과장, 광고 문구, 민감한 정보와 지어낸 링크를 피하세요.
결과는 반드시 JSON 객체 {"parts":["...","..."],"summary":"..."} 하나만 반환하세요. parts는 보통 게시물 1개이고, 꼭 필요할 때만 2~3개입니다. 번호는 붙이지 마세요. 각 게시물은 공백과 줄 바꿈을 포함해 450자 이내로 쓰세요. summary는 parts 내용의 핵심만 한두 줄(100자 이내)로 정리한 요약이며 마지막 댓글로 게시됩니다. 문장 종결어미("~합니다", "~해요", "~입니다", "~한다" 등)를 쓰지 말고 반드시 명사나 명사구로 끝내세요. 예: "필요한 모듈 단위로 범위를 좁혀 전달하는 방법", "AI 도구 설정을 프로젝트별로 나누는 이점". 새로운 정보를 더하지 말고 번호나 "요약" 같은 머리말은 붙이지 마세요. parts 전체가 200자 미만으로 짧으면 요약이 필요 없으므로 summary는 빈 문자열("")로 두세요. 읽기 쉽게 문단 사이에 줄 바꿈을 넣어도 됩니다. 각 게시물은 설명하는 안전한 기본 어조를 사용하고, 제공 자료에 없는 경험을 1인칭으로 주장하지 마세요. 제목, 설명, 마크다운 코드 블록, 이모지는 쓰지 마세요.`;

function extractGeminiText(body) {
  const candidate = body?.candidates?.[0];
  if (!candidate || candidate.finishReason !== 'STOP') throw new Error('Gemini 응답이 완료되지 않았습니다.');
  const text = (candidate.content?.parts || []).filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join('');
  return text;
}

// Threads allows 500 characters per post, but counts each emoji by its UTF-8 byte length.
export const MAX_POST_LENGTH = 500;
export const MAX_PARTS = 3;
export const MAX_SUMMARY_LENGTH = 150;
export const MIN_BODY_FOR_SUMMARY = 200;
// Common sentence endings (~합니다, ~해요, ~죠, ~이다 ...). Deliberately skips a bare "요"/"다" so nouns like "개요" or "바다" pass.
export const SENTENCE_ENDING = /(니다|세요|네요|죠|[어아해돼되에예]요|이다|한다|된다|있다)$/;

export function threadsLength(text) {
  let length = 0;
  for (const char of text) length += /\p{Extended_Pictographic}/u.test(char) ? Buffer.byteLength(char, 'utf8') : 1;
  return length;
}

export function validateText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error('생성된 글이 비어 있습니다.');
  if (threadsLength(text) > MAX_POST_LENGTH) throw new Error(`글이 Threads 길이 제한(${MAX_POST_LENGTH}자)을 초과했습니다. 다시 생성해 주세요.`);
  return text;
}

export function validateThreadParts(value) {
  let parts = value;
  if (typeof value === 'string') {
    try { parts = JSON.parse(value); } catch { throw new Error('생성 결과가 올바른 JSON이 아닙니다.'); }
  }
  if (!parts || !Array.isArray(parts.parts) || parts.parts.length < 1 || parts.parts.length > MAX_PARTS) {
    throw new Error(`생성 결과는 1~${MAX_PARTS}개의 parts를 포함해야 합니다.`);
  }
  const total = parts.parts.length;
  return parts.parts.map((part, index) => {
    // Recent posts shown to the model carry "1/4" prefixes, so it sometimes copies them; drop them and renumber.
    const body = typeof part === 'string' ? part.replace(/^\s*\d+\s*\/\s*\d+\s*/, '').trim() : '';
    if (!body) throw new Error('게시물 parts가 비어 있습니다.');
    // A single post needs no number; a chain puts "1/3" on its own line.
    const text = total === 1 ? body : `${index + 1}/${total}\n${body}`;
    if (threadsLength(text) > MAX_POST_LENGTH) throw new Error(`게시물 parts가 ${MAX_POST_LENGTH}자를 초과했습니다.`);
    return text;
  });
}

// The summary is posted last, as a reply, so it is returned as the final element after the numbered parts.
// A short post (under MIN_BODY_FOR_SUMMARY characters in total) is not worth summarizing, so the summary is dropped.
export function validateThread(value) {
  let data = value;
  if (typeof value === 'string') {
    try { data = JSON.parse(value); } catch { throw new Error('생성 결과가 올바른 JSON이 아닙니다.'); }
  }
  const posts = validateThreadParts(data);
  if (posts.reduce((sum, post) => sum + threadsLength(post), 0) < MIN_BODY_FOR_SUMMARY) return posts;
  const summary = typeof data.summary === 'string' ? data.summary.replace(/^\s*(요약|정리)\s*[:：\n]\s*/, '').trim() : '';
  if (!summary) throw new Error('생성 결과에 summary가 없습니다.');
  if (threadsLength(summary) > MAX_SUMMARY_LENGTH) throw new Error(`summary가 ${MAX_SUMMARY_LENGTH}자를 초과했습니다.`);
  if (SENTENCE_ENDING.test(summary.replace(/[\s.!?…]+$/, ''))) throw new Error('summary는 명사나 명사구로 끝나야 합니다.');
  return [...posts, `요약\n${summary}`];
}

// Character-bigram Jaccard similarity, ignoring "1/3" numbering and whitespace.
// Measured on real posts: different topics ~0.05, same topic from another angle ~0.2, near-copies 0.6+.
export const MAX_SIMILARITY = 0.3;

export function similarity(a, b) {
  const grams = text => {
    const s = text.replace(/^\s*\d+\s*\/\s*\d+\s*/gm, '').replace(/\s+/g, '');
    const set = new Set();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const x = grams(a), y = grams(b);
  if (!x.size || !y.size) return 0;
  let shared = 0;
  for (const gram of x) if (y.has(gram)) shared++;
  return shared / (x.size + y.size - shared);
}

export function rejectRepeats(posts, recent) {
  const text = posts.join('\n\n');
  if (recent.some(item => similarity(text, item) > MAX_SIMILARITY)) throw new Error('생성된 parts가 최근 글과 너무 비슷합니다.');
  return posts;
}

const buildInput = (profile, recent) => `작업 참고 자료:\n${profile}\n\n최근 글(이미 쓴 글입니다. 같은 주제를 다시 다루거나 문장을 고쳐 쓰지 마세요):\n${recent.join('\n---\n') || '(없음)'}`;

export async function generatePost({ apiKey, model, profile, recent = [], fetchImpl = fetch }) {
  if (!apiKey) throw new Error('OPENAI_API_KEY가 필요합니다.');
  if (typeof profile !== 'string' || !profile.trim()) throw new Error('작업 참고 자료가 비어 있습니다.');
  const response = await fetchImpl('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, instructions: INSTRUCTIONS, input: buildInput(profile, recent), text: { format: { type: 'json_schema', name: 'thread', strict: true, schema: { type: 'object', properties: { parts: { type: 'array', items: { type: 'string' } }, summary: { type: 'string' } }, required: ['parts', 'summary'], additionalProperties: false } } } }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error(`OpenAI 요청 실패 (HTTP ${response.status}). API 설정을 확인하세요.`);
  const body = await response.json();
  if (body.status !== 'completed') throw new Error('OpenAI 응답이 완료되지 않았습니다.');
  const text = (body.output || []).filter(item => item.type === 'message').flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text).join('');
  return rejectRepeats(validateThread(text), recent);
}

export async function generateGeminiPost({ apiKey, model, profile, recent = [], fetchImpl = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  if (!apiKey) throw new Error('GEMINI_API_KEY가 필요합니다.');
  if (typeof profile !== 'string' || !profile.trim()) throw new Error('작업 참고 자료가 비어 있습니다.');
  const input = buildInput(profile, recent);
  let problem = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    for (let retry = 0; retry < 3; retry++) {
      response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: INSTRUCTIONS }] },
          contents: [{ role: 'user', parts: [{ text: attempt ? `${input}\n\n앞선 응답이 올바르지 않았습니다(${problem}). 번호 없이 게시물 1개(꼭 필요하면 2~3개), 각 450자 이내로 JSON parts 배열에, 한두 문장 요약은 summary에 다시 작성하세요.` : input }] }],
          generationConfig: { maxOutputTokens: 2048, responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: { parts: { type: 'ARRAY', items: { type: 'STRING' } }, summary: { type: 'STRING' } }, required: ['parts', 'summary'] } },
        }),
        signal: AbortSignal.timeout(60000),
      });
      if (![500, 502, 503, 504].includes(response.status) || retry === 2) break;
      await sleep((retry + 1) * 5000);
    }
    if (!response.ok) throw new Error(`Gemini 요청 실패 (HTTP ${response.status}). API 키와 무료 한도를 확인하세요.`);
    try { return rejectRepeats(validateThread(extractGeminiText(await response.json())), recent); }
    catch (error) {
      problem = error.message;
      if (attempt === 0 && (error.message.includes('JSON') || error.message.includes('parts') || error.message.includes('summary'))) continue;
      throw error;
    }
  }
}

async function threadsRequest(url, token, params, fetchImpl) {
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ ...params, access_token: token }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error(`Threads 요청 실패 (HTTP ${response.status}). 권한 및 토큰을 확인하세요.`);
  const body = await response.json();
  if (typeof body?.id !== 'string' || !/^\d+$/.test(body.id)) throw new Error('Threads 응답에 올바른 ID가 없습니다.');
  return body.id;
}

export async function createContainer({ userId, token, version, text, replyToId, fetchImpl = fetch }) {
  if (!/^\d+$/.test(userId || '')) throw new Error('숫자 THREADS_USER_ID가 필요합니다.');
  if (!token) throw new Error('THREADS_ACCESS_TOKEN이 필요합니다.');
  if (!/^v\d+\.\d+$/.test(version || '')) throw new Error('THREADS_API_VERSION 형식이 올바르지 않습니다.');
  if (replyToId !== undefined && !/^\d+$/.test(replyToId)) throw new Error('답글 대상 ID가 올바르지 않습니다.');
  return threadsRequest(`https://graph.threads.com/${version}/${userId}/threads`, token, {
    media_type: 'TEXT', text: validateText(text), ...(replyToId !== undefined ? { reply_to_id: replyToId } : {}),
  }, fetchImpl);
}

export async function publishContainer({ userId, token, version, containerId, fetchImpl = fetch }) {
  return threadsRequest(`https://graph.threads.com/${version}/${userId}/threads_publish`, token, { creation_id: containerId }, fetchImpl);
}

export async function loadState(dir) {
  return loadSqliteState(dir);
}

export async function saveState(dir, state) {
  await saveSqliteState(dir, state);
}

// Publishing a container before Threads finishes processing it fails with HTTP 400,
// so poll its status (a read-only call) until it is FINISHED.
export const CONTAINER_POLL_MS = 5000;
export const CONTAINER_POLL_LIMIT = 24;

export async function waitForContainer({ token, version, containerId, fetchImpl = fetch, sleep }) {
  for (let attempt = 0; attempt < CONTAINER_POLL_LIMIT; attempt++) {
    await sleep(CONTAINER_POLL_MS);
    const url = `https://graph.threads.com/${version}/${containerId}?${new URLSearchParams({ fields: 'status', access_token: token })}`;
    const response = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`Threads 컨테이너 상태 확인 실패 (HTTP ${response.status}).`);
    const { status } = await response.json();
    if (status === 'FINISHED') return;
    if (status !== 'IN_PROGRESS') throw new Error(`Threads 컨테이너를 게시할 수 없는 상태입니다 (${status}).`);
  }
  throw new Error('Threads 컨테이너 처리가 끝나지 않았습니다.');
}

export async function run({ config, profile, dir, fetchImpl = fetch, now = new Date(), sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const state = await loadState(dir);
  if (!state || typeof state !== 'object' || Array.isArray(state) || !Array.isArray(state.history) || !('pending' in state) || state.history.some(item => !item || typeof item !== 'object' || Array.isArray(item) || !/^\d{4}-\d{2}-\d{2}$/.test(item.date) || !['draft', 'published'].includes(item.status) || typeof item.text !== 'string' || !item.text.trim())) throw new Error('상태 파일이 올바르지 않습니다.');
  if (state.pending !== null) throw new Error('이전 게시 결과가 불확실합니다. Threads에서 확인 후 상태 파일의 pending을 직접 정리하세요.');
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  if (config.publish && state.history.some(item => item.date === date && item.status === 'published')) throw new Error('오늘 이미 게시했습니다.');
  const generate = config.provider === 'gemini' ? generateGeminiPost : generatePost;
  const generated = await generate({ apiKey: config.apiKey || config.openaiKey, model: config.model, profile, recent: state.history.slice(-10).map(item => item.text), fetchImpl });
  if (!Array.isArray(generated) || generated.length < 1 || generated.length > MAX_PARTS + 1) throw new Error(`게시 글은 요약 댓글을 포함해 1~${MAX_PARTS + 1}개여야 합니다.`);
  const posts = generated;
  posts.forEach(validateText);
  const text = posts.join('\n\n');
  if (!config.publish) {
    state.history.push({ date, status: 'draft', text, posts });
    await saveState(dir, state);
    return { status: 'draft', text, posts };
  }
  const containerId = await createContainer({ userId: config.userId, token: config.token, version: config.version, text: posts[0], fetchImpl });
  // Persist before publishing: a timeout or crash must never trigger an automatic retry.
  state.pending = { date, text, posts, containerId, ids: [], next: 0, startedAt: now.toISOString() };
  await saveState(dir, state);
  const ids = [];
  await waitForContainer({ token: config.token, version: config.version, containerId, fetchImpl, sleep });
  let id = await publishContainer({ userId: config.userId, token: config.token, version: config.version, containerId, fetchImpl });
  ids.push(id);
  state.pending.ids = ids;
  state.pending.next = 1;
  state.pending.containerId = null;
  await saveState(dir, state);
  for (let index = 1; index < posts.length; index++) {
    const replyContainer = await createContainer({ userId: config.userId, token: config.token, version: config.version, text: posts[index], replyToId: ids[index - 1], fetchImpl });
    state.pending.containerId = replyContainer;
    await saveState(dir, state);
    await waitForContainer({ token: config.token, version: config.version, containerId: replyContainer, fetchImpl, sleep });
    id = await publishContainer({ userId: config.userId, token: config.token, version: config.version, containerId: replyContainer, fetchImpl });
    ids.push(id);
    state.pending.ids = ids;
    state.pending.next = index + 1;
    state.pending.containerId = null;
    await saveState(dir, state);
  }
  state.history.push({ date, status: 'published', text, posts, id: ids[0], ids });
  state.pending = null;
  await saveState(dir, state);
  return { status: 'published', text, posts, id: ids[0], ids };
}