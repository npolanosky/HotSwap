# Hot Swap (fork) plan

the owner's fork of Seglectic/HotSwap (`origin` = npolanosky/HotSwap, `upstream` = Seglectic/HotSwap),
run as a website on <machine> at <server-url>. Fork-only files: `plan/`, `CLAUDE.md`
(leave them out of upstream PRs). Working branch: `web-server`.

Active phase: **scheduler**
Objective: racks feel finished, the desktop build is proven, and the fork's work is in upstreamable PRs

## Phase A: Web server (archived)

Done when: Hot Swap runs as a website behind Caddy with sign-in, terminals and self-updates.

- [x] A1 hotswap-web: the desktop commands over HTTP + WebSockets (web/, commands.rs shared via include!)
- [x] A2 Token sign-in, same-origin checks, terminals over WebSocket
- [x] A3 Install outside the repo + systemd user service (tools/web/install.sh)
- [x] A4 Releases + updater (tools/web/publish.sh, Settings › About › Server)
- [x] A5 Caddy name <server-host> (names.conf + `names apply`)
- [x] A6 Restart server button
- [x] A7 Fix: squad watchdog's `kill -KILL -<pid>` killed every user process (procps-ng 4.0.4)

## Phase B: Groups (2D) (archived)

Done when: folders can be groups/subgroups and the board shows them as areas.

- [x] B1 Core: ProjectMeta.group, scan of group contents, Card.parent / is_group, key_for
- [x] B2 set_group command + right-click Make it a group / subgroup / Ungroup
- [x] B3 Floor areas with name tabs, nested subgroups, colours, Tidy packs groups (groups.js)

## Phase C: Groups (3D racks)

Done when: groups show as display racks with slots, physics off-rack, and a setting to switch.

- [x] C1 Rack model, procedural (rack.js)
- [x] C2 Rack board integration: slots, pull out / put back, rack drag, Tidy, persistence (racks.js)
- [x] C3 Setting: Groups as Racks / Floor areas (Settings › Appearance › Board)
- [x] C4 Racks collide and fall over when tidying.
- [x] C5 cannot drag empty groups; empty groups overlap other groups on Tidy
- [x] C6 Draft 3 new alternate options for storage of groups of project cartridges.
- [x] C7 option to size group racks/shelves/etc based on only cartridges visible in current time filter/hide status or to keep cases full size
- [x] C8 fix default camera angle rotation and tilt settings in Appearance menu. They are literally spinning right now.

## General Functional Changes

Done when: the open items below are done or consciously dropped.

- [x] D2 Rack shadows are large and very dark on the dark table: soften or limit them
- [x] D1 Racks collide with each other (a rack dropped on another overlaps it today)
- [x] D3 Tidy help text still says "flat on the table" (keys.js / tutorial): mention racks
- [x] D4 Prove the desktop (Tauri) build: CI only runs on push to main / PRs, so open a PR (fork main or upstream) and get CI green
- [x] D8 New project inside a group (New project… on a group's menu creates `<group>/<name>`)
- [x] D24 build simple mobile view - group/project list and board as main interface
- [x] D9 Rename / move for group folders (rename is refused for groups today)
- [x] D10 Empty <projects>/HotSwap folder shows as a project: delete it or hide it (checked 2026-12-18: the folder no longer exists)
- [x] D11 Rack labels and cartridge labels both seem to have z-fighting issues
- [x] D12 rack cartridge dragging issue - When dragging a cartridge on a multi row rack, it will sometimes snap the rack to one fewer row while the card is hovering and then snap back afterwards when it is dropped. It should keep the number of rows unless a cartridge is hidden or created
- [x] D13 add keybind to hide shelves and just keep the groups on their 2d rectangular boxes
- [x] D14 add keybind to hide groups entirely and let the project folder/cartridges intermingle without groups
- [x] D15 allow right click on a board card to add long/rich description, and select desired LLM provider and model for that task
- [x] D16 add notification icon in top bar of webapp to indicate when a new update is ready without needing to go into the settings menu
- [x] D17 Push new webserver release
- [x] D18 pressing "new agent" on a card opens it in the first tmux pane, not in a free one or a new split as intended. Investigate and resolve.
- [x] D19 allow dragging "done" items back to review if there's a problem located later with them that needs further work. keep linked with previous work for best preservation of context.
- [x] D20 Project level behaviors - project level instructions and llm provider/model settings, max number of agents, etc
- [x] D21 expanded ollama settings - allow manual server URL/IP&port entry
- [x] D22 grouping improvements
- [x] D23 check todo items are up to date and not redundant/already completed
- [x] D25 Isolate a group (from D22): double-click a group's rectangle or shelf title to open it alone: shelf hidden, carts flat as last left there, surroundings pushed away and blurred; click outside or Esc to go up a level
- [x] D26 Shelf drops (from D22): the upper-centre 'stack' drop, and the lift animation of neighbours while a cart hovers a drop spot
- [x] D27 option to show only projects active in the last X time
- [x] D28 file browser for adding projects outside of the main directory. Also use file browser in settings for selecting main project directory instead of only being able to enter the path in text.
- [x] D29 bug: project directories don't seem to work as the main project if the directory name contains spaces. Putting it all in quotes also fails.
- [x] D30 On console section and in Running tab, support multiple cards as "active" simultaneously. Currently only shows 1 for some reason.
- [x] D31 update server with recent batch of updates including uncommitted changes
- [x] D32 Claude usage rate indicator
- [x] D33 cartridge and rack physics do not match when dragging a rack. adjust rack physics to match card physics feel, and lock cards to rack when it's being dragged. Allow racks to collide with each other like cards do, and make all the cards slide around on rack to rack collisions.
- [x] D34 When writing feedback to a review card, every few seconds it shrinks the text box back down if it were previously resized and it loses focus so I have to click into it again before continuing to type.
- [x] D35 hotswap agents can get stuck in certain cases and hold up queue.
- [x] D36 Add Decisions column between Running and Review, to show anything specifically waiting on the user to make a decision. use existing decision/answers flow for this, just shows it easily on the board page instead of on the home screen. Review items with decisions go here, other review items stay same
- [x] D37 commit and push update to server after D33 complete
- [x] D38 Review repo for sensitive information, then push to fork main on github
- [x] D39 check if hotswap can hit ollama at the Herd URL (https://<herd-host>) without the port number or if it needs it. verify url handling for local LLM works as intended. Add Test Connection button for local sources.
- [x] D40 Clicking HotSwap title in top left should take user to main home screen
- [x] D41 Add buttons on the Board page to the right of History and Terminal for "commit all" and "deploy", which are off by default but can be toggled on in project settings. These run skills for the related task. write and install skills too.
- [x] D42 tmux terminal not copying to local clipboard when text is drag-selected or ctrl/cmd+c
- [x] D43 Ollama seemingly not working right - Check notes
- [x] D44 If a card is moved from Done back to another status, allow also dragging it back to Done in case it was a mistake or is no longer needed.
- [x] D45 extensive mobile UI expansion
- [x] D46 when date filter is on, tidy/sort should pack shelves and projects based on what's visible, and ignore what is not visible
- [x] D47 shelf collisions seem to not actually track shelves, but instead track mouse? improve this, make sure collisions and physics are real and not making assumptions.
- [x] D48 allow shelves to rotate or even topple over during collisions
- [x] D49 shelf grid size interface should tell you how many cards are currently in it and make sure you have at least that many slots available. should also be a graphical representation with mouse over effects, rather than just the numbers
- [x] D50 research how to pause agents when approaching limit (2-3% remaining) and auto resume
- [x] D51 Codex model list not populating
- [x] D52 On review, if a note is added but I press Accept not Send Back, just save that note with the card for future reference instead of discarding it
- [x] D53 When trying to run card tasks with OpenAI, tasks never start. Check logs and code to find cause
- [x] D54 The New Agent button doesn't seem to work how it should - It's seemingly not grabbing an open/idle tmux window and it's not spawning new ones. seems to just step on top of other ones sometimes. Check on code and on tmux settings to ensure this is all working properly
- [x] D55 Change the Deploy button to implicitly commit + deploy since it cannot deploy when dirty/uncommited
- [x] D56 add toggle next to Limit Guard info in usage bar
- [x] D57 claude usage bar sometimes fails to read and shows 100% when it's actually in an error state
- [x] D58 Tasks sometimes do not respect their provider and model. Queued tasks do not autostart, even if they are for a model that's not currently active and there's a free session or a session could be created
- [x] D59 add button next to deploy for "add all to queue". This should run a lightweight agent to set the order of operations so tasks do not step on each other, including what needs to run in sequence and what can run in parallel with several agents.
- [x] D60 add a simple IRC server so agents working on project can talk with each other and work out shared problems or deconflict when changes may touch the same files. There should be one channel per project.
- [x] D61 add "working" indictor in top bar for each provider. I want to easily see what's idle, running, or errored
- [x] D62 run a lightweight 'classifier' agent on any queued tasks so that we can add an auto-router as an option
- [x] D63 add an "unstick" button in the settings to have a lightweight agent check on any open sessions and see how progress is going, if anything is idle/orphaned/stuck and attempt to unstick or reconcile it
- [x] D65 Allow agents to create to-do items for things only the project owner can do or research; These are separate from decision items. Should show up towards the bottom of the todo list in the appropriate phase group, with a horizontal separator to demarcate user vs agent todos
- [x] D66 add multi-user support
- [x] D67 When clicking a specific pane linked from a session, pane should open as an expanded/fullscreen window or a virtual terminal (showing contents of that tmux session but in a web console that's easy to read and just showing requested session)
- [x] D69 tmux pane pages sometimes seem to show multiple copies of the same thing at once. figure out why it's working like this and adjust tmux settings or make adjustments to hotswap to make sure terminal page stays as clean and clutter free as possible.
- [x] D70 If an agent is waiting on me always place it in Decisions
- [x] D71 usage status bars: add small logo/icons for respective services instead of CL/CX text.
- [x] D72 running agents do not always show up in the Running column.
- [x] D73 some permissions requests do not show up as waiting/needing attention. Call attention to sessions stuck on permissions with a yellow highlight on the running card for that task, and give it a small periodic bounce for attention
- [x] D85 Add a scheduler hierarchy viewer/editor in settings. Prefer local ollama/herd for running scheduler and other admin/supervisor flows which are fairly lightweight. This ensures it's always available even if cloud services are at their limit. only fall back to cloud if ollama is unavailable
- [x] D74 auto-router - respect user manual queue order changes if not already doing so
- [x] D75 mcp configuration menu in settings
- [x] D76 show agent and model selected by autorouter in the queue
- [x] D77 Mobile view: cards try to drag (and get stuck) when trying to scroll board columns or slide between rows. Require a press and hold to pick up card and move it. Single press should open the right click context menu. Double tap should edit title. Scrolling should not do anything but scroll.
- [x] D79 add a button so that I can review the agent irc chat
- [x] D80 if a task fails because a usage limit is hit, but another provider has usage available, automatically switch it over and resume work. Add a note to the prompt that it is working progress from another agent.
- [x] D81 Allow installation as a PWA
- [x] D82 name or rename the terminal sessions to match the item they are working on. Use a short summary and the task number
- [x] D83 Commit and deploy
- [x] D86 allow items to have title edited if they are moved out of the queue and back to todo
- [x] D87 when selecting a completed card or history item, add a "new linked card" button or something so that I can make further refinements to a previous idea or follow up on a bug. This puts it back in todo but should automatically keep a reference to the previous work so context is preserved.
- [x] D88 unstick button: add manual delete buttons per session, and make sessions clickable to pull up their single terminal page so I can verify status before manually clearing
- [x] D89 add button to filter queue to Open Project or All Projects
- [x] D90 ollama sessions still showing as Codex in multiple places. They should be counted separately and have their own icon and status info/text
- [x] D91 scheduler - large tasks
- [x] D92 Move active projects towards center
- [x] D93 old projects gather dust
- [x] D94 Add prompt/context optimization layer for Ollama
- [x] D95 Allow manual reassignment of tasks if an agent is struggling or getting stuck
- [x] D96 Top status bar "waiting on you" message should take me to the items(s) waiting on me.
- [x] D97 allow terminal panes to be changed from read-only to read/write in case I need to manually interact for some reason. Also add a button to close it manually, with confirmation.
- [x] D98 Show deploy tasks in queue and a "loading" animation on the Deploy button so I can tell it's running and I don't duplicate when one is in progress.
- [x] D99 One-time aggressive unstick of idle sessions in HotSwap project.
- [x] D100 indicate scheduler status and allow viewing/interaction with scheduler session on click
- [x] D101 If small/simple projects pause due to limits but other session has availability, automatically switch. do not switch larger tasks unless user reassigns.
- [x] D102 scheduler should manage number of active agents and balance productivity and task grouping and token consumption/rates of reaching limit.
- [x] D103 account for subagents when deciding if a sessions' status is idle. Indicate if it's running subagents, and check if they are idle or running. This better informs if something is stalled/waiting on subagents/waiting on me/running normally in main agent
- [x] D104 Codex agents failing to report back properly to hotswap on task completion.
- [x] D105 Highlight items in completed column which have been finished since last commit or deploy.
- [x] D106 remember last used page on refresh. capture back and forward mouse buttons so they act inside hotswap
- [x] D107 Clicking a user to-do just makes it disappear.
- [x] D108 Improve complexity estimation and model selection in the to-do stage for the scheduler
- [x] D109 Add scheduler option to queue tasks from simplest to most complex, most complex to simplest, newest to oldest, oldest to newest, grouped by category, or automatic
- [x] D110 limit guard might not be resetting when limits reset, or holds stale entries. review limit guard code and functionality, and add a visual indicator when a task is held due to limit guard
- [x] D111 regular deploy failed, herd showing as unavailable for some reason. manually deploy current progress.
- [x] D112 status bars - consolidate usage and working indicators for each service, and add ollama/herd connection status and working status in the same style.
- [x] D113 check why ollama wasn't working earlier. it was giving a 502 even though the test in settings said it was working.
- [x] D114 when writing a card, pressing tab should switch from entering title to the add description/model screen
- [x] D115 double clicking a completed card should bring up it's history
- [x] D116 in the drop-down status page from the top bar, report total number of connected computers (online and offline), RAM, and VRAM in the herd.
- [x] D117 Research what a "squad" is in the context of this app, and then check logs for why we were getting errors relatied to squads
- [x] D118 Allow moving review items back to to-do with notes attached, auto reference previous runs
- [x] D119 Render current intended Hotswap workflow as a flow chart or similar.
- [x] D120 Add history/card search
- [x] D121 Check if attachments to cards were implemented properly - Can't seem to paste, drag, or otherwise attach files to a card. No upload attachment(s) button in card description editor either
- [x] D122 Make Sandbox more discoverable from main page - Can't find where to use it right now
- [x] D123 Allow window select/multi-select of cards in board columns
- [x] D124 Settings menu overhaul
- [x] D125 Add thumbnail images/icons to cartridges
  Project settings › Logo: pick a repo image or an upload, or generate with Codex (gpt-image) / Claude (SVG) and revise with feedback. decisions/0006.
- [x] D126 in appearance settings, add option to randomize project cards' color when they have not had a color assigned by the user
- [x] D127 add option to group by last active date, and put on shelves accordingly (so instead of by category folder, it is by date group). Maybe have the date ranges we have now in the filter system, and also a created-on filter with a few options so cards can end up grouped chronologically
- [x] D128 Add support for SubQ as another LLM provider
- [x] D129 Introduce supervisor agents
- [x] D130 Defaults
- [x] D131 Improve review workflow
  Review/decision items open in a centred dialog (main.js `reviewDialog`, `openQuestionDialog`): handoff, optional diff (`review_diff`), preset notes/answers, direct message to the running agent. The active run's own console REVIEW block is not moved yet.
- [x] D132 Improve visibility of items in console which are blocking further/simultaneous progress and need user decisions or review
- [x] D133 Investigate why Codex has to run Ollama and SubQ sessions - Is it possible to run that without Codex (or at least with another provider if codex unavailable)? Explain for user and if possible build additional paths.
- [x] D134 Indicate clearly if the review has identified a problem/conflict and recommends a different approach or is potentially dangerous
- [x] D135 Add SubQ usage indicator and status in top bar button
- [x] D136 Artifact viewer & markdown viewer -support for rich markdown and any artifacts or equivalent which are created when agents output needs to be more than simple text.
- [x] D137 User to-do items should be consolidated on their own board (as well as showing in the phase they were created in). Should show at the far left before phases. Should have similar columns for tracking progress, but adjusted for user interaction and workflow instead of agents.
- [x] D138 After board card creation, a double click should open Description & Agent window instead of rename. Rename still available in right click menu. Add editable title field at top of Description and Agent menu in order to make it renamable there too.
- [x] D139 When deploying, add color highlight with breathe animation to Deploy/Deploying button
- [x] D140 Improve MCP server configuration menu - Allow adding MCPs globally and include a GUI configuration screen from the existing settings menu. Support as many different types as possible and include connection test functionality. Should be able to write configs in correct format for any provider.
- [x] D141 When creating a new project, allow for both title and long description. Enforce the character limit in the title because right now you can type as much as you want but it gets cut off when actually creating the project.
- [x] D142 Add Documents tab for viewing and editing markdown documents created by agents. Should also be able to show agent metadata/settings files like agents.md, mcp configs, and other normally hidden files. Style similar to Obsidian in layout and functionality.
- [x] D143 Allow agents to create multiple review cards if required to cover multi-part tasks with independent outputs that need to be reviewed
  Ollama already runs without Codex (built-in loop is the default). SubQ now can too: `hotswap agent --provider subq`, Settings › Agents › SubQ › Runs with. Untested against the live API.
  "Needs you" list at the top of the console (app/src/needs.js): blocked sessions (permission first), unanswered asks, and the open project's cards in review; click goes to the pane, answer box or review. Mobile badge counts it.
- [ ] (doing) D144 User sign-ins and access control, with admin and user roles
- [ ] D145 Add ability to add responses, notes, and subtasks to user tasks so I can track own progress and give feedback to agents from which to continue work related to to-do. Allow launch an agent to respond to answers to to-do items. Review why some requests are ending up in user todo vs decision column
  Admins set up users and decide who is a user or an admin.
  Kept per user: cosmetic and sorting options, GitHub attribution, and other personalized settings.

Known gaps:
- "Open in file browser" is disabled in a browser (it would open on <machine>'s desktop).
- Releases are manual (auto-update off by choice): publish, then Settings › About › Server › Install.

## UI

Done when:

- [x] F1 comprehensive, ground – up mobile UI rebuild. Emphasis on managing tasks and monitoring + responding to agents
- [x] F2 allow adding new cards and editing existing ones on mobile view
- [x] F3 Auto switch to mobile view when browser/desktop/PWA window too small
- [x] F4 Commit/Deploy/Add All to Queue buttons overlap Console right bar when window narrow
- [x] F5 Update mobile UI to support recent new features and changes

## git/admin

Done when:

- [x] G1 commit current progress from finished cards and deploy. Push progress so far to github
- [x] G2 run documentation update pass and check for stray/outdated verbiage on pages
- [x] G5 opening a card's terminal and pressing close pane doesn't seem to actually close the pane, or at least the card stays active in the Running tab. It should probably go back to todo on a failure or force close with an error symbol/flag so I know something happened and it needs attention
- [x] G6 when opening a card pane from the console it's not always showing the right session/pane. Pressing Enable Typing brings it up and shows the in process panes where I can usually find it, but our single pane viewer is flawed
- [x] G7 Ollama needs to be able to run requests standalone, not through Codex; If codex is unavailable or rate limited then local models can't run which defeats the purpose of them.
- [x] G8 clicking Deploy button while it's actively deploying should open the relevant terminal. There should be an X button to abort and close that session out, and it should also be able to be right clicked from the queued column and aborted or viewed.
- [x] G9 be able to edit or delete the "for you" tasks similar to other cards.
- [x] G10 attachments for cards
- [x] G11 various refreshes/updates are not smooth and they interrupt trying to type in text fields or drag cards around very frequently right now. scheduler info in queue also pops up and then disappears while scheduler is working. keep it up until there's a change and maintain constant card height
- [x] G12 current terminal view is not formatted well, looks better in the regular one you get when you enable typing. Since we removed tmux splitting just use the standard terminal with typing enabled as the standard.
- [x] G13 Where did sandbox access end up? Need to make sure it's accessible as it was in the original repository.
- [x] G14 promote webserver branch to main and commit to github
- [x] G15 allow deleting phases - optionally (with confirmation) delete to-do cards inside. If not deleted then cards just go to another phase
- [x] G16 allow setting an active phase even if it has no cards in todo
- [x] G17 cards are slow to respond to status updates; the review task will show in the console far sooner than it ends up in the review column.
- [x] G18 Commit changes and push to github main.
- [x] G19 Wait for current changes to settle and then commit + push to github
- [ ] (doing) G20 commit and push to github

## scheduler

Done when:

- [x] H1 scheduler in queue says Waiting for Project on almost every item. Give more info here, and show planned agent/model picks in advance before being picked up as the active work.
- [x] H2 automatically create additional agents when tasks can be run in parallel, up to the limit, and being mindful of the other rule respecting completion of items as the priority especially when approaching usage limits.
- [x] H3 have scheduler check new items to see if they are the same as/extremely similar to ones already in the queue
- [x] H4 when agent limit met, message about auto-start deferred pops up repeatedly. Show it only once and then have that status remain in scheduler.
- [x] H5 allow disabling models from automatic selection. Still allow user to specifically override it for that card/task
- [x] H6 When a task is manually started using the *send to X* function in the queue, make sure it is not possible for it to step on a task which is running or has subagents running. Only ones which are truly idle.
- [x] H7 indicate active model on unstick screen
- [x] H8 improve scheduling and unstick when one provider is nearly out or out of usage so it doesn't hold sessions open for the whole reset window
- [x] H9 Stuck/idle detection and agent close-out still not working well and holding many sessions, preventing other work.
- [x] H10 as extension of H9, scheduler should be better about seeing the idle sessions ready for the next item and loading next matching queue items into them, especially if this would save some tokens and context length vs killing a session and reloading cold.
- [x] H11 Add a queue option for "deploy after complete" for a given card, so once it's work wraps up I can trigger the deploy automatically
- [x] H12 Few review and decision items making it into the decisions or review columns; Check on why
- [x] H13 figure out how to set ollama to auto permissions/always allow the actions needed for commit and deploy
- [x] H14 Deploy tasks don't always close their card, especially ollama ones.
- [x] H15 Ollama needs to be told it can specifically execute all of the commands needed for the basic commit or deploy workflows; It's not running in auto mode now. Research how to do it and implement it or make me a task with directions
- [x] H16 investigate why sessions keep getting stuck and have "no plan card" marked on them
- [x] H17 Don't clean/unstick agents who are paused waiting for a limit reset, but don't count them towards the agent limit if another LLM source has usage available; let work progress even if some agents are working on large tasks where I'd rather wait than move them to another agent provider
- [x] H18 Limit guard holding agents after limits have been reset? Check if this is happening and why.
- [x] H19 Scheduler should batch up related items and utilize the Squad workflow when appropriate for better overall efficiency.

## Backlog

Done when:

- [x] I1 confirm standalone mac/linux build still work

## Bugs

Done when:

- [x] J1 Deleting the last LLM to-do card in the To-Do column clears user to-dos.
- [x] J2 Token usage seems quite high in general
- [x] J3 Only a single agent seems to be running at a time unless user manually creates new agent from queue item
- [x] J4 Ollama provider on Qwen4 sometimes gets stuck in a loop. Improve prompt and settings to reduce the likelihood of doing this
- [x] J5 Running column should only show cards from currently visible phase - Global running cards should be over in the console view.
- [x] J6 Ollama permissions
- [x] J7 SubQ errors when running via Codex
- [x] J8 Copying text from terminals does not work
- [x] J9 Additional Ollama Permissions issue
- [x] J10 Issue not resolved
- [x] J11 Auto-tidy when changing timeframes on project view.
- [x] J12 Error when running subQ with native runner
- [x] J13 subq agents show idle when they are still working, or don't clean up old sessions
- [x] J14 Ollama and SubQ native running still gets stuck on permission prompts - run in Auto mode by default.
- [x] J15 Terminal window contents can be too wide sometimes, with no way to scroll over to see the beginning of the line. Limit to window width and/or allow scroll.
- [x] J16 SubQ agent failing to start when prompted from new project (and maybe normal todo?). Using Codex runner right now.
- [x] J17 Codex agents still getting stuck idle or not reporting running properly. Might not be reporting back and terminating correctly when tasks sent back from review. Send back may or may not be making it back to Codex either.
- [ ] (doing) J18 This is still not working quite right and especially codex and ollama windows can end up over-width with no way to correct or at least scroll. Is this a tmux setting or something we are doing in hotswap?

## Mermaid chart/system block diagram tab

Done when:

- [x] K1 Add Mermaid chart/system block diagram tab
- [x] K2 Add "create from project" button when creating the first mermaid/block diagram in a project to effectively import the project and build it as selected type
- [x] K3 show agents working on diagrams in queue/console
- [x] K4 Add trackpad controls to diagram page
- [x] K5 adjust diagram page to give more vertical working space
