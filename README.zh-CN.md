# Codex ↔ Antigravity Handoff

[![自动化测试](https://github.com/ule0p/codex-antigravity-handoff/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/ule0p/codex-antigravity-handoff/actions/workflows/test.yml) [![最新版本](https://img.shields.io/github/v/release/ule0p/codex-antigravity-handoff)](https://github.com/ule0p/codex-antigravity-handoff/releases/latest) [![许可证](https://img.shields.io/github/license/ule0p/codex-antigravity-handoff)](LICENSE) · [English](README.md)

让 **Antigravity 出方案、做验收，Codex 写代码**，也可以在 **Codex 里请 Antigravity 再审一遍**。这个本地 MCP 插件会把任务编号、执行结果和修改差异带回发起对话。需要改文件时，可以让执行方在独立 Git 工作区里动手，等你验收后再把补丁应用到项目。

| 从哪里发起 | 可以直接这样说 |
| --- | --- |
| **Antigravity** | “让 Codex 在独立工作区给 README 补一个 Windows 安装示例。你对照项目检查命令，先把差异给我看，等我确认再应用。” |
| **Codex** | “请 Antigravity 只读检查 README 和 `package.json`。新贡献者照着安装，哪一步可能失败？把命令和原因告诉我。” |

[快速安装](#安装) · [验收与返工](#验收与返工) · [模型与进度](#模型与进度) · [常见问题](#常见问题)

## 安装

准备 **Node.js 22.13 或更高版本**和 **Git**。要派工给 Codex，先登录 Codex CLI 或桌面端。要从 Codex 调用 Antigravity，安装 Google 官方 `agy` CLI，并在终端运行一次完成登录。从 Antigravity 发起任务时，插件由桌面端加载。[Google 官方 CLI 安装说明](https://antigravity.google/docs/cli/getting-started/)

如果想把 Windows 上的任务数据和独立工作区放到 E 盘，先在 PowerShell 设置 `$env:HANDOFF_HOME = 'E:\HandoffData'`。然后进入准备长期存放插件源码的目录，运行以下命令。

```powershell
git clone https://github.com/ule0p/codex-antigravity-handoff.git
cd codex-antigravity-handoff
npm.cmd ci --ignore-scripts
node bin/handoff.js install --model-per-task
node bin/handoff.js status
```

macOS 和 Linux 将 `npm.cmd` 换成 `npm`。双向安装后，在 `status` 中查看 Codex MCP 服务、Antigravity 插件和两个 CLI 是否显示 `OK`。在发起方**新开对话**。Antigravity 的插件列表里会显示 **Codex Antigravity Handoff**。

<details>
<summary>用一个只读任务验证两个方向</summary>

| 在哪里说 | 发给当前助手的话 | 应收到的回复 |
| --- | --- | --- |
| Antigravity | 让 Codex 只回复 `HANDOFF_CX_OK`。 | `HANDOFF_CX_OK` |
| Codex | 让 Antigravity 只回复 `HANDOFF_AG_OK`。 | `HANDOFF_AG_OK` |
| 刚才的 Codex 对话 | 继续**同一个 Antigravity 任务**，让它在上一条回复的末尾加上 `_RESUMED`。 | `HANDOFF_AG_OK_RESUMED` |

这些回复已在 Windows 上用真实 Codex `app-server` 和 Antigravity `agy` 验证。首次出现模型菜单时，从本机列出的选项里选择。返工会拿到新的任务编号，Antigravity 会话编号沿用上一轮。

</details>

## 验收与返工

选择一个至少已有一次 Git 提交的项目，在对话里明确要求**隔离修改**。执行方从当前提交创建独立工作区。任务完成后，发起方会收到修改摘要和差异。差异较大时，结果里会给出完整补丁的文件路径。

```mermaid
sequenceDiagram
    participant C as 发起方
    participant W as 独立工作区中的执行方
    participant P as 原项目
    C->>W: 任务与验收条件
    W-->>C: 修改摘要与差异
    opt 需要返工
        C->>W: 在同一会话给出修改意见
        W-->>C: 返回更新后的差异
    end
    C->>P: 应用验收通过的补丁
```

- **返工**用 `task_followup`。例如“保留 PowerShell 示例，再补上对应的 Bash 写法，把新差异给我看”。执行方会在原会话、原工作区继续做。
- **接受**用 `task_apply`。补丁会进入原项目的工作目录。用 `git diff` 和 `git status` 核对后，你可以自行提交。
- **放弃**用 `task_discard` 删除该独立工作区。如果补丁与你的本地修改冲突，工作区会保留，方便检查。

## 模型与进度

安装时启用 `--model-per-task` 后，每次 Antigravity 派发新的 Codex 任务，缺少模型或推理档位就会询问。可以从本机 Codex 提供的组合中选择。同一任务的返工沿用上一轮的选择，也可以单独改其中一项。Antigravity → Codex 使用 `codex app-server`，兼容 `codex exec`。Codex → Antigravity 使用官方 `agy` CLI。

在插件源码目录执行以下命令。将 `TASK_ID` 换成聊天里返回的任务编号。

```powershell
node bin/handoff.js models --for codex
node bin/handoff.js models --for antigravity
node bin/handoff.js tasks
node bin/handoff.js task TASK_ID --wait 30
```

`task_wait` 默认每次最多等待 30 秒。如果任务还在后台运行，报告会列出已用时间、已完成的步数和客户端上报的最近活动。继续用同一任务编号查询即可。

## 安装选项与存储

| 选项 | 用途 |
| --- | --- |
| `install --antigravity-only --model-per-task` | 只注册 Antigravity 调用 Codex 的入口。 |
| `install --codex-only` | 只注册 Codex 调用 Antigravity 的入口。 |
| `HANDOFF_HOME` | 指定数据库、日志和独立工作区的位置。默认是 `~/.duet`，Windows 通常对应 `%USERPROFILE%\.duet`。在终端查询同一份历史时也要设置这个变量。 |
| `DUET_CODEX_BIN`、`DUET_AGY_BIN` | 客户端安装在自定义位置时，可指定程序的绝对路径。 |
| `node bin/handoff.js uninstall` | 卸载集成，保留任务历史。 |

安装器会注册当前源码的位置，请保留源码和 `node_modules`。Antigravity 的插件注册入口在用户配置目录。已有 Duet 用户可以沿用原数据库、`duet_bridge` 插件注册名和 `duet` MCP 服务名。等正在执行的任务结束后，在新版源码目录重新运行安装命令即可，已有工作区继续使用原路径。`node bin/handoff.js sync` 可预览 MCP、技能和规则的同步计划。

## 常见问题

| 遇到的情况 | 怎样核查 |
| --- | --- |
| 对话里找不到另一个助手的工具 | 运行 `node bin/handoff.js status`，检查对应方向的注册状态。重启应用里的 MCP 服务，再开一个新对话。 |
| Antigravity 桌面端能打开，Codex 却派不进去 | 查看 `status` 里的 `CLI (agy)`。在终端运行 `agy` 完成登录。无界面任务使用该 CLI 配置的权限。 |
| 报错说无法创建隔离工作区 | 在目标项目运行 `git status` 和 `git log -1`，确认它是 Git 仓库，而且已有首次提交。 |
| 想知道文件保存在哪个盘 | 在任务详情里查看 `Worktree` 和 `Full diff` 的实际路径。`status` 中的 `Database` 一行会显示正在使用的数据目录。 |

## 参与贡献

从源码目录运行 `npm ci --ignore-scripts` 和 `npm test`。测试用本地 CLI 测试替身覆盖双向派工、取消、返工和补丁冲突，CI 在 Windows 和 Ubuntu 上分别运行 Node.js 22 和 24。报告问题时，请附上派工方向、操作系统、客户端版本和相关报错。[提交 Issue](https://github.com/ule0p/codex-antigravity-handoff/issues)

## 许可证与来源

本项目基于 RealFoye 的 `codex-antigravity-duet`，起点提交为 `a55030d`，保留了原作者的 MIT 版权声明。此版本加入 Windows 支持、逐任务 Codex 模型选择和活动报告，并通过 Google 官方 CLI 实现向 Antigravity 派工。[上游源码](https://github.com/RealFoye/codex-antigravity-duet/tree/a55030d) · [MIT 许可证](LICENSE)
