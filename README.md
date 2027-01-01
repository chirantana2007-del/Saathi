# Saathi

A warm voice companion for elders living alone, on any basic phone. Built for the Twilio Voice AI Hackathon (Track 2) with Twilio Conversation Relay and Claude.

- Plan: `SAATHI_PLAN.md` · Contract between the two halves: `INTERFACES.md` · AI assistant rules: `CLAUDE.md` / `AGENTS.md`
- Run it locally: `docs/RUN_LOCALLY.md`

```bash
npm install && cp .env.example .env   # fill in .env
npm run dev      # server
npm run sim      # fake caller in your terminal, no phone needed
npm test
```

License: MIT

## Family dashboard

After seeding the database, provision one account per elder from a trusted terminal.
For Kamala's family, run `npm run family-account -- priya eld_demo_kamala`. For Ramesh's family, run `npm run family-account -- arjun eld_demo_ramesh`. Each command prints a new password once. Share it privately with the corresponding family.

Start the server with `npm run dev` and open `http://localhost:8080/dashboard/`. Production requires HTTPS and `NODE_ENV=production` for the secure session cookie. Accounts and eight-hour sessions use the same SQLite database as the elder records.

## Judge demo
Open `/dashboard/judge/`. Set `TRIGGER_CODE`, `TWILIO_VERIFY_SERVICE_SID` (an SMS-enabled Twilio Verify service), the usual Twilio voice credentials and number, and `PUBLIC_HOST`. Share the access code privately. The judge verifies their own phone by SMS before requesting the five-minute demo call. Defaults are one call per destination and three total per rolling hour; allowed prefixes and the global cap are configurable in `.env.example`.
