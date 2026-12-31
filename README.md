# BetBuddies

A Discord bot for capper servers: post picks, grade them with a button, and track real performance.

**Website and docs:** [betbuddies.xyz](https://betbuddies.xyz) · **Support:** [discord.gg/w9yaBpPaRM](https://discord.gg/w9yaBpPaRM)

Every statistic is derived from the betslips table on read, so profit, ROI, and records always
reconcile with the picks that were actually posted. Data lives in PostgreSQL (for example on Neon).

---

## Setup

```bash
npm install
cp .env.example .env     # then fill it in
npm run migrate          # optional: create the tables now (the bot also does it on start)
npm run deploy:guild     # register commands in your test server, instantly
npm start
```

| Variable | Required | Purpose |
| --- | --- | --- |
| `DISCORD_TOKEN` | yes | Bot token |
| `CLIENT_ID` | yes | Application ID |
| `DATABASE_URL` | yes | PostgreSQL connection string, e.g. from Neon |
| `GUILD_ID` | no | Target server for `npm run deploy:guild` |
| `OWNER_IDS` | no | Comma-separated IDs that bypass permission checks |
| `LOG_LEVEL` | no | `debug`, `info` (default), `warn`, `error` |
| `INVITE_URL`, `SUPPORT_URL`, `WEBSITE_URL` | no | Buttons shown in `/help` (default: the official invite, support server and betbuddies.xyz) |
| `TZ` | no | Time zone for periods like Today, e.g. `America/New_York` (default: the host's) |
| `UNABATED_API_KEY` | no | Turns on [slip links](#slip-links). Off while blank |
| `UNABATED_API_BASE_URL` | no | The slip API's address (default: `https://data.unabated.com`) |
| `SLIP_LINK_URL` | no | Another domain for slip pages, pointed at the bot's service (default: `DASHBOARD_URL`) |

**Gateway intents:** enable **Server Members Intent** in the Developer Portal. It is needed to read
member roles for the capper-role check. Message Content is no longer required for picks; slip links
need it to read a message someone replies to (picks the bot posted are read from the database).

**First-run configuration:** run `/config plays-channel` before cappers can post.

### Scripts

| Script | What it does |
| --- | --- |
| `npm start` | Run the bot |
| `npm run dev` | Run with file watching |
| `npm run deploy` | Register commands globally (up to 1h to propagate) |
| `npm run deploy:guild` | Register commands in `GUILD_ID` immediately |
| `npm run deploy:clear` | Remove all registered commands |
| `npm run check` | Validate every command and library without connecting to anything |
| `npm test` | Run the test suites. Set `TEST_DATABASE_URL` to include the database round-trip tests |
| `npm run migrate` | Create any missing tables and print row counts. Safe to repeat |
| `npm run docs` | Regenerate the website's command reference from the command definitions |

With `TEST_DATABASE_URL` set, `npm test` also runs every command end to end against a real database, under a
throwaway server ID that is deleted afterwards.

---

## Server setup

BetBuddies can also run the Discord server around it: an organised channel layout, a verification gate,
self-service sport and alert roles, private support tickets with transcripts, welcome DMs, join/leave and
message logs, a moderation log from the audit log, AutoMod anti-spam, flood timeouts, and persistent branded
panels whose buttons keep working after restarts.

```bash
npm run server -- plan        # what would change; changes nothing
npm run server -- apply       # backs up to backups/, then creates, renames, moves and re-permissions
npm run server -- apply --delete --confirm <token>   # also deletes exactly what plan listed
npm run server -- panels      # publish or refresh the panels
npm run art                   # re-render the artwork in assets/discord from art.html
```

Existing channels are matched by name and reused, so their history stays. Roles, members, bots and
integrations are never deleted. Every run is idempotent; apply finishes by checking that a second pass finds
nothing to change. Admins manage it all in Discord with `/server` (status, stats, tickets, publish, announce,
edit-panel, set-channel, set-role) and `/ticket`. No channel or role ID is hard-coded: the layout saves its
choices in the `server_config` table, and `/server set-channel` / `set-role` change them.

Message Content must be switched on in the Developer Portal for transcripts and edit/delete logs to include
text. Set `MESSAGE_CONTENT_INTENT=false` to run without it.

---

## Website

`website/` is the bot's site, live at [betbuddies.xyz](https://betbuddies.xyz): a landing page (`index.html`) and
full documentation (`docs/index.html`). It is plain HTML, CSS and JavaScript with no build step, so any static
host can serve the folder as it is. It runs as a Railway **Website** service with Root Directory `/website`.
Open `website/index.html` in a browser to preview it.

The demo on the landing page uses the bot's own emoji (`assets/img/emoji/`) and image cards rendered by the
bot's card code (`assets/img/demo/`). `assets/img/og.jpg` is the link preview image.

The command reference in the docs is generated from the real command definitions. After changing a command, run
`npm run docs`; a test fails if the docs fall out of date. The same script writes the invite links from
`CLIENT_ID` and the counts on the landing page.

Once the site has a domain, change the `og:image` tags to the banner's full URL so link previews in Discord show it.

## Dashboard

`src/web/` is the web dashboard at [dashboard.betbuddies.xyz](https://dashboard.betbuddies.xyz). It runs inside the
bot's own process, so it reads channels, roles and members from the bot's connection, and a pick posted or graded in
Discord shows up on it the moment it is saved (`src/lib/live.js`).

- **Admins** (server owner, Administrator or Manage Server): overview, settings, cappers, every pick (grade, undo,
  delete), leaderboard, post picks.
- **Cappers** (registered and active, or holding the capper role): post picks and grade their own.
- **Records**: every registered capper has a record page (profit curve, form, splits by sport and bet type, graded
  picks), opened from the leaderboard, the overview or **My record**.

### Public record pages

A registered capper can turn on a public page for their record from **My record**, so they can show it outside
Discord: `dashboard.betbuddies.xyz/c/<name>-<five random characters>`. Anyone with the link can open it without
logging in (`src/web/recordPage.js`). It shows their name, avatar, tier and bio, the server's name, the numbers, the
profit curve and their latest graded picks. Pending picks are only counted, so nothing is visible outside the server
before it is graded; picks brought in with `npm run import-history` are marked as imported. Link previews use the
same card as `/mystats`, from `/c/<link>/card.png`.

- Pages are unlisted: the link is unguessable, and every response says `noindex`.
- The capper turns it on and off. Off deletes the link; on again makes a new one.
- Admins can switch public pages off for their whole server in Settings (`guild_settings.public_profiles`), which
  takes every page there down at once. A deactivated capper's page is down too.
- Pages are rendered on the server, cached for a minute and dropped on any grade or change to the capper or the
  settings, and rate limited per visitor.

Login is Discord OAuth2 (`identify guilds`). Sessions live in `dashboard_sessions` and expire after 14 days; the
browser holds a random token and the table only its HMAC. Every change needs the session's CSRF token, and every
route checks the member's role in that server through the bot. It is plain HTML, CSS and JavaScript
(`src/web/public/`) on Node's own `http` module, with no new dependencies.

To turn it on, set `DISCORD_CLIENT_SECRET` and `SESSION_SECRET`, add `https://dashboard.betbuddies.xyz/callback` as
an OAuth2 redirect in the Developer Portal, and point the domain at the bot's Railway service (port 8080 unless
Railway sets `PORT`).

---

## Commands

### Posting picks

**`/betslip [image] [channel]`** — opens an ephemeral builder. Pick a sportsbook, sport, bet type, and
confidence from the dropdowns, then enter the line in a modal. Odds accept American (`-110`, `+150`)
or decimal (`1.91`) and are validated before anything is saved. The posted card shows stake, odds in
both formats, the return, the implied break-even probability, and a confidence rating.

**`/parlay [image] [channel]`** — multi-leg picks. Legs are added one at a time with their own prices,
and the combined price is derived from them, so a slip can never advertise a number its legs do not
support. Grades exactly like a straight bet.

**`/editbet [bet]`** — correct a typo in a pending pick without reposting, keeping the message link
and any tails. Graded picks are locked: their numbers are already part of someone's record.

**`/deletebet [bet] [keep-message]`** — remove a pick posted by mistake, after a confirmation.
Deleting a graded pick is admin-only, because it changes the capper's profit and ROI.

### Grading

Until a pick is graded it sits outside every statistic, so settling matters more than it looks.

- **Win / Push / Loss** buttons under each pick — the capper who posted it or an admin grades it.
  Each button carries that slip's ID, so a click can only settle the pick it belongs to.
- **Undo Grade** — admins reverse a mistake; totals are recomputed from the full history.
- **`/settle [capper]`** — grade several picks at once. Select everything that shared an outcome,
  press that result, and every posted card is repainted through the same code path the buttons use.
- **`/pending [capper] [stale-only]`** — every open pick, oldest first, with units in play. Anything
  over 24 hours old is flagged.
- **Tail / Fade** buttons — members signal whether they are following a pick.

**Reminders.** `/config reminders after-hours:12` nudges a capper about picks they have not graded,
by DM with a channel fallback. Worth turning on: a forgotten pick quietly holds units out of the ROI
denominator and leaves the record understated.

### Stats

| Command | Purpose |
| --- | --- |
| `/mystats [period] [share]` | Your own profile, private by default |
| `/capperstats [capper] [period] [private]` | Full profile, or server-wide if no capper is given |
| `/leaderboard [metric] [period] [min-bets]` | Rank by profit, ROI, win rate, or volume |
| `/compare capper-a capper-b [period]` | Two cappers head to head, scored per metric |
| `/streaks [period]` | Who is hot and who is cold right now |
| `/history [capper] [status] [sport] [period]` | Paginated bet log with filters |
| `/recap [period] [post]` | Shareable summary with top performers and bet of the day |
| `/cappers [include-inactive]` | The roster with headline numbers |
| `/export [capper] [period] [share]` | Bet history as CSV, with a running profit column |

Periods: today, yesterday, last 7 days, last 30 days, this week, this month, year to date, all time.

A capper profile reports profit in units, ROI, win rate, record, current and longest streaks, average
stake, average price, and **edge** — win rate minus the average break-even rate implied by the prices
taken. Positive edge means beating the number, not just winning. Breakdowns split performance by
sport and bet type.

### Betting tools

The same maths the tracker runs on, exposed so anyone can check it.

| Command | Purpose |
| --- | --- |
| `/odds convert price [units]` | American ↔ decimal ↔ fractional, payout, break-even rate |
| `/odds parlay legs [units]` | Combine legs into one price and see the real hit rate |
| `/odds novig side-a side-b` | Strip the book's margin to find the fair price |

### Slip links

Reply to any pick in Discord, typed or a slip screenshot, with `@BetBuddies` and a book, and the bot
replies with a link that opens that book with the bet already in the slip:

| You send | You get |
| --- | --- |
| A reply to a pick: `@BetBuddies dk` | That book first, then every other book that has the pick |
| A reply to a pick: `@BetBuddies` | Every book that has it, whole slips first, then by price |
| On its own: `@BetBuddies fd Lakers -3.5`, or with a screenshot attached | The same, for the pick in your message |
| Just `@BetBuddies` | How it works |

While it matches, the bot shows as typing; a few seconds later one reply arrives (never edited). It is the
slip drawn as a printed ticket (`src/lib/cards/ticket.js`): the game or the legs, the asked-for book's price,
a perforated tear line, and the books under it with their lines and prices in a mono face, the best price
stamped. Under the image is one button, **All N books**, to the full slip page, where each book opens with the
bet in it, and the start time in each member's own time zone. A slip that is missing legs says so, and so does a book that
matched a different line than the pick (226.5 when the pick says 230.5), in the image and in text; books
that kept the line are listed first. Books are named the way people type them (`dk`, `fanduel`, `mgm`,
`czr`, `pp`, `ud`, `pick6`, `espn bet`…). Where the image cannot be drawn, the same answer comes as text.

**Our own domain.** The buttons do not link to the slip service. Each slip is saved under a short code in
`slip_shares` (`src/services/slipShares.js`) and served by the dashboard's web server (`src/web/slipPage.js`):

| Address | What it is |
| --- | --- |
| `/s/<code>` | The slip as a page: the bet, every book with its line and price, the best price stamped. `?book=dk` marks the one asked for |
| `/s/<code>/<book>` | A redirect to that book through the slip service's own link, unchanged, so the partner attribution survives. Taps are counted |
| `/s/<code>/card.png` | The ticket image, for link previews |

Pages show the prices from when the slip was made and say so. They are unlisted, rate limited and
`noindex`; after seven days a slip shows as expired, and a week later it is deleted. The links use
`DASHBOARD_URL` (https://dashboard.betbuddies.xyz); to use another domain, add it to the bot's Railway service
and set `SLIP_LINK_URL`, e.g. `https://go.betbuddies.xyz`. With the web server off, buttons fall back to the
slip service's links.

How it works: the pick goes to the [Gambly + Unabated API](https://docs.unabated.com/guides/bet-slips)
(`POST /api/v1/bet/generate`, then `GET /api/v1/bet/status/{id}` until it is matched), which reads text
or images and returns one slip per sportsbook. A screenshot is tried first and the text after it. A
BetBuddies pick is read from its stored slip, so everyone asking about it shares one match, and a result
is reused for three minutes. Members can ask once every ten seconds.

To turn it on, sign up as a content partner at [tools.unabated.com/free-api](https://tools.unabated.com/free-api)
and set `UNABATED_API_KEY`. The Free API covers DraftKings, FanDuel, BetMGM, Caesars, Fanatics, theScore
Bet, PrizePicks, DraftKings Pick6, Underdog, Novig, ProphetX, Kalshi and Polymarket, and its links carry
your partner code. It stays free while you meet Gambly's monthly link traffic targets. Before turning it
on, add the slip service to the privacy policy (picks and screenshots are sent to it), and check the
affiliate rules in the states you reach if you earn from the links.

### Administration

| Command | Permission | Purpose |
| --- | --- | --- |
| `/config view` | Manage Server | Current settings as a checklist |
| `/config plays-channel` | Manage Server | Where picks are posted |
| `/config results-channel` | Manage Server | Where graded results and recaps go |
| `/config ping-role` | Manage Server | Role mentioned on a new pick |
| `/config capper-role` | Manage Server | Role that grants posting rights without `/addcapper` |
| `/config unit-value` | Manage Server | Cash value per unit, for dollar figures |
| `/config reminders` | Manage Server | Nudge cappers about ungraded picks |
| `/config toggles` | Manage Server | Tailing, required screenshot, auto-thread |
| `/addcapper user [display-name] [tier]` | Manage Server | Register a capper |
| `/removecapper user [purge]` | Manage Server | Deactivate, or delete everything after a confirmation |
| `/ping` | anyone | Latency, uptime, database health |
| `/help [category]` | anyone | Command guide |

`/setupplayschannel` still works and writes the same setting as `/config plays-channel`.

---

## How the tracker works

**Betslips are the source of truth.** The counters on a capper's row are a cache, rebuilt by
`stats.syncCapperCache()` from the full bet history after every grade, undo, and purge. Nothing
increments a counter in place, so a dropped write cannot desync the leaderboard from the slips.

**Profit excludes the returned stake.** One unit at `+150` wins `1.50U`; the total return is `2.50U`.
A loss costs the stake. A push is flat.

**Win rate and ROI measure different things.** Win rate is wins over *decided* bets, so pushes are
excluded. ROI is profit over the stakes of *decided* bets: a push hands its stake back with no action, so it is
left out of the denominator too (units risked still counts every settled stake). Both are reported because a
capper can have a high win rate and negative ROI by taking bad prices.

**Streaks skip pushes** rather than breaking on them, matching how the industry reports records.

**Parlay prices are derived, never typed.** The combined price is the product of the legs' decimal
odds, which is exactly equal to the product of their implied probabilities. Stacking legs does not add
margin at that step — the book's margin is already inside each leg, so it compounds.

---

## Layout

```
src/
  index.js                 bootstrap, graceful shutdown, crash guards
  deploy-commands.js       atomic command registration
  config/constants.js      colours, emoji, sports, books, bet types, periods
  lib/
    odds.js                American ↔ decimal, payouts, implied probability, parlays
    stats.js               the tracking engine: aggregates, streaks, periods, leaderboards
    grading.js             the single write path for settling and un-settling picks
    format.js              numbers, bars, sparklines, ASCII charts, tables
    embeds.js              every embed in the bot
    components.js          select menus, grade buttons, pagination rows
    paginator.js           token-scoped button pagination
    customId.js            structured `namespace:action:args` IDs
    betLookup.js           autocomplete and resolution for a specific slip
    csv.js                 export generation, including formula-injection escaping
    permissions.js         capper and admin resolution, channel permission checks
    settings.js            per-guild config with a short-lived cache
    db.js                  PostgreSQL pool, health, latency
    logger.js              levelled, coloured logging
    slipLinks.js           slip links: reading "@BetBuddies dk" requests, finding the pick, the replies
  models/                  Capper, Betslip, Settings over Postgres tables; schema.js creates them
  events/                  ready, interactionCreate, messageCreateSlip (slip links)
  interactions/            grade, tail, and the component router
  services/reminders.js    periodic sweep for ungraded picks
  services/slips.js        the slip API client, with the shared three-minute cache
  services/slipShares.js   slips saved under short codes, for their pages on our own domain
  commands/                22 slash commands
  scripts/                 check.js (pre-flight), migrate.js, build-docs.js (website reference)
test/                      unit tests for odds, stats, embeds, components, CSV, help, the data layer and
                           the website, plus database and end-to-end command tests (TEST_DATABASE_URL)
website/                   landing page and docs, plain static files
```

---

## Notes from the v1 → v2 upgrade

Four bugs in the original code were fixed rather than carried forward:

1. **Grade buttons used bare custom IDs** (`win`, `push`, `loss`). Any button with those IDs, on any
   message, routed into the grading handler. IDs are now `grade:<outcome>:<betslipId>`.

2. **Date filters went stale.** `capperstats.js` computed `today`, `yesterday`, and the other anchors
   once at module load. A bot left running past midnight filtered "Today" against its boot date.
   Period boundaries are now computed per call — there is a test for exactly this.

3. **Graded embeds lost their content.** Regrading rebuilt the embed from the previous embed's JSON
   and dropped the title. Embeds are now rebuilt from the stored document.

4. **Capper counters were incremented on grade** while profit was computed from betslips, so the two
   could disagree and a grade could not be undone. Counters are now recomputed from the bet history.

Also changed: `deploy-commands.js` no longer deletes every global command before re-registering,
which left a window with no commands at all; slip screenshots are re-uploaded onto the posted message
so they survive Discord's expiring CDN links; `ephemeral: true` was replaced with
`flags: MessageFlags.Ephemeral`; and the betslip builder no longer runs a channel-wide message
collector that could swallow unrelated uploads.
