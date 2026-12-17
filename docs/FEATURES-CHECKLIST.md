# Feature checklist

What people do in Cadence, per feature. Before shipping a change, every row that the change touches must still work.
Rows marked (e2e) are checked by a browser script in `tests/e2e/`; the rest by unit tests in `tests/` or by hand.
Found a bug? Add a row here and a scenario to the matching script, so it stays fixed.

## Everywhere
- Bug found: a tab left open kept running the old version after a release, so fixes looked missing. A bar now says Cadence was updated, with Reload; checked every 2 minutes and when the tab comes back into view. (unit for the check, manual)
- Ctrl+Z undoes the last change, also right after typing in a box that is now empty.
- Clicking outside a side panel or editor closes it; it never also creates something.
- Every title is editable where it is shown.
- New things land where you can see them and never on top of each other.
- Drag and drop always shows where the drop will land before you let go.
- Changes made by another tab, an agent or MCP show up without a reload, and never undo a newer local change.
- Alerts: until this device is signed up for alerts, a bar at the top asks to turn them on (browser permission, like Slack), offers Install app where the browser can, Not now hides it for a week (kept after reload), and when the browser blocks alerts it says how to allow them. Bug found: alerts were only reachable from Inbox, Settings, so nobody was asked. (e2e timers)

## Views: your own and the team's
- Date fields open Cadence's calendar: the month arrows only change the month shown; picking a day, Today, Clear or a typed date saves. Today is circled, the set date filled. Bug found: Chrome's picker saved a new date on every month arrow, so a table sorted by due moved the row away. (e2e)
- Changing filters, sort or columns saves for you only (a bar says so) and is kept after a reload. (e2e views)
- Bug fixed: clearing a team filter for yourself came back after a reload. Cleared settings are now saved too. (e2e views)
- Save for everyone makes your setup the team view; your copy is only dropped once the save worked, so a refused save never loses your filters. Reset to team view drops yours. (e2e views)
- The space header shows how many items the current view shows (after its filters) next to the space's open count (not done, backlog included). (e2e views)

## Organizing in List and Table
- Drop a row on the middle of another row: it nests there as the next level down (a Project on a Project becomes a Phase, anything on a Task becomes a Subtask); its own subitems move down too, never past the last level; an item already deeper keeps its level. (unit, manual)
- Drop on the top or bottom edge of a row: it moves above or below it, among that row's siblings. Never into its own subitems. (unit, manual)
- The level tag on a List row (Project, Phase, Task, Subtask) opens a menu to change it; Task shows on hover. (manual)
- List rows have a select box like the Table; the bar below offers bulk changes and Delete. Delete or Backspace removes the selected items after a confirm, but not while typing in a field. (manual)
- Bug found in the check: in the All spaces rollup a drop could nest an item under one from another space. Drops now stay within one space and say why when refused. (unit)
- Table: rows stay flat with plain titles (the tree is only in the List). Drag a row by its grip (left of +): the middle of a row nests it there, the top or bottom edge moves it above or below and keeps its parent. With a column sort a drop only nests. The select box stays centered and clickable. (manual)
- Bug fixed: rows just added in the Table had no select box, grip or open button until a reload. Now they have them like every row. (manual)
- Bug fixed: adding an item scrolled a wide table sideways, cutting off its first columns. Jumping to a new item now scrolls only up or down; the hints under the rows stay in view. (manual)
- Table Routine column: click it to make a task repeat or change its rule, like the task panel. The task panel always shows Repeat (Make it repeat). (manual)
- All spaces Table: the Space cell opens a menu to move the item to another space. (manual)
- Table sorted (say by priority): drag a row by its grip onto the top or bottom edge of another to put it above or below; rows with the same priority keep that hand order. Dropped next to a row with another priority, status, type, date, sprint or assignee, it takes that value. (manual)
- Bug fixed: in the Table, the quick-add helpers under a new row (@ who, ! prio, due:) were cut off. The new row grows to show them. (manual)
- Bug fixed: a date cell opened only from its small dash or calendar icon. Clicking anywhere in the cell opens the calendar. (manual)
- Table: Tab moves to the same column one row down (Shift+Tab: up), into the cell's text box or menu. Properties, Tab key moves: Down the column (default) or Across the row; each person's own setting. (manual)
- New spaces open with Table first, then List, Board, Timeline, Calendar, Backlog, Sprint.

## Focus mode and timer
- Focus on a task fills the screen (black around it) with title, notes, subitems and the timer; Esc or X leaves.
- Done in focus mode, on the timer bar or in the pop-out stops a running timer and completes the task.
- Starting a timer adds its task to the focus bar at the top of every page; several tasks can be in focus, one timer runs; each has play or stop, Done, open and remove.
- Pop out opens a small always-on-top timer (Chrome, Edge); a blocked pop-up says so.
- Starting a timer opens the focus view, the pop-out, or both, only if the person turned them on (bar gear, focus view gear, or Team page, Focus and timer).
- A task's time entries can be edited (pencil or double-click): a timed entry by day, start and end; one added as minutes by day and length; a running timer by its start. Unchanged times keep their seconds. Your own entries, or anyone's for an admin. (unit service, auth; e2e)
- Short timer entries read like Mon, Nov 16, 12:51:57 AM to 12:52:48 AM. Bug found: the seconds were stuck after AM (12:51 AM:57). (e2e)

## Routines
- A routine is a task in its own space; the Routines page only lists them (like ClickUp's Recurring Task Overview). Bug fixed: the task panel's space field (was called Project) listed Routines, Archive and All spaces, so a task could look like it lived there; it now lists real spaces only, and the server refuses moving an item into a rollup. (unit)
- Skip moves the routine to its next date and keeps a closed record of the skipped cycle, shown as ✕ Skipped, with the routine keeping its id.
- Skipped (not done this time) is in the status menu of a live routine (list, table, backlog, task panel) and in the right-click menu (board cards too); not for other tasks.
- The Repeat row in the task panel shows the dates on one line and Skip, Delay, Wait, Pause as one button group.

## Approvals
- One Approvals page lists everything waiting on you: AI changes, AI claims, AI work to review, signatures; the sidebar entry shows the count. (e2e approvals)
- Each row says what approving does and shows its risk in words (Low risk, Check it, High risk), with an icon, never color alone. Details show each changed field before and after, the reason, and the report for work. (e2e approvals, unit)
- Select several and Approve N or Reject N; each is decided on its own and a failure stays on its row with the reason. Sending work back needs a note. (e2e approvals, unit)
- Keys: j and k move, x selects, Enter shows details, a approves, r rejects, o opens, Shift+A approves the selected. (e2e approvals)
- "Changed since asked" shows when the task changed after the agent asked. Duplicate suggestions are marked. (unit)
- Always allow a kind of change from an agent: later ones apply without asking. (unit in agents, manual)
- Signatures from the list open the sign dialog; bulk signing works there. AI agents can never approve. (unit)
- The AI work page shows a banner with the count of changes waiting, linking to Approvals. Bug found: approvals were split over two pages (AI work, Approvals) with no bulk approve for AI changes. (e2e approvals)

## AI agents
- AI work: cards with a pending approval sit in Ready for review (also work an agent did by assignment, without a claim); people drag cards between working, review, approved and discarded (claims dragged to working are accepted). Bug found: approvals waiting showed under AI working and admins could not move them. (unit)
- Several agents suggesting the same task: approving one makes it once and closes the others; the approver picks which agent (or a person) does it. (manual)
- Connect Claude: the consent page asks who it works as, its own AI agent (default) or you; Team page can switch a connected app later. Bug found: Connect Claude always acted as the person. (manual)
- Rules for AI agents (Team page, admins): base rules wording, workspace rules, onboarding guide; get_guide returns the guide; agent_inbox returns the base and workspace rules. (manual)
- Signing: password once per 8 hours by default (or every time, or never, set on Approvals); Sign several at once; signatures show how identity was confirmed. Bug found: every signature asked for the password through a browser prompt. (unit)
- No browser alert, confirm or prompt anywhere: in-app dialogs with Esc, X and Enter. (manual)
- Tours: Esc, X, End tour or a click outside the highlight ends them; the tour sits above every page layer. Bug found: the AI agents tour darkened the screen with no way out. (manual)
- Spacing: no two buttons, fields or chips closer than 3px on the main pages. (e2e spacing)
- An AI is one team row: adding an agent with a name already on the team is refused with a hint; switching a person row to AI agent makes it owned, not admin, and stops its sign-ins.
- Workspace AI rules (admins) and each agent's own rules are saved on blur and come back in agent_inbox.
- Boards and lists show Claim, AI working, Review or Sent back on tasks with open AI work; the chip opens AI work.

- An agent asking for approval moves its card to Ready for review; signing (in the panel or the Approvals list) approves it or sends it back; deciding on AI work settles the approval.
- Approvals list rows have Sign and Changes; the panel shows what the agent handed in above the sign buttons; labels read Approval, Review, Verification, not a decision.
- Follow-ups from submit_work show in the task panel under Suggested by the agent, with Approve all.
- An agent's time is recorded from its first step, comment or file to hand-in; with no timer, from acceptance to hand-in.

## Team page
- Merge duplicate: two active rows with the same name show Merge duplicate; tasks, comments, time, approvals, keys and owned agents move; the old row is deactivated. Bug found: Joey was a person row and an agent row owned by that person. (unit)
- Email alerts: My account, Email me notifications, then Email me about (assigned, comments, approvals, completed, reminders, automations, other). Only picked groups are emailed; the email has the task key, title and an open link; SMTP first, else the Gmail sender. Bug found: emails went only through Gmail and had no link. (unit)
- Job roles table: the name column is readable and stays put while scrolling sideways; every column resizes by dragging its header edge, double-click resets.

## Settings
- Settings page: sections on the left grouped You, Team, AI, Workspace; the last section opens again; `/` focuses search; a search shows matching sections and settings with working controls. Bug found: settings were one long page with no way to find anything. (e2e)
- A toggle or choice saves at once, shows in My setting changes, and Undo puts it back. Workspace settings are refused for non-admins. (unit)
- People and invites: each person has a status chip (Active with when, Invited, Invite expired, Never signed in, Inactive) with a text label, not color alone. Invited, not joined yet lists each invite with Resend (or Send new link once expired) and Revoke. Bug found: no way to tell if an invite was accepted. (unit)

- History, Team insights and Data and backups are in Settings (Workspace), not the main sidebar. Old links (#/history, #/insights, #/data) open them there.
- Keys for scripts make keys for people only and say they act as you. A key for an AI agent is refused there; it comes from the agent (New key). Bug found: the keys card defaulted to making agent keys, a second way to connect an AI. (unit)
- People table: Kind is a Person or AI agent tag. A person can never be turned into an agent (the API refuses `kind`); AIs come only from Add an AI. Bug found: a Kind dropdown was a second, hidden way to make an agent. (unit)
- Open mode (no sign-in) runs only on this computer or with demo data; reachable from a network with real data, sign-in is forced on.

## Plugins
- The store lists built-in and approved plugins; search matches name, description, publisher and tags.
- Install for me changes only my view; install for everyone is admin only and approved plugins only.
- Turning a plugin off keeps it installed; on brings it back as it was, settings included.
- A theme plugin recolors light or dark mode; safe mode (switch or ?safe) turns every plugin off in this browser.
- Removing the Day planner or Whiteboards plugin hides its page and sidebar link; the page link says it is off.
- The editor checks JSON as you type and refuses anything outside the allow list with a plain message.
- Drafts are seen only by their maker; a new version of an approved plugin goes back to review.
- A theme with unreadable text (contrast below the WCAG levels) is refused and names the pair to fix.
- Built-in plugins show real screenshots, what they do, a changelog with dates, added and updated dates; an older install offers Update.
- Make my own copy opens the editor with the plugin under a new id.

## AI agents: adding one
- Add an AI is the one way to add any AI: Claude, ChatGPT, Muse, an AI with its own email, or any MCP app. Four steps: which AI, what it does, how much freedom, connect. (unit, e2e ai-onboarding)
- Every AI added is its own agent owned by you; nothing connects as you. The sign-in consent page has no "As me" choice, and two people connecting Claude get "Sam's Claude" and "Lee's Claude", not a name clash. (unit)
- The connect step shows the key once with Copy buttons and turns green when the AI first checks in. (e2e ai-onboarding)
- A failed add leaves nothing half made (no orphan agent or key). (unit)
- Each agent row shows Connected and last active, Never connected or Paused, its freedom level and how many changes wait. Pause stops its keys; Remove deletes keys, revokes sign-ins and rejects waiting changes. (unit)
- Agents cannot add, change, pause or remove agents, through the app, REST or MCP. (unit)
- Invite people has no "AI agent" tick; it points to Add an AI. (manual)
- The AI agents pane shows in open mode (no sign-in) too. Bug found: it only showed for signed-in people, so open-mode teams had no way to add an AI. (e2e ai-onboarding)
- Pause stops the key, resume brings it back, remove cuts it off for good; a key cannot add agents. (e2e ai-onboarding)

## Day planner
- Remind all (header checkbox): every box sends an alert when it starts; boxes stay off by default; the setting carries over to the next day and is only yours; a box already done stays quiet. Each box's bell shows on while Remind all is on. Bug found: boxes start with reminders off, and nothing in the header said so, so no alert ever came. (unit, manual)
- Box reminders: Off, when it starts, 5, 10, 15, 30 minutes, 1 or 2 hours, or 1 day before; fires once; changing the lead or moving the box arms it again; on-screen alert and desktop alert while the app is open. (unit dayplan; alert manual)
- Side panels resize by dragging their edge in Focus and Three columns; the bottom area resizes in Timeline across; double-click resets; sizes are kept. (manual)
- Hovering a brain dump or assigned line shows its full name. (manual)
- Match on: a line with no close task still offers Create task. Bug found: no way to make one line a task when nothing matched. (manual)
- A time box that is not a task offers the closest tasks to make it that task; Not this task undoes it. (manual)
- Color by space tints task lines and boxes. Events you cannot edit take a personal color (only you see it). (manual)
- The header shows the Google Calendar connection or a Connect button that comes back to the day planner. (manual)
- Every clock for the same task shows the same second (focus bar, pop-out, focus view, task panel, top bar): one shared app clock. Bug found: the pop-out and the focus view were a second apart. (e2e timers)
- Starting or stopping a timer in one tab updates every other tab: same browser at once, other devices through the event stream (kept open with a ping every 25 s, reloaded after a reconnect), and a tab checks again when it comes back into view. Bug found: a stopped timer still showed running in the calendar tab. (e2e timers)
- Clocks: the big number is this run, the total on the task beside or below. (e2e timers)
- Focus bar: drag it by its grip (Focus label); it snaps to the nearest corner or edge (top or bottom, left, middle or right) and stays there after a reload. Double-click the grip to put it back at the top. Shrink shows only the running timer; Clear empties the bar but keeps the running task. Bug found: the only way to clear it was removing tasks one by one, and it covered the space header. (e2e views)
- Focus bar: a task's name opens its task panel; Full page (four corners) and Pop out (picture-in-picture) are labeled buttons. (e2e timers)
- Pop out opens the small always-on-top window in the corner (picture-in-picture, Chrome and Edge), shown over every page and app: each task's clock, progress against the estimate, and the running task's notes and subitems. Its Full page button opens the full page focus and it stays open. A reload closes it (the browser does that) and the next click or key press brings it back, and that click still works; closing it yourself keeps it closed. Other browsers get a small separate window (#/popout). Bug found: the pop-out closed on reload; a separate window replaced the corner one and was rolled back. (e2e timers)
- Progress against the estimate: accent, amber from 80%, red past it with the overrun shown; the same bar in the focus view and the pop-out. (e2e timers)
- Full page focus: Full page in the focus view header, the expand button on each focus bar task, and Full page in the pop-out; Window goes back. (e2e timers)
- Preferences: every key the app saves is accepted by the server. Bug found: focus list, focus settings, new-item defaults, rollup targets and event colors were refused and never saved. (unit prefs-keys)
- Three views with the same features: Focus (default), Three columns, Timeline across. Each keeps the week row, day arrows and Today in view while the hours scroll, and opens at now. (e2e)
- Box edges show a small grab line only when the pointer is on that edge.
- Brain dump: Enter adds a line; pasting many lines adds them all. (e2e)
- Match on shows at most 3 close tasks under each line as chips, never a full list. (e2e)
- Tying a line to a task links it, adds you to the task, and sets due today if it had no date. (e2e)
- Create tasks asks first, names the space, and links every copy of the line (top 3, boxes). (e2e)
- Ctrl+Z after Create tasks removes the tasks and unlinks the lines. (e2e)
- Top 3 and Brain dump reorder by drag with a drop line; Top 3 shows a drop zone; it holds 3. (e2e)
- Drag a line or task onto the day: a preview shows the snapped time; the box lands there. (e2e)
- Today opens with the now line in view, an hour below the top; another day opens at its first box or the start of planning hours. Bug found: the headers above the day pushed the view hours past now. (e2e)
- Shade other hours (header checkbox, or Settings, Focus, timer and day) turns the hatched hours before and after Plan between on or off, per person and workspace. (e2e)
- Repeats (folded under Brain dump): add by typing, by tying a task or project, or by dragging a brain dump line (it moves); check off per day and it stays; streak, 14-day strip, today's score, perfect days, milestone message; days per repeat; Until done retires it when its item is done; Finish keeps the record; delete asks when it has history. (unit, e2e)
- Accountability: hidden by default, arrow tab pulls it out and stays open after reload; same time cells as the day; dragging a box copies it (the box stays) at its length; note of what got done saves; a blank entry goes away on click off; timer button copies stopped timers at the length they logged; overlapping entries split the width; hover shows the note; a click on the day closes an open entry and makes no box; time labels tag an entry with a color, and their names and colors are editable and kept across days. (unit, e2e)
- A new box left blank (no title, task, linked task, meeting or note) goes away when its editor closes. Bug found: (untitled) boxes stayed on the day. (e2e)
- The box editor's Match with a task lists close tasks, each with a Match button.
- Press and drag (down or up) on an empty time makes a box; a click makes 30 minutes; with an editor or task panel open, a click only closes it; the hours never show a text cursor. (e2e)
- Boxes take a color (Google Calendar colors); the color carries into Add to calendar. (e2e)
- Every box has a play button; on a plain box it makes a task first, then times it. (e2e)
- Clicking a task box opens the task (notes, status, people); the clock opens the time slot editor (time, length, reminder, agenda, tied tasks, calendar); a plain box opens the slot editor. (e2e)
- Drag a box's top edge to move its start (the end stays), its bottom edge to change its length. (e2e)
- The week strip shows 7 days with planned time, calendar events and tasks due; click a day to open it. (e2e)
- The timesheet for the day lists every timer and logged entry in time order with totals. (e2e)
- Each day is planned in one time zone (a new day takes the computer's); box times are wall-clock times there; reminders follow; a note offers to switch when the computer is elsewhere. (e2e)
- Plan my day: today starts now; another day starts at the planning start (working hours from calendar settings), never 6am by default; meetings stay free.
- Task boxes show status, priority, due, estimate, space, SOP and people; done boxes turn green and struck through.
- Checking a line off (a box, a top 3 priority, a brain dump line, or Done on the Now card) marks it done everywhere it shows: the same task, or the same text, in the top 3, the dump and the boxes; a line that is a task completes the task (unchecking reopens it). A task completed elsewhere shows done on plain lines with its text. A line matching two tasks completes neither. Ctrl+Z after a check-off puts the lines back and reopens the task. Bug found: checking off a box left the same line open in the top 3 and the dump; Ctrl+Z missed tasks made after the page opened. (unit dayplan; e2e)
- Timesheet for the day: the pencil (or double-click) on an entry edits its day, start, end and notes. (e2e)
- A plain line and a box with the same text show done together, also on days saved before check-offs were shared. (unit)
- Week view (Day / Week in the header): seven days side by side with their boxes and calendar events; arrows step a week. Dragging a box to another day copies it there (Shift while dropping moves it); within a day it moves. Lines and tasks from the left drop onto any day. Clicking a box opens its task or its day. (unit for the copy, manual for the drag)
- In day view, dropping a box on a day in the week row copies it to that day at the same time (Shift moves it). (manual)
- Today status: in spaces with a status named Today, a task put in a time box on your current day moves from To do or Backlog to Today (Doing and later stay). Once a day after your local midnight, Today tasks assigned to you that are not done and not boxed on the new day (by any assignee) go back to To do, and tasks boxed ahead for the new day arrive in Today. The first run after an upgrade only marks the day. (unit)
- Bug fixed: boxing a task moved its status even for someone who may only view that space. Now only people who can edit tasks there move it to Today. (unit)
- Lines and assigned tasks already in a box on the day are shaded and show the box times (several when it is in several boxes); clicking the times jumps to the box. The On the day setting in the header shades them (default), hides them from the lists, or shows them as usual. Dragging one out again adds another box. (unit for the match, manual for the look)
- Roll over: on today and later days, open brain dump lines from the 7 days before (plain lines, not tasks, not done) are offered; tick which to bring over. They come to this day; the earlier days keep theirs. Leave them stops offering them. (unit)
- Bug fixed: Bring over then Ctrl+Z lost the lines (they were taken off the earlier days). Now earlier days keep them and the newest copy decides: a line here is not offered, a line finished or made a task is not offered again from an older day. (unit)
- The day runs midnight to midnight; 12am to 6am folds open; a red line marks now. (e2e)
- Plan my day from now: top 3, then due and overdue, then the dump; lines with a time ("2PM meeting") go at that time.
- Calendar events show on the day in their color; clicking one opens the full calendar editor (guests, Meet link, repeats, color, visibility, Open in Google Calendar); + makes one a box to tie tasks to. (e2e)
- A box's Add to calendar opens the same editor prefilled (title, time, agenda, tied tasks); saving ties the box to the event. (e2e)
- Event colors are Google Calendar colors and sync both ways.
- Fit to my time (up to now, or whole day): boxes move to logged time, sessions of one task split into boxes, logged work with no box gets one, the plan shows as a dashed outline, Back to plan in the editor, Ctrl+Z undoes. (e2e)
- Reminders fire once at the start of a box, again after a move.
- List spaces (records) never show in Assigned.

## Whiteboards
- Left drag on the board box-selects; middle drag, Space+drag or the hand tool pans; Shift+wheel scrolls sideways; Ctrl+wheel zooms. (e2e)
- Drag from any of a card's four dots; the card it is near lights up and the arrow snaps to it on release. (e2e)
- Arrows out of a decision are labeled Yes, then No. (e2e)
- Tables: double-click a cell to type, Tab moves on, Enter on the last row adds one. (e2e)
- Flow tools (start/stop, task, decision, trigger, webhook, end) and note tools (title, text, sticky, info, table, shape, frame, link). (e2e)
- Card text understands bold, italic, code, links and lists; text sizes small to huge; fills from the Claude Whiteboards palette; shapes: rounded, box, pill, circle, decision, hexagon, input or output, database, document, cloud.
- Arrows route in right angles by default (or straight), can be dashed or colored, with heads at the end, both ends or none; labels sit on the middle leg.
- Import a Claude Whiteboards board (paste its elements): sections, blocks, text, tables (column widths), arrows (labels, dashes, sides), doc links; strokes and pictures are skipped and counted. (e2e)
- Section titles sit above their frame. (e2e)
- New boards open with a title; boards drawn from work have a title, a summary line and the SOP document.
- One board per SOP; SOPs that have a board keep it; the Routines page links each SOP to its board.
- One board per SOP can also make one AI task per new board to draw the full flow; new SOP boards go in the folder "SOP flows". (unit)
- Whiteboards page: search, folder chips with counts, tick boards to move or delete together (confirm lists names), rename, move and delete on each card, SOP doc link on each card. (manual)
- Thumbnails show each board's own shapes, fills, diamonds and arrows, not the same blank box. Bug found: every thumbnail looked the same. (manual)
- Request a change on a board makes a task linked to it (worker, assignee, card) and a peach sticky note; a missing card or empty text is refused. (unit)
- Drawing rules: built in by default; admins replace them with their own; agents read them with board_conventions. (unit)
- Create tasks turns unlinked cards into tasks; arrows become dependencies; running it again makes nothing new.
- Runs: tasks in order, webhooks fire after the steps before them, retry and skip, run log; triggers by hand, webhook, schedule, finished tag.

## Sub-spaces and list spaces
- A sub-space nests under its parent in the sidebar, one level deep.
- Pipeline and contact lists hold records: kept out of All spaces, My work, the day planner and reminders.
- The parent gets a relation column so its tasks can point at the records.

## Routines
- Skip, delay, wait, pause, resume and end; one live copy each; SOP links open the document.
