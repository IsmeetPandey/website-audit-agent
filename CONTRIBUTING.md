# Contributing

Thanks for looking. This is a small, explainable codebase — keep it that way.

## Setup

```bash
npm install
npm run dev    # http://localhost:3000 (demo mode needs no API key)
npm test       # Vitest suite
npm run eval   # regenerate evals/results.json
```

## Ground rules

- **Human approval is the product.** Nothing in this app may send messages. PRs adding a send endpoint will be declined; a test enforces this.
- **New checks** go in `lib/audit.ts` with a stable finding id, evidence from the actual page, and a hand-labelled fixture in `fixtures/` proving detection. Update the README rubric table.
- **Scores stay reproducible.** Every number in the README must be regenerable by a command in this repo (`npm test`, `npm run eval`).
- **Keep the guard strict.** Changes to `lib/url-guard.ts` need hostile-input tests in `tests/url-guard.test.ts`.
- Runtime dependencies stay minimal (Next.js + React). Justify any new one in the PR.
