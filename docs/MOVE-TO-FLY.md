# Moving the lead router to Fly.io

The lead router can now run on Replit (as today) or on Fly.io (app `ce-web-leads`, region `sjc`) from the same code. Nothing here changes Replit: it keeps running and publishing as before until you stop it in the cutover below.

## What the code needs on Fly

| Setting | Secret? | Used for | On Replit today |
|---|---|---|---|
| `DATABASE_URL` | yes | pending leads, assignment log, Manhattan rotation counter, error log (`db.js`) | set by Replit |
| `HUBSPOT_ACCESS_TOKEN` | yes | HubSpot API, called directly at `https://api.hubapi.com` | not set: the Replit HubSpot connector is used |
| `RESEND_API_KEY` | yes | every email (`notifications.js`, `error-monitor.js`) | not set: the key is fetched from the Replit Resend connector |
| `QUO_API_KEY` | yes | SMS to experts (`sms.js`) | Replit secret |
| `QUO_FROM_NUMBER` | no | the Quo phone-number id SMS are sent from | `.replit` `[userenv.shared]` |
| `ANTHROPIC_API_KEY` | yes | optional: AI routing fallback, personal notes, error-report summary | Replit secret, if set |
| `LEAD_ROUTER_JOBS_PAUSED` | no | `true` stops the 5-minute expired-lead sweep and the 9 am / 5 pm error report on that copy; webhooks still work | unset (jobs run) |

`PORT` and `NODE_ENV` are in `fly.toml`. Do not set `HUBSPOT_ACCESS_TOKEN` or `RESEND_API_KEY` on Replit unless you mean Replit to stop using the connectors too.

The HubSpot token must be a private-app token in portal 50530609 with the scopes the connector has today: contacts read/write, deals read/write, custom objects read/write (Households `2-53610744`, Children `2-50911061`), owners read, and associations. The Resend key needs send access for `connections.campexpert.com`.

At startup the log prints one line such as `[startup] host=fly (ce-web-leads, sjc); HubSpot via HUBSPOT_ACCESS_TOKEN; Resend via RESEND_API_KEY; background jobs on`. Names only, never values.

## Where Postgres lives

The code only reads `DATABASE_URL` (`db.js`) and creates its tables itself at startup (`initDatabase`). `replit.md` and `SYSTEM-DOCUMENTATION.md` say "Replit PostgreSQL", and `.replit` loads the `postgresql-16` module, so the database is most likely the one Replit provisioned. `supabase-schema.sql` is left over from an earlier Supabase setup; nothing imports it.

You cannot tell from the code which it is. To check, without pasting the value anywhere:

1. Replit, this Repl, **Secrets** (or the **Database** tool): look at the host part of `DATABASE_URL` (between `@` and the next `:` or `/`).
2. Host `helium` or `localhost`: Replit-internal, reachable only inside Replit. It must be copied (below).
3. Host ending `neon.tech` and the Database tool shows it as Replit's own database: reachable from Fly, but owned by Replit's account and tied to this Repl. Copy it to a database you own before stopping Replit.
4. Host ending `supabase.co` / `pooler.supabase.com`, or a Neon project in your own Neon account: external, Fly can use the same string as is. Skip the copy.

Copy (only for 2 or 3), from a machine that can reach both, with Replit's jobs paused (step 3 of the cutover) so the counter does not move:

```sh
pg_dump --no-owner --no-acl "$OLD_DATABASE_URL" > leads.sql
psql "$NEW_DATABASE_URL" -v ON_ERROR_STOP=1 -f leads.sql
psql "$NEW_DATABASE_URL" -c "select counter from manhattan_rotation"   # same number as the old one
```

What matters in the data: `manhattan_rotation.counter` (the 2:1 Wendy:Allison rotation), `assignment_log` (history), `pending_leads` (short forms still waiting for their detailed form), `error_log`.

## Addresses to repoint after cutover

- **Webflow form webhooks** (Webflow, Site settings, Forms / Integrations, or the form's webhook settings): the lead forms post to `https://<replit host>/api/webhook/webflow-lead`, the internal forms to `/api/webhook/webflow-internal`. Change the host to `https://ce-web-leads.fly.dev` (or your custom domain) and republish the Webflow site if the URL is in page code.
- **HubSpot card allow-list, Resend webhook, HubSpot workflow webhook:** none for this app (it receives no Resend or HubSpot webhooks and has no HubSpot card).
- **Placement Workspace `*_API_URL` settings:** none point at the lead router.
- CORS allows only `campexperts.com`, `www.campexperts.com` and `campexperts.webflow.io`; that does not depend on the host.

## One-time setup (owner)

1. `fly apps create ce-web-leads` (org of your choice).
2. `fly secrets set -a ce-web-leads --stage DATABASE_URL=... HUBSPOT_ACCESS_TOKEN=... RESEND_API_KEY=... QUO_API_KEY=... QUO_FROM_NUMBER=... LEAD_ROUTER_JOBS_PAUSED=true` (add `ANTHROPIC_API_KEY` if Replit has it). `--stage` stores them without starting anything.
3. GitHub, this repository, Settings: secret `FLY_API_TOKEN` = output of `fly tokens create deploy -a ce-web-leads`. Variable `FLY_DEPLOY_ENABLED` stays unset until the cutover is finished.

Note: this repository's default branch is named `claude/lead-routing-engine-dqjlR`. The workflows use that name; if you ever rename the branch, change `branches:` in `.github/workflows/test.yml` and `deploy-fly.yml`.

## Cutover (each step has its own way back)

Two copies may run at once only while one of them has `LEAD_ROUTER_JOBS_PAUSED=true`; otherwise both would sweep the same expired lead and send the family two follow-up emails.

1. **First deploy, jobs paused.** `fly deploy --ha=false` from a checkout of the default branch. Check `fly status` (one machine, checks passing) and `fly logs` (the startup line says `host=fly`, `background jobs PAUSED`).
   Back: `fly scale count 0 -a ce-web-leads`. Replit is untouched.
2. **Smoke test on Fly** without HubSpot writes: `curl https://ce-web-leads.fly.dev/healthz`, then `POST /api/test-routing` with a fictional ZIP to see the routing answer.
   Back: as step 1.
3. **Database.** If it must be copied (see above): on Replit add the secret `LEAD_ROUTER_JOBS_PAUSED=true` and republish, then dump and restore, then `fly secrets set DATABASE_URL=<new>`. If it is external, Fly already shares it.
   Back: remove `LEAD_ROUTER_JOBS_PAUSED` on Replit and republish; Replit still owns the old database.
4. **Repoint the Webflow webhooks** to the Fly host. Submit one test form with fictional details and an address you own; check `fly logs` and the HubSpot record, then clean the test record up in HubSpot.
   Back: point the webhooks at the Replit host again. Leads that reached Fly are in the shared (or copied) database and HubSpot.
5. **Stop Replit.** In Replit, Deployments, shut the deployment down (keep the Repl).
   Back: Republish on Replit (with its jobs paused while Fly's are on).
6. **Turn Fly's jobs on.** `fly secrets unset -a ce-web-leads LEAD_ROUTER_JOBS_PAUSED`. The log line says `background jobs on`; within 5 minutes the sweep runs (`[cleanup]` lines only if a lead expired).
   Back: `fly secrets set LEAD_ROUTER_JOBS_PAUSED=true`, then step 5's way back.
7. **Deploy on merge.** Set the repository variable `FLY_DEPLOY_ENABLED=true`. From then on, every push to the default branch that passes Test deploys to Fly.
   Back: delete the variable (or set it to anything else); nothing deploys.

Never `fly scale count 2`, and never use the `bluegreen` deploy strategy: the sweep and the error report run inside the server, so two machines would double them.
