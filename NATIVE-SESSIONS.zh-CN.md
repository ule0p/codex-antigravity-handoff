# 使用原生会话 ID 续聊

适用于本机安装的 codex-antigravity-handoff，基于上游 08b4808。验证环境为 Windows、Node.js 24、Antigravity CLI 1.6.4 和本机 Codex app-server。

## 日常操作

在两边各准备一条已经完成过至少一次回复的会话，记下各自的原生 UUID。两个窗口均可保持打开。Antigravity 目标应处于空闲状态。Codex 原窗口持有写入权时，消息自动排入原窗口队列。不要删除锁文件。

在 Codex 中说「请继续 Antigravity 会话 <UUID>，让它审查上次的方案」。在 Antigravity 中说「请继续 Codex 会话 <UUID>，让它分析现有测试结果」。后续在同一聊天里说「继续刚才的任务」。这里的 UUID 应替换成对方原生 ID，不能使用 t_ 开头的任务编号。

已运行的客户端如看不到 session_info，先重载各自的 duet MCP 服务，或在保存工作后重启客户端。重载只需在安装或更新后进行。

## 检查插件
在 Antigravity 的已安装插件中查看 Codex Antigravity Handoff。Automations 下的 Duet desktop inbox 随插件运行，使用当前 Windows 账号权限，仅处理来自本地桥接的桌面任务。关闭插件即可停用。不额外授予自动审批权限。对话内容留在本机的桥接任务记录和双方历史里，模型处理仍由原客户端发送至对应服务。

请在 Antigravity 中要求调用 bridge_status，检查 Desktop inbox 是否为 online，再用 codex_models 查看本机目录和模型是否一致。Windows 版自动发现商店版 Codex，旧版 CLI 的新任务模型清单不再用于拦截已有 Codex 线程。原生恢复时仍会核验会话设置。

## 从 Antigravity 桌面验证

通过插件 Codex Antigravity Handoff 的 duet_bridge 服务，先调用 session_info，再调用 ask_codex 并用 task_wait 等待。下面的文字可以直接发给 Antigravity，将 <UUID> 替换为已打开的 Codex 原生线程 ID。

> 请通过 duet_bridge 的 session_info 检查 Codex 会话 <UUID>，然后用 ask_codex 传入同一个 session_id 和 prompt「这是桌面测试。不要调用工具或改文件，只回复 PONG_703」。省略 cwd、model、effort 和 isolate。用 task_wait 等待，并报告原线程 ID、返回内容和 Desktop queue 编号（如有）。不要另开线程。

在 Codex 原窗口查找带有 [duet task …] 的消息及 PONG_703。若未被占用，桥接正常恢复原线程，不产生排队编号。模型正在执行的消息完成后才会消费排队的请求。不要让双方同时阻塞等待对方。若需要纠正，在接收端直接输入指令或停止响应。

## 接口

- session_info({session_id}) 只读检查对方的本地记录，返回原工作目录、存储位置、模型和推理档位。查询不发送消息。
- ask_antigravity({session_id, prompt}) 和 ask_codex({session_id, prompt}) 根据原生 ID 创建桥接任务。无需指定模型、推理档位和工作区。多工作区会话需传入原工作区之一作为 cwd。
- task_wait({task_id}) 用桥接任务编号查询结果。task_followup({task_id, prompt}) 继续同一会话。默认十轮（首次任务和后续追问合计），按原桥接规则处理。
- 默认请求只读。桌面消息沿用目标客户端权限，只读要求通过消息传达。按 ID 恢复不支持同时创建隔离工作树。需要隔离编辑时另行使用普通新任务。受委派任务无法再递归派工。

## 边界与维护

本机按需只读检查 Codex state_5.sqlite 和 Antigravity 的 SQLite 会话元数据。对话写入交给原生客户端。Windows 上插件随桌面端运行 Duet desktop inbox。它用官方 agentapi send-message --as-user 投递以 [duet task …] 标明来源的消息，按标记匹配回复。桌面组件离线时停止投递，不会从另一个 CLI 进程写入桌面会话。CLI 原生会话仍走 agy。内部元数据格式可能随版本变化。模型采用最近一次生成保存的带档位标识，未发送过的界面下拉选择不保证生效。不识别的模型、工作目录不符、重复存储、忙碌或缺失记录均停止处理。Codex 使用 thread/resume 并在 turn/start 前核验 ID、模型和推理档位。

遇到 active writer 时通过 thread/queue/add 投递，原窗口保留写入权，队列里的消息沿用原客户端权限。只读要求通过消息文字传达，桌面模式不另建只读沙箱。桥接按任务标记匹配回复，最多等待 30 分钟。队列尚未消费时可以取消自己的排队消息，开始执行后请在原窗口停止或纠正。超时后先检查队列，避免重复发送。Google 资格检查仅在明确未发送消息、零轮次零用量且发生 EOF 时最多重试两次。其他失败先检查原会话是否已收到消息。

## 在干净的上游副本恢复补丁

当前安装已包含改动，无需重复应用。在基于上游 08b4808 的干净仓库内，依次执行以下命令。把补丁路径换成实际路径。

```powershell
git apply --check "C:\path\native-sessions.patch"
git apply "C:\path\native-sessions.patch"
npm.cmd ci --ignore-scripts
$env:GIT_CEILING_DIRECTORIES = $env:TEMP
npm.cmd test
node bin/handoff.js install --model-per-task
node bin/handoff.js status
```

更新上游前保留本地分支并检查冲突。补丁不含会话数据库或用户配置。
