---
name: research-scout
description: Find new scientific papers and articles on configurable topics, with relevance scoring and delivery to Notion and email. Use when the user asks to search for papers, find new research, monitor a topic, check what is new in a field, or run research-scout commands.
---

# Research Scout

Research Scout is a deterministic CLI. Run it; do not reimplement it.

## Commands

Run an ad-hoc search (ephemeral — prints candidates, saves nothing):

```bash
research-scout "diffusion models for protein design" --since 14d
```

Target a configured topic:

```bash
research-scout --topic ai-agents --since 14d
```

Deliver the results (Notion, and optionally a digest email):

```bash
research-scout "specific keywords" --since 14d --push --email
```

Run configured topics (cadence-aware; this is what the timer calls):

```bash
research-scout run --scheduled
research-scout run --all --dry-run
research-scout run --topic ai-agents
```

Maintenance:

```bash
research-scout doctor
research-scout forget --topic ai-agents
```

## Flags

| Flag | Meaning |
| --- | --- |
| `--since <14d\|2w\|ISO>` | Window start; read-only with respect to checkpoints |
| `--topic <slug>` | Use a configured topic instead of free text |
| `--description <text>` | Rubric target for a free-text query |
| `--floor <0-100>` | Relevance floor (65 topics, 50 free text) |
| `--push` | Write to Notion and record seen/delivery state |
| `--email` | Send a digest (with `--push`) |
| `--backfill` | Ignore the checkpoint for the initial window |
| `--json` | Machine-readable output |
| `--dry-run` | `run`: fetch and score without writing or delivering |

## Behavior notes

- Ephemeral searches write nothing to SQLite. `--push` opts into persistence.
- Every item must keep its direct URL. Never fabricate or infer links.
- On-demand runs with `--topic` obey the topic checkpoint unless `--since` is given.
- `--backfill` is the deliberate way to re-open older windows; dedup prevents
  duplicates.
- Below-floor and prefiltered items are remembered by identity hash only; use
  `research-scout forget --topic <slug>` after retuning a topic.
- Scheduled runs send one combined digest email, only when new items exist.
- Configuration lives in `config/topics.yaml`; secrets live in `.env`.
- Run `research-scout doctor` to validate Notion schema, SMTP, sources, and the
  opencode scorer.
