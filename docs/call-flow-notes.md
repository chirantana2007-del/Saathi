# Call-flow notes

A **webhook** is an HTTP request one service sends another when something happens. When an elder calls, Twilio sends a POST to Saathi at `/voice/incoming`.

**TwiML** is the XML the server sends back to tell Twilio what to do with that call. Saathi asks Twilio to speak a greeting and connect Conversation Relay to `/voice/relay`.

A **WebSocket** keeps a two-way connection open during the conversation. Twilio sends the caller's words as a prompt. Saathi sends pieces of its reply as they become available, and Twilio speaks them. When the caller interrupts, Twilio tells Saathi which words played so the next turn can pick up from what the caller heard.

**Where my work fits.** At setup, the voice service asks memory for a short caller profile and relevant facts. After the call, the summary job saves useful details for the next conversation. Contact numbers stay out of model context.

**Try it yourself.** In the terminal simulator, type a greeting, use /i during a reply and /q to hang up. Explain why the first webhook alone could never tell Saathi that the caller interrupted.

**Dec 23 discussion with chir.** Use section 12 of INTERFACES.md. Choose the host and persistent storage, agree on the schema, functions, timeouts, routes, privacy rules and environment names. Reconcile the phone field in the example with the no-phones rule. Confirm the Dec 24 mock handoff, patch or zip delivery channel, and daily sync time in IST. Record both teammates' actual decisions.
