[简体中文](README.zh-CN.md)

# Codex ↔ Antigravity Handoff

Hand a coding task from **Google Antigravity to OpenAI Codex**, or ask **Codex to delegate to Antigravity**. This local MCP bridge keeps the receiving agent’s session ID, runs edits in a separate Git worktree when requested, and returns a diff for the caller to review and apply.

| Start in | Ask for | Where the task runs |
| --- | --- | --- |
| Antigravity | “Have Codex implement this change in an isolated worktree. Review the diff before applying it.” | Codex `app-server`, with `codex exec` as a fallback |
| Codex | “Ask Antigravity to review this change and report any missing test cases.” | The official Antigravity CLI, `agy` |

## Quick start

Install Node.js **22.13 or later**, Git, a signed-in Codex CLI or desktop installation, and the Antigravity app. For Codex → Antigravity, install `agy` and sign in once. [Official Antigravity CLI installation](https://antigravity.google/docs/cli/getting-started/)

```sh
git clone https://github.com/ule0p/codex-antigravity-handoff.git
cd codex-antigravity-handoff
npm ci --ignore-scripts
node bin/handoff.js install --model-per-task
node bin/handoff.js status
```

On Windows PowerShell, `npm.cmd ci --ignore-scripts` also works. Open a new chat in the calling app after installation. Antigravity lists **Codex Antigravity Handoff** under installed plugins. For the first isolated edit, choose a Git repository with at least one commit.

## Try a review loop

1. **Delegate.** In either app, name the other agent, describe the change, give acceptance criteria, and ask for an isolated edit. The caller receives a task ID.
2. **Review.** `task_wait` reports elapsed time, completed steps and the latest reported activity. When the task finishes, it returns the diff. Ask for a revision with `task_followup` to continue the same session and worktree.
3. **Apply.** `task_apply` applies the reviewed patch to the original working tree. You can inspect it with `git diff`. `task_discard` drops the isolated edits. If the patch conflicts with local changes, the worktree stays available for review.

With `--model-per-task`, Antigravity lists the Codex models and reasoning levels available on your machine whenever either choice is missing. A revision inherits the choice for that task. You can also specify both in the request. The model catalog comes from your installed client.

## Inspect a task

```sh
node bin/handoff.js tasks
node bin/handoff.js task <task-id> --wait 30
node bin/handoff.js models --for codex
node bin/handoff.js models --for antigravity
```

`task_wait` defaults to 30 seconds. The detached worker keeps running between polls. Codex `app-server` tasks return a thread ID. Antigravity tasks return an `agy` conversation ID and can be resumed with `task_followup`. Headless `agy` uses the host’s normal permission policy. Its result reports a denied action when a required operation cannot proceed.

## Installation and storage

| Setting | Behavior |
| --- | --- |
| `install --antigravity-only --model-per-task` | Register the Antigravity plugin for Antigravity → Codex |
| `install --codex-only` | Register the MCP server in Codex for Codex → Antigravity |
| `HANDOFF_HOME` | Directory for the task database, logs and isolated worktrees. By default this is `~/.duet`. Set it **before installing** to use another disk. Keep it set for terminal commands that should read the same history. |
| `DUET_CODEX_BIN`, `DUET_AGY_BIN` | Optional absolute path to a client installed outside the usual locations |
| `node bin/handoff.js uninstall` | Remove the managed integration and retain task history |

For example, to put a new installation’s task data on an E: drive, set `$env:HANDOFF_HOME = 'E:\HandoffData'` in PowerShell before running the install command. The Antigravity plugin entry stays in the user profile. The installer references this checkout, so keep the checkout and its `node_modules` directory on disk.

Existing Duet users can reuse their task database, plugin registration (`duet_bridge`) and MCP server ID (`duet`). Point an existing installation at this checkout by rerunning the appropriate install command **after active jobs have finished**. Existing worktrees retain their original locations. To preview optional MCP, skill and rule synchronization, run `node bin/handoff.js sync`.

## Development

```sh
npm ci --ignore-scripts
npm test
```

The test suite uses local fixtures for both agent clients. It covers the MCP handoff, model selection, session resumption, progress, cancellation, conflict handling and review-before-apply workflows. The CI matrix runs on Windows and Ubuntu.

## License and origin

This independent project derives from RealFoye’s `codex-antigravity-duet` at commit `a55030d`. It retains the upstream MIT copyright notice. This edition adds Windows support, task-scoped Codex model selection, activity reporting and bidirectional delegation through the official clients. [Upstream source](https://github.com/RealFoye/codex-antigravity-duet/tree/a55030d) · [MIT license](LICENSE)
