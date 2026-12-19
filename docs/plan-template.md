# Unified project records (`plan/`)

Use a `plan/` folder to keep a project's backlog, progress log, and decisions in Git. An
`Active phase:` line sets the current phase explicitly. A flat checklist in a supported file
also works. Phases, IDs, a progress log, and decision records are optional.

In projects you own, Hot Swap updates checklist lines when you add, edit, move, start, review,
or complete cards. You can also change phase headings from the board. External project
checklists are read-only in Hot Swap, and their items can still be queued.

```
plan/
  PLAN.md          phases + checklists (the backlog)
  PROGRESS.md      session log, newest first, with handoffs
  decisions/       one file per decision: 0001-short-name.md
```

## plan/PLAN.md

```markdown
# <Project> plan

One or two lines on what the project is.

Active phase: **Phase 1: Board view**
Objective: drag a cartridge to the console and keep it after a restart

## Phase 0: Setup

Done when: `cargo test` passes on a fresh clone.

- [x] A1 Cargo workspace
- [x] A2 CI

## Phase 1: Board view

Done when: all project folders show as cartridges and the layout survives a restart.

- [ ] (doing) B1 Three.js board
- [ ] (blocked: needs the Blender model) B2 cartridge mesh
- [ ] (review) B3 Tidy button
- [ ] B4 search
- [ ] Hide folders that aren't projects

Known gaps:
- Notes that aren't tasks go in plain bullets like these. Hot Swap ignores them.
```

- **Active phase:** names the current `##` phase (a prefix is enough: `Phase 1`). Without it,
  Hot Swap takes the first phase that still has open items. `Current milestone:` also works.
  Once the named phase has no open items, the next phase after it that has some counts as
  active (the line stays as written). On desktop, right-click a phase tab to set the active phase.
- **Objective:** optional one line: what "done for now" looks like.
- **Phases** are the `##` headings that contain checklist items, or a `Done when:` line (so a
  new phase shows before it has cards). Name them however you like (`Phase 2: …`, `M3 …`,
  `Layouts + tap dance`). `Done when:` under a heading is that phase's completion condition.
  Right-click a phase tab in Hot Swap to rename it, add one after it, or remove it: an empty
  phase is deleted, and one whose cards are all done is archived (` (archived)` on its heading:
  kept in the file, shown only on the kanban's Archived tab, where Restore takes the suffix off
  again). Card ids never change for that.
- **Items** are `- [ ]` / `- [x]` lines. Write a status tag in parentheses after the checkbox.

  | Line | Status |
  |---|---|
  | `- [ ] title` | To do |
  | `- [ ] (doing) title` | Running (Start sets it) |
  | `- [ ] (blocked: reason) title` | Blocked (a red tag on the card) |
  | `- [ ] (review) title` | Review (the agent's handoff sets it) |
  | `- [x] title` | Done |

  Hot Swap's kanban columns are To do · Queued · Running · Review · Done. Queued isn't a
  status in the file. Hot Swap stores the ordered queue in its app data.

- **Ids:** an optional `A1` / `B12` / `M0` token at the start of the title is the item's
  stable id. Without one, the id is a hash of the title, so it survives status changes and
  reordering but not rewording. The letter is the phase's, in order: A for the first phase,
  B for the second, and so on (a phase whose cards already share a letter keeps it). Moving a
  card to another phase in Hot Swap gives it that phase's next id (`E13` → `D23`), and its
  sub-items follow (`E9a` → `D23a`). A new card added on a phone goes into the phase selected
  in the project view.
- Checklists inside ``` code blocks are ignored.

## plan/PROGRESS.md

```markdown
# Progress log

Newest first. One entry per session.

## 2026-12-14: Kanban writes

- Tried: X. Result: failed, because Y (commit abc123).
- Changed: Z instead. Verified: tests pass, checked in the app.
- Not yet verified: ...

### Handoff

- State, what's open with the user, the next step, rules that still hold.
```

- One `## YYYY-MM-DD: title` section per session, newest at the top. Never rewrite old
  entries: a later fix is a new entry, so failed attempts stay visible.
- `### Handoff` marks an entry written for whoever picks the project up next. Hot Swap shows
  the latest entry on the project's panel.

## plan/decisions/NNNN-name.md

```markdown
# 0002: Input engine behind a trait

**Status:** accepted, 2026-10-27

**Decision:** …

**Why:** …
```

## Older layouts Hot Swap still reads

So nothing has to move at once: `PLAN.md`, `TASKS.md`, `TODO.md`, `ROADMAP.md`, `STATUS.md`,
`docs/status.md`, `docs/PLAN.md` (checklists); `PROGRESS.md`, `docs/log.md`, `CHANGELOG.md`
(log); `docs/decisions/`, `docs/decisions.md`; `Next target:` / `Active checkpoint:` in
`AGENTS.md` / `CLAUDE.md`.
