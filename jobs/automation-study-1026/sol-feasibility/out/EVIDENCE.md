# 证据索引与复核说明

本文件是 REPORT.md 的路径索引及补充证据，不改变报告的结论范围。所有行号均为此次读取的静态源码行号。

## 根路径与别名

- P：`D:/CCSwitch/RemoteAgent/shell-room-0.19/room-plugin`。
- N：`P/node_modules/@getpaseo`。
- S：归档 `C:/Program Files/Paseo/resources/app.asar` 内的 `node_modules/@getpaseo/server/dist/server/server`。这是 asar 成员路径，不是普通目录。
- K：同一归档内 `node_modules/@getpaseo/cli/dist`。

|报告简称|完整文件位置（相对上述根）|
|---|---|
|控|P/server/controller.ts|
|账|P/shared/core/controller.ts|
|适|P/server/adapter/paseo.ts|
|核|P/server/controller-result.ts|
|RPC|P/server/controller-rpc.ts|
|SDK|N/client/dist/daemon-client.d.ts|
|生命周期|N/plugin/dist/server/lifecycle.d.ts|
|消息|N/protocol/dist/messages.d.ts|
|类型|N/protocol/dist/agent-types.d.ts|
|CLI|K/utils/caller-agent.js|
|Run|K/commands/agent/run.js|
|会|S/session.js|
|意|S/agent/create-agent/intent.js|
|工具|S/agent/tools/paseo-tools.js|
|Claude|S/agent/providers/claude/subagents/live-source.js|
|通知|S/agent/providers/claude/task-notification-tool-call.js|
|Codex|S/agent/providers/codex-app-server-agent.js|
|子仓|S/agent/provider-subagents/store.js|

版本依据：P/package.json:3,17–19；N/client/package.json、N/plugin/package.json、N/protocol/package.json 的 version 均实际读取为 0.8.0；asar 内 `node_modules/@getpaseo/server/package.json:3` 为 0.13.0。声明版本相同不代表已完成运行时兼容性验证。

## A 的关键证据

1. **当前提示不等于注册表**。适:160–166 仅返回 callId/title，忽略协议 detail.childSessionId、工具状态与 log；适:305–315 仅处理 isLive 且快照 status=running 的时间线。控:290–296 还要求已有总控房间、tasksRequired 和 latestActiveStage，按整房 call_id 去重。账:408 只将提示投影到 task.unregistered；client/task-board.tsx:32–33 仅画警告，没有生成 line/round。
2. **已有 agent.created 没有纳管**。P/index.server.ts:89–95 仅计数、记录活动、唤醒 service；生命周期:15–21 的 PluginHookAgent 已带 parentAgentId。S/plugins/lifecycle/index.js:44–52 从父标签转换；S/agent/agent-manager.js:732–742 在注册标签后 emit agent.created（internal agent 除外）。
3. **补扫基础已存在**。适:260–335 首次分页列表+订阅，合并请求期间变更，随后处理 agent_update，60秒安全补扫。快照含归档项；不能仅靠创建事件，也不能把缺失列表成员当成任务结束。P/server/controller-engine.ts:24–32 接观察回调，:111–130 当前只订阅已有总控/正式任务线的运行时间线，需扩展观测集合。
4. **原生父子关系**。N/protocol/dist/agent-labels.js:1,9–16 定义 `paseo.parent-agent-id`。CLI:4–14 校验 PASEO_AGENT_ID 在目标宿主存在，Run:447–448,510–522 传 callerAgentId；会:3280–3315 解析 caller 并调用 resolveCreateAgentIntent。意:2–16 根据 caller 写父标签，legacyDetached 删除父标签，包括显式注入的标签。工具:1185–1205 的 MCP 创建传 caller/labels/detached；S/agent/create-agent/create.js:123–149 调同一意图解析。未提供 caller 的顶层工具没有天然父ID。
5. **内部子任务不是独立 Paseo agent**。SDK:773–777 是独立的 provider-subagent 列表/时间线接口。消息:10897–10973 给 descriptor/status/嵌套父/时间/工具关联、epoch/reset/gap/分页，:10975 起另有更新消息。不能把 provider-subagent id 直接当 agents.ref(id) 去停止、归档或返工。
6. **Claude 后台分流**。Claude:3–23 明确 local_agent/local_workflow 属子任务，local_bash 被过滤；:80–83 注明后台子任务可晚于父回合；:213–230 排除 skip_transcript 和非子任务。通知:240–285 将任务通知转换为带 taskId/toolUseId/status/outputFile 元信息的合成 plain_text 工具项。后台 shell 并非不可观察，但需单独作业适配，不能依靠现有 subagentCall。
7. **Codex**。Codex:4595–4634 用 childThreadId 发 provider_subagent upsert 和子时间线，保留 toolCallId/parentSubagentId。兼容旧 collabAgentToolCall 与新 subAgentActivity 的分支存在，但本次没有实际启动任何版本验证。
8. **生命周期与所有权不可伪造**。控:1318 正式创建带房间/线/轮/角色标签与 parent；:1330 恢复时按标签找候选；:1422–1436 校验实际 agent。控:1116–1124 禁止主目录、互含目录和跨房活跃目录重叠。意:22–26 表明原生子可继承父工作区/cwd。观察导入不能通过正式 dispatch 绕过这些约束，更不能自动“补发”任务。
9. **交付限制**。核:46–69 固定读取 workdir 下 DELIVERY.md/REVIEW.md，检查 realpath/mtime，最多读首尾64KiB；控:395–421 依赖正式 round 的 messageId/startedAt/mainDigest 等事实。原生任务无这些契约时不应伪造 checks passed。子仓:14–18 为内存描述符/时间线；:46–59 观测时间或提供方时间生成 createdAt/updatedAt，updatedAt 不是普适的准确结束时刻。需要显式记录终态事件时间、来源及缺口。
10. **事件兼容性**。P/shared/core/validate.ts:170–172 只检查已知事件及必需字段，不拒绝额外字段；账:419 等 reducer 逐字段构造投影，额外字段不会自动成为 state。P/server/store.ts:128–133 对未知事件、未来event_version/协议进入只读，:159–164 有既有最低写者升级标记。仅可选字段适合补充事实；权能或状态转换改变应设计新协议/最低写者，且更新类型、校验、回放、投影、快照和测试。

## B 的补充边界

- **人点头与总控判断有区别**。P/templates/roles/controller-tasks.md:5,38,46 要求 task new 后停等，done 前确认终验通过，但注明“插件不强制”。控:1438–1444 的卡片快捷动作必须 checks 全绿且未已有 review；控:1478–1480 的 CLI review 可由总控直接调用。控:1655–1687 的 done 仅卡运行/残留/派出竞态，没有强制 checks/verdict/review。independent（控:1205）是新会话规则，不是独立人审门槛。
- **机械核对不等于质量**。核:71–102 检查声明格式和状态事实；`结论: 不通过` 也是格式合法，verdict 单独保存。实施自检退出码是结果文件内的文本，本函数没有执行测试命令。回报注入关键字扫描在控:417–418，不能当成完整的指令安全证明。主Git摘要相同不能证明已有dirty文件内容未变；跨目录写入也没有完整沙箱保障。
- **档位与单次覆盖**。P/shared/controller-settings.ts:4–6 是 host 范围厂商/档位配置。账:41–67 是房间规矩及默认上限4、返工原会话空闲1小时/上下文30万、quiet10分钟；“两次失败换家/终验后提交等”是text指导，不是硬逻辑。账:106,336–347 的单次覆盖是 model/thinking/fast，不含自主决策授权。
- **现有冻结/失效机制可复用**。控:1482–1491 将 brief、档位、provider/model/thinking/mode/fast/terminal/independent、计划revision做批准指纹；变更后使原批准失效。扩展规则时还要纳入新任务revision、授权范围、相关自动化策略版本，不能把旧指纹当成已覆盖新规则。
- **暂停不等于停工**。控:1127–1135 的暂停只挡派出/消息送达，文字明确正在跑的继续。全局自动化熔断建议先停止后续调度；“停止全部”应单独定义对象/影响，不能杀无所有权的观察作业。原生绕行子任务在创建后才能被观察到，现有并发/预算闸门没有拦截其启动。
- **预算并不存在于总控执行路径**。控:604 虽把旧 guards 写进创建事件，P/server/engine.ts:182–195 会跳过 controller；P/server/controller-engine.ts:93–130 没有返工轮数/累计Token预算/硬时限闸门。quietMs是无动作提醒，reworkTokens是原会话复用阈值，都不是预算。provider-subagent descriptor 没有可通用计算费用的token账单；subtitle文本不能当可靠预算数据，缺用量时应停自动续轮或按事先约定时长额度处理。
- **危险动作不能只凭用途文字检测**。类型:402–424 的完整权限请求包括input/detail；适:31、:255 将请求缩成id/name/kind/title。生命周期:78–90 无全局before-tool-execution钩子；大多数默认档位已bypass/full-access（账:51–55）。需要执行层限制/精确允许的工具与参数，未知保持人审。P/README.md:473 亦明确PASEO_AGENT_ID与RPC调用方检查不是鉴权。
- **自动决定要真实记身份**。账:155,506 的task_confirmed仅host；:143,498 的暂停仅host；:527 的delivery_next_requested亦仅host。不能调用这些现有入口后谎写“主持人同意”。应新增policy决策事实，关联规则、证据、失效条件，映射到允许的状态转换。
- **等待节点清单补充**。P/shared/core/controller-attention.ts:14–34 还包括批量派前同意、已同意但派出失败/不明、权限失效中断、静默提示。控:1533–1542 可重试待派/未知派出；:1778–1785 的重启总控会取消当前活动/待权限，仍应显式决定。控:1702–1722 的结束房间会停止线、处理残留、收尾与归档，不能当成无副作用的隐藏按钮。

## C 的入口与数据

P/index.client.tsx:65–77 已有 slash/面板/命令入口，:97–117 任务台pill从已绑定entries生成，:128–140 为普通会话提供“接入/新建”，:188–195 响应agent订阅变更。RPC:30–41 只找已有房间绑定；P/client/controller-panel.tsx:44–52 的空状态是“尚未接入任务台”。因此不要求修改Paseo本体即可显示观察面板，但要扩展panel/entries RPC判别类型与缓存键（host/daemon/agent/workspace）。

控:563–572 要求现有会话使用bypass，显式switchBypass才能切换。控:575–607 创建记录、规则和计划，:609–636 可建会话/工作区，:617 新总控可注入说明，:646–661绑定。观察视图应绕开这些副作用，并为未来显式升级定义独立模式/所有权迁移。账:503 的tasks_enabled只接受尚无任务线的房间，需要单独迁移而非改历史事件。

## 离线检查

`offline-tests.log` 保存完整TAP与 `EXIT_CODE=0`，14/14通过：

- 被审原有纯函数测试：tests/room-015-tasks-core.test.ts 7项；tests/controller-record.test.ts 3项。读取源码直接用本机Node v24.16.0的类型擦除执行，无编译输出。
- out/offline-probes.test.mjs 4项：额外字段通过校验但不投影；task_confirmed的policy actor被拒；现有subagentCall忽略身份/状态、plain_text create/notification不被识别；收尾账本校验不要求review通过。
- 为避免导入适配器触发环境行为，subagentCall探针通过本地TypeScript AST只提取该纯函数进行执行，不实例化连接/适配器。它证明解析规则，不证明真实流一定完整。
- 测试没有验证未来方案已经实现，也没有执行网络、守护进程、UI、真实模型任务或全量测试。

`inspect-asar.cjs` 使用普通Node以只读文件描述符解析ASAR头与指定成员；没有运行Paseo.exe，没有加载归档里的业务模块。`installed-source.log` 保存报告所用安装包片段和每次读取退出码。
