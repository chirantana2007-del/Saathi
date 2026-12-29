import Anthropic from '@anthropic-ai/sdk';
import { voiceTools } from './tools.js';

let client;
function openStream(request, options) {
  client ??= new Anthropic();
  return client.messages.stream(request, options);
}

export async function* streamReply({ system, messages, signal, executeTool }, stream = openStream) {
  // Tool calls/results are internal to this turn; only speech enters CallSession history.
  const turns = [...messages];
  for (let round = 0; round <= 3; round++) {
    const toolsEnabled = Boolean(executeTool) && round < 3;
    const reply = stream({
      model: process.env.LIVE_MODEL || 'claude-haiku-5-5',
      max_tokens: 1024, system, messages: turns,
      ...(executeTool ? { tools: voiceTools, tool_choice: { type: toolsEnabled ? 'auto' : 'none' } } : {}),
      thinking: { type: 'disabled' }, output_config: { effort: 'low' },
    }, { signal });
    for await (const event of reply) {
      if (signal.aborted) return;
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') yield event.delta.text;
    }
    if (!toolsEnabled || signal.aborted) return;
    const message = await reply.finalMessage();
    if (message.stop_reason !== 'tool_use') return;
    const results = [];
    for (const block of message.content.filter(b => b.type === 'tool_use')) {
      if (signal.aborted) return;
      const result = { type: 'tool_result', tool_use_id: block.id, content: 'Recorded.' };
      try { await executeTool(block.name, block.input); }
      catch { result.content = 'Could not record this. Do not claim it was saved.'; result.is_error = true; }
      results.push(result);
    }
    if (!results.length) return;
    turns.push({ role: 'assistant', content: message.content }, { role: 'user', content: results });
  }
}
