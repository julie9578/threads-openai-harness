import { mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  createContainer, generateCommentReply, loadState, publishContainer, waitForContainer,
} from './harness.js';
import {
  initializeCommentReplies, insertCommentReply, loadCommentReplyState, saveCommentReply,
} from './store.js';
import { scrub, sendAlert } from './notify.js';

const root = process.cwd();
const dir = path.join(root, 'data');
const lock = path.join(dir, 'comment-replies.lock');
const REPLY_FIELDS = 'id,text,timestamp,is_reply,replied_to,is_reply_owned_by_me,root_post,permalink';
const MAX_PAGES_PER_POST = 100;

function clampInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
}

function seoulDate(date) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(date);
}

function publishedTargets(history, lookbackDays, now = new Date()) {
  const cutoff = seoulDate(new Date(now.getTime() - lookbackDays * 24 * 60 * 60 * 1000));
  const ownPostTexts = new Map();
  const roots = new Map();
  for (const item of history) {
    if (item?.status !== 'published' || typeof item.date !== 'string' || item.date < cutoff) continue;
    const ids = Array.isArray(item.ids) && item.ids.length ? item.ids : [item.id];
    const posts = Array.isArray(item.posts) && item.posts.length ? item.posts : [item.text];
    ids.forEach((id, index) => {
      if (typeof id !== 'string' || !/^\d+$/.test(id)) return;
      ownPostTexts.set(id, posts[index] || posts[0] || item.text || '');
    });
    const rootId = ids.find(id => typeof id === 'string' && /^\d+$/.test(id));
    if (rootId) roots.set(rootId, rootId);
  }
  return [...roots.values()].map(mediaId => ({ mediaId, ownPostTexts }));
}

async function getPostConversation({ mediaId, token, version, fetchImpl = fetch }) {
  const replies = [];
  let after;
  const seenCursors = new Set();
  for (let page = 0; page < MAX_PAGES_PER_POST; page++) {
    const params = new URLSearchParams({
      fields: REPLY_FIELDS,
      reverse: 'false',
      limit: '100',
      access_token: token,
    });
    if (after) params.set('after', after);
    const url = `https://graph.threads.com/${version}/${mediaId}/conversation?${params}`;
    const response = await fetchImpl(url, { method: 'GET', signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Threads 댓글 조회 실패 (HTTP ${response.status}). threads_read_replies 권한을 확인하세요.`);
    const body = await response.json();
    if (!Array.isArray(body.data)) throw new Error('Threads 댓글 응답 형식이 올바르지 않습니다.');
    replies.push(...body.data);
    const next = body.paging?.cursors?.after;
    if (!next || seenCursors.has(next)) return replies;
    seenCursors.add(next);
    after = next;
  }
  throw new Error(`Threads 댓글 페이지가 ${MAX_PAGES_PER_POST}개를 초과했습니다.`);
}

async function collectCandidates(targets, config) {
  const candidates = new Map();
  for (const target of targets) {
    const replies = await getPostConversation({
      mediaId: target.mediaId, token: config.token, version: config.version,
    });
    for (const reply of replies) {
      if (reply?.is_reply !== true || reply.is_reply_owned_by_me !== false) continue;
      const parentPostId = reply.replied_to?.id;
      const postText = target.ownPostTexts.get(parentPostId);
      // Only respond to direct comments on one of our posts, not to replies in someone else's subthread.
      if (!postText) continue;
      if (typeof reply.id !== 'string' || !/^\d+$/.test(reply.id) || typeof reply.text !== 'string' || !reply.text.trim()) continue;
      if (!candidates.has(reply.id)) {
        candidates.set(reply.id, {
          commentId: reply.id,
          commentPermalink: typeof reply.permalink === 'string' && reply.permalink.startsWith('https://') ? reply.permalink : null,
          parentPostId,
          postText,
          commentText: reply.text.trim(),
          timestamp: typeof reply.timestamp === 'string' ? reply.timestamp : new Date().toISOString(),
          status: 'new',
        });
      }
    }
  }
  return [...candidates.values()].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}

async function processReplyRecord(record, config, profile, dryRun) {
  if (record.status === 'dry_run') {
    if (dryRun) return 'dry_run';
    record.status = 'generated';
    record.updatedAt = new Date().toISOString();
    await saveCommentReply(dir, record);
  }
  if (record.status === 'new') {
    const generated = await generateCommentReply({
      provider: config.provider,
      apiKey: config.apiKey,
      model: config.model,
      profile,
      postText: record.postText,
      commentText: record.commentText,
    });
    if (!generated.shouldReply) {
      record.status = 'skipped';
      record.skipReason = 'model_declined';
      record.updatedAt = new Date().toISOString();
      await saveCommentReply(dir, record);
      return 'skipped';
    }
    record.replyText = generated.reply;
    record.status = 'generated';
    record.updatedAt = new Date().toISOString();
    await saveCommentReply(dir, record);
  }

  if (dryRun && record.status === 'generated') {
    record.status = 'dry_run';
    record.updatedAt = new Date().toISOString();
    await saveCommentReply(dir, record);
    return 'dry_run';
  }

  if (record.status === 'generated') {
    record.containerId = await createContainer({
      userId: config.userId,
      token: config.token,
      version: config.version,
      text: record.replyText,
      replyToId: record.commentId,
    });
    record.status = 'container_created';
    record.updatedAt = new Date().toISOString();
    await saveCommentReply(dir, record);
  }

  if (record.status === 'container_created') {
    await waitForContainer({ token: config.token, version: config.version, containerId: record.containerId });
    // Persist this boundary before the publish request. An interrupted or timed-out publish
    // is uncertain and must not be retried automatically, or it could create a duplicate.
    record.status = 'publishing';
    record.updatedAt = new Date().toISOString();
    await saveCommentReply(dir, record);
    record.replyId = await publishContainer({
      userId: config.userId, token: config.token, version: config.version, containerId: record.containerId,
    });
    record.status = 'published';
    record.publishedAt = new Date().toISOString();
    record.updatedAt = record.publishedAt;
    await saveCommentReply(dir, record);
    return 'published';
  }

  return record.status;
}

function skipReasonMessage(reason) {
  if (reason === 'model_declined') return 'AI가 답글 대상이 아니라고 판단했습니다.';
  return `처리 사유 코드: ${reason || '알 수 없음'}`;
}

async function notifySkippedReply(record) {
  const text = scrub(
    `[Threads 하네스] ⚠️ 대댓글 기능 실패 알림\n댓글 1건을 건너뛰었습니다.\n사유: ${skipReasonMessage(record.skipReason)}`,
  );
  const linkedText = record.commentPermalink ? `${text}\n댓글: ${record.commentPermalink}` : text;
  await sendAlert({ url: process.env.ALERT_WEBHOOK_URL, text: linkedText });
}

async function main() {
  if (process.env.AUTO_REPLY_ENABLED !== 'true') {
    console.log('AUTO_REPLY_ENABLED가 true가 아니라 댓글 확인을 건너뜁니다.');
    return;
  }
  const dryRun = process.env.AUTO_REPLY_DRY_RUN === 'true';
  if (process.env.PUBLISH_ENABLED !== 'true' && !dryRun) {
    console.log('PUBLISH_ENABLED가 true가 아니라 댓글 답글 게시를 건너뜁니다.');
    return;
  }
  await mkdir(dir, { recursive: true });
  try { await mkdir(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw new Error('댓글 답글 작업이 이미 실행 중이거나 이전 잠금이 남아 있습니다. 실행 중인 프로세스를 확인하세요.');
    throw error;
  }

  try {
    const provider = process.env.AI_PROVIDER || 'gemini';
    const config = {
      provider,
      apiKey: provider === 'openai' ? process.env.OPENAI_API_KEY : process.env.GEMINI_API_KEY,
      model: provider === 'openai'
        ? (process.env.OPENAI_MODEL || 'gpt-4.1-mini')
        : (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'),
      userId: process.env.THREADS_USER_ID,
      token: process.env.THREADS_ACCESS_TOKEN,
      version: process.env.THREADS_API_VERSION || 'v1.0',
    };
    if (!config.apiKey) throw new Error(`${provider === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'}가 필요합니다.`);
    if (!config.token || !/^\d+$/.test(config.userId || '')) throw new Error('THREADS_ACCESS_TOKEN과 숫자 THREADS_USER_ID가 필요합니다.');
    if (!/^v\d+\.\d+$/.test(config.version)) throw new Error('THREADS_API_VERSION 형식이 올바르지 않습니다.');

    const profile = await readFile(path.join(dir, 'profile.md'), 'utf8');
    const state = await loadState(dir);
    if (!state || !Array.isArray(state.history)) throw new Error('게시 이력을 읽을 수 없습니다.');
    const lookbackDays = clampInteger(process.env.AUTO_REPLY_LOOKBACK_DAYS, 30, 1, 365);
    const maxPerRun = clampInteger(process.env.AUTO_REPLY_MAX_PER_RUN, 5, 1, 20);
    const targets = publishedTargets(state.history, lookbackDays);
    if (!targets.length) {
      console.log('댓글을 확인할 최근 게시물이 없습니다.');
      return;
    }

    const candidates = await collectCandidates(targets, config);
    let replyState = await loadCommentReplyState(dir);
    if (!replyState.initialized) {
      const baseline = candidates.map(record => ({ ...record, status: 'baseline', updatedAt: new Date().toISOString() }));
      await initializeCommentReplies(dir, baseline);
      console.log(`최초 실행 기준선을 저장했습니다. 기존 댓글 ${baseline.length}개는 답글을 달지 않았습니다.`);
      return;
    }

    const records = new Map(replyState.records.map(record => [record.commentId, record]));
    for (const candidate of candidates) {
      if (records.has(candidate.commentId)) {
        const existing = records.get(candidate.commentId);
        if (!existing.commentPermalink && candidate.commentPermalink) {
          existing.commentPermalink = candidate.commentPermalink;
          existing.updatedAt = new Date().toISOString();
          await saveCommentReply(dir, existing);
        }
        continue;
      }
      const inserted = await insertCommentReply(dir, candidate);
      if (inserted.inserted) records.set(candidate.commentId, candidate);
    }

    const uncertain = [...records.values()].filter(record => record.status === 'publishing').length;
    const work = [...records.values()]
      .filter(record => ['new', 'generated'].includes(record.status)
        || (!dryRun && ['dry_run', 'container_created'].includes(record.status)))
      .sort((a, b) => a.timestamp.localeCompare(b.timestamp))
      .slice(0, maxPerRun);
    let published = 0;
    let skipped = 0;
    let drafted = 0;
    for (const record of work) {
      console.log(`댓글 답글 대상: commentId=${record.commentId}${record.commentPermalink ? ` permalink=${record.commentPermalink}` : ''}`);
      const result = await processReplyRecord(record, config, profile, dryRun);
      if (result === 'published') published++;
      if (result === 'skipped') {
        skipped++;
        await notifySkippedReply(record);
      }
      if (result === 'dry_run') drafted++;
    }
    console.log(`댓글 ${candidates.length}개 확인, 답글 ${published}개 게시, 초안 ${drafted}개 저장, 건너뜀 ${skipped}개${uncertain ? `, 결과 불확실 ${uncertain}개는 자동 재시도 안 함` : ''}${dryRun ? ' (드라이런)' : ''}.`);
  } finally {
    await rm(lock, { recursive: true });
  }
}

main().catch(error => { console.error(`댓글 답글 오류: ${error.message}`); process.exitCode = 1; });
