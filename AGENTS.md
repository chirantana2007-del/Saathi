[AGENTS (1).md](https://github.com/user-attachments/files/36715581/AGENTS.1.md)
# AGENTS.md: instructions for Codex (Friend)

> CLAUDE.md has the same rules for Claude Code. Keep both files identical below this note; change them together in one PR.

## Project
Saathi is a warm voice companion for elders living alone, built for the Twilio Voice AI Hackathon (Track 2, Voice-First NPC). Elders call it, or it calls them daily, on any basic phone. It remembers their life, weaves in medicine reminders, collects stories into a weekly Memory Letter for grandkids, speaks Hindi, Kannada and English, and connects family fast in an emergency.

Full plan: `SAATHI_PLAN.md`. The shared contract between the two halves: `INTERFACES.md`. **Read INTERFACES.md before writing any code that crosses a folder boundary.**

## Stack (decided, don't change without a decisions.md entry)
- Node.js 22, JavaScript (ES modules), Express + `ws`
- Twilio Conversation Relay for the live call (Twilio does STT, TTS, barge-in; we exchange text over WebSocket)
- Anthropic API: `LIVE_MODEL` (Claude Haiku) for live turns with streaming, `OFFLINE_MODEL` (Claude Sonnet) for summaries and Memory Letters
- SQLite via `better-sqlite3` behind `src/memory/index.js`
- Tests: `node:test` (`npm test`)

## Folder ownership
| Folder | Owner | Others may |
|---|---|---|
| `src/voice/` (Relay WebSocket, session, LLM, persona, tools, danger detection, SOS/Conference, voice routes, TwiML) | **chir** | read only |
| `src/memory/` (DB, schema, queries, summaries, mock) | **Friend** | read only |
| `src/jobs/` (scheduler, outbound check-ins, AMD, retries, daily SMS, Memory Letter) | **Friend** | read only |
| `dashboard/` (family web page, judge "call me" trigger) | **Friend** | read only |
| `src/shared/`, `src/server.js`, `test/contract.test.js`, `INTERFACES.md`, `.env.example` | **both** | change only after both agree in writing; chir commits |
| The GitHub repo itself (settings, README, LICENSE, `.gitignore`, `docs/`, commits, branches, PRs, merges, tags) | **chir** | Friend sends code and docs to chir as a patch or zip |

**Do not edit files in the other person's folders.** If something there needs to change, stop and tell the human: write what you need and why, so they can raise it with the owner or open a contract PR.

## Rules for the AI assistant
1. **Explain before code.** The humans are students who want to learn. Before writing or changing code, explain the approach in plain words (what, why, what could break) and wait for a go-ahead on anything non-trivial. After changing code, summarise what changed and why in 3-5 lines.
2. **Prefer letting the human write core logic.** When asked to "teach" or "review", give hints and review their code instead of rewriting it.
3. **Follow INTERFACES.md exactly**: function names, JSON shapes, E.164 phones, prefixed ids, UTC ISO timestamps, BCP-47 language codes, camelCase in JS / snake_case in SQL. If the contract seems wrong, say so; don't silently diverge.
4. **No secrets in Git.** Never write real keys, tokens, phone numbers of real people or `.env` contents into any committed file. New env vars go into `.env.example` (name only) in the same change.
5. **Never block the live call.** Code on the call path (`src/voice/`) must not wait on slow work; use the timeouts and fallbacks in INTERFACES.md section 9.
6. Keep changes small (one feature per branch, PRs under ~300 lines). Run `npm test` before saying you're done.
7. Don't add new dependencies or services without asking.
8. Log with a prefix per area: `[voice]`, `[memory]`, `[jobs]`, `[dash]`, and include `callSid` when there is one.
9. **Security and privacy (INTERFACES.md section 10, SAATHI_PLAN.md section 12):**
   - Run every caller utterance through `redactSensitive()` before it reaches the LLM, logs or the database.
   - Never put phone numbers, addresses or other contact details in an LLM prompt; use `getEmergencyContacts()` only in voice code.
   - Validate `X-Twilio-Signature` on every webhook and on the Relay WebSocket handshake.
   - Write sensitive columns only through `src/memory/crypto.js`; never log transcript text in production.
   - Scope every dashboard query by the `elderId` from the session, never from the URL or request body.
   - Use only fake demo data in code, tests, seeds and screenshots. Never commit real people's data.
   - If a change could weaken any of these, stop and explain the risk before writing it.

## Git
- **chir does all GitHub work.** Friend does not push, open PRs or merge. Her work reaches the repo as a patch (`git diff > name.patch`) or zip that chir applies on a branch and commits with a `Co-authored-by:` line for her.
- For Friend (Codex): when a task is done, run `npm test`, then produce the patch and a 3-5 line explain-back for chir. Don't run `git push`, `git commit` on `main`, or any GitHub commands.
- For chir (Claude Code): before committing a patch from Friend, check it touches only her folders (or agreed shared files) and contains no secrets.
- Branches: `feat/...`, `fix/...`, `docs/...`, `test/...`. Never commit straight to `main`.
- Commit messages: `feat: ...`, `fix: ...`, `docs: ...`, `test: ...`.
- Every PR description includes the author's own "explain-back" (what it does, why, one thing that could break it).

## Commands
- `npm run dev`  start server with reload (needs ngrok running on `PORT`)
- `npm test`     unit + contract tests
- `npm run seed` load the two demo elders into the local DB
- `node scripts/relay-sim.js`  send fake Relay messages to `/voice/relay` without a phone
