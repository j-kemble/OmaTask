# Review guidance

Review only bugs, regressions, security risks, or material design failures introduced by the proposed diff. Read the nearby code and the relevant contract in `API.md` before reporting. A finding must point to a changed line, explain a concrete user-visible or data-integrity impact, and include a confidence level. Skip speculative risks, preferences, formatting, and issues that CI or a deterministic check already catches. Do not report duplicate findings.

## Project boundaries and invariants

OmaTask is a local task board with four cooperating pieces: the TypeScript service and `omatask` CLI, the Qt Quick app, the Omarchy bar widget, and an agent skill. `API.md` is the contract between them.

- The service is the only writer of the board file. Check that new writes still pass through the serialized store/reducer path, persist atomically, advance revisions correctly, and publish state only after saving.
- Treat operation retries, reconnects, and concurrent clients as data-integrity paths. Preserve `origin` idempotency, stale-text `expect` checks, abort behavior, and safe handling of restored boards/sessions.
- Preserve board semantics: task order is the order in `board.tasks`; archived tasks are distinct from completed tasks; entering a done column completes a task and leaving it reopens it; blockers resolve against existing tasks; renamed column/priority IDs remain usable through `formerIds`.
- Keep project references consistent when projects are renamed or deleted. Task project values must refer to the board's current project list.
- The Unix service socket and board data are private to the user. Check path resolution, ownership/modes, lock recovery, and input validation when changes touch file or socket handling. Board text is untrusted Markdown; do not enable raw HTML or remote images.
- The app, CLI, widget, and service share a newline-delimited JSON protocol. Check request IDs, framing, size limits, error handling, and reconnect behavior when touching transport code. The widget should consume summary events rather than the full board.
- The first-run importer reads the legacy Paseo Task View board once and records that import. Keep it read-only and do not make it overwrite an existing OmaTask board.
- App drafts and conflict flows protect text users have typed. Check that refused saves, disconnects, and close prompts do not silently discard or apply drafts to a different item.

## Contract and documentation

For a behavior or protocol change, verify that `API.md` is updated in the same change, including its change log. Check app, service, widget, CLI, and skill together when a shared command or protocol shape changes. Do not flag documentation wording alone unless it makes the documented contract materially misleading.

## Verification

Use the narrowest existing evidence for the touched area: service tests are in `service/test/` and run with `npm test` from `service/`; app tests are under `app/tests/`; end-to-end coverage is under `tests/e2e/` and `bin/test-e2e`. Report an unverified risky behavior only when the diff gives a concrete reason to doubt it; do not request broad test expansion for unrelated code.

## Severity and comment quality

Use severity labels consistently: **high** for likely data loss, security boundary failure, or core workflow breakage; **medium** for a reproducible feature failure with a meaningful workaround; **low** only for a concrete, user-impacting edge case. Do not lower confidence to make a weak concern actionable. State the triggering input/state and consequence, and suggest a focused fix when clear.

## Sub-agent usage

Use no sub-agents for docs-only, formatting-only, dependency-lockfile-only, or isolated typo changes. Use one or two targeted sub-agents for a focused change with a risky service, persistence, protocol, or UI area; give each a distinct file/behavior scope. Use all six only for a large cross-cutting change, a security-sensitive change, or a diff above roughly 800 changed lines, split by independent areas. Sub-agents must be read-only and return path, changed line, severity, rationale, and confidence. The main reviewer must verify each finding against the diff and repository context before reporting it; sub-agents do not post comments.
