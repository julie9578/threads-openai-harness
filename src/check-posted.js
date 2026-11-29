import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSqliteState } from './store.js';
import { scrub, sendAlert } from './notify.js';

export function seoulDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// Returns null when today's post is confirmed, otherwise the reason it is missing.
export function findProblem(state, date) {
  const history = Array.isArray(state?.history) ? state.history : [];
  if (history.some(item => item.date === date && item.status === 'published')) return null;
  if (state?.pending) return '게시 결과가 불확실한 진행 상태(pending)가 남아 있습니다. 자동 실행이 멈춘 상태일 수 있으니 Threads에서 확인하세요.';
  return '오늘 게시된 글이 기록에 없습니다. 서버가 꺼져 있었거나 타이머가 멈췄는지 확인하세요 (`systemctl list-timers threads-harness.timer`).';
}

export function buildMissedMessage({ date, reason, host = os.hostname(), env = process.env }) {
  return scrub(`[Threads 하네스] ⚠️ ${date} 게시가 확인되지 않았습니다 (${host})\n${reason}`, env);
}

// Safety net for runs that never happened (server down, timer stopped): a failed run already alerts via OnFailure=,
// but a run that never started stays silent. Run this a bit after the scheduled posting time.
export async function checkPosted({ dir, env = process.env, now = new Date(), load = loadSqliteState, send = sendAlert, log = console }) {
  if (env.PUBLISH_ENABLED !== 'true') { log.log('PUBLISH_ENABLED가 true가 아니라 점검을 건너뜁니다.'); return 'skipped'; }
  const date = seoulDate(now);
  const reason = findProblem(await load(dir), date);
  if (!reason) { log.log(`${date} 게시를 확인했습니다.`); return 'ok'; }
  await send({ url: env.ALERT_WEBHOOK_URL, text: buildMissedMessage({ date, reason, env }) });
  log.log(`게시 누락 알림을 보냈습니다: ${date}`);
  return 'alerted';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  checkPosted({ dir: path.join(process.cwd(), 'data') }).catch(error => { console.error(`오류: ${scrub(error.message)}`); process.exitCode = 1; });
}
