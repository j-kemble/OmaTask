# Task View: contract between the service, the CLI and the app

Status: protocol 1. Change this file in the same commit as any change it describes.

## Who owns what

Two agents share this working tree. Edit only your own folders, and commit with explicit paths
(`git add service && git commit -- service`), never `git add -A`.

| Path | Owner | What |
|---|---|---|
| `API.md` | both | This file (`docs/CONTRACT.md` links here). Add to the log at the end when you change it. |
| `service/` | Claude Code | Service (Node, TypeScript) and the `taskview-cli` command |
| `skills/taskview-app/` | Claude Code | The skill that teaches agents the command |
| `app/` | Antigravity | Qt Quick app, binary `taskview-app` |
| `widget/` | Antigravity | Thin Omarchy bar widget |
| `tests/e2e/`, `bin/test-e2e` | Claude Code | The real app against the real service |
| `bin/install`, `bin/uninstall` | Claude Code | Run `service/install`, then `app/install`, and the reverse |
| `app/install`, `app/uninstall` | Antigravity | App, `.desktop` file, widget, and the `Super+Shift+K` binding |

## Processes and files

- **Service**: systemd user unit `taskview.service`. The only process that writes the board.
- **Data**: `$XDG_DATA_HOME/taskview/board.json` (default `~/.local/share/taskview`). Private to
  the service: nobody else reads or writes it.
- **Programs**: `service/install` copies them to `~/.local/lib/taskview`. The command is
  `taskview-cli` and the skill `taskview-app`. The Paseo plugin called Task View is separate software:
  its `taskview` command and `taskview` skill are never touched or used.
- **Socket**: `$XDG_RUNTIME_DIR/taskview/taskview.sock`, folder mode 0700, socket mode 0600.
- **Overrides**, honoured by the service, the CLI, the app and the widget: `TASKVIEW_SOCKET` (socket
  path). Service only: `TASKVIEW_DATA_DIR`, and `TASKVIEW_IMPORT_FROM` (a board file, or empty for no
  import).
- **Import**: on its first start with no board of its own, the service copies
  `${PASEO_HOME:-~/.paseo}/plugin-data/taskview/board.json` if it exists. It only reads that file. It
  records the import in `import.json` and never looks there again.
- **Development**: `service/bin/dev [--reset]` builds and runs the service on `/tmp/taskview-dev-$UID/taskview.sock` with
  sample data and prints the `TASKVIEW_SOCKET` to use. Never develop against the real socket.

## Wire protocol

UTF-8 JSON, one object per line (`\n`), in both directions, on the Unix socket. Requests on one
connection may be answered out of order; match on `id`. Ignore unknown fields and unknown events.

```
-> {"id":1,"method":"apply","params":{...}}
<- {"id":1,"result":{...}}
<- {"id":1,"error":{"code":"refused","message":"Task T-9 does not exist"}}
<- {"event":"board","data":{...}}
```

`id` is a number or string chosen by the client. Error codes:

| Code | Meaning | Client should |
|---|---|---|
| `refused` | The board's rules said no, or a text is too long or a date not real. `message` is written for the user. | Show it, drop the change |
| `invalid` | Malformed request | Treat as a bug |
| `unknown_method` | Newer client than service | Treat as a bug |
| `internal` | Saving failed, for example a full disk | Show it, keep the user's text, allow retry |

A request line may be up to 5 MB; a longer one closes the connection. A `board` line can reach 20 MB.

### Methods

| Method | Params | Result |
|---|---|---|
| `hello` | `{}` | `{protocol: 1, version, session, dataDir, import}`. `import` is `{from, at, tasks, notes, error}` or `null`. |
| `board.get` | `{}` | `{board, session}` |
| `subscribe` | `{topics: ["board" and/or "summary"]}` | `{topics}`, then one event per topic at once, and again after changes |
| `apply` | `{op, origin?}` | `{revision, taskIds, columnId?, noteId?, projectId?}` after the board is saved |
| `command` | `{command, input or args, caller: {kind?, name, provider?, agentId?, cwd}}` | `{text, data?, isError?}`. For the CLI. `args` holds shell text, `input` typed JSON. |

`apply` acts as the user (`{kind:"user", name:"You"}`). Subscribing again replaces the topics;
`topics: []` unsubscribes. The `board` event of a change can arrive before the answer to its `apply`.

### Events

- `board`: `{board, session, change}`. Always the whole board. A slow reader skips intermediate
  revisions and gets the latest. `change` is `null` in the first event, else
  `{taskIds, noteIds, byAgent}`: what was changed, created or deleted since the last event on this connection, with `byAgent`
  the subset of those IDs an agent changed last (for a highlight). Compare `board.revision` to
  ignore stale data.
- `summary`: `{revision, open, overdue, dueToday, columns: [{id, name, tone, done, count}]}`. Counts
  leave out archived tasks. `open` counts tasks that are not completed. Sent when a value other than
  `revision` changes, and at local midnight. The bar widget should use only this.

`session` is `{id, loadedRevision}` and changes when the service restarts.

### Retrying safely

If the connection drops before an `apply` is answered, reconnect and send it again with the same
`origin`; a change already on the board is not made twice. For a first attempt, `origin` may be left
out if the client never retries.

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
           completedAt|null, completedFrom|null, archivedAt|null }
Note     { id: "N-3", title, body, createdBy, createdAt, updatedBy, updatedAt }
Actor    { kind: "user"|"agent", name, agentId?, provider? }   // provider: "claude", "codex", ...
```

- The order of a column's tasks is their order in `board.tasks`, archived ones left out.
- A task is archived when `archivedAt` is set, completed when `completedAt` is set. Moving a task into a
  `done` column completes it; moving it out reopens it.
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
title, description or note, and offer the user both versions when it is refused.

`fields.project` is `{id, name}` of a project in `board.projects`. `fields.assignee` is an Actor: the user,
or an agent already seen on the board. The service fills in the current
project name, and refuses a project that is not in the list. Project names and folders are unique.

## CLI: `taskview-cli`

Text for people and agents by default; `--json` prints data. `-` as a value reads standard input. Exit code 0, or 1 with the
reason on stderr. `--as NAME` (or `TASKVIEW_AS`) signs changes; `--as user` signs as the user.

```
taskview-cli list | get | create | update | move | comment | checklist | archive
taskview-cli columns | priorities | projects        list, create, update, move (not projects), delete
taskview-cli notes-read | notes-write
taskview-cli board                                  the whole board as JSON
taskview-cli watch [--summary]                      the live events, one JSON object per line
taskview-cli status                                 is the service up, and where its data is
taskview-cli open [T-12]                            shows the app, on that task
taskview-cli help [command]
```

## App: `taskview-app`

One instance, coordinated over `$XDG_RUNTIME_DIR/taskview/app.sock` (override: `TASKVIEW_APP_SOCKET`).
A second start passes its request to the first.

```
taskview-app                 show the window
taskview-app toggle          show, or hide when focused. Bound to Super+Shift+K.
taskview-app new             show with quick add open
taskview-app task T-12       show with that task open
```

When the socket is missing or closes, show that the service is not running, keep the last board visible
but read-only, and reconnect with a short backoff.

## Bar widget: `taskview.bar`

Installed at `~/.config/omarchy/plugins/taskview.bar/`. Subscribes to `summary` via
`taskview-cli watch --summary` (inheriting `TASKVIEW_SOCKET`), displays open/overdue counts with a
quick status popup, and launches `taskview-app toggle` / `taskview-app new`.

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
