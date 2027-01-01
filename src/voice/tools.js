import { redactSensitive } from './redact.js';

const text = maxLength => ({ type: 'string', minLength: 1, maxLength });
const choice = (...values) => ({ type: 'string', enum: values });

function tool(name, description, properties) {
  return { name, description, input_schema: {
    type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
  } };
}

export const voiceTools = [
  tool('log_medicine', 'Record a scheduled dose only when the caller confirms taking or skipping it. Ask if the dose is ambiguous.',
    { medication_id: text(100), slot: text(5), status: choice('taken', 'skipped') }),
  tool('log_mood', 'Record the mood the caller has expressed.', { mood: choice('happy', 'ok', 'low', 'distressed') }),
  tool('save_story', 'Save a personal story in its original language after the caller agrees to include it in the family Memory Letter.',
    { text: text(4000), lang: choice('en-IN','hi-IN','kn-IN') }),
  tool('escalate', 'Record an open alert when the caller reports danger or distress. This tool records the concern only; never claim anyone has been called or notified.',
    { type: choice('danger_word','distress_mood'), detail: text(500) }),
];

function validate(name, input) {
  const schema = voiceTools.find(t => t.name === name)?.input_schema;
  if (!schema || !input || typeof input !== 'object' || Array.isArray(input)) return false;
  if (Object.keys(input).length !== schema.required.length) return false;
  return schema.required.every(key => {
    const rule = schema.properties[key];
    const value = input[key];
    if (typeof value !== 'string' || !value.trim()) return false;
    return rule.enum ? rule.enum.includes(value) : value.length <= rule.maxLength;
  });
}

export function bindVoiceTools(memory, context, callSid) {
  const scope = { elderId: context.elder.id, callSid };
  return async function execute(name, input) {
    if (!validate(name, input)) throw new Error('Invalid tool arguments');
    switch (name) {
      case 'log_medicine': {
        const dose = context.medsDueToday.find(m => m.medicationId === input.medication_id && m.slot === input.slot);
        if (!dose) throw new Error('Unknown dose for this caller');
        await memory.logMedicine({ ...scope, medicationId: dose.medicationId, slot: dose.slot, status: input.status });
        break;
      }
      case 'log_mood':
        await memory.logMood({ ...scope, mood: input.mood });
        break;
      case 'save_story':
        await memory.saveStory({ ...scope, text: redactSensitive(input.text), lang: input.lang });
        break;
      case 'escalate':
        await memory.createAlert({ ...scope, type: input.type, detail: redactSensitive(input.detail) });
        break;
    }
  };
}
