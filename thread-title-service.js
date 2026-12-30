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
  let changed = true;
  while (changed) {
    changed = false;
    const unprefixed = line.replace(/^(?:标题|题目|title)\s*[:：—-]\s*/i, '').trim();
    if (unprefixed !== line) { line = unprefixed; changed = true; }
    for (const [open, close] of QUOTE_PAIRS) {
      if (line.length > open.length + close.length && line.startsWith(open) && line.endsWith(close)) {
        line = line.slice(open.length, -close.length).trim();
        changed = true;
      }
    }
    const stripped = line.replace(/[。.!！?？,，;；:：]+$/g, '').trim();
    if (stripped !== line) { line = stripped; changed = true; }
  }
  if (!line || /^(?:标题|题目|title)$/i.test(line)) return '';
  return Array.from(line).slice(0, MAX_TITLE_LENGTH).join('').trim();
}

function cleanName(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isUnavailableError(error) {
  const message = String(error?.message || error || '');
  return /unknown variant\s+[`'"]?thread\/sample|method not found|unknown method|experimentalApi/i.test(message)
    || /thread\/sample.*(?:not supported|unsupported|unavailable)/i.test(message)
    || /model\b.*(?:not found|does not exist|not available|unavailable|unsupported)|invalid model|model_not_found/i.test(message);
}

export function createThreadTitleService({
  request,
  model = DEFAULT_TITLE_MODEL,
  effort = DEFAULT_TITLE_EFFORT,
  autoEnabled = false,
  logger = () => {},
} = {}) {
  const autoAttempts = new Map();
  const completedTurns = new Map();
  const latestCompletedTurn = new Map();
  const managedTitles = new Map();
  const manualNamed = new Set();
  const turnEpoch = new Map();
  const renameRevision = new Map();
  const manualRequestEpoch = new Map();
  const writeVersion = new Map();
  const autoInFlight = new Map();
  const manualInFlight = new Map();
  let autoUnavailable = false;

  function currentEpoch(threadId) {
    return turnEpoch.get(threadId) || 0;
  }

  function desiredAutoRuns(threadId) {
    const completed = completedTurns.get(threadId) || 0;
    return (completed >= 1 ? 1 : 0) + (completed >= 3 ? 1 : 0);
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

  async function writeTitle(threadId, title, guard = null) {
    if (guard && !guard()) return false;
    const version = (writeVersion.get(threadId) || 0) + 1;
    writeVersion.set(threadId, version);
    const previous = managedTitles.get(threadId);
    managedTitles.set(threadId, title);
    try {
      await request('thread/name/set', { threadId, name: title });
      return true;
    } catch (error) {
      if (writeVersion.get(threadId) === version) {
        if (previous === undefined) managedTitles.delete(threadId);
        else managedTitles.set(threadId, previous);
      }
      throw error;
    }
  }

  async function runAuto(threadId, turnId) {
    const epoch = currentEpoch(threadId);
    const manualAtStart = manualRequestEpoch.get(threadId) || 0;
    try {
      const thread = await readThread(threadId);
      if (!thread || thread.ephemeral) { manualNamed.add(threadId); return; }
      const initialName = cleanName(thread.name);
      if (manualNamed.has(threadId) || (initialName && initialName !== managedTitles.get(threadId))) {
        manualNamed.add(threadId);
        return;
      }
      const title = await sampleTitle({ threadId, expectedTurnId: turnId });
      if (!title) return;
      const latest = await readThread(threadId);
      await writeTitle(threadId, title, () => {
        if (autoUnavailable || manualNamed.has(threadId) || currentEpoch(threadId) !== epoch) return false;
        if ((manualRequestEpoch.get(threadId) || 0) !== manualAtStart || manualInFlight.has(threadId)) return false;
        return !latest?.ephemeral && cleanName(latest?.name) === initialName;
      });
    } catch (error) {
      if (isUnavailableError(error)) {
        autoUnavailable = true;
        logger(`automatic title sampling disabled: ${error?.message || error}`);
      } else {
        logger(`auto title skipped for ${threadId}: ${error?.message || error}`);
      }
    }
  }

  function scheduleAuto(threadId) {
    if (!autoEnabled || autoUnavailable || manualNamed.has(threadId) || autoInFlight.has(threadId) || manualInFlight.has(threadId)) return;
    const attempts = autoAttempts.get(threadId) || 0;
    if (attempts >= 2 || attempts >= desiredAutoRuns(threadId)) return;
    const turnId = latestCompletedTurn.get(threadId);
    if (!turnId) return;
    autoAttempts.set(threadId, attempts + 1);
    const task = runAuto(threadId, turnId).finally(() => {
      if (autoInFlight.get(threadId) === task) autoInFlight.delete(threadId);
      scheduleAuto(threadId);
    });
    autoInFlight.set(threadId, task);
  }

  function generateManual(threadId) {
    if (typeof threadId !== 'string' || !threadId.trim() || threadId.length > 200) {
      return Promise.resolve({ ok: false, code: 400, error: 'Invalid threadId' });
    }
    if (manualInFlight.has(threadId)) return manualInFlight.get(threadId);
    manualRequestEpoch.set(threadId, (manualRequestEpoch.get(threadId) || 0) + 1);
    const renameAtStart = renameRevision.get(threadId) || 0;
    const task = (async () => {
      try {
        const pendingAuto = autoInFlight.get(threadId);
        if (pendingAuto) await pendingAuto;
        if ((renameRevision.get(threadId) || 0) !== renameAtStart) {
          return { ok: false, code: 409, error: 'Thread was renamed during title generation' };
        }
        const resumed = await request('thread/resume', { threadId, excludeTurns: true });
        if (resumed?.thread?.ephemeral) return { ok: false, code: 400, error: 'Ephemeral threads cannot be named' };
        const page = await request('thread/turns/list', { threadId, limit: 10, sortDirection: 'desc' });
        const turns = Array.isArray(page?.data) ? page.data : [];
        const latestTurn = turns.find(turn => turn?.id);
        if (!latestTurn) return { ok: false, code: 409, error: 'No turns to summarize yet' };
        if (['inProgress', 'in_progress', 'running'].includes(latestTurn.status)) {
          return { ok: false, code: 409, error: 'Latest turn is still running' };
        }
        const title = await sampleTitle({ threadId, expectedTurnId: latestTurn.id });
        if (!title) return { ok: false, code: 502, error: 'Model returned an empty title' };
        const written = await writeTitle(threadId, title, () => (renameRevision.get(threadId) || 0) === renameAtStart);
        if (!written) return { ok: false, code: 409, error: 'Thread was renamed during title generation' };
        manualNamed.add(threadId);
        return { ok: true, name: title };
      } catch (error) {
        return { ok: false, code: 502, error: error?.message || String(error) };
      }
    })();
    const wrapped = task.finally(() => { if (manualInFlight.get(threadId) === wrapped) manualInFlight.delete(threadId); });
    manualInFlight.set(threadId, wrapped);
    return wrapped;
  }

  function handleNotification(method, params = {}) {
    const threadId = params?.threadId;
    if (typeof threadId !== 'string' || !threadId) return;
    if (method === 'turn/started') {
      turnEpoch.set(threadId, currentEpoch(threadId) + 1);
    } else if (method === 'thread/name/updated') {
      const incoming = params.threadName ?? params.name;
      if (typeof incoming === 'string' && incoming.trim() && incoming !== managedTitles.get(threadId)) {
        renameRevision.set(threadId, (renameRevision.get(threadId) || 0) + 1);
        manualNamed.add(threadId);
      }
      else if (!incoming) manualNamed.delete(threadId);
    } else if (method === 'turn/completed' && autoEnabled && params?.turn?.status === 'completed' && typeof params?.turn?.id === 'string') {
      completedTurns.set(threadId, (completedTurns.get(threadId) || 0) + 1);
      latestCompletedTurn.set(threadId, params.turn.id);
      scheduleAuto(threadId);
    }
  }

  return { handleNotification, generateManual };
}
