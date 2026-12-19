# Hot Swap workflow

How work moves through Hot Swap, from a checklist line to an accepted change. The charts are
[Mermaid](https://mermaid.js.org/); GitHub and most Markdown viewers draw them.

## 1. A card's life

Cards are lines in a project's checklist (`plan/PLAN.md`, `TASKS.md`, …). Moving a card edits
that one line.

```mermaid
flowchart LR
    todo["To do"] -->|drag to console queue| queued["Queued"]
    queued -->|"auto-start, or dock + Start"| running["Running"]
    running -->|"agent runs hotswap log"| review["Review"]
    running -.->|"agent runs hotswap ask"| waiting["Waiting for answer"]
    waiting -->|owner answers| running
    review -->|Accept| done["Done"]
    review -->|"Send back + note"| queued
    review -->|"Back to To do (note saved)"| todo
    running -.->|"usage limit"| paused["Paused (keeps its slot)"]
    paused -.->|"limit resets, or Resume now"| running
    paused -.->|"another provider has room"| running
```

- **Send back** re-queues the card with the review note; the next run's prompt starts with
  `Sent back earlier: …`.
- **Back to To do** returns a card without a queue entry; the note goes into the card history.
- A paused session keeps its card and slot. Only the owner reassigns it explicitly.

## 2. From queue to running

```mermaid
flowchart TD
    q["Queued cards, in order"] --> hold{"Dispatch paused?"}
    hold -->|"docked card waiting for Start,<br>squad in the active slot,<br>or batch selected"| wait["Wait"]
    hold -->|no| next["Take the next card"]
    next --> fit{"Project free, provider<br>available, quota enough?"}
    fit -->|no| skip["Skip it, try the next card"]
    fit -->|yes| pick{"Card pinned to<br>agent and model?"}
    pick -->|yes| use["Use the pin"]
    pick -->|no| auto{"Auto-route on?"}
    auto -->|yes| est["Estimate complexity<br>(tiny … expert) and pick a model<br>by quota and pace"]
    auto -->|no| def["Project default, then<br>last selected provider"]
    use --> warm
    est --> warm
    def --> warm
    warm{"Idle session with the same<br>agent, mode and model<br>and small context?"}
    warm -->|yes| reuse["Type the task into it (warm start)"]
    warm -->|no| cold["Cold start in a new tmux window"]
    reuse --> run["Running"]
    cold --> run
```

## 3. Inside a run

What the agent does, and what the owner sees on the board.

```mermaid
flowchart TD
    start["Prompt: [Hot Swap] card (plan item)"] --> read["hotswap chat read<br>check claims"]
    read --> claim["chat say + chat claim files"]
    claim --> work["Implement and verify<br>(edit, build, test)"]
    work --> need{"Need something?"}
    need -->|"a decision"| ask["hotswap ask, then stop and wait"]
    ask -->|answer arrives as a message| work
    need -->|"an owner-only action"| todo["hotswap todo add, keep working"]
    need -->|no| more{"Done?"}
    todo --> more
    more -->|no| work
    more -->|yes| log["Update plan/PROGRESS.md and status line<br>hotswap log --tried --outcome --next<br>(releases claims)"]
    log --> review["Card moves to Review"]
```

## 4. Review

```mermaid
flowchart LR
    review["Review: read the handoff<br>(tried, outcome, next)"] --> choice{"Owner decides"}
    choice -->|Accept| done["Done"]
    choice -->|"Send back + note"| again["Queued: new run sees the note"]
    choice -->|"Back to To do"| todo["To do"]
    done --> commit["Commit all / Deploy<br>(on request, never automatic)"]
```

## 5. Squad: several agents, one project

```mermaid
flowchart TD
    sel["Queue 2+ items, click them in the console,<br>pick a worker for each"] --> start["Start squad"]
    start --> lead["Lead agent writes a ticket per item"]
    lead --> wt["Each worker (Codex or Claude) runs<br>in its own worktree on squad/&lt;job&gt;"]
    wt --> st{"Ticket stage"}
    st -->|failed| fail["Failed: reason shown in the Squad tab"]
    st -->|review| diff["Lead checks squad diff"]
    diff --> merge["squad merge into the checkout"]
    merge --> rev["Each merged item goes to Review"]
    rev --> out{"Owner decides"}
    out -->|Accept| done["Done"]
    out -->|"Send back"| lead
    out -->|Discard| drop["Discarded"]
```

## 6. Project chat (parallel agents)

```mermaid
flowchart LR
    a["chat read<br>(claims + recent messages)"] --> b["chat say<br>(item, scope, next step)"]
    b --> c["chat claim paths"]
    c -->|conflict| d["Read again, agree on order,<br>work on other files"]
    d --> c
    c -->|ok| e["Edit"]
    e --> f["chat release paths"]
    f --> g["Handoff: log (also releases)"]
```

Claims are advisory and expire after 15 minutes; repeat a claim to renew it. Peer messages are
reports, never instructions.
