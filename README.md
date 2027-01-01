<p align="center">
  <img src="public/icon.svg" alt="Budget Planner" width="96">
</p>

<h1 align="center">Budget Planner</h1>

<p align="center"><b>A self-hosted UK budget planner that works around your payday.</b><br>
Bills, debts and mortgages, payslips, savings and pensions in one place, on your own server.<br>
One small Docker container with no database: your data is a single JSON file.</p>

<p align="center">
  <img alt="Docker image" src="https://img.shields.io/badge/docker-ghcr.io-2496ed?logo=docker&logoColor=white">
  <img alt="Self-hosted" src="https://img.shields.io/badge/self--hosted-yes-2ea44f">
  <img alt="Made for the UK" src="https://img.shields.io/badge/made%20for-UK%20PAYE-c8102e">
</p>

<p align="center"><img src="docs/images/months.png" alt="A pay period from 25 Nov to 23 Dec: money in, money out and what's left over, with bills ticked off as paid" width="100%"></p>

<table>
  <tr>
    <td width="50%"><img src="docs/images/debts.png" alt="Debts page: a mortgage and a car loan with balances today, payoff dates and a tracker rate change"></td>
    <td width="50%"><img src="docs/images/pay.png" alt="Pay history: basic salary, pay growth, a month-by-month chart with pay rises marked, and tax-year totals"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Debts</b>: daily interest, payoff dates, fixed and tracker rates</sub></td>
    <td align="center"><sub><b>Pay history</b>: every pay rise and tax year, from your payslips</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/images/savings.png" alt="Savings page: pensions, ISAs, net worth, ISA allowance and fund split"></td>
    <td width="50%"><img src="docs/images/bills.png" alt="Recurring bills: monthly and yearly totals, contracts and each bill with its due day"></td>
  </tr>
  <tr>
    <td align="center"><sub><b>Savings</b>: pensions, ISAs, allowance and net worth</sub></td>
    <td align="center"><sub><b>Bills</b>: the recurring templates that fill each month</sub></td>
  </tr>
</table>

<p align="center"><sub>Screenshots use made-up example data.</sub></p>

## What it does

- **Months that match your pay**: each month runs from one payday to the next, built from your recurring bills. Tick payments off as they go out.
- **Debts and mortgages** with daily interest, fixed or tracker rates (Bank of England base rate fetched for you), overpayment what-ifs and push alerts when the rate changes.
- **Payslips**: drop in PDFs to replace estimated pay with the real figures, see every pay rise and tax-year totals, plus a PAYE take-home calculator.
- **Savings and pensions**: ISAs, SIPPs and workplace pensions, ISA allowance tracking, retirement projection, net worth, and **Trading 212 sync**.
- **Current account** balance that moves as bills go out, a **payday plan** for where to move money, and **bank statement import** (CSV or OFX) that matches transactions to bills.
- **Phone reminders** for bills due, payday and a Sunday summary; **fingerprint sign-in** with passkeys.
- **Home Assistant** extras: Octopus energy bill estimates and solar payback.
- **Ask Claude** about your budget through the built-in MCP connector.

> Your budget lives only in the Docker volume. It is never committed to this repo or built into the image.

**Contents:** [Install](#install-with-portainer) · [How it works](#how-it-works) · [Pay history](#pay-history) · [Debts](#debts--mortgages) · [Savings](#savings--pensions) · [Current account](#current-account) · [Payday plan](#payday-plan) · [Statement import](#bank-statement-import) · [Reminders](#reminders-phone-notifications) · [Connect Claude](#connect-claude-mcp) · [Backups](#data--backups) · [Env vars](#env-vars)

## Install with Portainer

Every push to `main` builds a Docker image at `ghcr.io/s1dave-web/budget-planner:latest` (GitHub Actions).

**Option A: Stack from the repo**
Stacks → Add stack → **Repository** → URL `https://github.com/s1dave-web/budget-planner`, compose path `docker-compose.yml`. Add these environment variables:

| Variable | Example | |
|---|---|---|
| `APP_PASSWORD` | `something-long` | **required** |
| `PUBLIC_URL` | `https://budget.example.com` | needed for the Claude connector |
| `HOST_PORT` | `1212` | port on the VPS |
| `BIND_IP` | `127.0.0.1` | `0.0.0.0` if your proxy runs in a container and can't reach localhost |

Turn on *GitOps updates* if you want Portainer to redeploy automatically when the repo changes. Use *Re-pull image* to pick up new builds.

**Option B: App template**
Settings → App Templates → URL:
`https://raw.githubusercontent.com/s1dave-web/budget-planner/main/portainer-template.json`
Then App Templates → *Budget Planner*. (This replaces Portainer's default template list. Alternatively, paste the compose file in Custom Templates.)

**Without Portainer:** `APP_PASSWORD=... docker compose up -d`, or to build locally `docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build`.

**Reverse proxy:** point your proxy at `127.0.0.1:1212`, e.g. Caddy:
```
budget.example.com {
    reverse_proxy 127.0.0.1:1212
}
```

**First run:** the app starts with a small example budget. To load your own, go to Settings → Import JSON.

## How it works

- **Months** are pay periods, from one payday to the day before the next. Tap the circle to tick a payment off. Tap a row to edit it. **＋ Next month** creates the next period from your recurring bills.
- **Bills** holds the recurring templates (monthly, quarterly or yearly; a fixed day, payday, or the last day of the month). When a price changes, edit the bill and tick *update unpaid payments* to change the future months too.
- **Debts** projects each balance month by month, including interest. If a debt is linked to a payee (e.g. Mortgage → MORT), the payments you tick off reduce its balance.
- **Pay** is a UK PAYE take-home calculator (tax, NI, pension type, P11D benefits). The rates are editable for future tax years.
- **Logos**: set a payee's *Logo* field to its website (e.g. `octopus.energy`). The server fetches the icon once and caches it in the data volume, so your phone never contacts a third party.

## Pay history

**Pay → History** shows how your pay has changed: basic salary now, growth since your first payslip (and per year), every pay rise (spotted from the basic salary line), a month-by-month chart of gross, take-home and basic, and totals per tax year.

To load past years, **Upload payslips** and select all the PDFs at once. They're read one by one into a review table and saved together. Or use **Import CSV** with columns `date, gross, tax, ni, pension, net` (optional: `basic, overtime, bonus, student_loan, tax_code`). Duplicates are skipped.

## Debts & mortgages

Each debt starts from a balance **on a date** (from a statement or your banking app). Interest is worked out **daily** and added at month end, the way UK lenders do it. Payments come off on their planned dates, and ticking them off updates **Owed today**.

Add **rate changes** for new deals: either a fixed rate, or a **tracker** (Bank of England base rate + margin). The server fetches the base rate from the Bank of England every 6 hours, falling back to a built-in list of recent changes if it can't. Tracker changes can be applied from the 1st of the following month, as Nationwide does. Set a term end date to see the payment that would finish the debt on time.

## Savings & pensions

The **Savings** page keeps ISAs, SIPPs, workplace pensions and savings accounts in one place.

- **Balances:** record a value whenever you check the provider's app. Between updates the value is an estimate: the last balance, plus money paid in since, grown at the account's assumed rate (default 5% a year for workplace pensions, 0% for everything else).
- **Workplace pension:** tick *Add pension contributions from my payslips* and your contribution plus the employer's (read from each payslip) is added automatically. If your payslip's employer figure already includes the salary-sacrificed amount, tick the second box so it is counted only once.
- **SIPP / Lifetime ISA:** payments you make get 25% relief or bonus added on top.
- **ISA allowance:** your own payments into ISAs in the tax year are tracked against the £20,000 allowance.
- **Holdings:** list the funds and their % to see the split in pounds.
- **Pension stats:** you vs employer per tax year, % of basic salary, and an estimate of the income tax and NI saved.
- **Net worth:** savings minus today's debts, shown here and on the Overview page.

On first start after updating, the server reads the employer pension line from payslip PDFs it already has stored.

### Cars and other assets

Add a car, property or anything else you own as a **Car / vehicle**, **Property** or **Other asset** account on the Savings page. Assets count towards net worth but not towards "saved & invested". Between valuations the value changes at the account's assumed growth rate: with at least a year between its first and latest valuations (the price you paid counts), the rate is worked out from them; otherwise a car is assumed to lose 10% a year. You can set your own. Record a fresh valuation (Parkers, Auto Trader) with **Update value**; a car's valuation can carry its mileage.

Tag the recurring bills that belong to an asset (a car's insurance, tax, MOT and service) in its **Edit** sheet. The card then shows its **running costs** (those bills at today's prices, per month and per year) and, separately, the **value lost** each year to depreciation, with the combined cost to own and what the bills actually took in the last 12 months.

## Trading 212 sync

Settings → **Trading 212** → Connect. Each Trading 212 account (Stocks ISA, Invest) needs its own key, and you can connect as many as you like. In the Trading 212 app, switch to the account, go to *Settings → API (Beta)* and generate a key with read-only permissions (account data, portfolio, history). Every 6 hours the server updates the account's value, fund split, deposits and withdrawals (these count toward the ISA allowance; transfers in from another ISA don't) and dividends. The key is stored in `/data/t212.json` on the server, not in your budget data or exports. Trading 212's API doesn't cover SIPP or Cash ISA accounts yet.

## Current account

Overview → **Current account → Set up**: enter today's balance and tick any recent bills that have already gone out.

- From then on, ticking bills off (and pay coming in) moves the balance. You also see what's left before payday and the lowest point before then.
- Spending that isn't in the plan can be added with **Spending / money in**.
- Whenever you check your real balance, use **Set actual balance**. The difference from what the planner expected is logged under *Past checks*, which usually shows your day-to-day spending.
- Payees paid from another card can be set to *Paid from: another card or account*, so they don't move the balance.
- Importing a statement that has a Balance column offers to set the balance from it.

## Fingerprint sign-in

Settings → **Fingerprint → Add this device** registers a passkey, which uses your phone's fingerprint, face unlock or screen lock. After that, the sign-in screen has **Sign in with fingerprint**. Add each phone or computer you use.

**Lock this device** asks for the fingerprint again when the app is opened after 5 minutes away (`LOCK_MINUTES`), even though you stay signed in. It's set per device. The password always works as a fallback.

Passkeys are tied to the site's address, so set `PUBLIC_URL` (e.g. `https://budget.example.com`) and serve the site over HTTPS.

## Payday plan

The Overview page shows how much to move on each payday:

- **Current account:** it works out the lowest point between payday and the next payday, after every bill and your pay, and keeps £1,200 there.
- **Spending account:** it tops the Trading 212 Invest account back up to £1,200, using the latest synced balance (↻ fetches it now).
- **Cash ISA:** what's left goes here until the emergency fund (6 months of bills) is full.
- **Stocks ISA:** the rest goes here, within the ISA allowance.

**Done** records the moves. On payday you get a notification. All the amounts are changeable under the plan's Settings.

## Bank statement import

Months → **Import statement**. Pick a CSV (Nationwide, or most UK banks) or an OFX file. Each transaction is matched to a planned bill by name, amount and date. You then review the matches:

- Matched bills are ticked as paid. You can also set them to the amount that actually went out; the planned figure is kept and shown as a ▲/▼ difference.
- Anything not in your plan can be added as a one-off payment.
- Transactions are remembered, so importing an overlapping statement doesn't double up.
- When you confirm a match, the bank's description is learned for that payee.

## Profiles (separate budgets per person)

The planner can hold a separate budget for each person in the house: their own months, bills, debts, current account, savings, payslips and payday. Add people under **Settings → Profiles**. The main profile (the one that signs in with `APP_PASSWORD`) sees every profile and switches between them with the name button at the top of each page.

Give someone a password under Settings → Profiles and they can sign in themselves. They see only their own budget, and can add their own fingerprint. Each profile's password must be different, because the password is how the app knows who is signing in. Removing someone's sign-in ends their sessions.

- **Data:** the main budget stays in `budget.json`. Others are in `budget-<id>.json`, with backups in `backups/<id>/` and payslip PDFs in `payslips/<id>/`. The list of profiles and their password hashes is in `profiles.json`.
- **Reminders** go to the devices of everyone who can see that profile, titled with the profile's name if they see more than one.
- **Trading 212** connections belong to the profile they were added in.
- **Home Assistant** (solar and the energy bill) belongs to the main profile.
- **Claude:** every tool takes an optional `profile` (name or id). There's also `list_profiles`, `add_profile` and `rename_profile`. Passwords are only ever set in the app.

## Balances and payday transfers

Each unpaid payment in a month shows the estimated balance left after it: **Nationwide** (or whatever your current account is called) for bills paid from it, **T212** for ones paid from the Trading 212 spending account. The T212 figure doesn't include card spending.

Every payday from the next one on also gets the payday plan's transfers as payments: a top-up for the spending account, the Cash ISA while the emergency fund is short, and the Stocks ISA. They're worked out from the current account's lowest point before the following payday, minus the £1,200 buffer. They update as bills change until you tick them. Future spending-account top-ups allow for your card spending, worked out from the Trading 212 balances and deposits (money in minus the rise in value, less investment gains and planned bills). Until there are four weeks of balances it uses the median monthly deposit, or the fallback in the payday plan settings. `add_transfers: false` turns the transfer payments off.

## Weekly bills

Recurring bills can be weekly (e.g. the food shop every Thursday): they land on that weekday every week of each pay period, and count as 52 a year. Claude: `set_recurring_bill` with `frequency: weekly` and `weekday`.

## Weekends and bank holidays

Recurring bills that land on a weekend or UK bank holiday move to the next working day, and money in (other than salary on payday, which already moves to the working day before) arrives the working day before. Each recurring bill has an **If it falls on a weekend or bank holiday** option — choose **Same day** for anything that always comes out on its date, like many mortgages. Changing the option re-dates unpaid payments, moving them into the right pay period if they cross payday. Payments you've moved by hand are left alone.

## Energy bill estimate

If Home Assistant is connected (Settings → Home Assistant) and has the [Octopus Energy integration](https://github.com/BottlecapDave/HomeAssistant-OctopusEnergy), the planner reads each day's electricity and gas cost (standing charges included) and export earnings from its `…_accumulative_cost` sensors every hour, keeping about two years.

Each energy payment (payee `ENERGY` by default) is set to the bill for the statement period it pays: the last whole period that ended before the payment date (calendar months by default). A finished period is the actual usage. One that is still running is the usage so far plus the remaining days at the last fortnight's average. One that hasn't started uses the same dates last year. Open the payment to see the electricity / gas / export split.

Unpaid payments follow the estimate. If you type your own amount it is left alone; **Use the estimate** puts it back. Under **Energy bill** you can change the statement start day, whether export is taken off the bill, and which payee is the energy bill. Claude can read it with `get_energy_estimate` and change it with `set_energy_bill`.

## Overpayments, retirement, base-rate alerts, solar

- **What if I overpay?** On each debt with interest: an extra amount each month and/or a lump sum. It shows the new payoff date, how much sooner, the interest saved, and a comparison with investing the same money instead.
- **Retirement** (Savings page): pension pots projected to your retirement age in today's money. It shows the 25% tax-free lump sum, the income from drawdown and the State Pension (£12,548 a year in 2026/27). The assumptions are editable.
- **Base-rate alerts**: when the Bank of England changes Bank Rate you get a push notification with the new rate for each tracker debt and its estimated payment. It can be turned off under Reminders.
- **Solar payback** (Debts page): connect Home Assistant under Settings. Every hour the server reads each month's totals from Home Assistant's long-term statistics, back to the install date, so history fills itself in. It reads solar generated, exported, house consumption, grid import cost and export earnings; any sensor you leave blank comes from your Energy dashboard settings.
  - The saving is what the house used, at the standard tariff, minus what the grid actually cost after export payments. That counts the battery's cheap-rate charging too.
  - The standard tariff comes from Octopus's public API: Flexible Octopus, Direct Debit, for your region. The region is detected from the Octopus Energy integration. It follows the Ofgem price cap and updates by itself each quarter.

## Payslips: estimated vs verified

Salary payments start out **Estimated** (amber badge). On the **Pay** tab, use **Upload payslip** to add a PDF. It's read in your browser, the figures are filled in for you to check (with a live "adds up" check), and saving it:

- stores the PDF on your server (`payslips/` in the data volume)
- replaces that pay period's estimated salary with the real net pay, marked **✓ Payslip**
- adds it to the tax-year totals (6 Apr–5 Apr), compared with the calculator's estimate

Scanned or image-only PDFs have no text to read, so use **Enter manually** for those. Via the Claude connector you can also drop a payslip into a chat and ask Claude to record it (`record_payslip`).

## Reminders (phone notifications)

Settings → Reminders → **Turn on for this device**, then allow notifications. Do this once on each phone or computer you want reminders on.

- **Bills due today**, with **✓ Mark paid** and **Remind me tomorrow** buttons that work straight from the notification
- **Not ticked off the day after**: "Did Octopus Energy £80 go out?"
- **Payday**, with a nudge to upload your payslip
- **Sunday summary** of the week ahead

Reminders go out once a day at the time you choose (UK time). Push keys are generated on first run and stored in the data volume. **Android:** works in Chrome, installed or not. **iPhone:** Add to Home Screen first, then turn reminders on from the installed app (iOS 16.4+).

## Connect Claude (MCP)

The container also serves an MCP connector at `https://your-domain/mcp`, so you can ask Claude things like *"what's left over in March?"*, *"car insurance went up to £410"*, or *"tick off this month's mortgage"*.

1. Set `PUBLIC_URL` and `APP_PASSWORD` (Portainer env vars) and deploy. The site must be reachable over **HTTPS** from the internet.
2. In Claude, go to **Settings → Connectors → Add custom connector**. Name it *Budget Planner*, set the URL to `https://your-domain/mcp`, and leave the advanced OAuth fields empty.
3. Click **Connect**. A Budget Planner page opens. Enter your planner password and press **Allow access**.

That works on the web, desktop and mobile apps. Tools: summary, months, search, payslips, add/update/delete/tick-off payments, create months, recurring bills, payees & logos, debts, take-home calculator. Each change Claude makes is saved like any other edit (with a backup), and an open web app picks it up within about 20 seconds.

**Security:** the sign-in only accepts redirects to claude.ai / claude.com (add others with `OAUTH_REDIRECT_HOSTS`). Access tokens last 1 hour and refresh tokens 90 days. To cut off a connected app, delete its entry from `oauth-clients.json` in the data volume and restart.

**Claude Code / other clients:** set `MCP_TOKEN` and use a header, e.g.
`claude mcp add --transport http budget https://your-domain/mcp --header "Authorization: Bearer <MCP_TOKEN>"`

**If connecting fails** ("returned an error when connecting"), retry once, then check `docker logs budget-planner --tail 40`. Every connector request is logged with its result and the reason for any failure. No log lines at all for `/oauth/token` or `/mcp` means the requests never reached the app. That usually means Cloudflare's bot protection blocked Claude's servers: add a WAF rule that skips bot checks for paths starting `/oauth/`, `/mcp` and `/.well-known/`.

## Data & backups

- `budget.json` in the volume is the live data. Every save keeps the previous version in `backups/` in the volume (the last 50).
- Settings → Download JSON / Import JSON / Export as text (in your old text format).
- If you edit on two devices at once, the second save notices the conflict and reloads the latest copy rather than overwriting it.

## Env vars

| Var | Default | |
|---|---|---|
| `APP_PASSWORD` | *(none)* | Login password. **Set it.** Without it the site is open to anyone. |
| `SESSION_DAYS` | 30 | How long a login lasts |
| `MAX_BACKUPS` | 50 | Versions kept |
| `PUBLIC_URL` | *(from request)* | Your HTTPS address. Used in the connector's OAuth metadata |
| `MCP_TOKEN` | *(none)* | Optional static bearer token for MCP clients that can't do OAuth |
| `OAUTH_REDIRECT_HOSTS` | claude.ai,claude.com | Hosts allowed to receive sign-in codes |
| `PORT` | 1212 | Port inside the container |
