[English](README.md)

# Codex ↔ Antigravity Handoff

在 **Antigravity 里调用 Codex** 实现需求，或在 **Codex 里调用 Antigravity** 审查代码、处理子任务。这个本地 MCP 插件会返回任务编号和会话编号。写代码时可以让执行方在独立 Git 工作区修改，调度方检查差异、提出返工意见，验收后再应用。

| 在哪里发起 | 可以这样说 | 执行方式 |
| --- | --- | --- |
| Antigravity | “让 Codex 在独立工作区实现这个功能。你检查差异，需要就返工，通过后应用。” | Codex 官方 `app-server`，兼容 `codex exec` |
| Codex | “请让 Antigravity 审查这次改动，指出遗漏的边界条件，再把意见交给我。” | Google 官方 Antigravity CLI `agy` |

## 安装

准备 Node.js **22.13 或更高版本**、Git、已登录的 Codex 和 Antigravity 桌面端。要从 Codex 派工给 Antigravity，还需要安装 `agy` 并登录一次。[Google 官方 CLI 安装说明](https://antigravity.google/docs/cli/getting-started/)

```powershell
git clone https://github.com/ule0p/codex-antigravity-handoff.git
cd codex-antigravity-handoff
npm.cmd ci --ignore-scripts
node bin/handoff.js install --model-per-task
node bin/handoff.js status
```

macOS 和 Linux 将 `npm.cmd` 换成 `npm`。安装后在调度方新开对话。Antigravity 的已安装插件列表会显示 **Codex Antigravity Handoff**。第一次试写代码，可以选一个已有首次提交的 Git 项目。

## 从派工到验收

1. 在对话里指定执行方、项目、修改范围与验收条件，并要求使用独立工作区。插件返回任务编号。
2. 调度方用 `task_wait` 查询已用时间、已完成步数及最近活动。完成后直接审查差异，用 `task_followup` 在原会话、原工作区返工。
3. 验收成功用 `task_apply` 应用补丁，随后可用 `git diff` 核对。放弃则用 `task_discard`。补丁与原项目的本地改动冲突时，独立工作区会保留供检查。

启用 `--model-per-task` 后，每次 Antigravity 派发新 Codex 任务，缺少模型或推理档位就会列出本机选项，等你补齐后再开始。同一任务返工会沿用上轮选择，也可以单独指定要调整的一项。

## 查看任务

```powershell
node bin/handoff.js tasks
node bin/handoff.js task <任务编号> --wait 30
node bin/handoff.js models --for codex
node bin/handoff.js models --for antigravity
```

`task_wait` 默认等待 30 秒，两次查询之间任务继续在后台执行。Codex `app-server` 返回线程编号，Antigravity CLI 返回可续接的会话编号。`agy` 无界面运行使用当前用户的权限策略，必需操作被拒绝时，任务结果会说明原因。

## 安装位置与升级

| 选项 | 用途 |
| --- | --- |
| `install --antigravity-only --model-per-task` | 只安装 Antigravity 调用 Codex 的入口 |
| `install --codex-only` | 只安装 Codex 调用 Antigravity 的入口 |
| `HANDOFF_HOME` | 保存数据库、日志和独立工作区，默认是 `%USERPROFILE%\.duet` |
| `DUET_CODEX_BIN`、`DUET_AGY_BIN` | 指定自定义安装的程序绝对路径 |
| `node bin/handoff.js uninstall` | 卸载本项目管理的集成，保留任务记录 |

如果希望新安装从一开始就把任务数据放在 E 盘，先在 PowerShell 设置 `$env:HANDOFF_HOME = 'E:\HandoffData'`，再运行安装命令。通过终端查询同一份历史时也要设置这个变量。Antigravity 的注册入口位于用户配置目录，指向当前源码，请保留源码和 `node_modules`。

已有 Duet 安装可以沿用原数据库、`duet_bridge` 插件注册名和 `duet` MCP 服务名。等正在执行的任务结束后，在新版源码目录重新执行相应的安装命令即可更新入口。已有工作区继续使用原路径。`node bin/handoff.js sync` 可预览 MCP、技能和规则的同步计划。

## 测试与来源

运行 `npm test`。本地测试用两个命令行客户端的测试替身覆盖双向 MCP 派工、进度、取消、模型选择、同会话返工及补丁冲突。CI 配置包含 Windows 和 Ubuntu。

本项目基于 RealFoye 的 `codex-antigravity-duet`，起点提交为 `a55030d`，保留原作者的 MIT 版权声明。此版本加入 Windows 支持、逐任务模型选择、进度报告，并使用官方客户端实现双向派工。[上游源码](https://github.com/RealFoye/codex-antigravity-duet/tree/a55030d) · [MIT 许可证](LICENSE)
