import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { run } from './harness.js';
import { notifyPublished } from './notify.js';

const root = process.cwd();
const dir = path.join(root, 'data');
const lock = path.join(dir, 'run.lock');

async function main() {
  await mkdir(dir, { recursive: true });
  try { await mkdir(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('이미 실행 중이거나 이전 잠금이 남았습니다. 실행 중인 프로세스를 확인한 뒤 data/run.lock을 삭제하세요.');
    throw error;
  }
  try {
    const profile = await readFile(path.join(dir, 'profile.md'), 'utf8');
    const result = await run({
      profile, dir,
      config: {
        provider: process.env.AI_PROVIDER || 'gemini',
        apiKey: process.env.AI_PROVIDER === 'openai' ? process.env.OPENAI_API_KEY : process.env.GEMINI_API_KEY,
        model: process.env.AI_PROVIDER === 'openai' ? (process.env.OPENAI_MODEL || 'gpt-4.1-mini') : (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'),
        reviewModel: process.env.REVIEW_MODEL || undefined,
        userId: process.env.THREADS_USER_ID,
        token: process.env.THREADS_ACCESS_TOKEN,
        version: process.env.THREADS_API_VERSION || 'v1.0',
        publish: process.env.PUBLISH_ENABLED === 'true',
        review: process.env.REVIEW_ENABLED !== 'false',
      },
    });
    console.log(`${result.status === 'draft' ? '[드라이런]' : `[게시 완료: ${result.id}]`}\n${result.text}`);
    if (result.review) {
      console.log(`\n[검토] 주제: ${result.topic} | ${result.review.rounds}회 만에 승인`);
      for (const issue of result.review.issues) console.log(`  - ${issue}`);
    }
    if (result.status === 'published') {
      const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      await notifyPublished({ result, date, config: { token: process.env.THREADS_ACCESS_TOKEN, version: process.env.THREADS_API_VERSION || 'v1.0' } });
    }
  } finally { await rm(lock, { recursive: true }); }
}

main().catch(error => { console.error(`오류: ${error.message}`); process.exitCode = 1; });