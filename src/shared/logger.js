// src/shared/logger.js (shared: change only in a PR both approve)
//
// One logging helper for the whole app, so we can control what gets printed.
// Rule (SAATHI_PLAN.md S4): in production we log ids and event names, never
// what the caller said. In development we print text too, so you can learn
// from the WebSocket messages.
//
// Usage:  const log = makeLogger('voice');  log.info('prompt', { callSid, text });

const isProd = () => process.env.NODE_ENV === 'production';

// Fields that may hold conversation text. Dropped in production.
const TEXT_FIELDS = new Set(['text', 'token', 'voicePrompt', 'utterance', 'reply', 'transcript']);

export function makeLogger(area) {
  const prefix = `[${area}]`;
  const clean = (fields = {}) => {
    if (!isProd()) return fields;
    const out = {};
    for (const [k, v] of Object.entries(fields)) out[k] = TEXT_FIELDS.has(k) ? '[hidden]' : v;
    return out;
  };
  const write = (fn) => (event, fields) => {
    const f = clean(fields);
    if (f && Object.keys(f).length) fn(prefix, event, JSON.stringify(f));
    else fn(prefix, event);
  };
  return {
    info: write(console.log),
    warn: write(console.warn),
    error: write(console.error),
  };
}
