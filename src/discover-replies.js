import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContainer, generateDiscoveredPostReply, publishContainer, waitForContainer } from './harness.js';
import { initializeDiscovery, insertDiscoveredReply, loadDiscoveryState, saveDiscoveredReply } from './store.js';

const root = process.cwd();
const dir = path.join(root, 'data');
const lock = path.join(dir, 'discover-replies.lock');
const FIELDS = 'id,text,media_type,permalink,timestamp,username,has_replies,is_quote_post,is_reply';
const MAX_KEYWORDS = 5;

function clampInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

export function parseDiscoveryKeywords(value) {
  const keywords = [...new Set(String(value || '').split(',').map(item => item.trim()).filter(Boolean))];
  if (!keywords.length) throw new Error('DISCOVER_KEYWORDS에 분야 검색어를 쉼표로 구분해 입력하세요.');
  if (keywords.length > MAX_KEYWORDS) throw new Error(`DISCOVER_KEYWORDS는 검색 한도를 위해 최대 ${MAX_KEYWORDS}개까지 설정할 수 있습니다.`);
  if (keywords.some(item => item.length > 80)) throw new Error('검색어는 각각 80자 이내여야 합니다.');
  return keywords.map(query => ({ query: query.replace(/^#/, ''), searchMode: query.startsWith('#') ? 'TAG' : 'KEYWORD' }));
}

async function getOwnUsername({ token, version, fetchImpl = fetch }) {
  const params = new URLSearchParams({ fields: 'username', access_token: token });
  const response = await fetchImpl(`https://graph.threads.com/${version}/me?${params}`, {
    method: 'GET', signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`Threads 프로필 조회 실패 (HTTP ${response.status}). 토큰을 확인하세요.`);
  const body = await response.json();
  if (typeof body.username !== 'string' || !body.username) throw new Error('Threads 응답에 계정 사용자 이름이 없습니다.');
  return body.username.toLowerCase();
}

export async function searchPublicPosts({ query, searchMode = 'KEYWORD', since, until, token, version, fetchImpl = fetch }) {
  const params = new URLSearchParams({
    q: query,
    search_type: 'RECENT',
    search_mode: searchMode,
    fields: FIELDS,
    since: String(since),
    until: String(until),
    limit: '50',
    access_token: token,
  });
  const response = await fetchImpl(`https://graph.threads.com/${version}/keyword_search?${params}`, {
    method: 'GET', signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) {
    throw new Error(`Threads 공개 게시물 검색 실패 (HTTP ${response.status}). 공개 검색에는 Meta 앱의 threads_keyword_search 고급 액세스와 해당 권한을 포함한 토큰이 필요합니다.`);
  }
  const body = await response.json();
  if (!Array.isArray(body.data)) throw new Error('Threads 검색 응답 형식이 올바르지 않습니다.');
  return body.data;
}

export async function collectDiscoveredPosts({ keywords, ownUsername, token, version, lookbackHours, now = new Date(), fetchImpl = fetch }) {
  const since = Math.floor((now.getTime() - lookbackHours * 60 * 60 * 1000) / 1000);
  const until = Math.floor(now.getTime() / 1000);
  const posts = new Map();
  for (const { query, searchMode } of keywords) {
    const results = await searchPublicPosts({ query, searchMode, since, until, token, version, fetchImpl });
    for (const post of results) {
      if (post?.is_reply === true || typeof post?.id !== 'string' || !/^\d+$/.test(post.id)) continue;
      if (typeof post.username !== 'string' || post.username.toLowerCase() === ownUsername) continue;
      if (typeof post.text !== 'string' || !post.text.trim() || typeof post.timestamp !== 'string') continue;
      const timestamp = Date.parse(post.timestamp);
      if (!Number.isFinite(timestamp) || timestamp < now.getTime() - lookbackHours * 60 * 60 * 1000 || timestamp > now.getTime()) continue;
      if (!posts.has(post.id)) {
        posts.set(post.id, {
          mediaId: post.id,
          username: post.username,
          postText: post.text.trim(),
          permalink: typeof post.permalink === 'string' ? post.permalink : '',
          timestamp: post.timestamp,
          matchedKeywords: [query],
          status: 'new',
        });
      } else if (!posts.get(post.id).matchedKeywords.includes(query)) {
        posts.get(post.id).matchedKeywords.push(query);
      }
    }
  }
  return [...posts.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

async function processRecord(record, config, profile, dryRun) {
  if (record.status === 'dry_run') {
    if (dryRun) return 'dry_run';
    record.status = 'generated';
    record.updatedAt = new Date().toISOString();
    await saveDiscoveredReply(dir, record);
  }
  if (record.status === 'new') {
    const generated = await generateDiscoveredPostReply({
      provider: config.provider,
      apiKey: config.apiKey,
      model: config.model,
      profile,
      postText: record.postText,
    });
    if (!generated.shouldReply) {
      record.status = 'skipped';
      record.skipReason = 'not_relevant_or_no_useful_comment';
      record.updatedAt = new Date().toISOString();
      await saveDiscoveredReply(dir, record);
      return 'skipped';
    }
    record.replyText = generated.reply;
    record.status = 'generated';
    record.updatedAt = new Date().toISOString();
    await saveDiscoveredReply(dir, record);
  }
  if (dryRun && record.status === 'generated') {
    record.status = 'dry_run';
    record.updatedAt = new Date().toISOString();
    await saveDiscoveredReply(dir, record);
    return 'dry_run';
  }
  if (record.status === 'generated') {
    record.containerId = await createContainer({
      userId: config.userId,
      token: config.token,
      version: config.version,
      text: record.replyText,
      replyToId: record.mediaId,
    });
    record.status = 'container_created';
    record.updatedAt = new Date().toISOString();
    await saveDiscoveredReply(dir, record);
  }
  if (record.status === 'container_created') {
    await waitForContainer({ token: config.token, version: config.version, containerId: record.containerId });
    record.status = 'publishing';
    record.updatedAt = new Date().toISOString();
    await saveDiscoveredReply(dir, record);
    record.replyId = await publishContainer({
      userId: config.userId, token: config.token, version: config.version, containerId: record.containerId,
    });
    record.status = 'published';
    record.publishedAt = new Date().toISOString();
    record.updatedAt = record.publishedAt;
    await saveDiscoveredReply(dir, record);
    return 'published';
  }
  return record.status;
}

export async function runDiscovery({ env = process.env, fetchImpl = fetch, now = new Date(), log = console } = {}) {
  if (env.DISCOVER_REPLIES_ENABLED !== 'true') {
    log.log('DISCOVER_REPLIES_ENABLED가 true가 아니라 공개 게시물 탐색을 건너뜁니다.');
    return { status: 'disabled' };
  }
  const dryRun = env.DISCOVER_REPLIES_DRY_RUN !== 'false';
  if (env.PUBLISH_ENABLED !== 'true' && !dryRun) {
    log.log('PUBLISH_ENABLED가 true가 아니라 공개 게시물 댓글 게시를 건너뜁니다.');
    return { status: 'disabled' };
  }
  const provider = env.AI_PROVIDER || 'gemini';
  const config = {
    provider,
    apiKey: provider === 'openai' ? env.OPENAI_API_KEY : env.GEMINI_API_KEY,
    model: provider === 'openai' ? (env.OPENAI_MODEL || 'gpt-4.1-mini') : (env.GEMINI_MODEL || 'gemini-3.5-flash-lite'),
    userId: env.THREADS_USER_ID,
    token: env.THREADS_ACCESS_TOKEN,
    version: env.THREADS_API_VERSION || 'v1.0',
  };
  if (!config.apiKey) throw new Error(`${provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'}가 필요합니다.`);
  if (!config.token || !/^\d+$/.test(config.userId || '')) throw new Error('THREADS_ACCESS_TOKEN과 숫자 THREADS_USER_ID가 필요합니다.');
  if (!/^v\d+\.\d+$/.test(config.version)) throw new Error('THREADS_API_VERSION 형식이 올바르지 않습니다.');
  const keywords = parseDiscoveryKeywords(env.DISCOVER_KEYWORDS);
  const lookbackHours = clampInteger(env.DISCOVER_LOOKBACK_HOURS, 6, 1, 48);
  const maxPerRun = clampInteger(env.DISCOVER_MAX_PER_RUN, 2, 1, 5);
  const profile = await readFile(path.join(dir, 'profile.md'), 'utf8');
  await mkdir(dir, { recursive: true });
  try { await mkdir(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('공개 게시물 탐색이 이미 실행 중이거나 이전 잠금이 남아 있습니다.');
    throw error;
  }
  try {
    const ownUsername = await getOwnUsername({ token: config.token, version: config.version, fetchImpl });
    const candidates = await collectDiscoveredPosts({ keywords, ownUsername, token: config.token, version: config.version, lookbackHours, now, fetchImpl });
    const state = await loadDiscoveryState(dir);
    if (!state.initialized) {
      const baseline = candidates.map(record => ({ ...record, status: 'baseline', updatedAt: now.toISOString() }));
      await initializeDiscovery(dir, baseline);
      log.log(`최초 공개 게시물 기준선을 저장했습니다. ${baseline.length}개 게시물에는 댓글을 달지 않았습니다.`);
      return { status: 'baseline', count: baseline.length };
    }
    const records = new Map(state.records.map(record => [record.mediaId, record]));
    for (const candidate of candidates) {
      if (records.has(candidate.mediaId)) continue;
      const result = await insertDiscoveredReply(dir, candidate);
      if (result.inserted) records.set(candidate.mediaId, candidate);
    }
    const work = [...records.values()]
      .filter(record => ['new', 'generated'].includes(record.status)
        || (!dryRun && ['dry_run', 'container_created'].includes(record.status)))
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      .slice(0, maxPerRun);
    let published = 0;
    let drafted = 0;
    let skipped = 0;
    for (const record of work) {
      const result = await processRecord(record, config, profile, dryRun);
      if (result === 'published') published++;
      if (result === 'dry_run') drafted++;
      if (result === 'skipped') skipped++;
    }
    log.log(`공개 게시물 ${candidates.length}개 확인, 댓글 ${published}개 게시, 초안 ${drafted}개 저장, 건너뜀 ${skipped}개${dryRun ? ' (드라이런)' : ''}.`);
    return { status: 'complete', found: candidates.length, published, drafted, skipped };
  } finally {
    await rm(lock, { recursive: true });
  }
}

async function main() {
  const result = await runDiscovery();
  if (result.status === 'disabled') process.exitCode = 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(`공개 게시물 댓글 오류: ${error.message}`); process.exitCode = 1; });
}
