import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import path from 'node:path';

export const INSTRUCTIONS = `당신은 개인 브랜딩을 위한 한국어 Threads 글쓰기 도우미입니다.
제공된 작업 참고 자료를 바탕으로 개발과 AI 도구 활용에 관한 주제를 스스로 하나 정하고 친근하고 자연스러운 글 하나를 작성하세요.
참고 자료에 없는 개인 경험, 프로젝트, 성과, 수치, 인용을 사실처럼 만들어내지 마세요. 근거가 부족하면 일반적인 관점으로 쓰고 개인 경험이라고 주장하지 마세요.
실제로 한 일처럼 보이는 1인칭 경험담이나 성과를 쓰지 마세요. 모든 글은 일반적인 관찰, 질문, 아이디어로 작성하세요.
최근 작성한 글과 비슷한 주제나 문구를 피하세요. 과장, 광고 문구, 민감한 정보와 지어낸 링크를 피하세요.
결과는 게시할 본문만 반환하세요. 제목, 설명, 따옴표, 마크다운 코드 블록은 쓰지 마세요. 이모지는 쓰지 말고 공백과 줄바꿈을 포함해 한국어 기준 100자 이내로 작성하세요.`;

function extractGeminiText(body) {
  const candidate = body?.candidates?.[0];
  if (!candidate || candidate.finishReason !== 'STOP') throw new Error('Gemini 응답이 완료되지 않았습니다.');
  const text = (candidate.content?.parts || []).filter(part => !part.thought && typeof part.text === 'string').map(part => part.text).join('');
  return validateText(text);
}

export function validateText(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new Error('생성된 글이 비어 있습니다.');
  // A conservative UTF-8 byte limit avoids exceeding Threads emoji accounting.
  if (Buffer.byteLength(text, 'utf8') > 500) throw new Error('글이 안전한 길이(UTF-8 500바이트)를 초과했습니다. 다시 생성해 주세요.');
  return text;
}

export async function generatePost({ apiKey, model, profile, recent = [], fetchImpl = fetch }) {
  if (!apiKey) throw new Error('OPENAI_API_KEY가 필요합니다.');
  if (!profile.trim()) throw new Error('작업 참고 자료가 비어 있습니다.');
  const response = await fetchImpl('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, instructions: INSTRUCTIONS, input: `작업 참고 자료:\n${profile}\n\n최근 글:\n${recent.join('\n---\n') || '(없음)'}` }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) throw new Error(`OpenAI 요청 실패 (HTTP ${response.status}). API 설정을 확인하세요.`);
  const body = await response.json();
  if (body.status !== 'completed') throw new Error('OpenAI 응답이 완료되지 않았습니다.');
  const text = (body.output || []).filter(item => item.type === 'message').flatMap(item => item.content || []).filter(item => item.type === 'output_text').map(item => item.text).join('');
  return validateText(text);
}

export async function generateGeminiPost({ apiKey, model, profile, recent = [], fetchImpl = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  if (!apiKey) throw new Error('GEMINI_API_KEY가 필요합니다.');
  if (!profile.trim()) throw new Error('작업 참고 자료가 비어 있습니다.');
  const input = `작업 참고 자료:\n${profile}\n\n최근 글:\n${recent.join('\n---\n') || '(없음)'}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    for (let retry = 0; retry < 3; retry++) {
      response = await fetchImpl(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: INSTRUCTIONS }] },
          contents: [{ role: 'user', parts: [{ text: attempt ? `${input}\n\n앞선 글이 너무 길었습니다. 반드시 70자 이내로 다시 작성하세요.` : input }] }],
          generationConfig: { maxOutputTokens: 1024 },
        }),
        signal: AbortSignal.timeout(60000),
      });
      if (![500, 502, 503, 504].includes(response.status) || retry === 2) break;
      await sleep((retry + 1) * 5000);
    }
    if (!response.ok) throw new Error(`Gemini 요청 실패 (HTTP ${response.status}). API 키와 무료 한도를 확인하세요.`);
    try { return extractGeminiText(await response.json()); }
    catch (error) {
      if (attempt === 0 && error.message.includes('안전한 길이')) continue;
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
  if (!body.id || typeof body.id !== 'string') throw new Error('Threads 응답에 ID가 없습니다.');
  return body.id;
}

export async function createContainer({ userId, token, version, text, fetchImpl = fetch }) {
  if (!/^\d+$/.test(userId || '')) throw new Error('숫자 THREADS_USER_ID가 필요합니다.');
  if (!token) throw new Error('THREADS_ACCESS_TOKEN이 필요합니다.');
  if (!/^v\d+\.\d+$/.test(version || '')) throw new Error('THREADS_API_VERSION 형식이 올바르지 않습니다.');
  return threadsRequest(`https://graph.threads.com/${version}/${userId}/threads`, token, { media_type: 'TEXT', text: validateText(text) }, fetchImpl);
}

export async function publishContainer({ userId, token, version, containerId, fetchImpl = fetch }) {
  return threadsRequest(`https://graph.threads.com/${version}/${userId}/threads_publish`, token, { creation_id: containerId }, fetchImpl);
}

export async function loadState(dir) {
  try { return JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return { history: [], pending: null }; throw error; }
}

export async function saveState(dir, state) {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, 'state.json');
  const temp = path.join(dir, `state.${process.pid}.tmp`);
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  await rename(temp, target);
}

export async function run({ config, profile, dir, fetchImpl = fetch, now = new Date() }) {
  const state = await loadState(dir);
  if (!Array.isArray(state.history)) throw new Error('상태 파일이 올바르지 않습니다.');
  if (state.pending) throw new Error('이전 게시 결과가 불확실합니다. Threads에서 확인 후 상태 파일의 pending을 직접 정리하세요.');
  const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  if (config.publish && state.history.some(item => item.date === date && item.status === 'published')) throw new Error('오늘 이미 게시했습니다.');
  const generate = config.provider === 'gemini' ? generateGeminiPost : generatePost;
  const text = await generate({ apiKey: config.apiKey || config.openaiKey, model: config.model, profile, recent: state.history.slice(-10).map(item => item.text), fetchImpl });
  if (!config.publish) {
    state.history.push({ date, status: 'draft', text });
    await saveState(dir, state);
    return { status: 'draft', text };
  }
  const containerId = await createContainer({ userId: config.userId, token: config.token, version: config.version, text, fetchImpl });
  // Persist before publishing: a timeout or crash must never trigger an automatic retry.
  state.pending = { date, text, containerId, startedAt: now.toISOString() };
  await saveState(dir, state);
  const id = await publishContainer({ userId: config.userId, token: config.token, version: config.version, containerId, fetchImpl });
  state.history.push({ date, status: 'published', text, id });
  state.pending = null;
  await saveState(dir, state);
  return { status: 'published', text, id };
}