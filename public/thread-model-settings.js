// Only fields explicitly selected in this composer may be sent to turn/start.
// The app-server owns the rest, even if the browser's model catalog is stale.
export function createThreadModelSettings() {
  const threads = new Map();
  let sequence = 0;
  function entry(id) {
    if (!threads.has(id)) threads.set(id, {saved: {}, pending: {}, seen: {}});
    return threads.get(id);
  }
  function apply(id, settings, version) {
    const data = entry(id);
    for (const key of ['model', 'effort']) {
      if (!Object.hasOwn(settings, key) || (data.seen[key] || 0) > version) continue;
      data.saved[key] = settings[key];
      data.seen[key] = version;
    }
  }
  return {
    has: id => threads.has(id),
    changedModel(id) { return Boolean(entry(id).pending.model); },
    saved(id) { return {...entry(id).saved}; },
    // Stamp at request time. A late read/resume may not undo a newer event.
    beginRequest(id) { entry(id); return ++sequence; },
    receive(id, settings, version = ++sequence) { apply(id, settings, version); },
    view(id) {
      const {saved, pending} = entry(id);
      return {...saved, ...Object.fromEntries(Object.entries(pending).map(([k, v]) => [k, v.value]))};
    },
    edit(id, key, value) {
      const {pending} = entry(id);
      if (value == null) delete pending[key];
      else pending[key] = {value}; // distinct identity even when the user re-selects the same value
    },
    capture(id) {
      const entries = {...entry(id).pending};
      return {id, entries, params: Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, v.value]))};
    },
    accepted({id, entries, params}, version) {
      const {pending} = entry(id);
      apply(id, params, version);
      for (const [k, v] of Object.entries(entries)) if (pending[k] === v) delete pending[k];
    },
  };
}

// thread/read returns a Thread; thread/start and resume also have top-level
// fields; native thread/settings/updated carries threadSettings.effort.
export function extractThreadModelSettings(message) {
  const result = {};
  for (const source of [message?.thread, message, message?.threadSettings]) {
    if (!source) continue;
    for (const [wire, field] of [['model','model'], ['reasoningEffort','effort'], ['effort','effort']]) {
      const value = source[wire];
      if (value === null || (typeof value === 'string' && value)) result[field] = value;
    }
  }
  return result;
}

// Catalog omissions don't turn a server-provided model/effort into an explicit
// override. Reject only an explicit effort that a known effective model cannot use.
export function incompatibleThreadEffort(params, saved, models) {
  if (!params.effort) return false;
  const model = params.model || saved.model;
  const values = models.find(item => item.model === model)?.supportedReasoningEfforts;
  return Array.isArray(values) && values.length > 0 && !values.some(value => value.reasoningEffort === params.effort);
}
