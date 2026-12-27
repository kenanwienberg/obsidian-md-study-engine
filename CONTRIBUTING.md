# Contributing to Mockdown Exams

Thanks for helping. Bug reports, ideas and pull requests are welcome.

## Before you start

- Mockdown Exams helps students practise realistically with AI feedback in the last one or two weeks before an exam. It is not a flashcard or long-term spaced-repetition app, and it should stay lightweight.
- The Markdown file format (sets, sessions, reviews) must stay compatible. A change must not break files written by earlier versions. `FORMAT.md` in the plugin and the format section of the README describe it.
- For bigger changes, open an issue first so we can agree on the direction.

## Reporting bugs

Open an [issue](https://github.com/kenanwienberg/obsidian-md-study-engine/issues) with your Obsidian version, the plugin version, your platform (desktop or mobile) and the steps to reproduce. If a set or session file is involved, attach a small example with private content removed.

## Development

```bash
npm install
npm run lint
npm test
npm run build
```

- `npm run dev` rebuilds `main.js` on every change. Copy or link `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/md-study-engine/` of a test vault.
- `src/cli/` holds the agent validator (`validate.cjs`), a standalone Node.js program. Code under `src/` outside of `src/cli/` runs inside Obsidian on desktop and mobile: use only the Obsidian API there, no Node.js or Electron modules.
- Add or update tests in `tests/` (Vitest, `happy-dom` for UI code) for every behaviour change.

## Pull requests

- Branch from `dev` and open the pull request against `dev`. `main` only holds released code.
- Keep a pull request focused on one change and describe what it changes for the user.
- CI runs lint, type checks, tests and the build. It must pass before merging.
