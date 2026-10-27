# 房间记录格式（room.jsonl · schema_version 1）

> 0.4 仍用 `schema_version 1`；新事件和可选字段按旧记录可缺的方式向后兼容。新房间的事件与字段见 §5；§4 里讨论与实施模板特有的事件只出现在旧记录中，只读解释。

每个房间一个记录目录（0.3 起默认 `%USERPROFILE%\.paseo\discussion-room\records\<YYYYMMDD>-<短名>\`；0.4 起默认按 `Asia/Shanghai` 计算日期；0.2 及以前、以及主持人手填时，可以仍在项目里），里面：

| 文件 | 来源 | 说明 |
| --- | --- | --- |
| `room.jsonl` | 插件追加 | **唯一事实记录**。一行一个 JSON 事件，只追加，不改旧行 |
| `room.md` | 由 `room.jsonl` 生成 | 人读版。插件每写一行就重新生成；`tools/render-record.mjs` 用同一函数生成，逐字节相同 |
| `结论.md` | 结束房间时 | 记录目录中的完整结论；0.3 记录在项目外时另向项目导出一份，见 §5.4 |
| `任务单-v<N>.md` / `交付说明-r<N>.md` / `验收报告-r<N>.md` | 实施各阶段 | 从回复里的标记块取出后落盘，摘要值记在 `artifact_written` |

插件另在 `~/.paseo/discussion-room/rooms/<roomId>.json` 存状态快照（带 `last_seq`），启动时以 JSONL 为准校正；项目锁在 `~/.paseo/discussion-room/locks/`；0.2 起归档名单在 `~/.paseo/discussion-room/archive.json`（`{ "<roomId>": "<归档时间 ISO>" }`，只影响房间列表默认是否显示，**不删快照、不删记录**）。这三处与 JSONL 分开。

0.3 另在 `~/.paseo/discussion-room/drafts/<roomId>.json` 存主持人未发出的草稿，`new-room.json` 存新建房间表单，`screen.json` 存上次打开的屏幕。草稿不是记录：不进 `room.jsonl`、`room.md`、结论、消息包或快照；日志只记草稿名、表单名与字数。

## 1. 写入规则

- 追加一行 → `fsync` → 再更新内存状态、快照与 `room.md`。进程在任何一步崩溃，重启后从 JSONL 恢复到最后一行。
- `seq` 从 1 开始、连续、不重复；第一行必须是 `room_created`。`room_closed` 之后只允许 `lock_released`、`artifact_written`、`stop_cleared`、`conclusion_exported`、`conclusion_export_failed`、`room_reopened`、`sessions_archived`（0.8 起，归档在关房收束之后写），以及带 `recovery: '0.7.1-r1'` 标记的收尾事件（0.7.1-r1：旧版本可能在 `room_closed` 前留下未确认的回合，恢复路径把核实结果补写在它之后，见 §4「关闭房间的顺序」）。0.7.1-r2 起标记本身不构成放行：带标事件必须在它之前的折叠态里对应一笔真实未了异常（开着的派发、未确认的中断、未关的接力、仍持的锁、待清的停点或当前周期缺失的结论），目标要关联得上，无依据、错目标、重复终态的带标事件按非法处理；0.7.1-r3 起核查扩到逐项关联与收尾顺序——事件声称的参与者、会话（含历史 `agentIds`）、派发 `messageId`、接力 `relay_id`、项目键须与折叠态实际一致，回合未终态前不得先写关节点、放锁或关接力，合法顺序 turns→node→lock→closed 通过；0.7.1-r4 起 `interrupt_confirmed` 还需前缀中该参与者确有未确认的中断请求、且其 `messageId` 目标派发已折到终态（`interruptPending` 旗标单独不构成依据），确认自带的 `messageId`/`relay_id`/`agent_id`（含历史 `agentIds`）须与目标一致——提前、重复、错目标的确认按非法处理；不带标的上述关后事件仍按原清单放行。`room_reopened` 后回到讨论阶段，可继续追加正常事件并再次结束。
- 所有字符串原样存。回复全文存在 `turn_completed.text`，界面只显示前 `ui.displayChars` 字。
- 插件日志（`paseo plugin logs discussion-room`）不写正文，只写房间 id、事件名与计数。

## 2. 公共字段

每行都有：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schema_version` | number | 固定 1 |
| `seq` | number | 房间内序号 |
| `ts` | string | ISO 8601 UTC 时间 |
| `room_id` | string | 房间 UUID |
| `event` | string | 事件名，见 §4 |

按事件可能出现：

| 字段 | 说明 |
| --- | --- |
| `participant_id` | `p1`、`p2`…，建房间时按参与者顺序分配 |
| `agent_id` | 参与者当时的 Paseo 会话 id（重建后换成新会话） |
| `request_id` | 引发这行的 RPC 的 `requestId`（界面 `ui-…`，命令行 `cli-…`）；worker 自己推进时为 `null` 或不写。同一 `requestId` 重复调用不会再写 |
| `stage_run_id` | 阶段的第几次进入，如 `blind-1`、`implement-2`（返工会再次进入） |
| `recovery` | 恢复标记（0.7.1-r1 起）。带 `recovery: '0.7.1-r1'` 的行是异常记录修复写下的：它们核实真实会话之后才落盘，允许出现在 `room_closed` / `relay_closed` 之后。0.7.1-r2 起校验器把标记只当来源标注，另按折叠态核查它确实在收尾一笔未了异常与关联目标才放行 |

## 3. 派活的生命周期

```
dispatch_queued ──发送──> dispatch_accepted ──> [turn_started] ──> [permission_waiting ⇄ permission_resolved]* ──> turn_completed | turn_failed | turn_canceled
       │                        └─ delivered（每条随包送达的抄送一行）
       ├─发送结果未知─> dispatch_unknown ─主持人─> dispatch_confirmed（已收到，继续等）| dispatch_resent（按原编号重发）
       ├─编号冲突───> stop(key_conflict)
       └─讨论模板中断或超时─> skipped
```

- `messageId` 格式 `dr-<roomId 去掉连字符的前 8 位>-<dispatch_queued 的 seq>`。重试、恢复、重发都用同一编号、同一正文、同一投递方式（`delivery` 固定 `default`）。
- 运行计时 `run_ms` = 受理到结束的时长减去权限等待；`wait_ms` = 各段权限等待之和。
- 一个参与者同一时刻最多一条未结束的派活。

## 4. 事件

下表「字段」只列公共字段以外的必填字段（`shared/core/record.ts` 的 `REQUIRED_FIELDS`，校验脚本据此检查）。示例取自 0.1 自测的测试房间（部分 id 与长文本截断为「…」）；标「示意」的几条在自测里没有出现，按格式构造。

### 房间与阶段

**room_created** — 建房间。第一行。

| 字段 | 说明 |
| --- | --- |
| `template` | `discussion` / `implementation` |
| `template_version`、`prompt_version` | 模板 YAML 头里的版本 |
| `short_name`、`project_dir`、`record_dir` | 建房间表单 |
| `participants[]` | `participant_id`、`provider`、`model`、`mode`、`role`（实施：designer / executor / verifier；讨论为 null）、`label`、`write`、`resume`（取自能力表）、`env`（创建会话时带的环境变量） |
| `settings` | `critique`、`guards`（毫秒与次数）、`rebuild_max_chars`、`required_sheet_sections`；0.2 增 `digest`（追问派活是否附房间纪要，默认 true）、`scrub_aliases`（质疑包是否替换厂商别名，默认 true）、`digest_max_chars`（纪要上限，默认 12000） |
| `plugin_version` | 写记录的插件版本，`0.1.0` / `0.2.0` |

0.2 的三个 settings 字段是可选的：0.1 写的记录里没有，读的时候按上面的默认值补齐，记录本身不改写。

```json
{"schema_version":1,"seq":1,"ts":"2026-09-13T14:04:22.053Z","room_id":"fbfdf094-40dd-403c-af1b-df9b1b543116","event":"room_created","request_id":"cli-98ab…","template":"discussion","template_version":1,"prompt_version":1,"short_name":"room-test-d1","project_dir":"D:\\work\\_room-test\\d1","record_dir":"D:\\work\\_room-test\\d1\\输出\\讨论室\\20260913-room-test-d1","participants":[{"participant_id":"p1","provider":"claude","model":null,"mode":"plan","role":null,"label":"Claude","write":"readonly","resume":"native","env":{"CLAUDE_CODE_DISABLE_CLAUDE_MDS":"1"}},{"participant_id":"p2","provider":"kimi","model":null,"mode":"plan","role":null,"label":"Kimi","write":"readonly","resume":"rebuild","env":{}}],"plugin_version":"0.1.0","settings":{"critique":true,"guards":{"discussion_turn_ms":600000,"sheet_turn_ms":3600000,"implement_turn_ms":7200000,"verify_turn_ms":3600000,"discussion_rounds":3,"rework_limit":2,"token_budget":600000},"rebuild_max_chars":60000,"required_sheet_sections":["目标","约束","已选方案","关键选择理由","被排除的方案及原因","验收标准","需要重新请示的条件"]}}
```

**stage_entered** — 进入阶段。`stage`（模板里的阶段 id：讨论 `topic` `blind` `critique` `followup` `verdict` `dispatch`；实施 `requirement` `sheet` `implement` `verify` `close`）、`reason`、`stage_run_id`。

```json
{"schema_version":1,"seq":3,"ts":"2026-09-13T14:04:22.070Z","room_id":"fbfdf094-…","event":"stage_entered","stage":"topic","reason":"主持人出题","stage_run_id":"topic-1","request_id":"cli-9846…"}
```

**stop** — 房间停在某处等主持人（或给一条不阻塞的提示）。`reason`、`message`（状态条显示的那句话）、`detail`（`blocking` 为 false 时是提示，不挡操作；另可带 `gate`、`participant_id`、`version`、`holder_room_id`、`resume_stop`、`regenerated` 等；`regenerated:true` 表示新约束钉住后重建的包仍放不下预算，0.6.1 起旧包先被取代再写这条停点）。

`reason` 取值：`collected`（收齐或停在追问）、`gate`（闸门，`detail.gate` 为 sheet / verify / verdict / close）、`turn_timeout`、`turn_failed`、`round_limit`、`token_limit`、`rework_limit`、`outcome_unknown`、`key_conflict`、`interrupted`、`handover`（`detail.resume_stop` 是接管前房间停着的那个停点，恢复自动推进后原样写回；`token_limit`、`project_missing` 同样带 `resume_stop`，点「知道了，继续」/「目录已恢复，继续」后写回）、`lock_wait`、`missing_block`、`sheet_changed`、`sheet_text_mismatch`（0.6.1，记录的指令单正文与其摘要对不上，不排执行派活）、`delivery_mismatch`、`reopen_failed`、`participant_removed`、`project_missing`、`restart_canceled`、`send_failed`、`stop_unconfirmed`（0.7.1，收尾/关房/恢复时停止或确认没能完成；`detail` 带 `relay_id`、`participant_id`、`messageId`；`detail.blocking` 为 false 时只提示、为 true 时阻塞——确认前一律不放项目锁、不写 `room_closed`、不折叠派发，同一回合已有非阻塞停点时会升级为阻塞而不是再写一条）。

```json
{"schema_version":1,"seq":17,"ts":"2026-09-13T14:13:47.500Z","room_id":"fbfdf094-…","event":"stop","reason":"collected","message":"盲提已收齐：2 家已答。可以进入交叉质疑、追问或裁决。","detail":{"blocking":true}}
```

**stop_cleared** — 停点被解除。`reason`（被解除的停点）、`action`（解除它的动作，如 `enter_critique`、`confirm_sheet`、`lock_acquired`）。

```json
{"schema_version":1,"seq":18,"ts":"2026-09-13T14:14:19.975Z","room_id":"fbfdf094-…","event":"stop_cleared","reason":"collected","action":"enter_critique","request_id":"cli-9f1f…"}
```

**room_closed** — 房间一次结束。`outcome`：`finished`（讨论裁决完）、`accepted`、`accepted_with_defects`、`abandoned`。0.4 起它不一定是最后一行：新版房间可由 `room_reopened` 续接后再次结束。

```json
{"schema_version":1,"seq":54,"ts":"2026-09-13T14:20:24.113Z","room_id":"fbfdf094-…","event":"room_closed","outcome":"finished","request_id":"cli-b9d6…"}
```

**room_reopened**（0.5.0）— 续接已结束或已放弃的新版房间。`note`（续接说明，可空）、`previous_outcome`（`finished` / `abandoned`）、`request_id`。折叠后 `closed`、`finish` 置空，阶段回到 `talk`；历次关闭与续接的 seq、时间、说明保存在 `state.reopens`。续接本身不创建、重开、探测或读取参与者会话。

### 主持人消息与派活

**host_message** — 主持人出题、提交需求、派活正文或抄送。`kind`（`task` 提问 / `cc` 抄送 / `implement` 实施派活，0.7 起）、`to`（参与者 id 列表；`implement` 为 `[执行方 participant_id]`）、`text`、`attachments`（项目内相对路径）。抄送只记录并进入目标参与者的抄送队列，不发送。`implement` 是对话条目，之后按「自动」规则补送给被 @ 的讨论参与者。

```json
{"schema_version":1,"seq":44,"ts":"2026-09-13T15:33:40.513Z","room_id":"69126ce1-95e9-4dbf-82c9-0b2b512be7da","event":"host_message","kind":"cc","to":["p1","p2","p3","p4"],"text":"背景补充：测试文件名统一用小写。","attachments":[],"request_id":"cli-3991727d-53d5-4309-a93d-fa030b6250ac"}
```

**participant_created** — 参与者会话创建（出题或提交需求时一次性创建；重建时也会写）。`provider`、`model`、`mode`、`title`（`[讨论室] <短名> · <角色或 provider>`）、`agent_id`。0.2 增可选的 `user_config`：`skip_user_instructions`（创建时是否带上了能力表里禁用用户级指令的变量）、`env`（**只有变量名，没有值**）。0.1 的记录里没有这个字段，界面按「未禁」显示。R56 记录员/执行方为保持不加载用户级说明而换会话时，可选 `reason: "keep_user_config"`；0.4.1 上下文换新时为 `reason: "context_swap"`。

```json
{"schema_version":1,"seq":7,"ts":"2026-09-13T14:04:22.585Z","room_id":"fbfdf094-…","event":"participant_created","participant_id":"p1","agent_id":"9b87810d-49a6-43d9-a5a3-c107c969606d","provider":"claude","model":null,"mode":"plan","title":"[讨论室] room-test-d1 · Claude"}
```

**dispatch_queued** — 派活已排队，**先于发送写入**。`messageId`、`kind`（`task` 盲提 / `critique` / `summary` 分歧摘要 / `followup` 追问 / `rebuild` 重建包 / `sheet` / `execute` / `verify` / `resubmit` 补交）、`delivery`（`default`）、`round`、`counts_round`（是否计入轮数）、`text`（完整消息包正文）、`cc_seqs`（拼进背景段的抄送的 seq）、`provider`、`model`、`mode`、`template_version`、`prompt_version`；可选 `supersedes`（重新派活时被替代的旧编号）、`thinking`（0.8 起：按当时期望配置携带的思考强度 id，`null`/缺省 = 跟随默认）。

0.2 增可选的 `digest`，只出现在讨论模板追问阶段的派活上，是这一份包里那段【房间纪要】的定稿记录：`mode`（`full` 完整 / `incremental` 增量 / `off` 本次没附）、`since_seq`（增量的起点，完整版为 0）、`until_seq`（截止 seq，一次派给多家时整批相同）、`sources`（被纳入的回复与主持人消息的 seq）、`omitted`（超长被整条裁掉的条数）、`chars`（纪要字数）、`error`（生成失败时的原因，正常为空）。盲提、质疑、分歧摘要、重建包和实施模板的派活都没有这个字段。

```json
{"schema_version":1,"seq":47,"ts":"2026-09-13T15:33:40.870Z","room_id":"69126ce1-95e9-4dbf-82c9-0b2b512be7da","event":"dispatch_queued","participant_id":"p4","agent_id":"14111176-fc54-4f7b-949e-ee114736445b","messageId":"dr-69126ce1-47","kind":"followup","delivery":"default","round":2,"counts_round":false,"text":"【讨论室 · room-test-d2 · 追问 · 第 2 轮】\n\n【背景 · 主持人】背景补充：测试文件名统一用小写…","cc_seqs":[44],"provider":"grok","model":null,"mode":null,"template_version":1,"prompt_version":1,"stage_run_id":"followup-1","request_id":"cli-1beab301-3e59-4e93-b937-050e8c4524ea"}
```

**delivered** — 一条抄送随派活送达。`messageId`（载体派活）、`cc_seq`、`delivery_state`（`accepted`）。界面据此画送达三态：没有 delivered 为虚线（待送达），载体已受理为空心，载体回合完成为实心。

```json
{"schema_version":1,"seq":49,"ts":"2026-09-13T15:33:40.906Z","room_id":"69126ce1-…","event":"delivered","participant_id":"p4","agent_id":"14111176-…","messageId":"dr-69126ce1-47","cc_seq":44,"delivery_state":"accepted"}
```

**dispatch_accepted** — Paseo 受理了发送。`messageId`、`delivery_state`（`accepted`）。

```json
{"schema_version":1,"seq":8,"ts":"2026-09-13T14:04:26.830Z","room_id":"fbfdf094-…","event":"dispatch_accepted","participant_id":"p1","agent_id":"9b87810d-…","messageId":"dr-fbfdf094-5","delivery_state":"accepted"}
```

**dispatch_unknown** — 发送返回 `agent_request_outcome_unknown`，房间停在「派活待核对」。`messageId`、`error`。

```json
{"schema_version":1,"seq":44,"ts":"2026-09-13T15:26:27.594Z","room_id":"e95bf353-…","event":"dispatch_unknown","participant_id":"p4","agent_id":"9f8e7529-…","messageId":"dr-e95bf353-43","error":"agent_request_outcome_unknown (injected by debug.injectSendError)"}
```

**dispatch_confirmed** — 主持人确认对方已收到，继续等回合。`messageId`。（示意）

```json
{"schema_version":1,"seq":46,"ts":"…","room_id":"…","event":"dispatch_confirmed","participant_id":"p4","messageId":"dr-e95bf353-43","request_id":"ui-…"}
```

**dispatch_resent** — 主持人确认未收到，按原编号、原正文重发。`messageId`、`reason`。

```json
{"schema_version":1,"seq":46,"ts":"2026-09-13T15:28:40.650Z","room_id":"e95bf353-…","event":"dispatch_resent","participant_id":"p4","messageId":"dr-e95bf353-43","reason":"主持人确认未收到","request_id":"ui-1a09b628697-…"}
```

### 回合

**turn_started** — 本插件派的回合开始。`messageId`、`turnId`（Paseo 事件里的回合 id，可能为 null）。不是插件派的回合写 `handover_claimed`。

```json
{"schema_version":1,"seq":20,"ts":"2026-09-13T15:09:40.650Z","room_id":"df9cba85-…","event":"turn_started","participant_id":"p1","agent_id":"5941ccdb-…","messageId":"dr-df9cba85-17","turnId":"foreground-turn-2"}
```

**permission_waiting** / **permission_resolved** — 回合在等权限 / 权限已答复。`permission_id`；waiting 另有 `name`、`kind`、`title`。插件不答复权限，只计时并提示「去原生页处理」。

```json
{"schema_version":1,"seq":31,"ts":"2026-09-13T15:23:08.276Z","room_id":"e95bf353-…","event":"permission_waiting","participant_id":"p3","agent_id":"166da848-…","permission_id":"f6bac3fc-…","name":"edit","kind":"tool","title":"Write"}
{"schema_version":1,"seq":32,"ts":"2026-09-13T15:23:48.042Z","room_id":"e95bf353-…","event":"permission_resolved","participant_id":"p3","agent_id":"166da848-…","permission_id":"f6bac3fc-…"}
```

**turn_completed** — 回合正常结束。`messageId`、`text`（回复全文；计划模式的会话把提交的计划以「【计划提交】」段附在后面）、`tools`（`count` 工具调用数、`files` 涉及的文件）、`parse`（`ok` 与结构化字段；解析失败 `ok:false`，流程不停）、`usage`（`tokens` 与 `source`：`reported` 上报 / `estimated` 估算）、`run_ms`、`wait_ms`。

```json
{"schema_version":1,"seq":33,"ts":"2026-09-13T15:23:51.988Z","room_id":"e95bf353-…","event":"turn_completed","participant_id":"p3","agent_id":"166da848-…","messageId":"dr-e95bf353-29","text":"<回复全文，示例里省略>","tools":{"count":1,"files":["D:/work/_room-test/d3/x.txt"]},"parse":{"ok":true,"fields":{}},"usage":{"tokens":39,"source":"reported"},"run_ms":11311,"wait_ms":39766}
```

**turn_failed** — 回合出错，或派活没有出现在会话时间线里。`messageId`、`error`、`run_ms`、`wait_ms`。（示意）

```json
{"schema_version":1,"seq":30,"ts":"…","room_id":"…","event":"turn_failed","participant_id":"p2","agent_id":"…","messageId":"dr-…-27","error":"这条派活没有出现在会话时间线里","run_ms":1200,"wait_ms":0}
```

**turn_canceled** — 回合被取消：主持人或守卫请求了中断（即使回合里已有部分回复，也不作为交付或文档）、守护进程重启使回合中断、发送前中断、结束或放弃房间时回合还没结束（0.3.1 返工起 `reason` 写 `房间结束，已请求中断` / `房间结束，排队未发`，放弃同理；更早的记录只写 `房间结束` / `房间放弃`）。`messageId`、`reason`、`run_ms`、`wait_ms`。

```json
{"schema_version":1,"seq":40,"ts":"2026-09-13T14:36:25.695Z","room_id":"1b5b65f9-…","event":"turn_canceled","participant_id":"p3","agent_id":"94352045-…","messageId":"dr-1b5b65f9-32","reason":"已请求中断","run_ms":6716,"wait_ms":707105}
```

**skipped** — 讨论模板里这条派活不再等：单轮超时、主持人中断本轮、主持人跳过。`messageId`、`reason`。计入收齐。

```json
{"schema_version":1,"seq":20,"ts":"2026-09-13T15:22:11.952Z","room_id":"e95bf353-…","event":"skipped","participant_id":"p2","agent_id":"5682ded3-…","messageId":"dr-e95bf353-6","reason":"单轮超时（运行 31 秒）"}
```

### 参与者

**participant_closed** — 通过会话列表看到参与者会话已关闭（守护进程重启后）。`observed`（`agents.list`）。不读时间线，不重开。

```json
{"schema_version":1,"seq":61,"ts":"2026-09-13T15:38:43.653Z","room_id":"69126ce1-95e9-4dbf-82c9-0b2b512be7da","event":"participant_closed","participant_id":"p3","agent_id":"6865c0a1-f5d9-457a-9081-089ebd2cd961","observed":"agents.list"}
```

**participant_rebuilt** — 能力表 `resume: rebuild` 的参与者、或 R56 保持不加载用户级说明时，轮到派活新建同 provider 同模式会话并发了重建包。`old_agent_id`、`new_agent_id`、`messages`（重建包里的历史消息条数）、`omitted`（因超长省略的条数）、`chars`（重建包字数）。R56 换会话时另有可选 `reason: "keep_user_config"`（旧记录没有这个字段）。紧接着有一条 `kind: rebuild` 的派活，然后才是本次派活。

```json
{"schema_version":1,"seq":67,"ts":"2026-09-13T15:42:56.717Z","room_id":"69126ce1-95e9-4dbf-82c9-0b2b512be7da","event":"participant_rebuilt","participant_id":"p3","agent_id":"08867ba3-c019-4462-afa8-7e5b030b9b8a","old_agent_id":"6865c0a1-f5d9-457a-9081-089ebd2cd961","new_agent_id":"08867ba3-c019-4462-afa8-7e5b030b9b8a","messages":4,"omitted":0,"chars":2388}
```

**participant_rotated**（0.4.1）— 原生上下文用量达到阈值后，在批次边界先更新摘要，再换新会话。字段为 `old_agent_id`、`new_agent_id`、`reason: "context_window"`、`used_tokens`、`estimated`、`summary_version`。旧会话只归档、不删除；之前的 `participant_created` 与本事件保留完整会话链。

`turn_completed.usage` 在 0.4.1 可另带 `context_window_used_tokens`、`context_window_max_tokens`、`context_estimated`；旧记录没有这些字段时照旧加载。没有原生用量时，状态按当前会话累计受理的派发字数 × 1.2 估算。

**participant_removed** — 参与者移出：主持人移出，或会话在 Paseo 里被归档、删除。`reason`。该参与者未结束的派活随之结束。

```json
{"schema_version":1,"seq":55,"ts":"2026-09-13T15:30:23.703Z","room_id":"e95bf353-…","event":"participant_removed","participant_id":"p1","reason":"主持人移出","request_id":"ui-1a09b64191e-…"}
```

### 中断与接管

**interrupt_requested** — 已调 Paseo 停止接口：主持人点中断、守卫超时，或结束 / 放弃房间时回合已经送达（0.3.1 返工起）。`messageId`、`reason`（`主持人中断` / `单轮超时` / `房间结束` / `房间放弃`）、`error`（停止接口报错或 10 秒没有返回，没有为 null）。实施模板随后停在 `interrupted`，等 `interrupt_confirmed`；房间结束或放弃时不等确认，紧接着写 `turn_canceled`。

```json
{"schema_version":1,"seq":19,"ts":"2026-09-13T15:22:11.946Z","room_id":"e95bf353-…","event":"interrupt_requested","participant_id":"p2","agent_id":"5682ded3-…","messageId":"dr-e95bf353-6","reason":"单轮超时","error":null,"request_id":null}
```

**interrupt_confirmed** — 主持人确认后台已结束（「已确认，继续」）。常规无额外字段；恢复路径可带 `messageId`/`relay_id`/`agent_id` 指明确认对象，校验时须与未确认请求的目标派发一致（0.7.1-r4 起还要求该目标已折到终态）。

```json
{"schema_version":1,"seq":42,"ts":"2026-09-13T14:36:32.210Z","room_id":"1b5b65f9-…","event":"interrupt_confirmed","request_id":"cli-d109…"}
```

**rounds_extended**（0.2）— 主持人加轮。`from`、`to`（轮数上限的前后值）、`note`（还需解决什么，必填）。**只改上限**：已用轮次 `round` 不动、不归零，token 预算不变，其他停点不清。在裁决闸门加轮后紧跟一条 `stage_entered`（reason「加轮后回到追问」）和一条 `collected` 停点，不重跑盲提。同一 `request_id` 重放不会写第二条。

```json
{"schema_version":1,"seq":58,"ts":"2026-09-13T16:02:11.004Z","room_id":"69126ce1-…","event":"rounds_extended","from":3,"to":4,"note":"匿名口径还没定","request_id":"ui-1a09b6c3f12-…"}
```

**handover_claimed** — 参与者会话里出现不是插件发起的回合（主持人在原生会话里直接发话）。`turnId`、`messageId`（null）。房间暂停自动推进。

```json
{"schema_version":1,"seq":26,"ts":"2026-09-13T15:12:51.120Z","room_id":"84bd10bb-…","event":"handover_claimed","participant_id":"p2","agent_id":"ec9470da-…","turnId":"codex-turn-1","messageId":null}
```

**auto_resumed** — 主持人点「继续自动推进」。`cause`。

```json
{"schema_version":1,"seq":28,"ts":"2026-09-13T15:13:19.909Z","room_id":"84bd10bb-…","event":"auto_resumed","cause":"主持人确认继续自动推进","request_id":"ui-1a09b5479ef-…"}
```

### 闸门、文档与裁决

**gate_confirmed** — 闸门通过。`gate`（`sheet` / `verify` / `close` / `verdict`）、`version`、`artifacts`（确认时的文件与摘要值）、`approved_version`（已确认的任务单版本）、`ack_missing_sections`（缺节仍确认时勾选的节）、`note`（附言，派给下一方时带上）。0.6.1 起 verify 闸门可带 `outcome`（`accepted` / `accepted_with_defects`），接受操作在写完这条后中断时，下次推进按它自动收尾。

```json
{"schema_version":1,"seq":14,"ts":"2026-09-13T15:12:09.746Z","room_id":"9d90d111-…","event":"gate_confirmed","gate":"sheet","version":1,"artifacts":[{"path":"D:\\work\\_room-test\\impl3\\输出\\讨论室\\20260913-room-test-i3\\任务单-v1.md","sha256":"9c0ada35686f47bbd91ec9e86c1139644288c719724e2c6d5501ad90f0a29ddf"}],"approved_version":1,"ack_missing_sections":["被排除的方案及原因"],"note":"","request_id":"ui-1a09b5367d5-6bc8c0d8de0f022a"}
```

**gate_rejected** — 闸门退回：任务单退回设计方，或验收闸门退回返工（返工计数加 1）。`gate`、`version`、`note`。

```json
{"schema_version":1,"seq":49,"ts":"2026-09-13T15:31:15.886Z","room_id":"9d90d111-…","event":"gate_rejected","gate":"verify","version":1,"note":"返工测试第 1 次：内容不变，重新确认 a.txt 并交付","request_id":"cli-2d62…"}
```

**artifact_written** — 插件把一份文档落盘。`kind`（`sheet` / `delivery` / `verify_report` / `conclusion`）、`version`（任务单版本或交付、验收轮次；结论为关闭周期号 = 续接次数 + 1，从 1 起，旧记录的 `null` 视为 1；0.7.1-r2 起同一周期内重复收尾复用已写产物不再追加，续接后新周期才写新版本）、`artifacts`（路径与 sha256）、`sheet_version`（文档声明或对应的任务单版本）、`missing_sections`（任务单缺的必填节）、`source_seq`（取自哪一行回复）。0.6.1 起 `kind:sheet` 可带 `origin`（`file_edit`：确认后文件被改过、按改后内容另存一版）与 `text`（落盘正文，之后的执行包从这里取；缺失或与摘要对不上时停 `sheet_text_mismatch`）。

```json
{"schema_version":1,"seq":11,"ts":"2026-09-13T14:39:20.460Z","room_id":"3cf0983e-…","event":"artifact_written","kind":"sheet","version":1,"artifacts":[{"path":"D:\\work\\_room-test\\impl2\\输出\\讨论室\\20260913-room-test-i2\\任务单-v1.md","sha256":"26d037e4…"}],"sheet_version":1,"missing_sections":[],"source_seq":10}
```

**code_state** — 项目状态摘要。`phase`（`delivery` 交付时 / `verify_before` 验收派活前 / `verify_after` 验收报告落盘后）、`round`、`state`：git 项目 `kind:"git"`、`head`、`porcelain`（`git status --porcelain` 各行）、`porcelain_sha256`、`diff_sha256`、`files`（改动与未跟踪文件的摘要值）；非 git 项目 `kind:"files"` 与文件清单；目录不存在 `kind:"missing"`。都排除同项目已加载房间的记录目录，并排除 `conclusionExportDirTemplate` 在 `{project}` 后的导出根（默认 `输出\讨论室`）。结项闸门比较 `verify_before` 与 `verify_after`；0.3 另比较同轮 `verify_before` 与 `verify_after`，向主持人明示验收期间又发生的改动。

0.2 增两个字段：`truncated`（非 git 分支扫到文件数上限，这次采集只覆盖了一部分）、`unreadable`（读不出摘要的文件数）。任一侧 `truncated` 为真时结项闸门不做比较，界面写「采集不完整，不能比较」，派给验收方的项目状态文本里也带这句话。

0.6.1 起 git 采集带可选 `committed`：相对基准提交 `base` 的已提交改动 `changes`（路径与 added / removed / modified，`git diff --name-status --no-renames`；基准为空用空树比较，基准失效记 `error`）。`verify_before` 以同接力 `execute_before` 的 HEAD 为基准，`verify_after` 以同轮 `verify_before` 的 HEAD 为基准；比较时两次采集间的新提交与工作区改动按路径合并去重，HEAD 变了会有一行「期间有新提交：<前> → <后>」。历史对不上（基准取不到或对方 HEAD 不是自己的基准）时结果为无法比较，界面写「无法比较」，不显示「没有差异」。

```json
{"schema_version":1,"seq":39,"ts":"2026-09-13T15:01:51.874Z","room_id":"3cf0983e-…","event":"code_state","phase":"verify_after","state":{"kind":"git","head":"a8f29c13c8edc346db434078483e45fb5a9c46b0","porcelain":["?? hello.txt","?? verify-check.txt"],"porcelain_sha256":"3c4455bb1acdbd1fe3035c00418c46a956781f4a464b34a35cb3ab3557a6dede","diff_sha256":"e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855","files":[{"path":"hello.txt","sha256":"2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881"},{"path":"verify-check.txt","sha256":"72bc4b3b5d372c97aa22e7c663dfa8e4ca318bb822ff35e422bded196ac9b83b"}]},"round":1}
```

**anonymized** — 交叉质疑的匿名编号，房间级随机顺序。`order`（参与者 id → 字母）。质疑包里只出现「方案 A/B/C」，不出现 provider 名。

```json
{"schema_version":1,"seq":20,"ts":"2026-09-13T14:14:19.984Z","room_id":"fbfdf094-…","event":"anonymized","order":{"p1":"A","p2":"B"},"request_id":"cli-9f1f…"}
```

**verdict** — 讨论裁决。`choice`（`proposal` 选一个方案 / `merge` 合并意见 / `export` 只导出）、`proposal`（字母或 null）、`note`。随后 `artifact_written(conclusion)`、`room_closed`。

```json
{"schema_version":1,"seq":51,"ts":"2026-09-13T14:20:24.102Z","room_id":"fbfdf094-…","event":"verdict","choice":"proposal","proposal":"A","note":"连通测试：选 A","request_id":"cli-b9d6…"}
```

### 项目锁

**lock_waiting** — 同一项目目录已有房间在实施，本房间等待。`project_key`（规范化路径的摘要值）、`holder_room_id`、`holder_name`。0.7.1-r3 起还在发送边界写它：派发正文离手前重查项目记录，发现同项目记录存在未确认结束的 `execute` 派发时保持 `queued` 不写出发送——此时若本接力并非已持锁才写本行（已持锁者绝不把 `held` 折成 `waiting`），并配一条不阻塞的 `lock_wait` 停点（`detail` 带占用方 `holder_room_id`/`holder_name` 与本派发 `messageId`/`relay_id`）；占用按记录事实只计 `execute` 类派发，讨论/记录员/说明/验收派发不算，排除项仅当前派发自身——同房间旧接力的遗留风险仍算。风险消除或占用方变化时旧停点被 `stop_cleared`（`action` 为 `risk_cleared`/`risk_changed`）后重记或放行。

```json
{"schema_version":1,"seq":16,"ts":"2026-09-13T15:09:50.315Z","room_id":"201ac98b-…","event":"lock_waiting","project_key":"179e4be42674f591abf8089d56d999f3","holder_room_id":"84bd10bb-934e-4806-b466-05e1c87c8825","holder_name":"room-test-i4"}
```

**lock_acquired** / **lock_released** — 取得 / 释放项目锁。`project_key`。进入实施阶段时取得；结项、结束房间或回到任务单闸门时释放。锁文件里记房间 id，持有者已结项或不存在时视为无锁。

```json
{"schema_version":1,"seq":19,"ts":"2026-09-13T15:33:25.385Z","room_id":"201ac98b-…","event":"lock_acquired","project_key":"179e4be42674f591abf8089d56d999f3"}
{"schema_version":1,"seq":62,"ts":"2026-09-13T15:33:25.364Z","room_id":"84bd10bb-…","event":"lock_released","project_key":"179e4be42674f591abf8089d56d999f3","request_id":"cli-…"}
```

## 5. 0.2 的一种房间（`protocol: room-1`）

0.2 检查点一起只能新建一种房间：`room_created.template` 为 `room`、`protocol` 为 `room-1`；检查点二删除了独立的实施模板，实施改为房间里的**接力**（§5.6）。§3、§4 的公共事件（派活生命周期、回合、参与者、中断与接管）照旧使用；讨论模板的 `anonymized`、`verdict`、`rounds_extended`、`dispatch_queued.digest` 只出现在旧记录里。§4 的闸门、文档、项目状态、项目锁事件在 room-1 里只随接力出现，一律带 `relay_id`；旧实施记录里不带 `relay_id` 的同名事件**按旧语义只读解释，不映射成接力**。`template` 为 `discussion` 或 `implementation`、没有 `protocol` 的记录一律按旧版房间只读加载，未结束的也不再派活。

### 5.1 新增与扩展的字段

| 事件 | 字段 | 说明 |
| --- | --- | --- |
| `room_created` | `protocol` | `room-1` |
| | `recorder` | 记录员：`provider`、`model`、`mode`、`label`、`write`、`resume`、`env`；参与者 id 固定为 `recorder`，建房后不能换 |
| | `participants[].alias` | 称呼 `甲 乙 丙 丁 戊 己`，按参与者顺序；包里一律用「参与者甲」，界面和 `room.md` 用真名 |
| | `settings.context` | 送达算法的字数上限：`scrub`、`window_chars`、`message_chars`、`quote_chars`、`package_chars`、`summary_chars`、`pinned_chars`、`files_chars`（默认值见任务单 §10） |
| | `settings.guards.ask_limit` | 提问上限，一个批次算一次；新房间不写 `discussion_rounds` |
| | `settings.guards.context_swap_tokens` | 可选的固定换新阈值；没有时按每个会话的窗口动态取 25%，最高 200000，窗口未知取 200000 |
| | `settings.default_mode` | 输入框默认的附带方式，`auto` 或 `none` |
| `host_message` | `mentions` | 正文里 `@{p2}` 形式点到的参与者 id；只用于渲染称呼，不触发派活 |
| `participant_created` | `role` | `participant`、`recorder` 或 `executor`（接力的执行方，另带 `relay_id`） |
| | `thinking` | 0.8 起可选：创建会话用的思考强度 id，`null` = 跟随默认；`model`、`mode` 沿用（`null` = 跟随默认） |
| `room_closed` | `sessions` | 0.8 起可选：这次结束时房间会话的处理，`archived`（默认，随后写 `sessions_archived`）/ `kept` |
| `relay_started` | `executor.thinking` | 0.8 起可选：执行方会话的思考强度 id；沿用会话按 `provider+model+mode+thinking` 全同匹配 |
| `room_created` | `participants[].thinking`、`recorder.thinking` | 0.8 起可选：该参与者 / 记录员建房时的思考强度 id |
| `dispatch_queued` | `kind`、`thinking` | `kind` 新增 `say`（提问）、`compact`（请记录员写摘要）；`thinking` 0.8 起可选（按当时期望配置携带的思考强度 id）；`rebuild` 沿用；接力用 `sheet`、`execute`、`verify`、`resubmit`（补交） |
| | `relay_id`、`relay_step` | 接力的派活：属于哪次接力、服务哪一步（`sheet` / `execute` / `verify`）；`round` 写第几轮 |
| | `snapshot` | 写指令单与验收的包生成时的快照：`cutoff_seq`、`summary_revision`；重新生成时取它（E6） |
| | `batch_id` | `say` 与讨论参与者的 `rebuild` 所属批次，形如 `b<主持人消息 seq>` |
| | `context` | **送达清单**：`mode`（`auto` / `quote` / `none` / `rebuild`）、`pins`（`pin_id` 与版本）、`pin_changes`（这次告知的撤销或替代）、`summary`（附带的摘要版本与 `through_seq`，没有为 null）、`summary_correction_from`（只引用或不附带时单独送的摘要更正，写它原来持有的版本）、`raw` 与 `quote`（送出的条目 seq；只送了前一段时 `excerpt` 记起止字符）、`omitted`（放不下没有送、也不算已送的 seq）、`chars` |
| | `compact` | 记录员派活的范围：`from_seq`、`to_seq`（一定是批次边界）、`input_seqs`、`input_sha256`、`base_revision`、`batch_id`（为哪个批次更新，手动更新为 null）、`purpose`（`batch` / `manual` / `finish` / `relay` / `context_swap`）；换新时另带 `participant_id` |
| `stop_cleared` | `stop_seq` | room-1 同时可以有多个未解除的停点，写明解除的是哪一个 |

**只有 `dispatch_accepted` 或 `dispatch_confirmed` 之后，`context` 才计入「已送」**；排队未受理、送达待核对、被取代的派活都不算。

### 5.2 新增事件

**batch_opened** — 主持人一次提问（或出题）开一个批次。`batch_id`、`host_message_seq`、`to`、`mode`、`quote_seqs`。

**batch_frozen** — 批次冻结：同一批次所有收件人的包从同一快照生成。`batch_id`、`cutoff_seq`（快照截止位置）、`summary`（`summary_id` 与 `revision`，没有摘要为 null）、`pins`（当时有效的钉住与版本）。之后才有各收件人的 `dispatch_queued`。

**batch_withdrawn** — 批次撤回，不发送。`batch_id`、`reason`：`host`（主持人在等摘要时撤回）、`package_over_budget` / `summary_over_budget`（必需部分或带上摘要后放不下，整批拒绝，不截断）。

**dispatch_superseded** — 冻结后、受理前，约束或摘要变了（或参与者被重建），排队中的包作废并重新生成，新包用新编号。重新生成时**截止位置与摘要版本取原批次快照，钉住取当前有效的**（取代正是因为钉住变了；检查点一验收接受，检查点二开工指令 E6）；接力里写单人、验收方需要重建或重新生成时同样处理。`messageId`（被取代的）、`reason`。已受理或待核对的包不改，下次派活再带变更。

**pin_changed** — 钉住变化，只能由主持人操作写入。`pin_id`（`pin-1`…）、`action`（`pin` / `unpin` / `replace`）、`source_seq`（被钉住的主持人消息）、`replaces`（`replace` 时被替代的 `pin_id`）。出题消息建房时自动钉住。

**summary_revision** — 摘要的新版本（整个房间一份摘要，`summary_id` 固定 `summary`）。`revision`（从 1 起连续）、`through_seq`（覆盖到哪，扩展时必须落在批次边界）、`text`、`author`（`recorder` / `host`）、`reason`（`extend` 扩展 / `correct` 更正）、`note`（更正说明，更正时必填）、`input_seqs`、`input_sha256`；可选 `doubt`（记录员自己标出的存疑处）。更正不改 `through_seq`。

**summary_failed** — 记录员这次没写成。`reason`：`tools_used`、`missing_block`、`missing_section`、`bad_citation`、`too_long`、`turn_failed`、`canceled`、`timeout`、`unavailable`、`base_changed`（写的过程中摘要被别人更新了，不停房间，按新基准重算）；`from_seq`、`to_seq`、`input_sha256`、`batch_id`、`purpose`、`detail`。同一 `input_sha256` 失败过就不再自动重跑。

**limit_raised** — 主持人提高上限。`guard`（`ask_limit` / `token_budget` / `context_swap_tokens`）、`from`、`to`、`note`（必填）。旧记录的 `rounds_extended` 不会被当成它。

**focus_changed** — 当前焦点，不超过 120 字，空串表示清除。`text`。之后每个包第二行写「当前焦点：…」。

**final_marked** / **final_unmarked** — 把一条参与者回复标为或取消最终版本。`reply_seq`、`final_version`（房间内递增，取消不回收）。

**finish_requested** — 主持人点「结束房间」。`note`（结语）、`final_summary`（是否先让记录员更新摘要）、`sessions`（0.8 起可选：会话处理 `archive` / `keep`，缺省取 `prefs.json` 记住的上次选择，首次为 `archive`）。随后（摘要写完或跳过后）按下面「关闭房间的顺序」收尾，再写 `artifact_written(kind: conclusion)`、结论导出事件、`stage_entered(finish)`、`room_closed(finished)`。

**abandon_requested**（0.7.1-r1）— 主持人点「放弃房间」。`note`（可空）、`sessions`（同 finish_requested）。0.7.0 及更早的放弃没有单独请求事件；r1 起放弃与结束一样先落持久意图，再按下面「关闭房间的顺序」收尾，最后写 `room_closed(abandoned)`。

**conclusion_exported** — 结束时把 `结论.md` 复制到项目成功。`path`（项目里那份的绝对路径）、`sha256`（整份导出文件，含开头「讨论过程记录：…」那一行）。0.5.0 新写的事件都有 `replaced`：首次或另存为 `false`；最近一次导出文件仍存在且 sha256 未变时原地覆盖，为 `true`。旧记录可没有此字段。记录目录已经在项目里、或房间是放弃的，不写这条。校验：之前必须有 `kind: conclusion` 的 `artifact_written`。

**conclusion_export_failed** — 导出失败，不阻止房间关闭。`path`（本来要写到的路径）、`error`。之后可用动作 `export_conclusion` / `room.mjs export-conclusion` 再试，成功则再写 `conclusion_exported`（可出现在 `room_closed` 之后）。

**participant_config_changed**（0.8）— 主持人改了某位讨论参与者或记录员的配置（动作 `participant_config`，执行方不走它）。`participant_id`、`model`、`thinking`、`mode`（改后的期望值，各位 `null` = 跟随默认）、`previous`（改前的期望配置 `{model, thinking, mode}`）、`request_id`；可选 `unchecked: true`（当时没取到模型清单，这组值没核对过）。**只记意图**：引擎在下一次给这位发消息前把会话对齐，成功才写 `participant_config_applied` 再发；会话已关闭 / 已归档时先发这条消息唤回（这一问仍用旧配置），回合结束后立刻对齐。校验：参与者存在、未移出、不是执行方，`previous` 与当时折叠出的期望配置一致。

**participant_config_applied**（0.8）— 会话已对齐到期望配置。`participant_id`、`agent_id`（被对齐的会话）、`model`、`thinking`、`mode`（实际应用的值）、`notice`（Paseo 返回的提示 `{type, message}`，没有为 null）；可选 `caps`（`{write, resume}`：新 mode 按能力表对应的可写性与续接方式，折叠时更新到参与者）。校验：`agent_id` 属于这位参与者的会话、值与当时期望配置一致、之前必须有这位的 `participant_config_changed`——没有意图直接写应用按非法处理。

**sessions_archived**（0.8）— 房间归档了一批会话。`agent_ids`（归档成功的会话 id 列表）、`reason`：`room_closed`（关房收束之后归档全部会话：未移出的参与者、记录员、历次执行方，写在 `room_closed` 之后）/ `participant_removed`（移出参与者时归档它的会话，房间开着时写）；可选 `failed`（`{agent_id, error}`，没归档成的，不阻止关闭）。归档判定按 `archivedAt != null`；之后照常发送会自动取回，同会话同上下文。校验：每个 `agent_id` 是这个房间的会话、`failed` 里的 id 在 `agent_ids` 内、`room_closed` 原因之前房间已结束、`participant_removed` 原因属于某个已移出的参与者。

**关闭房间的顺序**（结束与放弃相同，0.7.1-r1 返工）。关房意图先行：`finish`/`abandon`/`task_interrupt` 写下的持久意图（`finish_requested` / `abandon_requested` / `interrupt_requested`）是关房驱动的入口，意图一旦落盘，房间不再接受别的操作、不再发出派活：

1. 等正在进行的发送、中断、收尾、轮换落地；意图落盘后到达的派发不再发出（已受理的补发一次停止接口）。
2. 每个未结束的回合先写 `interrupt_requested`（`reason` 为 `房间结束` / `房间放弃`）再调 Paseo 停止接口；该回合已经请求过中断的不再重复调用。随后用 `waitForFinish` **确认回合真的结束**——确认的写 `turn_canceled`；排队未发的先核对会话确实不存在再折叠，不做无谓的停止调用。
3. **任何一个回合的停止没有确认，就不往下走**：写 `stop_unconfirmed` 停点继续等（同房间开着的接力上的旧停点会升级为阻塞），不写 `room_closed`、不放项目锁、不折叠派发。这个状态持久保存，进程重启后从记录接着等，没有把它变成已结束的超时。
4. 全部回合确认结束后，有未关闭的接力：按 `relay_node(closed)` → `lock_released` → `relay_closed` 落盘。项目锁文件只在接力关闭后释放；同项目还有别的房间记录声称持锁时，锁文件移交给它而不是删除。
5. 结束时写记录目录里的 `结论.md` 与 `artifact_written(kind: conclusion)`，`version` 是关闭周期号（续接次数 + 1）；当前周期已写过同版本产物时重试不重复写。记录目录不在项目里时，再按 `conclusionExportDirTemplate`（默认 `<项目>\输出\讨论室\<建房日>-<短名>\`）复制一份，开头加一行「讨论过程记录：<记录目录绝对路径>」；最近导出文件未被改动则覆盖，否则目标目录已存在时加 `-2`、`-3` 另存。成功写 `conclusion_exported`，失败写 `conclusion_export_failed`，都不阻止关闭。然后 `stage_entered(finish)` 与 `room_closed`。

插件不查找、不结束任何进程：停止接口返回之后，Codex、Grok 起的后台命令可能仍在运行，已经改过的文件不会还原。关闭之后才送达的派发只在插件日志里记一行并再调一次停止接口，不再写入已关闭的记录。

0.8 起 `room_closed.sessions` 记这次的选择：默认 `archived`——`room_closed` 落盘之后把这个房间的会话（未移出的参与者、记录员、历次执行方）逐个归档，写一条 `sessions_archived(reason: room_closed)`，没归档成的进 `failed`、不影响关闭；选 `kept` 时不归档、不写这条。另：`participant_removed`（主持人移出）之后归档该参与者的会话，写 `sessions_archived(reason: participant_removed)`。

**异常记录恢复（0.7.1-r1，`recovery` 标记）**：加载时（含每次 `loadAll`）检查两类旧版本留下的记录——0.7.0 的「接力已关、派发未收」与 0.7.1 首版（5bcde23）的「`room_closed` 已写但回合未确认 / 派发未折 / 接力未关 / 锁还挂着」。恢复路径先核对真实会话：确实已结束（idle / error / closed）才折 `turn_canceled`；确实还在跑就先写 `interrupt_requested`、调停止接口、再 `waitForFinish` 核实，确认不了写阻塞 `stop_unconfirmed` 保持持锁；排队未发或会话已不存在直接折叠。核实全部完成后按正常顺序补写 `relay_node(closed)` → `lock_released` → `relay_closed`（房间未关的补 `room_closed`），清掉关联停点，所有补写行带 `recovery: '0.7.1-r1'`。开着房间上已关接力的遗留派发同样由恢复路径独占处理：普通发送/等待/折叠循环跳过它，恢复未确认前以阻塞停点挡住同房间新派活。0.7.1-r2 起项目级保护不限于本房间：任一同项目记录存在未确认结束的派发（开着进行中、或恢复拥有未核实完），其他房间的派活在取锁前先被记录级风险挡下——覆盖锁文件缺失、残留与首个失败停点写入前的窗口，直到全部风险确认消除；不同项目互不影响。恢复幂等（重复加载不重复写、不重发），绝不重发旧派活正文。

### 5.3 停点

room-1 的 `stop` 可以同时有多个未解除的，`stop_cleared.stop_seq` 指明解除哪一个。新增 `reason`：

| reason | 什么时候 | 挡住什么 |
| --- | --- | --- |
| `ask_limit` | 提问次数到了 `guards.ask_limit` | 新提问；进行中的回答照常完成 |
| `summary_failed` | 记录员没写成（`detail.failure_seq`、`batch_id`、`purpose`） | 为它等摘要的批次；可「手写摘要」「重试一次」「这次不更新摘要」，批次在等时还可「撤回这次提问」 |
| `context_swap_failed` | 上下文换新前的摘要没写成 | 只挡该参与者；可「重试」「暂用旧会话继续」「结束房间」，不会静默新建会话 |
| `config_apply_failed` | 0.8：发消息前把会话对齐到期望配置失败（`detail.participant_id`、`detail.error`） | 只挡该参与者；可「重试」「改回原来的配置」，不自动重试；消息不发 |
| `summary_over_budget` / `package_over_budget` | 批次放不下（同时写 `batch_withdrawn`） | 不阻塞，提示一次 |
| `legacy_room` | 保留给旧版房间的只读提示 | — |

`token_limit`、`turn_timeout`（讨论只提示不跳过，晚到的回复照常记入）、`interrupted`、`outcome_unknown`、`reopen_failed`、`send_failed`、`project_missing`、`participant_removed`、`restart_canceled`、`turn_failed`、`handover` 沿用；`handover` 在 room-1 里只提示，不暂停。

接力停下时写的 `stop` 带 `relay_id`，`detail` 里有 `relay_id`、`step`、`participant_id`；界面在决定区给动作，不进横幅：

| reason | 什么时候 | 主持人可以 |
| --- | --- | --- |
| `missing_block` | 回复里没有完整的 `<<<指令单>>>` / `<<<交付说明>>>` / `<<<验收报告>>>` 块 | 要求补交（`resubmit` 派活）/ 结束接力 |
| `delivery_mismatch` | 交付说明声明的指令单版本不是确认发出的版本 | 重新派活（新编号）/ 结束接力 |
| `interrupted` | 接力回合超过单轮时限被中断，或主持人中断 | 重新派活（新编号，同时确认中断）/ 结束接力 |
| `restart_canceled` / `turn_failed` | 守护进程重启打断回合 / 回合失败 | 重新派活（新编号）/ 结束接力 |
| `package_over_budget` / `summary_over_budget` | 写指令单的包放不下 | 重新派活 / 结束接力 |
| `sheet_changed` | 确认后指令单文件被改过：改过的内容存成新版本，回到过目；不阻塞 | 重新过目 |

### 5.4 结论文件

`结论.md`：题目、结语、参与者（真名、称呼、provider、模式）、房间约束（有效 / 已撤销）、早先对话摘要（版本、作者、更正说明）、最终版本全文（最后标记的一版）、**每次实施**（0.7 起为派活：写说明者、执行方与沿用会话、验收方、任务说明与交付说明、验收结论、改动文件、结果与原因；旧记录里的接力照旧列出：写单、执行、验收，依据，指令单各版本与确认的一版，确认时已知的缺节，返工次数，每轮交付说明与验收结论，改动文件，结果与附言）、摘要覆盖之后的对话原文、提问次数与实际调用（参与者、记录员、接力分列）、token、补送时被节选或省略过的条目、记录文件的相对文件名（含 `接力-<n>/` 与 `派活-<n>/` 下的文档）。

房间结束时另把同一份复制到项目（见 §5.2 `conclusion_exported`）；导出件比记录目录里的多开头一行来源。旧房间和记录本来就在项目里的不导出。

### 5.5 测试开关

`data/defaults.json` 的 `debug.recorderFault`（`missing_block` / `missing_section` / `bad_citation` / `tools_used`）让每次记录员回复都在对应的机械检查上失败，用于 R18；默认 `null`。`debug.conclusionExportFault` 设为 `"unwritable"` 时结论导出按失败处理，用于 T40、T51；默认 `null`。

### 5.6 实施接力（0.6 及更早）

一次接力：写指令单 → 过目 → 执行 → 验收 → 决定。步骤不单独记录，由带同一 `relay_id` 的事件推出，所以重启后从记录恢复。同一房间同一时间最多一个未关闭的接力；项目锁按项目目录，从执行开始持有到接力关闭。文档写在 `<记录目录>\接力-<n>\`：`指令单-v<k>.md`、`交付说明-r<m>.md`、`验收报告-r<m>.md`。

**0.7 起实施改为「派活」**（§5.7）：`relay_started` 带 `flow: "task"` 的按新流程解释；**没有 `flow` 的 relay 事件按本节旧流程只读解释**，0.7 里不再发起、不再接受任何 `relay_*` 动作，加载时未结束的旧接力被自动结束（`relay_closed(outcome: ended, note: "0.7 升级")`）。

**relay_started** — 主持人发起。`relay_id`（`r<n>`）、`n`、`basis`（`reply_seq`、`final_version`，从 ⋯ 菜单发起为 null）、`writer`、`verifier`（讨论参与者 id）、`executor`（`participant_id` 固定 `x<n>`，`provider`、`model`、`mode`、`label`、`write`、`resume`、`env` 变量名与值同建房时的规则，`joined`：房间里没有这家时为 true）、`note`（给写单人的补充说明）、`sheet_sections`（发起时的必填节）。执行方的会话在确认指令单后才创建，**总是新会话**，标题 `[讨论室] <短名> · 接力 <n> · 执行`。

**relay_node** — 接力进展，作为对话条目写入（`kind` 为接力进展，作者 `room`），之后按自动规则补送给被 @ 的讨论参与者；三种 `node`：`sheet_confirmed`（指令单确认发出）、`verified`（每轮验收完成）、`closed`（接力结束），`text` 是送出的那句话。

**relay_closed** — 接力关闭。`outcome`：`accepted`、`accepted_with_defects`、`ended`；`note`。之前一定已写 `lock_released`（持有锁时）、解除这次接力的停点、`relay_node(closed)`。接力进行中结束或放弃房间时 `outcome` 为 `ended`，而且执行方、写单人或验收方进行中的回合先按 §5.2「关闭房间的顺序」请求中断，项目锁在那之后才释放。

接力沿用的事件都带 `relay_id`：

| 事件 | 在接力里的意思 |
| --- | --- |
| `dispatch_queued` | 写指令单（写单人原会话，`context.mode` 为 `relay`，带 `snapshot`）、执行（执行方新会话，包里只有指令单全文、项目目录、主持人附言、返工材料，不写记录目录路径，`context` 为 null）、验收（验收方原会话，带约束、指令单版本与路径、交付说明全文、项目前后差异）、补交 |
| `artifact_written` | `sheet`（`version` = 指令单版本，`missing_sections`）、`delivery`（`version` = 轮次，`sheet_version` = 声明的版本）、`verify_report`（`version` = 轮次） |
| `gate_confirmed` | `gate: sheet` 主持人确认发出（`approved_version`、`ack_missing_sections`、`note` 为附言）；`gate: verify` 接受或带缺陷接受 |
| `gate_rejected` | `gate: sheet` 退回修改（`note` 必填，回到写指令单）；`gate: verify` 返工（`note` 必填，受 `rework_limit` 限制，每次接力单独计） |
| `code_state` | `phase`：`execute_before`（第一轮执行前，只记一次）、`verify_before`（每轮验收前）、`verify_after`（每轮验收后）；改动文件 = 执行前对最后一次验收前 |
| `lock_waiting` / `lock_acquired` / `lock_released` | 执行这一步的项目锁；等锁只记一次 |
| `stop` / `stop_cleared` | 见 §5.3 的接力停点 |

### 5.7 派活（0.7，`flow: "task"`）

一次派活：主持人发一条 `host_message(implement)` →（可选）一位讨论参与者写任务说明 → 执行方改文件 → 验收方自动验收 → 自动关闭。没有过目、没有决定、没有返工：**派活不写 `gate_confirmed` / `gate_rejected`，除 0.7.1 的送达核对停点（下条）外不写阻塞停点**；任何失败、超时、中断都只是让这次派活结束并说清原因。

- `relay_started` 在派活下的字段：`flow: "task"`；`host_seq`（那条 `implement` 消息的 seq）；`quote_seqs`（派活时引用的对话条目 seq）；`writer` 可以是 `null`（不写任务说明）；`executor.reused_from` 写被沿用的那次派活的 `relay_id`（沿用会话时），否则 `null`，且沿用时不写新的 `participant_created`；`basis` 写 `null`、`note` 写空串、`sheet_sections` 写 `[]`。
- `relay_closed` 在派活下 `outcome` 取值 `completed` / `failed` / `interrupted` / `ended`，另带可选 `reason`（一句话原因：`completed` 为空；失败、中断、结束给原因）与 `verdict`（`{ passed: boolean|null, failures: number }`，验收报告的结论；没有验收为 null）。
- `relay_node` 在派活下只写一条 `node: closed`，`text` 是给讨论参与者的一句总结：谁执行、谁验收、结果（验收通过 / N 项不符 / 结论不明 / 失败原因 / 中断原因）、改动文件数；执行方没开始时文件部分写「执行方没有开始」。`node: closed` 另带可选 `outcome` / `reason` / `verdict`，与随后的 `relay_closed` 相同——进程若在两行之间退出，重启后按节点上记的结局补写 `relay_closed`，不再推进派活、不取锁；节点没带结局（旧记录与 0.7.0 早期已写出的记录）按 `interrupted`、原因「关闭时中断，重启后补齐」补。
- 文档写在 `<记录目录>\派活-<n>\`：`任务说明.md`（`artifact_written(kind: sheet, version: 1)`）、`交付说明.md`（`delivery`）、`验收报告.md`（`verify_report`）——同一次派活只有一轮。回复里的标记块：任务说明 `<<<任务说明>>>…<<<任务说明结束>>>`，交付说明与验收报告沿用现有标记。
- 沿用旧字段的语义不变：`dispatch_queued.relay_step` 仍是 `sheet`（写任务说明）/ `execute` / `verify`；`code_state` 仍记 `execute_before` / `verify_before` / `verify_after`（派活只有 round 1）；项目锁仍是执行前取得、关闭时释放，`lock_waiting` 照旧。
- **0.7.1 收尾（settle）**：派活的中断先把 `interrupt_requested` 落盘，再做建会话、发送、停止等副作用——中断期间到达的派发不再发出（已受理的补发停止）；`outcome_unknown` 不再直接关闭派活：写 `dispatch_unknown` 与一条带 `relay_id`、`participant_id`、`messageId` 的阻塞 `outcome_unknown` 停点，接力与项目锁保持，由收尾停掉并确认可能已开工的回合结束（`turn_canceled`）后才关闭；停止或确认不能完成时记不阻塞的 `stop_unconfirmed` 停点继续等。已关闭接力的派发不再发送、不再被重发/确认/重生成。
- **0.7.1 关闭顺序**：先解除本派活的停点，再写 `relay_node(closed)`（带 `outcome`/`reason`/`verdict`），**然后才写 `lock_released`，最后 `relay_closed`**——锁只在关闭已持久化之后释放；同一派活只写一次，`relay_closed` 已存在时重入为空操作。加载时把 0.7.0 记录里「派活已关、派发未收」的遗留派发折成 `turn_canceled` 并解除关联停点（补写的这两类事件不带 `relay_id`，校验放行）。
- 校验规则（在 §6 通用规则之上另加）：`flow:"task"` 的 `relay_id` 上不得出现 `gate_confirmed` / `gate_rejected`；`relay_closed.outcome` 必须属于对应 flow 的取值集合；`relay_started.host_seq` 必须指向一条 `host_message(implement)`；`flow:"task"` 的 `relay_started` 不写 `basis` / `note` / `sheet_sections`；`node:closed` 带 `outcome` 时同一派活的 `relay_closed.outcome` 必须与它相同；同一派活的 closed 节点之后不得再出现它的 `dispatch_queued` 或 `lock_acquired`；同一时间最多一个未关闭的 relay（旧规则不变）。

### 5.8 0.9：当前对象、只发原话、原生会话收回、换会话提醒

新字段、新事件一律可选；0.8 及更早的记录不含它们，照常加载、归约、校验、再生、建视图。

| 事件或字段 | 内容 |
| --- | --- |
| `target_changed` | `{ target, request_id }`：主持人不点名时消息发给谁，`target` 是参与者 id 或 `"all"`。状态里的 `target` 默认 `"all"`；当前对象被移出时归约自动回到 `"all"`（不另写一行）。 |
| `host_message.consult` | 可选 `true`：这条是「问问另一家」——只发一位、不能是当前对象、不改变 `target`。 |
| `host_message.fill` | 可选 `"fill"` / `"blind"`：主持人选的补齐背景 / 只问这一句，对应批次的 `mode` 为 `auto` / `none`；记下是为了界面标签与审计。 |
| `entries_withheld` | `{ participant_id, seqs, request_id }`：这些对话条目不再发给这位参与者，也不算它落后的内容。归约后对它当作「已给过」（与会话代次无关）。 |
| `dispatch_queued.context.intro` | 可选 `{ rules, pins }`：这一包开了这个会话代次的头——一行房间信息、`pins` 列出的全部约束原文，`rules` 为 true 时还有守则（守则已在系统提示词里的会话为 false）。同一代次之后的包不再带；会话自己压缩过（见 `participant_created.system_prompt` 下一条）之后的下一包重新带。 |
| `dispatch_queued.context.focus_seq` | 可选：这一包带到的焦点（`focus_changed` 的 seq）；焦点变了只在下一包补一次。 |
| `dispatch_queued.context.pins`（0.9 起的讨论包） | 这一包**给出原文**的约束：开场信息里的全部约束，或「【约束变更】」里新钉、替换上来的约束。0.8 及更早的包每包都带全部生效约束，含义不变（都算给过）。 |
| `participant_created.system_prompt` | 可选 `{ version }`：这个会话建时把守则（`templates/roles/talker.md`）作为系统提示词传入，`version` 是守则正文 sha256 的前 12 位；只记版本，不记正文。只有能力表 `providers.<id>.systemPrompt` 为 true 的讨论参与者会有。 |
| `context_compacted`（§9.1） | `{ participant_id, agent_id, trigger: auto\|manual\|null, pre_tokens?, timeline_seq?, source: timeline\|usage_drop }`：这位参与者的 CLI 自己压缩过历史。主判据：房间每次读回复（以及收回原生回合）时，看它当前会话的时间线上**从上一次房间派活的那条消息起到这一回合结束**有没有 `status: completed` 的 `compaction` 条目——包括两次房间回合之间的 `autonomous-…` 回合（Codex 的手动压缩就在这里）；每个条目一行，`source: timeline`，以 `agent_id + timeline_seq` 去重。兜底：这段范围没能读全时，才用「报告的用量比上一回合降 40% 及以上」，`source: usage_drop`。归约把这位参与者标成「开场信息要重给」：下一包重新带开场信息——守则在系统提示词里的只重给房间信息和约束。 |
| `native_turn` | `{ participant_id, agent_id, turn_id, host_text, reply_text, files?, usage? }`（`usage` 为 §9.3：`{ context_window_used_tokens?, context_window_max_tokens? }`，回合结束时从会话快照取，归约时和房间回合一样更新这位参与者的上下文用量，换会话门槛之后照判）：主持人在参与者原生会话里直接跑的一回合，回合结束时按 `turn_id` 读回。`host_text` 是这一回合全部主持人消息按顺序拼接，`reply_text` 与房间回复同一口径（全部助手文本加计划提交）。它是一种对话条目：对这位参与者算自己的（不补发），对其他参与者算没看过。 |
| `native_turn_missed` | `{ participant_id, agent_id, turn_id, reason }`：原生回合没能读回（插件重启过、期间会话被关闭或归档、按回合号取不到主持人消息、读取出错），房间写这一行，不重试。 |
| `context_swap_suggested` | `{ participant_id, used_tokens, max_tokens, threshold, estimated? }`：这位参与者的上下文越过换会话门槛（默认窗口的 60%，窗口未知取 20 万，房间覆盖值优先）。归约成一条只影响它的不阻塞停点；主持人用 `stop_cleared`（`stop_seq` 指向这一行）回答：`action: context_swap_defer`（先继续聊：记下当时用量，再涨窗口的 10 个百分点才再问）或 `action: context_swap_now`（换新会话：走「先摘要、再换会话」的原路径）。 |

持有账（§10.3）：发给这一代会话的重建包（`context.mode: rebuild`，`dispatch_queued.agent_id` 或 `dispatch_accepted.agent_id` 等于这一代的会话）算进这一代，不论它排在 `participant_rotated` 前后——换新会话先排重建包、再写 `participant_rotated`，写记录的顺序不变。只写了 `participant_created`（原因 `context_swap`）与重建包、没写 `participant_rotated` 就停下的记录，worker 补写这一行完成换会话。

重建包（`dispatch_queued.kind: rebuild`，新会话代次的第一包）从 0.9 起带开场信息（`context.intro`），并按 §9.5 固定带房间第一条主持人消息的原文「【开场问题】」（房间信息与约束之后、摘要之前），记在 `context.quote`；这次重建的原文窗口里已经有它、它就是这次要服务的那一问、或它是生效约束时不另带。单条超过 `quote_chars` 时节选。

原生会话收回（R238、§9.2，§10.1 勘误）：讨论参与者的会话里开始一个不是房间发起的回合时，照旧写 `handover_claimed` 和接管停点（`stop.reason: handover`），0.9 起停点的 `detail` 带 `turn_id` 与 `claim_seq`（那条 `handover_claimed` 的 seq），文字改为中性的「{X} 的原生会话里有一个不是讨论室发起的回合在运行，结束前不能向它提问；如果是你在那里说的话，结束后会收进讨论室。」回合结束（`agent.turn_ended`）时按 `turn_id` 读回，分三种：主持人消息以「/」开头 → 不写 `native_turn`；没有主持人消息（CLI 自己的回合）→ 不写 `native_turn`；这两种有压缩条目就写 `context_compacted`，否则只写日志。有真实主持人消息 → 写 `native_turn`，同一回合里有压缩条目时另外写 `context_compacted`。读不回（插件重启过、期间会话被关闭或归档、按回合号取不到、读取出错）→ 写 `native_turn_missed`，不重试。`native_turn` / `native_turn_missed` 带可选 `claim_seq`，一次接管最多一条（§9.7 去重键）。三种情况下接管停点都用 `stop_cleared` 解除（`action: native_collected` / `native_skipped` / `native_missed`）。记录员与派活执行方的接管不收回，停点文字保持 0.8 的写法；0.8 写的接管停点不带 `claim_seq`，保持原样。

校验另加：`consult` 的提问只发一位且不是当时的 `target`；`fill` 只能是 `fill` / `blind`；`target_changed` 的对象是未移出的讨论参与者或 `all`；`entries_withheld` 的 seq 都是对话条目且不是这位参与者自己的；`native_turn` 有主持人原文；同一参与者不能同时有两条未回答的换会话提醒。

### 5.9 0.10：只给需要的、一件事一个会话、项目说明、项目简报

新字段、新事件一律可选；0.9 及更早的记录不含它们，照常加载、归约、校验、再生、建视图。

| 事件或字段 | 内容 |
| --- | --- |
| `relay_started.verifier_session` | `"fresh"` / `"participant"`；缺省视为 `"participant"`（旧记录）。`"fresh"`：验收方是这次派活专用的会话，另写 `verifier_spec`（与 `executor` 同形，只是没有 `joined` / `reused_from`），`verifier` 就是它的 `participant_id`（`v<n>`，n 为派活编号）。 |
| `relay_started.verifier_spec` | 只在 `verifier_session: "fresh"` 时写：`{ participant_id, provider, model, mode, thinking?, unchecked?, label, write, resume, env }`。归约把它放进状态的 `executors`（与执行方同一类，`role: "verifier"`，`relayId` 指这次派活）——它不参与讨论、不能改配置、不会被沿用；它的 `participant_created` 带 `relay_id`、`role: "verifier"`。 |
| `dispatch_queued.context.role_rules` | `"writer"` / `"executor"` / `"verifier"`：这一包带了该角色要求的正文。角色要求在系统提示词里时不带、不记。「给过」按**会话**算：同一个会话（`dispatch_accepted.agent_id`）里已受理过带同一 `role_rules` 的包，就不再给；写说明的讨论参与者在自己的会话压缩过（`context_compacted`）之后重新给。 |
| `dispatch_queued.context.project_docs` | `string[]`：这一包交给对方的项目说明文件（项目目录里的相对路径）。沿用同一个会话再派活时，集合和上次给这个会话的一样就不再给。 |
| `dispatch_queued.context.brief` | `{ version }`：这一包（重建包）按第几版项目简报组织；快照与哪一版都对不上时为 `null`。 |
| `brief_written` | `{ version, path, sha256, pins: [{pin_id, version}], summary_revision, opening_seq }`：`<记录目录>\项目简报.md` 写好了（先写文件、再写这一行）。`version` 从 1 起连续递增；约束、摘要版本、开场问题任一变化都重写一版。加载时文件缺失或 sha256 与最后一行不符也重写一版。 |
| `intro_regive_requested` | `{ participant_id, request_id }`：主持人要求重给这位讨论参与者开场信息。归约与 `context_compacted` 一样把它标成「开场信息要重给」：下一包重新带房间信息与全部约束（守则在系统提示词里的不带守则），之后不再带。 |
| `participant_created.reason: "one_shot"` | 记录员每次写摘要新开的会话。它替下的上一个记录员会话（含旧房间里常驻的那个）记进状态的 `retiredAgentIds`，等待归档。 |
| `sessions_archived.reason` | 新增两个取值：`recorder_done`（写完或写失败的记录员会话，以及它替下的会话）；`relay_done`（派活结束后，这次派活专用的验收方会话）。先调 Paseo 归档、再写这一行；两步之间停下，重启后按记录补齐（记录员会话已不在用、派活已关闭即欠一次归档）。 |

校验另加：`verifier_session` 只能是 `fresh` / `participant`；`fresh` 只用于派活，要有 `verifier_spec`，其编号等于 `verifier`、没被用过、厂商与执行方不同；非 `fresh` 不写 `verifier_spec`，`verifier` 仍须是讨论参与者；`brief_written.version` 连续，引用的摘要版本与开场问题存在；`intro_regive_requested` 的参与者是未移出的讨论参与者；`sessions_archived(recorder_done)` 只列记录员的会话，`sessions_archived(relay_done)` 只列派活验收方的会话。

## 6. 校验与再生

```bash
node tools/validate-record.mjs <room.jsonl> [更多文件…]   # 字段、seq 连续、第一行 room_created、结束后只允许少数收尾事件、派活事件先有 dispatch_queued、终态不重复
                                                          # room-1 另查：批次引用的主持人消息存在、冻结与撤回合法、摘要版本连续、
                                                          # 扩展的 through_seq 在批次边界、更正保留范围并有说明、say 派活有 batch_id 且批次已冻结、
                                                          # compact 派活带范围、钉住与最终版本的操作合法、提高上限要变大并有理由、
                                                          # 冻结批次不得漏派收件人（漏派又没移除、没写超限停点的报「批次 … 没有给 … 派活」，0.6.1 起）；
                                                          # 接力：带 relay_id 的行之前有 relay_started、同一时间最多一个未关闭的接力、写单人与验收方是参与者、
                                                          # 执行方 id 不重复、持锁时不能关闭、闸门在对应步骤上、退回与返工有意见、关闭后只允许解除停点；
                                                          # 派活（flow:"task"）：不得出现 gate 事件、outcome 属新集合、host_seq 指向 implement 消息、不写 basis/note/sheet_sections；报错给出行号
                                                          # 0.8：config_changed 的参与者是讨论参与者/记录员、未移出、previous 等于当时期望；config_applied 的
                                                          # agent_id 属于该参与者、值等于当时期望、之前有 changed；sessions_archived 的 id 是本房间的会话
node tools/render-record.mjs <room.jsonl> [--out room.md]  # 从 JSONL 生成 room.md，打印 sha256
```

## controller-1（0.11 总控）

room_created 新增可选 kind: controller，protocol 为 controller-1，participants 为空且不要求 recorder。缺 kind 的旧房间不变。所有新增事件沿用 schema_version、seq、ts、room_id、可选 request_id；agent_id 仍是具体会话。JSONL 是事实，rules.json、快照和 room.md 都可重建。

| 事件 | 必需业务字段 |
| --- | --- |
| controller_bound | agent_id, provider, source(new/existing), workspace_id(主工作区), system_prompt |
| controller_intro_reset / controller_archived | reason / agent_id |
| controller_turn | agent_id, turn_id, host_text, reply_text |
| rules_changed | rules(完整规则表), changes(变化文字) |
| line_created | line_id, n, title, workdir, tier |
| round_planned | line_id, round, role(implementation/review), config(当时规则), brief, text, create_key, message_id, main_digest, new_session；复用时 reuse_agent_id |
| round_workspace | line_id, round, workspace_id, owned |
| round_creation_recovered | line_id, round, create_key, adopted_agent_id(可空), reason |
| round_started | line_id, round, agent_id, epoch(守护进程启动标识，可空) |
| round_sent | line_id, round |
| round_progress | line_id, round, phase, action |
| round_checked | line_id, round, checks(四项 name/status/detail), verdict(原文结论，可空), result_path, report, elapsed_ms |
| round_interrupted | line_id, round, action, elapsed_ms |
| round_resumed | line_id, round, message_id, text, epoch |
| notice_queued | notice_id, message_id, line_id(可空), round(可空), kind(result/interrupted/host/system), text |
| notice_prepared | notice_id, agent_id, text(冻结实际消息), intro_version, rules_seq |
| notice_delivered / notice_unknown / notice_decided | notice_id 和 agent_id / error / decision(delivered/retry) |
| dispatch_rejected | input, reason |
| dispatch_pending / dispatch_decided | pending_id 和 input, config / approved, reason |
| stop_requested | line_id, round |
| processes_found | line_id, round, processes(pid, created_at, command_hash, summary, elapsed_ms) |
| processes_killed | line_id, round, pids, failed(pid/reason) |
| line_finish_requested | line_id, commit(可空), note, archive |
| line_archived / line_done | line_id 和 agent_ids, workspace_ids / 仅 line_id |

线号唯一，轮次从 1 逐次递增；先 round_planned 再产生外部副作用，工作区归属先落盘。通知先排队再送达，同一幂等键不能重复记送达。杀进程只允许已列出的 PID，执行边界还要核对创建时间和命令摘要哈希。规则字段见 shared/core/controller.ts；规则变化不改已有 round 的 config。状态与核对不代表模型判断的任务成败。

### controller-1 派活意图补充

DispatchInput 除 brief/tier/workdir/title/可选 fast/note 外，可带 line、role、newSession；用于返工与终验的审批请求。待同意时保存当时 config，批准后重查目录、容量、任务单和模型清单。round_creation_recovered 记录原幂等键不再可用时按标签接管或换新键的事实；重载采用记录里的当前 create_key。

### controller-1 送达补充

notice_retry 必需 notice_id/error，保持 queued，用同一冻结正文与 message_id 重试；notice_unknown 保持 unknown，只有 notice_decided 才恢复。controller_turn_missed 必需 agent_id/turn_id/reason，关闭或无法读取的回合只记缺失，不尝试重开。结果通知送达不覆盖 error/permission 状态，只把 queued 推进 delivered。无正文的自主压缩回合也记 controller_turn 的标识用于去重，界面不把它显示为对话。


#### 0.11 创建后复核

round_aborted：line_id、round、agent_id（可为空）、reason。实际工作区或会话与已核对请求不符时，在首条任务消息之前记为中止；该轮不自动重试。复用会话沿用它创建轮次的自定义标签，房间记录负责轮次对应关系。


#### 0.11 命令编号

command_accepted：command_id、fingerprint、input、caller_checked。编号由调用方在连接前生成，超时后不更换；缺 PASEO_AGENT_ID 时 caller_checked 为 false。command_completed：command_id、result。必须先受理且只能完成一次。round_planned、dispatch_pending、line_finish_requested 可带 command_id 指向产生它的请求；未完成命令恢复按这些事实继续原副作用。完成结果缺失表示结果未确认，不能当成确定拒绝。


#### 0.11 观察时钟

round_activity：line_id、round、action、observed_at，只记录实际实时事件的标题/活动时间。round_turn_ended：line_id、round、turn_id（可为空）、elapsed_ms，记录自己观察到的回合结束及空闲起点。round_observation：line_id、round、observed、elapsed_ms；中断观察暂停计时并留未观察标记，恢复只能从新的观察继续。round_resumed 可带 command_id，沿用同轮而使用持久的新 message_id。已观察用时不包含失联时段，历史未观察标记不删除。


#### 0.11 进程归属

process_ownership：line_id、round、roots、children；各身份只保存 pid、created_at、command_hash、summary、elapsed_ms，不保存完整命令或环境。stop_requested 可带 command_id，供命令超时/重载后沿原意图继续。processes_found 可带 error，表示进程仍未核对，不能归约成已停止。processes_killed 的 pids 只允许引用已列出的进程，failed 保留重新核对失败原因。


### 0.11 创建与结束恢复

controller_planned 存储建房指纹、来源、提供方/配置、主工作区、创建键、系统说明及可接管 agentId；controller_creation_recovered 保存新键或已创建会话身份；controller_setup_aborted 保存实际参数复核失败。controller_close_requested 存储 archive 选择，重载后继续逐项显式归档。line_created 可带 command_id，复用已落盘但尚无轮次的预约；dispatch_decided 的 request_id 对应 round_planned.command_id，同意落盘后的恢复只派一次。dispatch_rejected 可带 command_id，硬约束拒绝保留事实和系统通知。


#### 0.11 派活单显示字段

`round_planned` 可选 `requested_tier`、`note` 保存本轮总控请求档位与补充说明；缺字段的旧 controller 记录从 line 的原始 tier 取显示档位，备注为空。实际参数仍以本轮冻结的 config 为准。

## 0.12 controller-2

公共封套 schema_version 仍为 1；RPC 契约 10，插件版本 0.12.0。未知事件、未来 event_version、未知协议或最低写者版本使房间只读。旧 controller-1 在首次新阶段/派活/批量投递前追加 `controller_protocol_upgraded{from:'controller-1',to:'controller-2',features,min_writer_version:'0.12.0'}`，不改 room_created；读取本身不触发升级，不补旧静默提醒或全历史卡。

新 root 的 controller_creation 冻结建房意图、规则、首句话；controller_workspace_ready 记录新工作区。execution_plan_registered{revision,definition,command_id} 记录 version:1 阶段计划；execution_stage_entered{phase,previous,command_id} 只向前，execution_stage_ready{phase,hint,line_ids} 仅提示。line_created.phase_number 和 dispatch_pending.input.phaseNumber 保持阶段归属。

quiet_changed{line_id,round,episode,active} 与 notice_withdrawn 撤回静默；round_dispatch_unknown 保留未知派出结果。dispatch_pending.batch_id 合并同回合批准。notice_prepared 的 member_ids/batch_message_id 冻结投递批，notice_sending 在宿主调用前落账；重启时未确认发送转 unknown。notice_delivered/unknown/decided 的 member_ids 同批更新，automatic/sent_at 记录节流基准。卡片是 roomCards 的纯账本投影，按稳定 id 更新；TimelineOutbox 每个 worker 重建并串行发布，Unknown agent 保留等待，不读时间线或发空消息。

## 0.13.1 / 0.13.2 新增事件（controller-2）

封套、协议名与 RPC 契约（11）不变；下列事件与字段只由 0.13.1 及以后的写者产生。旧读者遇到未知事件或不认识的字段形状时按既有规则把房间置为只读，不会误读。

**0.13.1**

| 事件 | 字段 | 含义 |
|---|---|---|
| round_project_created | line_id, round, project_root | 本轮自建工作区让宿主新登记了一个侧栏项目；只有自建工作区的轮次能写。项目根是规范化后的目录。 |
| project_removed | project_root, project_id | 房间删掉了自己登记的那个项目。房间结束后仍可追加（属于结束时归档的收尾）。 |

**0.13.2**

| 事件 | 字段 | 含义 |
|---|---|---|
| round_workspace_intended | line_id, round, idempotency_key, projects_before | 新建本轮工作区之前落盘的意图。`idempotency_key` 固定为 `<房间id>/<线号>/r<轮次>`，作为宿主 `workspace.create.request` 的幂等键，重试沿用；`projects_before` 是建之前的项目根列表（取不到为 null，此时不认领新项目）。每轮最多一条，只用于新会话轮次。 |
| round_project_created | 新增可选 project_id | 认领时记下宿主项目 id。旧记录没有这个字段，按根目录处理。 |
| project_removed | project_id 可为 null；新增可选 absent | `absent: true` 表示清理时该根目录下已没有本房间认领的那个项目（被手动删掉或同路径重建为别的项目），只结束认领、不调用宿主删除；这种情况下 project_id 是认领时的 id，旧认领没有 id 时为 null。没有 `absent` 时 project_id 必须是实际删掉的项目 id。 |

清理规则（0.13.2）：只删 id 与认领一致的项目（旧认领按根目录取第一个匹配）；根目录下还有活动工作区就延后；删除失败或延后时由后台观察循环按 5 分钟起、翻倍、最长 1 小时退避重试，不再依赖下一次归档触发；重启后从账本重建候选项。退避状态只在内存里，不写账本。

结果核对的第四项 0.13.2 起写作「主工作区 Git 状态未变」（只比较 `git status --porcelain` 摘要，不证明文件内容未改）；旧记录里的「主工作区未改」原样保留，显示时映射为新名称。

## 0.14 进行中：派出四步进度数据（controller-2）

插件版本仍为 0.13.2，RPC 契约仍为 11，公共封套与协议名不变。本项只增加服务端账本事实和可选视图字段，不改客户端；旧写者遇到新增的未知事件时仍按既有规则只读。

| 事件 | 必需业务字段 | 含义 |
|---|---|---|
| round_step_started | line_id, round, step | 在本轮该步真正开始前落盘。step 仅允许 config、workspace、session、send；同一轮同一步最多一条，首次 round_sent 后不允许新增开始事件（同轮续接也不重开计时）。复用会话不记录 workspace 开始。 |
| round_workspace_ready | line_id, round | 本轮自建工作区已记录身份，项目归属登记流程和实际目录复核均已结束；不能以 createWorkspace 返回、round_workspace 或 round_project_created 代替。每轮最多一条，必须已有本轮工作区。 |

`round_config_checked` 新增可选 `display_name: string | null`，保存模型清单核对出的实际模型显示名；`name` 仍是既有档位名称。旧事件缺此字段时正常回放，不伪造模型显示名。

| 步骤 | 开始边界 | 正常结束事件 |
|---|---|---|
| config（核对模型与档位） | ensureRound 的配置核对开始前 | round_config_checked |
| workspace（建立独立工作区） | 项目列表快照及工作区创建前 | round_workspace_ready |
| session（启动会话） | 新建或复用会话的启动、配置对齐开始前 | round_started |
| send（发送任务单） | 发送前再次复核、发送队列及宿主发送前 | round_sent |

已开始且未正常完成的步骤遇到 `round_aborted` 时标记 failed，endedAt 使用中止事件 ts；后面的步骤保持 todo。宿主回执不明保留 unknown，不能显示成 sent。重试沿用原开始时间；同轮续接保留首次派出进度和首次 round_sent 时间。

返工 R1：失败处置沿用 0.13.2。配置核对失败仍由既有逻辑中止；工作区步骤不新增自动中止，异常抛回 `kickRound`，按既有规则记录 `round_progress phase='error'`「派出失败，待处理」并调用 `reportError` 提示总控返工、改派或放弃。会话和发送步骤的既有中止／回执不明分支也不改。

轮次未送出、未中止、非 unknown 且已有步骤开始事实时，最近一条 `round_progress phase='error'` 的 ts 若严格晚于该轮最近一次 `round_step_started.ts`，dispatch.outcome 为 failed（派出失败、待处理）；最近开始的步骤标记 failed，endedAt 使用该错误事件 ts，后续步骤保持 todo，detail 附带错误 action（派出错误已由 `hostErrorText` 转为中文说明）。仅折叠最后一条错误的 ts/action，不复制事件列表。错误 ts 与开始 ts 相等不满足「晚于」。重试恢复后若同轮进入新的步骤并写入更新的开始事件，重新计算为 current/in_progress；收到 `round_sent` 后为 sent。恢复同一步仍保留首次开始时间，直到新的步骤开始或成功送出，失败时的秒表保持停止。旧账本没有步骤开始事实时不伪造失败步骤或时间。

R1 验证（2026-10-10，离线 FakeDaemon）：四步各一项出错用例，配置失败断言 aborted，其余待处理失败断言 failed 和 `reportError` 仍被调用；另覆盖最近错误／开始时间的严格比较，以及 failed 落盘后重启重试成功到 sent。专项 `node --test tests/room-014-dispatch-progress.test.ts` 17/17 通过；全量 `node --test tests/*.test.ts` 813/813 通过（0 失败、取消、跳过）；`npx tsc --noEmit` 退出码 0。日志及具体测试位置见任务目录的 DELIVERY.md。

受理时间沿用 `round_planned.command_id → command_accepted.command_id → ts` 的已有关联，无需新增账本关联字段；审批后派出的轮次通过 `round_approval_linked.pending_id` 沿用原申请的受理时间。没有受理事实时 acceptedAt 为 null，不用 plannedAt 冒充。

`ControllerRoundView` 新增可选 `plannedAt`、`startedAt`、`dispatch`。dispatch 只含 acceptedAt、outcome 及固定四步的 key/state/startedAt/endedAt/detail，不复制账本事件，也不随秒表写事件；历史轮次同样保留这个小对象。outcome 为 in_progress、sent、pending_approval、rejected、aborted、unknown、failed，步骤 state 为 todo、current、done、failed、skipped。

待批准和派前拒绝本来没有轮次，保持此语义：`ControllerView.pending[].dispatch` 表示 pending_approval；主持人拒绝在 `decided[].dispatch` 表示 rejected；硬约束拒绝在已有「派活未发出」conversation 项的可选 dispatch 表示 rejected。三者均没有任何步骤开始时间。

旧账本不要求新增事件。已有核对、开工、送达事实能证明完成的步骤标记 done，但缺少开始事件时 startedAt 保持 null；若缺少精确完成事件，endedAt 也保持 null（如旧账本的工作区就绪）。只有 round_workspace 不能证明目录复核完成。`new_session=false` 的 workspace 始终 skipped。
