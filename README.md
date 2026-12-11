# Productivity

A unified home for productivity agents and skills. The first agent is
**Research Scout**: it finds new scientific papers and articles on configurable
topics, scores their relevance with an LLM rubric, and delivers them to Notion
and email — on a schedule or on demand.

## What it does

```
config/topics.yaml
      │
      ▼
┌─────────────┐   ┌────────────────────┐   ┌─────────────────┐
│ arXiv       │   │ lexical prefilter  │   │ Notion database │
│ Semantic S. │──▶│ LLM rubric 0–100   │──▶│ Email digest    │
│ RSS         │   │ SQLite dedup/state │   │ (only if new)   │
└─────────────┘   └────────────────────┘   └─────────────────┘
```

- **Sources**: arXiv, Semantic Scholar, and arbitrary RSS feeds.
- **Scoring**: a strict topical-relevance rubric (0–100) run by opencode, in
  batches of 20, at temperature 0. A cheap lexical prefilter avoids scoring
  obvious junk.
- **Freshness**: per-topic checkpoints with a one-day overlap for indexing lag;
  the checkpoint only advances when every source succeeded and no item failed
  scoring. Windows are clamped to 30 days so a dormant laptop cannot cause a
  flood.
- **Delivery**: one shared Notion database, plus a combined email digest when
  there are new items. Every item carries its direct URL.
- **Durability**: SQLite keeps a global delivery ledger, per-topic rejection
  hashes, an overflow delivery queue, and an email retry queue.

## Quick start

```bash
npm install
cp .env.example .env                       # fill in Notion + SMTP
cp config/topics.example.yaml config/topics.yaml
./install.sh --with-timer                  # agents, skill, command, systemd timer
research-scout doctor
```

Restart opencode so it picks up the agent, skill, and `/research-scout`
command. Then:

```bash
/research-scout "diffusion models for protein design" --since 14d
/research-scout --topic ai-agents --since 14d --push --email
/research-scout run --all --dry-run
```

## Notion setup

1. Create an internal integration at <https://www.notion.so/my-integrations>
   and copy its token into `NOTION_TOKEN`.
2. Create a database with these properties, then share it with the integration
   (Share → Invite → your integration). Put its ID in `NOTION_DATABASE_ID`
   (the 32-character ID in the database URL).

| Property  | Type         | Written by agent      |
| --------- | ------------ | --------------------- |
| Name      | Title        | yes                   |
| URL       | URL          | yes                   |
| Summary   | Rich text    | yes (≤400 chars)      |
| Relevance | Number       | yes (0–100)           |
| Topics    | Multi-select | yes                   |
| Source    | Select       | yes (arxiv / semantic-scholar / rss) |
| Published | Date         | yes when known        |
| Status    | Select       | yes (`New`)           |
| Authors   | Rich text    | yes when known (optional property) |
| Added     | Created time | Notion (optional)     |

The full abstract goes in the page body, not the `Summary` property.

### Notion-only mode

To start without email, set only `NOTION_TOKEN` and `NOTION_DATABASE_ID` in
`.env` and leave every `SMTP_*` / `EMAIL_*` value empty. `research-scout doctor`
reports SMTP as `SKIP`, scheduled runs log a single warning and skip the digest,
and everything else works normally. Add the email variables later to turn the
digest on.

## Configuration

`config/topics.yaml`:

```yaml
scoring:
  model: anthropic/claude-sonnet-4-6   # optional; overrides opencode default

topics:
  - slug: ai-agents                    # required, lowercase/dashes
    description: >                     # required, rubric target
      Research on LLM agents, tool use, planning, and evaluation.
    queries:                           # used by arXiv and Semantic Scholar
      - "LLM agents tool use"
      - "multi-agent planning"
    sources: [arxiv, semantic-scholar] # default depends on queries/feeds
    feeds: []                          # RSS/Atom URLs
    every_days: 3                      # cadence
    at: "07:00"                        # local time for the due check
    lookback_days: 7                   # first run window
    relevance_floor: 65                # below this = rejected (hash only)
    cap: 25                            # max Notion rows per topic per run
    language: en                       # summary language; per-topic override
```

Notes:

- A topic needs at least one `query` or `feed`.
- `rss` in `sources` requires at least one `feed`.
- Topics run independently; the timer ticks hourly and runs whatever is due.
- Free-text searches default to floor 50, lookback 7 days, cap 25.

## CLI

```text
research-scout "keywords" [--since 14d] [--push] [--email] [--floor 50]
research-scout --topic <slug> [--since 14d] [--push] [--email] [--backfill]
research-scout run [--scheduled] [--all] [--topic <slug>] [--dry-run] [--no-email]
research-scout doctor
research-scout forget --topic <slug> | --all
```

- Ephemeral searches (no `--push`) print ranked candidates and write nothing.
- `--since` is read-only with respect to checkpoints.
- `--backfill` is the deliberate way to reopen an older window.
- `--push` writes to Notion, records seen state, and advances the checkpoint
  (for `--topic` runs) when the run is clean.
- `--email` only matters with `--push`.
- `--json` returns machine-readable output.

Environment overrides: `RESEARCH_SCOUT_DB` (default `state/seen.db`),
`RESEARCH_SCOUT_CONFIG` (default `config/topics.yaml`),
`RESEARCH_SCOUT_OPENCODE_BIN`, and `RESEARCH_SCOUT_SCORING_MODEL`.

## Scheduling

`install.sh --with-timer` installs a systemd **user** timer that runs
`research-scout run --scheduled` hourly with `Persistent=true` (missed ticks run
after wake). The CLI decides which topics are due from `every_days` and `at`, so
cadence changes are config-only.

```bash
systemctl --user status research-scout.timer
journalctl --user -u research-scout.service -n 50
```

Cron fallback:

```cron
5 * * * * cd /path/to/productivity && node src/cli.ts run --scheduled >> /tmp/research-scout.log 2>&1
```

## State and resets

`state/seen.db` (gitignored) holds:

- `items` — global delivery ledger (identity, topics, Notion page id).
- `rejections` — minimal identity hashes for prefiltered/below-floor items, per
  topic. No abstracts or metadata are stored for these.
- `checkpoints` — per-topic last successful run.
- `pending_items` — overflow above the cap and failed Notion writes, with full
  payload so nothing is lost.
- `email_queue` — failed digests for retry.
- `deliveries` / `runs` — per-destination status and run logs.

Retuning a topic? `research-scout forget --topic <slug>` clears its rejection
hashes and checkpoint; the delivered ledger stays intact so nothing duplicates.

## Development

```bash
npm run typecheck
npm test
```

```
src/
  cli.ts              argument parsing and commands
  config.ts           .env + topics.yaml loading/validation
  db.ts               SQLite state (node:sqlite, no native deps)
  pipeline.ts         orchestration, checkpoints, caps, delivery
  sources/            arXiv, Semantic Scholar, RSS
  scoring/            prefilter, opencode provider, batching
  delivery/           Notion, SMTP digest
  doctor.ts           environment/schema/source checks
agents/               opencode agent + hidden scorer
skills/               opencode skill
commands/             /research-scout command template
systemd/              timer + service templates
```

Tests use mocked HTTP/providers; `research-scout doctor` is the only live-API
path.

## Security

- `.env` is gitignored. It holds the Notion token, SMTP credentials, and
  optional API keys.
- The scoring agent is hidden, tool-less, and JSON-only; it cannot read files or
  run commands.
- The Research Scout agent can only run `research-scout` without asking.
- The Notion integration only sees databases you explicitly share with it.
