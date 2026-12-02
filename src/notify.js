import { execFile } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

// Discord rejects messages over 2000 characters; stay below that.
export const MAX_ALERT_LENGTH = 1800;
const SECRET_KEYS = ['THREADS_ACCESS_TOKEN', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ALERT_WEBHOOK_URL', 'SUMMARY_WEBHOOK_URL'];

export function scrub(text, env = process.env) {
  let result = String(text);
  for (const key of SECRET_KEYS) {
    const secret = env[key];
    if (secret && secret.length >= 8) result = result.split(secret).join('***');
  }
  // Also hide anything that looks like a token or a webhook URL, even if it is not in the environment.
  return result
    .replace(/https?:\/\/(?:discord(?:app)?\.com\/api\/webhooks|hooks\.slack\.com\/services)\/\S+/g, '***')
    .replace(/(access_token=|key=)[^\s&"']+/gi, '$1***')
    .replace(/\b[A-Za-z0-9_-]{60,}\b/g, '***');
}

export function buildMessage({ unit, host = os.hostname(), log = '', env = process.env }) {
  const lines = String(log).split(/\r?\n/).map(line => line.trimEnd()).filter(Boolean);
  if (unit === 'threads-comment-replies.service') {
    const marker = '댓글 답글 오류:';
    const failure = [...lines].reverse().find(line => line.includes(marker));
    const reason = failure ? failure.slice(failure.indexOf(marker) + marker.length).trim() : '대댓글 작업이 오류로 종료됐습니다.';
    const targetLine = [...lines].reverse().find(line => line.includes('댓글 답글 대상:'));
    const permalink = targetLine?.match(/\bpermalink=(https:\/\/\S+)/)?.[1];
    const commentLink = permalink && /^https:\/\/(?:www\.)?threads\.(?:net|com)\//.test(permalink)
      ? `\n댓글: ${permalink}` : '';
    return scrub(`[Threads 하네스] ⚠️ 대댓글 기능 실패 알림 (${host})\n사유: ${reason}${commentLink}`, env).slice(0, MAX_ALERT_LENGTH);
  }
  const body = lines.length ? `\n\`\`\`\n${lines.join('\n')}\n\`\`\`` : '\n(로그를 가져오지 못했습니다. `journalctl -u ' + unit + '`로 확인하세요.)';
  const text = scrub(`[Threads 하네스] ${unit} 실패 (${host})${body}`, env);
  if (text.length <= MAX_ALERT_LENGTH) return text;
  // Keep the beginning and the end of the log: the cause is usually at the end.
  const head = text.slice(0, 300);
  const tail = text.slice(-(MAX_ALERT_LENGTH - 320));
  return `${head}\n...(중략)...\n${tail}`;
}

// Works with both Discord ("content") and Slack ("text") incoming webhooks.
export async function sendAlert({ url, text, name = 'ALERT_WEBHOOK_URL', fetchImpl = fetch }) {
  if (!url) throw new Error(`${name}이 설정되지 않아 알림을 보내지 않았습니다.`);
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error(`${name}이 올바른 URL이 아닙니다.`); }
  if (parsed.protocol !== 'https:') throw new Error(`${name}은 https여야 합니다.`);
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: text, text }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`알림 전송 실패 (HTTP ${response.status}).`);
}

export function buildSuccessMessage({ topic, host = os.hostname(), env = process.env }) {
  return scrub(`[Threads 하네스] ✅ 게시 성공 (${host})${topic ? `\n주제: ${topic}` : ''}`, env);
}

// The harness appends a "요약" reply to longer posts. Shorter posts have none, so fall back to the post itself.
export function pickSummary(posts) {
  const last = posts.length > 1 ? posts[posts.length - 1] : '';
  const match = /^요약\s*\n([\s\S]+)$/.exec(last);
  return (match ? match[1] : posts[0] || '').trim();
}

export function buildSummaryMessage({ date, topic, posts, permalink, env = process.env }) {
  const lines = [`📌 ${date} Threads 게시 요약`];
  if (topic) lines.push(`주제: ${topic}`);
  lines.push(`요약: ${pickSummary(posts)}`);
  lines.push(permalink ? `🔗 ${permalink}` : '🔗 (게시물 링크를 가져오지 못했습니다)');
  return scrub(lines.join('\n'), env).slice(0, MAX_ALERT_LENGTH);
}

export async function fetchPermalink({ id, token, version, fetchImpl = fetch }) {
  const url = `https://graph.threads.com/${version}/${id}?${new URLSearchParams({ fields: 'permalink', access_token: token })}`;
  const response = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Threads 게시물 링크 조회 실패 (HTTP ${response.status}).`);
  const { permalink } = await response.json();
  if (typeof permalink !== 'string' || !permalink.startsWith('https://')) throw new Error('Threads 게시물 링크 응답이 올바르지 않습니다.');
  return permalink;
}

// Called after a successful publish. Nothing here may throw: the post is already live,
// so a failed notification must not turn the run into a "failure".
export async function notifyPublished({ result, date, config, env = process.env, host, fetchImpl = fetch, log = console }) {
  const steps = [];
  if (env.ALERT_WEBHOOK_URL) {
    steps.push(['성공 알림', async () => sendAlert({ url: env.ALERT_WEBHOOK_URL, text: buildSuccessMessage({ topic: result.topic, host, env }), fetchImpl })]);
  }
  if (env.SUMMARY_WEBHOOK_URL) {
    steps.push(['요약 알림', async () => {
      let permalink;
      try { permalink = await fetchPermalink({ id: result.id, token: config.token, version: config.version, fetchImpl }); }
      catch (error) { log.error(`경고: ${scrub(error.message, env)}`); }
      await sendAlert({ url: env.SUMMARY_WEBHOOK_URL, name: 'SUMMARY_WEBHOOK_URL', text: buildSummaryMessage({ date, topic: result.topic, posts: result.posts, permalink, env }), fetchImpl });
    }]);
  }
  if (!steps.length) log.log('(알림 웹훅이 설정되지 않아 게시 알림을 건너뜁니다)');
  for (const [label, step] of steps) {
    try { await step(); log.log(`${label}을 보냈습니다.`); }
    catch (error) { log.error(`경고: ${label} 전송 실패: ${scrub(error.message, env)}`); }
  }
}

function readJournal(unit) {
  return new Promise(resolve => {
    execFile('journalctl', ['-u', unit, '-n', '15', '--no-pager', '-o', 'cat'], { timeout: 10_000 }, (error, stdout) => resolve(error ? '' : stdout));
  });
}

// Entry point for the systemd OnFailure= unit: node notify.js <failed-unit-name>
async function main() {
  const unit = process.argv[2];
  if (!unit || !/^[\w@.:-]+$/.test(unit)) throw new Error('사용법: node notify.js <실패한 서비스 이름>');
  const text = buildMessage({ unit, log: await readJournal(unit) });
  await sendAlert({ url: process.env.ALERT_WEBHOOK_URL, text });
  console.log(`알림을 보냈습니다: ${unit}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`오류: ${scrub(error.message)}`); process.exitCode = 1; });
}
