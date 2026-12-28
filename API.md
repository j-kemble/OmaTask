# OmaTask: contract between the service, the CLI and the app

Status: protocol 1. Change this file in the same commit as any change it describes.

## Who owns what

Two agents share this working tree. Edit only your own folders, and commit with explicit paths
(`git add service && git commit -- service`), never `git add -A`.

| Path | Owner | What |
|---|---|---|
| `API.md` | both | This file (`docs/CONTRACT.md` links here). Add to the log at the end when you change it. |
| `service/` | Claude Code | Service (Node, TypeScript) and the `omatask` command |
| `skills/omatask/` | Claude Code | The skill that teaches agents the command |
| `app/` | Antigravity | Qt Quick app, binary `omatask-app` |
| `widget/` | Antigravity | Thin Omarchy bar widget |
| `tests/e2e/`, `bin/test-e2e` | Claude Code | The real app against the real service |
| `bin/install`, `bin/uninstall` | Claude Code | Run `service/install`, then `app/install`, and the reverse |
| `app/install`, `app/uninstall` | Antigravity | App, `.desktop` file, widget, and the `Super+Shift+K` binding |

## Processes and files

- **Service**: systemd user unit `omatask.service`. The only process that writes the board.
- **Data**: `$XDG_DATA_HOME/omatask/board.json` (default `~/.local/share/omatask`). Private to
  the service: nobody else reads or writes it.
- **Programs**: `service/install` copies them to `~/.local/lib/omatask`. The command is
  `omatask` and the skill `omatask`. The Paseo plugin called Task View is separate software:
  its `taskview` command and `taskview` skill are never touched or used.
- **Socket**: `$XDG_RUNTIME_DIR/omatask/omatask.sock`, folder mode 0700, socket mode 0600.
  When `XDG_RUNTIME_DIR` is unset or relative, the runtime directory is `/run/user/<uid>`.
- **Overrides**, honoured by the service, the CLI, the app and the widget: `OMATASK_SOCKET` (socket
  path). Service only: `OMATASK_DATA_DIR`, and `OMATASK_IMPORT_FROM` (a board file, or empty for no
  import).
- **Import**: on its first start with no board of its own, the service copies
  `${PASEO_HOME:-~/.paseo}/plugin-data/taskview/board.json` if it exists. It only reads that file. It
  records the import in `import.json` and never looks there again.
- **Development**: `service/bin/dev [--reset]` builds and runs the service on `/tmp/omatask-dev-$UID/omatask.sock` with
  sample data and prints the `OMATASK_SOCKET` to use. Never develop against the real socket.

## Wire protocol

UTF-8 JSON, one object per line (`\n`), in both directions, on the Unix socket. Requests on one
connection may be answered out of order; match on `id`. Ignore unknown fields and unknown events.
A request may start with a UTF-8 BOM. Invalid UTF-8 is rejected and the error includes the request
ID when it can be recovered, or `id: null` otherwise.

```
-> {"id":1,"method":"apply","params":{...}}
<- {"id":1,"result":{...}}
<- {"id":1,"error":{"code":"refused","message":"Task T-9 does not exist"}}
<- {"event":"board","data":{...}}
```

`id` is a number or string chosen by the client. Error codes:

| Code | Meaning | Client should |
|---|---|---|
| `refused` | The board's rules said no, or a text is too long or a date not real. `message` is written for the user. | Show it, drop the change, but keep text that the user typed |
| `invalid` | Malformed request | Treat as a bug |
| `unknown_method` | Newer client than service | Treat as a bug |
| `internal` | Saving failed, for example a full disk | Show it, keep the user's text, allow retry |

A request line may contain up to 5 MiB of UTF-8 before the newline. A longer line closes the
connection. A board snapshot can reach 20 MiB before the surrounding response or event fields.

Split the stream at `\n` only. JSON may hold U+2028 and U+2029 as they are, and some line readers, such as
Node's `readline`, split there too.

The service works on up to 8 requests of a connection at a time. It stops starting requests while
the socket's write buffer is full. Waiting requests are dropped if the connection closes.

### Methods

| Method | Params | Result |
|---|---|---|
| `hello` | `{}` | `{protocol: 1, version, session, dataDir, import}`. `import` is `{from, at, tasks, notes, error}` or `null`. |
| `board.get` | `{}` | `{board, session}` |
| `subscribe` | `{topics: ["board" and/or "summary"]}` | `{topics}`, then one event per topic at once, and again after changes |
| `apply` | `{op, origin?}` | `{revision, taskIds, columnId?, noteId?, projectId?}` after the board is saved |
| `command` | `{command, input?, args?, caller: {kind?, name, provider?, agentId?, cwd}}` | `{text, data?, isError?}`. For the CLI. `args` holds strings or arrays of strings. Typed JSON in `input` takes precedence. |

`apply` acts as the user (`{kind:"user", name:"You"}`). Subscribing again replaces the topics;
`topics: []` unsubscribes. The subscription result precedes its initial events. The `board` event
of a change can arrive before the answer to its `apply`.
The `apply` result's `taskIds` lists created, changed, and deleted tasks. This includes surviving
tasks whose blocker links were removed, and excludes tasks already in the requested archive or
pause state.

### Events

- `board`: `{board, session, change}`. Always the whole board. A slow reader skips intermediate
  revisions and gets the latest. `change` is `null` in the first event, else
  `{taskIds, noteIds, byAgent}`: what was changed, created or deleted since the last event on this connection, with `byAgent`
  the subset of those IDs an agent changed last (for a highlight). Compare `board.revision` to
  ignore stale data.
- `summary`: `{revision, open, overdue, dueToday, columns: [{id, name, tone, done, count}]}`. Counts
  leave out archived and paused tasks. `open` counts tasks that are neither completed nor paused. Sent when a value other than
  `revision` changes and when the service detects a new local date, including when the counts match
  the previous day's. The bar widget should use only this.

`session` is `{id, loadedRevision}` and changes when the service restarts.

### Retrying safely

If the connection drops before an `apply` is answered, reconnect and send it again with the same
`origin`; a change already on the board is not made twice. For a first attempt, `origin` may be left
out if the client never retries.

A recognized retry returns the original revision, task IDs, and any allocated IDs. Receipts saved
by earlier versions only recorded the revision, so those retries return an empty `taskIds` array
and omit the optional IDs. If the service can no longer tell whether the change was saved, it
returns `refused`.

```
origin = {
  mutationId,   // UUID made by the client, the same on a retry
  boardId,      // board.id when the user made the change
  sessionId,    // session.id then
  since,        // board.revision then
  targets       // {id: createdAt} of the tasks and notes the op names; {} is allowed
}
```

The app does not need to replay ops locally: the service is local and answers in milliseconds. After a
drop, keep the card where it was dropped until the next `board` event or an error.

## Data model

Times are ISO 8601 UTC. `null` means absent.

```
Board    { version: 1, id, revision, columns[], tasks[], priorities[], projects[], notes[],
           notice: string|null, ...bookkeeping }
Column   { id, formerIds[], name, tone, done: bool, wipLimit: int|null }
Priority { id, formerIds[], name, tone }                 // most important first
Project  { id, name, path: string|null }                 // path: absolute folder, for the CLI
Task     { id: "T-12", title, description, columnId, priority: Priority.id|"none", labels: string[],
           project: {id, name}|null, assignee: Actor|null, dueDate: "YYYY-MM-DD"|null,
           blockedBy: Task.id[], checklist: {id, text, done}[], comments: {id, author, body, at}[],
           activity: {at, actor, text}[], createdBy: Actor, createdAt, updatedAt,
           completedAt|null, completedFrom|null, pausedAt|null, archivedAt|null }
Note     { id: "N-3", title, body, createdBy, createdAt, updatedBy, updatedAt }
Actor    { kind: "user"|"agent", name, agentId?, provider? }   // provider: "claude", "codex", ...
```

- The order of a column's tasks is their order in `board.tasks`, archived ones left out.
- A task is archived when `archivedAt` is set, completed when `completedAt` is set, paused when
  `pausedAt` is set. Moving a task into a `done` column completes it and clears `pausedAt`; moving it
  out reopens it. Archiving a task also clears `pausedAt`, and completed or archived tasks cannot be
  paused. Paused tasks still block dependents.
- Renaming a column or priority changes its `id` and keeps the old one in `formerIds`. Look up a
  remembered ID in both.
- A task is blocked while a task in `blockedBy` is neither completed nor archived.
- `notice` is a message about the board file for the user, shown until dismissed.
- Descriptions and comments are Markdown written by agents too. Treat them as untrusted: no remote
  images, no raw HTML.
- `tone`: `muted accent warning success danger orange yellow lime teal blue indigo purple pink brown`.

Limits: title 300, description 20000, comment 10000, label 40 (20 per task), checklist item 500 (100 per
task), comments 200 per task, blockers 50, columns 12, priorities 12, projects 200, column, priority
names 40, project name 100, tasks 5000, notes 500, note title 200, note body 50000.

## Operations (`apply`)

`placement` is `"top"`, `"bottom"`, `{beforeId}` or `{afterId}`, where the ID is a task in the target
column. `index` is zero-based. `?` marks optional fields.

| `type` | Fields |
|---|---|
| `task.create` | `fields: {title, description?, priority?, labels?, project?, assignee?, dueDate?, blockedBy?}, checklist?: string[], columnId?, placement?` |
| `task.update` | `taskId, fields?: {any of the above}, addLabels?, removeLabels?, addBlockers?, removeBlockers?, expect?: {title?, description?}` |
| `task.move` | `taskId, columnId?, placement?` |
| `task.pause`, `task.resume` | `taskIds` |
| `task.archive`, `task.restore`, `task.delete` | `taskIds` |
| `comment.add` / `comment.delete` | `taskId, body` / `taskId, commentId` |
| `checklist.add` | `taskId, text` |
| `checklist.update` | `taskId, itemId, text?, done?, expectText?` |
| `checklist.remove` | `taskId, itemId` |
| `column.create` | `name, tone?, done?, wipLimit?, index?` |
| `column.update` | `columnId, name?, tone?, done?, wipLimit?` |
| `column.move` | `columnId, index` |
| `column.delete` | `columnId, moveTasksTo?` (required if it holds tasks, archived ones included) |
| `priority.create` | `name, tone?, index?` |
| `priority.update` | `priorityId, name?, tone?` |
| `priority.move` | `priorityId, index` |
| `priority.delete` | `priorityId, moveTasksTo?` (an ID or `"none"`; required if tasks use it) |
| `project.create` | `name, path?` |
| `project.update` | `projectId, name?, path?`. Renaming updates its tasks. |
| `project.delete` | `projectId`. Its tasks keep existing, without a project. |
| `note.create` | `title?, body?` |
| `note.update` | `noteId, title?, body?, append?, expect?: {title?, body?, updatedAt?}` |
| `note.delete` | `noteId` |
| `notice.dismiss` | `text` (the notice shown) |

`expect` refuses the change if the text is no longer what the editor started from. Use it when saving a
title, description or note, and offer the user both versions when it is refused. A text that is too long
is `refused` too, so compare the saved text with the one the edit started from: only if they differ is it
a conflict.

`fields.project` is `{id, name}` of a project in `board.projects`. The service fills in the current
project name and refuses an unknown project. Project names and lexically normalized absolute paths
are unique. Path comparison collapses dot segments and compares the resulting strings, so different
paths through symbolic links can refer to the same folder. `fields.assignee` is an Actor or `null`
to clear the assignee. The app offers the user and
agents already seen on the board.

## CLI: `omatask`

Text for people and agents by default; `--json` prints data. `-` as a value reads standard input. Exit code 0, or 1 with the
reason on stderr. `--as NAME` (or `OMATASK_AS`) signs changes; `--as user` signs as the user.
Use `--flag=value` for an option value beginning with `--`. A positional argument and an option
cannot both set the same field.
Archive, restore, pause, and resume report tasks that changed and tasks already in the requested
state. `omatask list` excludes paused tasks by default (`--include-paused true` includes them,
tagged `[paused]`). Delete
reports the deleted IDs; surviving tasks that lose a blocker are included in the board event.
On a terminal, control characters in text from the board are not passed on. Output to a pipe or file is
unchanged.

```
omatask list | get | create | update | move | comment | checklist | pause | archive
omatask columns | priorities | projects        list, create, update, move (not projects), delete
omatask notes-read | notes-write
omatask board                                  the whole board as JSON
omatask watch [--summary]                      the live events, one JSON object per line
omatask status                                 is the service up, and where its data is
omatask open [T-12]                            shows the app, on that task
omatask help [command]
```

## App: `omatask-app`

One instance, coordinated over `$XDG_RUNTIME_DIR/omatask/app.sock` (override: `OMATASK_APP_SOCKET`).
A second start passes its request to the first.

```
omatask-app                 show the window
omatask-app toggle          show, or hide when focused. Bound to Super+Shift+K.
omatask-app new             show with quick add open
omatask-app task T-12       show with that task open
```

When the socket is missing or closes, show that the service is not running, keep the last board visible
but read-only, and reconnect with a short backoff.

Typed text that is not on the board is a draft, kept by the app (in memory) until it is saved or the user
drops it. Drafts of titles, descriptions and notes that could not be sent go out after a reconnect;
comments and new tasks wait for the user. A draft belongs to one item on one board (`board.id`, the item's
ID and its `createdAt`) and is never sent to another item with that ID. The window asks before it closes
with drafts.

### Views, toolbar, and pausing

- **Scrolling-style `Tiled` view**: horizontal strip of column windows defaulting to 50% viewport
  width with preset stops (`0.25`, `1/3`, `0.5`, `2/3`, `0.75`, `1.0`), double-column task rows when
  a column's inner width is `>= 448px`, `120px`-overscan viewport culling, and a surgical zero-reset
  C++ `TaskRowModel` that updates rows in place. Supports `Ctrl+Shift+Left`/`Right` (focus/scroll
  windows), `Ctrl+Shift++`/`-` (also `Ctrl+Shift+=`/`_` to resize), `↑↓←→` / `Enter` (navigate and
  open tasks), and `Ctrl+Shift+Wheel` focus-stepping scroll (handling vertical and Wayland/Shift-swapped
  horizontal axes).
- **Viewport-culled `Board` view**: arithmetic-positioned horizontal strip with `120px`-overscan
  culling and `Ctrl+Shift+Wheel` horizontal scroll.
- **Toolbar**: **New column** button at the top right (focuses the newly created column from the
  authoritative `columnId` reply), and responsive collapse below `1060px` width into a `Menu ▾`
  dropdown with a hidden filter count badge so the `760px` minimum window width fits cleanly.
- **Task pausing ("Save for later")**: reusable `PauseButton` on open task cards, list rows, and the
  detail drawer header (dims paused tasks and excludes them from `openCount`), plus column-wide
  **Save all for later** / **Resume all** actions in each non-done column's `⋯` menu.

## Bar widget: `omatask.bar`

Installed at `~/.config/omarchy/plugins/omatask.bar/`. Subscribes to `summary` via
`omatask watch --summary` (inheriting `OMATASK_SOCKET`), displays open/overdue counts with a
quick status popup, and launches `omatask-app toggle` / `omatask-app new`.

## Log

- Protocol 1: first version (Claude Code).
- Protocol 1: document `app.sock` (`TASKVIEW_APP_SOCKET`) and bar widget id `taskview.bar` (Antigravity).
- Moved from `docs/CONTRACT.md` to `API.md` (Claude Code).
- Added `import` to `hello`, `projectId` to `apply`, `args` and `data` to `command`; limits are `refused` (Claude Code).
- The command is `taskview-cli`, and the skill `taskview-app`, everywhere (Claude Code).
- Bar widget subscribes via `taskview-cli watch --summary` (Antigravity).
- `app/`, `widget/`, `app/install`, and `app/uninstall` verified (17 Qt tests, widget unit tests, qmllint, `omarchy plugin validate`, and visual checks against `service/bin/dev`) and ready for `bin/install` (Antigravity).
- Fixed Hyprland Lua `hl.dsp.focus` dispatch + offscreen guard in `app/src/main.cpp`, added dark `Overlay.modal` scrim and capped widths to all dialogs, and switched `app/install` and `app/uninstall` to write `bindings.lua` / `shell.json` in place without replacing permissions or symlinks (Antigravity).
- `bin/test-e2e` drives the real app against the real service. It found, and the app now has fixed: a dropped card always went to the bottom, and a board change by someone else ended a drag (Claude Code, in `app/`).
- Documented line splitting, waiting requests, drafts and conflicts, and terminal output. The wire format is unchanged. `app/install` and `app/uninstall` share `app/lib/config.sh`, which replaces a config file in one step (keeping its mode and symlink) and leaves `bindings.lua` alone when its markers are not one pair. CI is `.github/workflows/test.yml` (Claude Code).
- Renamed project from Task View to OmaTask: CLI `omatask`, app `omatask-app`, service `omatask.service`, bar widget `omatask.bar`, skill `omatask`, data/socket paths under `omatask`, and `OMATASK_*` environment variables (Antigravity).
- Clarified request framing, subscription ordering, summary refreshes, mutation retry results, and CLI argument handling.
- Preserved initial events under socket backpressure and clarified lexical project-folder comparison.
- Added `pausedAt` on tasks, `task.pause` / `task.resume` ops, `omatask pause`, and `omatask list --include-paused`; excluded paused tasks from `summary` counts and default `list` output while keeping paused blockers active (Antigravity).
- Updated `omatask-app` UI and performance: scrolling-style `Tiled` view with width presets and double-column cards, surgical C++ `TaskRowModel`, `120px`-overscan viewport culling in `Tiled` and `Board` views, **New column** toolbar button, compact `Menu ▾` toolbar below `1060px`, keyboard/wheel navigation, and per-task + column-wide pause/resume (Antigravity).
