# Daily Planner: setup guide for Claude

Someone has asked you to "build me this" from this repository. Your job is to get the planner
running on their computer, then offer to connect their accounts one at a time. The app is
already fully built; you don't need to write code unless something is broken.

## 1. Get it running

1. Check Node.js 18 or newer is installed: `node --version`. If it's missing, tell them to
   install the LTS version from https://nodejs.org (or `brew install node` on a Mac) and wait.
2. Clone the repo if you haven't: `git clone <this repo's URL> daily-planner`, then `cd daily-planner`.
3. Start it: `node server.mjs`. There are no dependencies to install. It prints
   `Daily Planner running at http://localhost:4321`. Use `PORT=5000 node server.mjs` if 4321 is taken.
   Keep it running in the background (if your environment has a dev-server/preview tool, use it).
4. Open http://localhost:4321 for them (in your browser pane if you have one) and show it.

The server listens only on this computer (127.0.0.1 / ::1). Everything they connect is saved in
the `data/` folder, which is in `.gitignore`. Never commit it, never print its contents back.

## 2. Personalize

Ask for their **first name** and **city** (for weather). Have them enter these in the planner:
click the gear icon (top right) → **Connections** → "Your name" and "Weather location". You can
also save them for them with
`curl -s -X POST localhost:4321/api/settings -H 'content-type: application/json' -d '{"name":"Sam","city":"Austin"}'`.
Optionally ask which pro teams they follow (Sports tab, ESPN scores): same box, "Pro teams to follow".

## 3. Offer the connections, one at a time

Ask which of these they use, then walk them through only those. **They paste links, secrets and
codes into the planner's Connections window themselves. Never type their passwords, client
secrets or sign-in codes for them, and never ask them to paste secrets into the chat.**

### Google Calendar and Gmail
Two options. Offer A first if they use Claude Code; B works for anyone.

- **A. Through their Claude account (calendar + unread email count).** The planner runs a small,
  read-only `claude -p` job every 10 minutes using their claude.ai connectors.
  1. They connect **Gmail** and **Google Calendar** at https://claude.ai/settings/connectors.
  2. Claude Code must be signed in on this computer: in Terminal, `claude`, then `/login`.
  3. In Connections, click **Check now**. The Today page shows their unread count.
- **B. Calendar by private link (no Claude account needed; no email count).**
  Google Calendar on a computer → gear → Settings → click their calendar under "Settings for my
  calendars" → **Integrate calendar** → copy **Secret address in iCal format** → paste it into
  Connections → "Extra calendars by private link" → Add calendar. Repeat per calendar.

### Blackbaud (school assignments, for schools on myschoolapp.com)
1. They sign in to their school's Blackbaud site (`https://<school>.myschoolapp.com`).
2. **Assignment Center** → the calendar/feed (subscribe) icon → copy the iCal link
   (starts with `webcal://` or `https://`).
3. Paste it into Connections → **Blackbaud** → Save. The School tab fills in.
4. Optional, for class times in the calendar: in Blackbaud, **My Calendar** (or Schedule) → feed
   icon → copy that link too → paste it into "Extra calendars by private link".
5. **Turned-in status.** The feed doesn't say what's been turned in. On the School tab, have them
   drag **⟳ Sync planner** to their browser's bookmarks bar. Whenever they click it while signed in
   to Blackbaud, it copies the real Completed / To Do status into the planner. (Use their normal
   browser: some built-in app browsers block sites from talking to localhost.)

### TeamSnap (team schedule + Yes / Maybe / No RSVPs)
1. **Schedule:** in TeamSnap, open the team → **Schedule** → the export / sync-to-calendar option (wording varies by app version) → copy the
   iCal link → paste it into "Extra calendars by private link". Games show on the Calendar and
   Sports tabs.
2. **RSVPs** need their own TeamSnap API app (free, 2 minutes):
   1. Go to https://auth.teamsnap.com, sign in, **Your Applications → New Application**.
   2. Name: "Daily Planner". Redirect URI: `urn:ietf:wg:oauth:2.0:oob` (TeamSnap requires https
      or this "out of band" value; the planner uses out of band).
   3. Copy the **Client ID** and **Client Secret** into Connections → TeamSnap RSVPs → Save.
   4. Click **1. Sign in with TeamSnap** → Authorize. TeamSnap shows a code: they paste it into
      step 2 in the same window.
   5. Yes / Maybe / No buttons on the Sports tab now send their answer to TeamSnap.

## 4. Check it worked

- `curl -s localhost:4321/api/status` shows what's connected (never the links themselves).
- Open each tab (Today, Calendar, School, Sports) and confirm data shows. If a feed fails, the
  page shows the error; most often the link was copied incompletely.

## How it's built (for fixes)

- `server.mjs`: zero-dependency Node server. Fetches iCal feeds (cached 5 min, last good copy kept
  on network errors), Open-Meteo weather, ESPN scores, TeamSnap API, and the Claude-powered Gmail
  / Calendar check. Settings live in `data/config.json` (chmod 600), the user's lists and check
  marks in `data/store.json`.
- `lib/ical.mjs`: iCal parser with recurring-event expansion.
- `public/`: vanilla HTML/CSS/JS front end (`app.js` has one render function per tab).
- Safety rules the code follows: listens on loopback only; links and tokens are never sent back to
  the page; the Claude job may only use read-only Gmail / Calendar tools; the Blackbaud status
  endpoint only accepts posts from `*.myschoolapp.com` or localhost.
