export const DEFAULT_TITLE_MODEL = 'gpt-6-luna';
export const DEFAULT_TITLE_EFFORT = 'low';
export const MAX_TITLE_LENGTH = 40;

export const TITLE_PROMPT = [
  '根据以上完整对话内容，生成一个准确概括当前任务的标题。Generate a concise title summarizing the above conversation so far.',
  'Match the primary language of the conversation (中文对话用中文，英文对话用英文).',
  'At most 16 Chinese characters or 8 English words.',
  'Output ONLY the title itself on a single line: no quotes, no markdown, no numbering, no "标题:"/"Title:" prefix, no trailing period, and no explanation.',
  'Never mention "标题"/"title"/"概括" in the title itself (for a simple greeting, name the greeting naturally, e.g. "简短问候"). Do not call any tools.',
].join(' ');

const QUOTE_PAIRS = [['"', '"'], ["'", "'"], ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['`', '`'], ['*', '*']];

export function sanitizeTitle(text) {
  if (typeof text !== 'string') return '';
  const rawLine = text.split(/\r?\n/).map(line => line.trim()).find(line => /[\p{L}\p{N}]/u.test(line));
  if (!rawLine) return '';
  let line = rawLine.replace(/^#+\s*/, '').trim();
  line = line.replace(/^(?:标题|题目|title)\s*[:：—-]\s*/i, '').trim();
  line = line.replace(/\s+/g, ' ').replace(/[。.!！?？,，;；:：]+$/g, '').trim();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [open, close] of QUOTE_PAIRS) {
      if (line.length > open.length + close.length && line.startsWith(open) && line.endsWith(close)) {
        line = line.slice(open.length, -close.length).replace(/[。.!！?？,，;；:：]+$/g, '').trim();
        changed = true;
      }
    }
  }
  if (!line || /^(?:标题|题目|title)$/i.test(line)) return '';
  return Array.from(line).slice(0, MAX_TITLE_LENGTH).join('').trim();
}

export function createThreadTitleService({
  request,
  model = DEFAULT_TITLE_MODEL,
  effort = DEFAULT_TITLE_EFFORT,
  autoEnabled = true,
  logger = () => {},
} = {}) {
  const autoAttempts = new Map();
  const completedTurns = new Map();
  const managedTitles = new Map();
  const manualNamed = new Set();
  const turnEpoch = new Map();
  const inFlight = new Map();

  function currentEpoch(threadId) {
    return turnEpoch.get(threadId) || 0;
  }

  async function readThread(threadId) {
    const result = await request('thread/read', { threadId, includeTurns: false });
    return result?.thread || null;
  }

  async function sampleTitle({ threadId, expectedTurnId }) {
    const result = await request('thread/sample', {
      threadId,
      expectedTurnId,
      prompt: TITLE_PROMPT,
      model,
      effort,
      disableMcp: true,
      stream: false,
      allowInProgressTurn: false,
    });
    return sanitizeTitle(result?.text);
  }

  async function writeTitle(threadId, title) {
    const previous = managedTitles.get(threadId);
    managedTitles.set(threadId, title);
    try {
      await request('thread/name/set', { threadId, name: title });
    } catch (error) {
      if (previous === undefined) managedTitles.delete(threadId);
      else managedTitles.set(threadId, previous);
      throw error;
    }
  }

  async function runAuto(threadId, turnId) {
    const attempts = autoAttempts.get(threadId) || 0;
    if (manualNamed.has(threadId)) return;
    autoAttempts.set(threadId, attempts + 1);
    const epoch = currentEpoch(threadId);
    try {
      const thread = await readThread(threadId);
      if (!thread || thread.ephemeral) { manualNamed.add(threadId); return; }
      const currentName = typeof thread.name === 'string' && thread.name.trim() ? thread.name.trim() : null;
      if (manualNamed.has(threadId) || (currentName && currentName !== managedTitles.get(threadId))) {
        manualNamed.add(threadId);
        return;
      }
      const title = await sampleTitle({ threadId, expectedTurnId: turnId });
      if (!title) return;
      if (manualNamed.has(threadId) || currentEpoch(threadId) !== epoch) return;
      const latest = await readThread(threadId);
      const latestName = typeof latest?.name === 'string' && latest.name.trim() ? latest.name.trim() : null;
      if (latest?.ephemeral || latestName !== currentName || manualNamed.has(threadId)) {
        if (latestName && latestName !== managedTitles.get(threadId)) manualNamed.add(threadId);
        return;
      }
      await writeTitle(threadId, title);
    } catch (error) {
      logger(`auto title skipped for ${threadId}: ${error?.message || error}`);
    }
  }

  async function generateManual(threadId) {
    if (typeof threadId !== 'string' || !threadId.trim() || threadId.length > 200) {
      return { ok: false, code: 400, error: 'Invalid threadId' };
    }
    if (inFlight.has(threadId)) return inFlight.get(threadId);
    const task = (async () => {
      try {
        const resumed = await request('thread/resume', { threadId, excludeTurns: true });
        if (resumed?.thread?.ephemeral) return { ok: false, code: 400, error: 'Ephemeral threads cannot be named' };
        const page = await request('thread/turns/list', { threadId, limit: 10, sortDirection: 'desc' });
        const turns = Array.isArray(page?.data) ? page.data : [];
        const target = turns.find(turn => turn?.status === 'completed')
          || turns.find(turn => turn?.id && !['inProgress', 'in_progress', 'running'].includes(turn?.status));
        if (!target?.id) return { ok: false, code: 409, error: 'No completed turn to summarize yet' };
        const title = await sampleTitle({ threadId, expectedTurnId: target.id });
        if (!title) return { ok: false, code: 502, error: 'Model returned an empty title' };
        await writeTitle(threadId, title);
        manualNamed.delete(threadId);
        return { ok: true, name: title };
      } catch (error) {
        return { ok: false, code: 502, error: error?.message || String(error) };
      }
    })();
    inFlight.set(threadId, task);
    try { return await task; }
    finally { if (inFlight.get(threadId) === task) inFlight.delete(threadId); }
  }

  function handleNotification(method, params = {}) {
    const threadId = params?.threadId;
    if (typeof threadId !== 'string' || !threadId) return;
    if (method === 'turn/started') turnEpoch.set(threadId, currentEpoch(threadId) + 1);
    else if (method === 'thread/name/updated') {
      const incoming = params.threadName ?? params.name;
      if (typeof incoming === 'string' && incoming.trim() && incoming !== managedTitles.get(threadId)) manualNamed.add(threadId);
      else if (!incoming) manualNamed.delete(threadId);
    } else if (method === 'turn/completed' && autoEnabled && params?.turn?.status === 'completed' && typeof params?.turn?.id === 'string') {
      const completed = (completedTurns.get(threadId) || 0) + 1;
      completedTurns.set(threadId, completed);
      const attempts = autoAttempts.get(threadId) || 0;
      const shouldTrigger = (attempts === 0) || (completed >= 3 && attempts === 1);
      if (!shouldTrigger || manualNamed.has(threadId) || inFlight.has(threadId)) return;
      const turnId = params.turn.id;
      const task = runAuto(threadId, turnId).finally(() => {
        if (inFlight.get(threadId) === task) inFlight.delete(threadId);
      });
      inFlight.set(threadId, task);
    }
  }

  return { handleNotification, generateManual };
}
