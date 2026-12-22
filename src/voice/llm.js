// src/voice/llm.js (chir)
//
// Streams Claude's reply token by token. Streaming is the main latency trick:
// Twilio starts speaking the first words while Claude is still writing the rest.
import Anthropic from '@anthropic-ai/sdk';

let client;
function getClient() {
  // Reads ANTHROPIC_API_KEY from the environment.
  client ??= new Anthropic();
  return client;
}

/**
 * Yields text chunks as they arrive. Pass an AbortSignal: aborting it (on an
 * interrupt) stops the HTTP stream, so we stop paying for tokens nobody hears.
 */
export async function* streamReply({ system, messages, signal }) {
  const stream = getClient().messages.stream(
    {
      model: process.env.LIVE_MODEL || 'claude-haiku-5-5',
      max_tokens: 1024,
      system,
      messages,
      // Phone calls need the fastest first word, so no thinking here.
      // It also keeps history editable when we cut a reply short on interrupt.
      thinking: { type: 'disabled' },
      output_config: { effort: 'low' },
    },
    { signal },
  );
  for await (const event of stream) {
    if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
      yield event.delta.text;
    }
  }
}
