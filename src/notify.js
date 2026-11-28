import { execFile } from 'node:child_process';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

// Discord rejects messages over 2000 characters; stay below that.
export const MAX_ALERT_LENGTH = 1800;
const SECRET_KEYS = ['THREADS_ACCESS_TOKEN', 'GEMINI_API_KEY', 'OPENAI_API_KEY', 'ALERT_WEBHOOK_URL'];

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
  const body = lines.length ? `\n\`\`\`\n${lines.join('\n')}\n\`\`\`` : '\n(로그를 가져오지 못했습니다. `journalctl -u ' + unit + '`로 확인하세요.)';
  const text = scrub(`[Threads 하네스] ${unit} 실패 (${host})${body}`, env);
  if (text.length <= MAX_ALERT_LENGTH) return text;
  // Keep the beginning and the end of the log: the cause is usually at the end.
  const head = text.slice(0, 300);
  const tail = text.slice(-(MAX_ALERT_LENGTH - 320));
  return `${head}\n...(중략)...\n${tail}`;
}

// Works with both Discord ("content") and Slack ("text") incoming webhooks.
export async function sendAlert({ url, text, fetchImpl = fetch }) {
  if (!url) throw new Error('ALERT_WEBHOOK_URL이 설정되지 않아 알림을 보내지 않았습니다.');
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('ALERT_WEBHOOK_URL이 올바른 URL이 아닙니다.'); }
  if (parsed.protocol !== 'https:') throw new Error('ALERT_WEBHOOK_URL은 https여야 합니다.');
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content: text, text }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`알림 전송 실패 (HTTP ${response.status}).`);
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
