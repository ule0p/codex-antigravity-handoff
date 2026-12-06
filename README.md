# Codex ↔ Antigravity Handoff

[![Tests](https://github.com/ule0p/codex-antigravity-handoff/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/ule0p/codex-antigravity-handoff/actions/workflows/test.yml) [![Latest release](https://img.shields.io/github/v/release/ule0p/codex-antigravity-handoff)](https://github.com/ule0p/codex-antigravity-handoff/releases/latest) [![License](https://img.shields.io/github/license/ule0p/codex-antigravity-handoff)](LICENSE) · [简体中文](README.zh-CN.md)

Let **Antigravity plan and review while Codex writes the patch**, or ask **Antigravity for a second review from inside Codex**. This local MCP bridge returns a task ID to the calling chat. For edits, it can give the receiving agent a separate Git worktree and bring the patch back when you accept it.

| Start in | Try saying |
| --- | --- |
| **Antigravity** | “Have Codex add a Windows installation example to the README in an isolated worktree. Check the commands against this project and show me the diff before applying it.” |
| **Codex** | “Ask Antigravity to read the README and `package.json`. Which installation step, if any, would fail for a new contributor? Give me the command and the reason.” |

[Quick start](#quick-start) · [Review and revise](#review-and-revise) · [Models and progress](#models-and-progress) · [Troubleshooting](#troubleshooting)

## Quick start

You need **Node.js 22.13+** and **Git**. To hand work to Codex, sign in to your Codex CLI or desktop client. To hand work to Antigravity from Codex, install Google’s `agy` CLI and run it once to sign in. The Antigravity desktop app hosts the plugin when you start there. [Official Antigravity CLI setup](https://antigravity.google/docs/cli/getting-started/)

On Windows, if you want task data and worktrees on E:, run `$env:HANDOFF_HOME = 'E:\HandoffData'` in PowerShell before installing. Run these commands from the folder where you want to keep the plugin source.

```sh
git clone https://github.com/ule0p/codex-antigravity-handoff.git
cd codex-antigravity-handoff
npm ci --ignore-scripts
node bin/handoff.js install --model-per-task
node bin/handoff.js status
```

In PowerShell, `npm.cmd` also works. For a two-way install, look for `OK` beside the Codex MCP server, the Antigravity plugin and both CLIs. Open a **new chat** in the calling app. Antigravity lists the plugin as **Codex Antigravity Handoff**.

<details>
<summary>Verify both directions with a read-only first task</summary>

| In this chat | Send this prompt | Reply to look for |
| --- | --- | --- |
| Antigravity | Ask Codex to reply with exactly `HANDOFF_CX_OK`. | `HANDOFF_CX_OK` |
| Codex | Ask Antigravity to reply with exactly `HANDOFF_AG_OK`. | `HANDOFF_AG_OK` |
| Same Codex chat | Continue the **same Antigravity task**. Ask it to append `_RESUMED` to its previous reply. | `HANDOFF_AG_OK_RESUMED` |

These replies were verified on Windows with the real Codex `app-server` and Antigravity `agy` clients. When the bridge asks for a model, choose one of the options it lists. The follow-up has its own task ID and keeps the Antigravity conversation ID.

</details>

## Review and revise

Open a project with at least one Git commit. Ask for an **isolated edit** to start from the project’s current commit. The calling agent gets a summary and a diff. Large diffs are saved to a file whose path appears in the result.

```mermaid
sequenceDiagram
    participant C as Calling agent
    participant W as Agent in worktree
    participant P as Project
    C->>W: Task and acceptance criteria
    W-->>C: Changes and diff
    opt A revision is needed
        C->>W: Feedback in the same session
        W-->>C: Updated diff
    end
    C->>P: Apply the accepted patch
```

- **Request a revision** with `task_followup`. For example, “Keep the Windows example, add its Bash equivalent, then show me the new diff.” The worker continues in the same worktree.
- **Accept** with `task_apply`. This brings the patch into your working tree. Review it with `git diff` and `git status`, then commit when ready.
- **Discard** with `task_discard` to remove the isolated worktree. If a patch conflicts with local edits, the worktree stays available for inspection.

## Models and progress

With `--model-per-task`, a new Antigravity → Codex task asks for any missing model or reasoning effort. Pick a combination reported by your installed Codex client. A revision inherits that task’s choices, and you can override either one. Antigravity → Codex uses `codex app-server` with a `codex exec` fallback. Codex → Antigravity uses the official `agy` CLI.

From the plugin checkout, replace `TASK_ID` with the ID returned to the chat.

```sh
node bin/handoff.js models --for codex
node bin/handoff.js models --for antigravity
node bin/handoff.js tasks
node bin/handoff.js task TASK_ID --wait 30
```

`task_wait` returns after 30 seconds by default. If the task is still running, the report shows elapsed time, completed steps and the latest activity the client reported. Use the same ID to check again.

## Installation and storage

| Option | When to use it |
| --- | --- |
| `install --antigravity-only --model-per-task` | Install only the Antigravity → Codex entry point. |
| `install --codex-only` | Install only the Codex → Antigravity entry point. |
| `HANDOFF_HOME` | Choose where to store the database, logs and worktrees. The default is `~/.duet`. Set it for terminal commands that should read the same history. |
| `DUET_CODEX_BIN`, `DUET_AGY_BIN` | Supply an absolute path if a client is installed outside the usual locations. |
| `node bin/handoff.js uninstall` | Remove the registered integration and keep task history. |

The installer registers this checkout, so keep its source and `node_modules` on disk. Antigravity’s plugin registration lives in your user profile. Existing Duet users can reuse their database, `duet_bridge` registration and `duet` MCP server name. After active jobs finish, rerun the installer from this checkout. Existing worktrees keep their original paths. To preview optional MCP, skill and rule synchronization, run `node bin/handoff.js sync`.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| The calling chat cannot find the other agent | Run `node bin/handoff.js status`. Check the registration for that direction, restart the app’s MCP server and open a new chat. |
| Antigravity opens on the desktop but Codex cannot dispatch to it | Check the `CLI (agy)` line in `status`. Start `agy` in a terminal to complete sign-in. Headless tasks use the CLI’s configured permissions. |
| An isolated edit cannot start | Run `git status` and `git log -1` in the target project. A worktree needs a repository with a first commit. |
| You want to find an edit on disk | Open the task report and read its `Worktree` and `Full diff` paths. The `Database` line in `status` shows the active data directory. |

## Contributing

Run `npm ci --ignore-scripts` and `npm test` from the checkout. The tests use local CLI fixtures for delegation, cancellation, revision, and patch conflicts. CI covers Windows and Ubuntu on Node.js 22 and 24. For a bug report, include the handoff direction, operating system, client versions and the relevant error. [Open an issue](https://github.com/ule0p/codex-antigravity-handoff/issues)

## License and origin

Based on RealFoye’s `codex-antigravity-duet` at commit `a55030d`, with the original MIT notice retained. This edition adds Windows support, per-task Codex model selection and activity reporting, and implements Antigravity dispatch through Google’s official CLI. [Upstream source](https://github.com/RealFoye/codex-antigravity-duet/tree/a55030d) · [MIT license](LICENSE)
