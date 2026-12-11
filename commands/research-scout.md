---
description: Search for new papers and articles, or run configured Research Scout topics.
agent: research-scout
---

Run the Research Scout CLI with the user's arguments:

```bash
__RESEARCH_SCOUT_BIN__ $ARGUMENTS
```

Present the results: one short run summary, then items grouped by topic with
score, a link using the direct URL, source, date, and one-sentence summary.
If the run was ephemeral, state clearly that nothing was saved and mention
`--push`. If it reported errors, list them and suggest `research-scout doctor`.
