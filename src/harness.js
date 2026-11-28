import { loadSqliteState, saveSqliteState } from './store.js';

export const INSTRUCTIONS = `당신은 개인 브랜딩을 위한 한국어 Threads 글쓰기 도우미입니다.
제공된 작업 참고 자료를 바탕으로 Cline으로 개발 작업을 지시하거나 개발 개념을 질문하며 배운 내용을 우선 다루세요. 참고 자료에 새로운 내용이 부족하거나 최근 글이 개발 지식보다는 Cline 사용법에 치우쳤다면 일반적인 개발·AI 개념과 활용 주제로 보완하세요. 특정 도구 홍보보다 학습에 도움이 되는 내용을 우선하세요.
첫 주제는 Cline 새 세션에서 프로젝트의 맥락과 규칙, 검증 방법을 준비하는 하네스 구축 방법입니다. 최근 글에 이미 관련 주제가 있다면 반복하지 말고 다른 주제를 고르세요. 이 우선순위와 편중 여부는 최근 글을 보고 판단하는 지침이며 보장된 분류 규칙은 아닙니다.
독자는 Cline과 개발을 배우는 사람입니다. 생소한 용어는 쉬운 말로 설명하고 한 체인에 하나의 핵심 개념만 다루세요. 궁금한 점 또는 작업 맥락으로 시작해 핵심 설명과 간단한 예시, 필요하면 다음에 알아볼 점으로 마무리하세요. 세부적인 경험과 기술적 효과를 단정하지 말고 근거가 부족한 내용은 일반적인 제안으로 표현하세요. 짧은 게시물 2~5개가 자연스럽게 이어지는 체인을 작성하세요.
참고 자료에 없는 개인 경험, 프로젝트, 성과, 수치, 인용을 사실처럼 만들어내지 마세요. 근거가 부족하면 일반적인 관점으로 쓰고 개인 경험이라고 주장하지 마세요.
실제로 한 일처럼 보이는 1인칭 경험담이나 성과를 쓰지 마세요. 모든 글은 일반적인 관찰, 질문, 아이디어로 작성하세요.
최근 작성한 글과 비슷한 주제나 문구를 피하세요. 과장, 광고 문구, 민감한 정보와 지어낸 링크를 피하세요.
결과는 반드시 JSON 객체 {"parts":["...","..."]} 하나만 반환하세요. parts는 2~5개의 짧은 게시물이며 번호는 붙이지 마세요. 각 게시물은 번호를 포함하여 UTF-8 500바이트 이내여야 합니다. 각 게시물은 설명하는 안전한 기본 어조를 사용하고, 제공 자료에 없는 경험을 1인칭으로 주장하지 마세요. 제목, 설명, 마크다운 코드 블록, 이모지는 쓰지 마세요.`;

function extractGeminiText(body) {
  const candidate = body?.candidates?.[0];
  if (!candidate || candidate.finishReason !== 'STOP') throw new Error('Gemini 응답이 완료되지 않았습니다.');
  const text = (candidate.content?.parts || []).filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join('');
  return text;
}

export function validateText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error('생성된 글이 비어 있습니다.');
  // A conservative UTF-8 byte limit avoids exceeding Threads emoji accounting.
  if (Buffer.byteLength(text, 'utf8') > 500) throw new Error('글이 안전한 길이(UTF-8 500바이트)를 초과했습니다. 다시 생성해 주세요.');
  return text;
}

export function validateThreadParts(value) {
  let parts = value;
  if (typeof value === 'string') {
    try { parts = JSON.parse(value); } catch { throw new Error('생성 결과가 올바른 JSON이 아닙니다.'); }
  }
  if (!parts || !Array.isArray(parts.parts) || parts.parts.length < 2 || parts.parts.length > 5) {
    throw new Error('생성 결과는 2~5개의 parts를 포함해야 합니다.');
  }
  const total = parts.parts.length;
  return parts.parts.map((part, index) => {
    // Recent posts shown to the model carry "1/4" prefixes, so it sometimes copies them; drop them and renumber.
    const body = typeof part === 'string' ? part.replace(/^\s*\d+\s*\/\s*\d+\s*/, '').trim() : '';
    if (!body) throw new Error('게시물 parts가 비어 있습니다.');
    const text = `${index + 1}/${total} ${body}`;
    if (Buffer.byteLength(text, 'utf8') > 500) throw new Error('게시물 parts가 UTF-8 500바이트를 초과했습니다.');
    return text;
  });
}

export async function generatePost({ apiKey, model, profile, recent = [], fetchImpl = fetch }) {
  if (!apiKey) throw new Error('OPENAI_API_KEY가 필요합니다.');
  if (typeof profile !== 'string' || !profile.trim()) throw new Error('작업 참고 자료가 비어 있습니다.');
  const response = await fetchImpl('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, instructions: INSTRUCTIONS, input: `작업 참고 자료:\n${profile}\n\n최근 글:\n${recent.join('\n---\n') || '(없음)'}`, text: { format: { type: 'json_schema', name: 'thread', strict: true, schema: { type: 'object', properties: { parts: { type: 'array', items: { type: 'string' } } }, required: ['parts'], additionalProperties: false } } } }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error(`OpenAI 요청 실패 (HTTP ${response.status}). API 설정을 확인하세요.`);
  const body = await response.json();
  if (body.status !== 'completed') throw new Error('OpenAI 응답이 완료되지 않았습니다.');
  const text = (body.output || []).filter(item => item.type === 'message').flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text).join('');
  return validateThreadParts(text);
}

export async function generateGeminiPost({ apiKey, model, profile, recent = [], fetchImpl = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  if (!apiKey) throw new Error('GEMINI_API_KEY가 필요합니다.');
  if (typeof profile !== 'string' || !profile.trim()) throw new Error('작업 참고 자료가 비어 있습니다.');
  const input = `작업 참고 자료:\n${profile}\n\n최근 글:\n${recent.join('\n---\n') || '(없음)'}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    for (let retry = 0; retry < 3; retry++) {
      response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: INSTRUCTIONS }] },
          contents: [{ role: 'user', parts: [{ text: attempt ? `${input}\n\n앞선 응답이 올바르지 않았습니다. 번호 없는 짧은 게시물 2~5개를 JSON parts 배열로 다시 작성하세요.` : input }] }],
          generationConfig: { maxOutputTokens: 2048, responseMimeType: 'application/json', responseSchema: { type: 'OBJECT', properties: { parts: { type: 'ARRAY', items: { type: 'STRING' } } }, required: ['parts'] } },
        }),
        signal: AbortSignal.timeout(60000),
      });
      if (![500, 502, 503, 504].includes(response.status) || retry === 2) break;
      await sleep((retry + 1) * 5000);
    }
    if (!response.ok) throw new Error(`Gemini 요청 실패 (HTTP ${response.status}). API 키와 무료 한도를 확인하세요.`);
    try { return validateThreadParts(extractGeminiText(await response.json())); }
    catch (error) {
      if (attempt === 0 && (error.message.includes('JSON') || error.message.includes('parts'))) continue;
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
  if (!Array.isArray(generated) || generated.length < 2 || generated.length > 5) throw new Error('게시 글은 2~5개여야 합니다.');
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