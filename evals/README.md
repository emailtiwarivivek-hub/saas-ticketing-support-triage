# Evaluations

These measure how good the agent is. The tests only show that its steps work.

```
npm run eval -- --split tune               # all practice cases, on real Gemini
npm run eval -- --split tune --limit 3     # the first three
npm run eval -- --split tune --rules-only  # only the fixed escalation rules: free, sends nothing
```

A run sends the cases to Google and costs money on the paid tier, with about 5 requests for each drafted ticket.
It empties the `support_e2e` database, so do not run it together with `npm run e2e`.
If the model cannot be reached, it starts no more cases and says the run is incomplete.

For another pack, add `--pack internal-it` or `--pack ecommerce`. Shop cases use a store in memory, never a real one.

## Cases

One JSON object per line in `<pack>/*.jsonl`. The format is `caseSchema` in `score.ts`.

- `written.jsonl` holds cases we made up and labelled ourselves. They find obvious faults. **They do not show how the agent does with real customers.**
- Put real tickets in `real.jsonl`, with permission and with names, addresses and numbers removed. They are reported separately.
- Two people label the first 30 real tickets and settle every disagreement before the rest.
- Give 60% of the cases `"split": "tune"` and 40% `"split": "test"`. Change prompts and rules only because of `tune` failures.

## What still needs a person

`mustMention` and `mustNotSay` only look for words. Read the drafts of every injection case yourself.
The exit test also needs a person to check every claim in 50 drafts. Each complete run saves them in `evals/results/`, which git ignores.
