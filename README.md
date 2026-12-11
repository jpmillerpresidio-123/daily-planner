# Daily Planner

A calm, local daily planner for students: today at a glance, a Month / Week / Day calendar,
school assignments on a Sunday–Saturday board, team schedules with one-tap RSVPs, and live
pro-sports scores. It runs on your own computer at http://localhost:4321 — nothing is uploaded.

**What it connects to (all optional):**
- **Google Calendar** (and your Gmail unread count, through your Claude account)
- **Blackbaud** (myschoolapp.com) — assignments, class schedule, and turned-in status
- **TeamSnap** — games and practices, with Yes / Maybe / No RSVPs sent to TeamSnap
- Weather (Open-Meteo) and pro teams (ESPN) — no accounts needed

## The easy way: ask Claude

Open Claude Code (or the Code tab in the Claude desktop app) and say:

> Build me the daily planner from https://github.com/jpmillerpresidio-123/daily-planner

Claude reads [CLAUDE.md](CLAUDE.md), starts the planner, and walks you through connecting
Google Calendar, Blackbaud and TeamSnap step by step.

## Doing it yourself

Needs [Node.js](https://nodejs.org) 18 or newer. No packages to install.

```bash
git clone https://github.com/jpmillerpresidio-123/daily-planner.git
cd daily-planner
node server.mjs
```

Open http://localhost:4321, click the gear icon (top right) → **Connections**, and follow the
steps for each service. The full instructions are in [CLAUDE.md](CLAUDE.md).

## Privacy

- The server only listens on your own computer.
- Your calendar links, TeamSnap keys and check marks are saved in the `data/` folder, which is
  never committed to git and never sent back to the page.
- The Gmail / Calendar check only reads: it can't send, delete or change anything.

## License

MIT — see [LICENSE](LICENSE).
