---
name: hotswap-deploy
description: Deploy or release the current project the way its own documentation says, and verify it. Never guesses a procedure: asks when none is documented or the target is ambiguous. Use when Hot Swap's "Deploy" button sends you, or when asked to deploy, publish or release a project.
---

# Deploy

Hot Swap started you from its "Deploy" button, so the user has asked for this project to be deployed now. That is permission for the project's own deploy procedure, and for nothing beyond it.

Report through Hot Swap: `{cli} log --tried "…" --outcome "…" --next "…"` at the end, `{cli} ask "…"` for a question (then stop and wait).

## Steps

1. **Find the procedure.** Look, in this order, for how this project deploys: `CLAUDE.md` / `AGENTS.md` (a Deploy, Release or Publish section; rules such as "only when asked"), `README`, `plan/decisions/`, scripts (`tools/`, `scripts/`, `deploy*`, `publish*`, `release*`), a `Makefile` target, `package.json` scripts, CI workflows that deploy (`.github/workflows`). Use what the project says, exactly.
2. **Decide if it is clear.** It is clear when there is one documented procedure for one target. If there is none, if there are several targets (staging, production, another machine) and the project doesn't say which this button means, if it needs credentials or access you don't have, or if it would do something the docs don't describe: `{cli} ask` with the options, and stop. Never invent commands, hosts, paths or targets.
3. **Check the preconditions the procedure names:** a clean tree or a committed state (if the project wants a commit first, say "run Commit all first" in your log instead of committing on your own), the branch, passing tests, a built front end. If one isn't met and the procedure doesn't say what to do, ask.
4. **Run it,** and read what it prints. Run exactly the documented commands; no extra flags that change what gets deployed, no shortcuts around a check.
5. **Verify.** Use the check the project describes (the version the server reports, a health URL, a release listing, a CI run). If there isn't one, say that the deploy ran but wasn't verified.

## Never

- Force-push, delete branches, tags or releases, drop or migrate a database, or change infrastructure the procedure doesn't mention.
- Touch a machine, server or service the project doesn't name as its own.
- Commit or push as a side effect, unless the documented procedure itself does.
- Retry a failing deploy more than once; say what failed.
- Print secrets from the output into the log.

## The log

`--tried`: the procedure you followed (which doc or script) and the target. `--outcome`: what was deployed (version or id), where, and what verified it, or what failed with the key line of output. `--next`: how to roll back if the project says how, and anything left for the user.
