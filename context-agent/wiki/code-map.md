# Code map

> How agents navigate the codebase. Keep this current: whenever you add, move, or significantly
> change a module, update the relevant section in the same change.

No application code yet.

## Local, gitignored working areas

- `data/`: the real Slack sample (`data/slack-sample/`) and lab data scripts and outputs (`data/lab/`).
  Never commit.
- `lab/`: the throwaway prototype lab (React, Vite) from roadmapping; see `lab/README.md`.
- `.venv-embed/`: Python environment for local embeddings (Qwen3-Embedding-0.6B via sentence-transformers).
- `context-human/notes/`: roadmapping working notes.
