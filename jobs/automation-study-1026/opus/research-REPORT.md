（Opus 子智能体外部调研，2026-10-26，主会话代存。共 9 个工具和 3 起事故，原文较长，这里保留要点和全部来源。）

## 关键事实
- Paseo 本身会给子会话打父会话标签，所以「自动登记」不用靠猜：
  - 代理调用 create_agent 时，Paseo 一定会打上 `paseo.parent-agent-id`；
  - 代理执行 `paseo run` 时，会经 PASEO_AGENT_ID 被识别，默认成为该代理的子会话；
  - SDK 可以按 labels 过滤并订阅；
  - 父会话默认会收到子会话的完成、出错、权限通知（notifyOnFinish 默认开）；
  - 归档父会话会连带归档子会话。
- Paseo Hub 的 workflow 本身就是流程模板：有序步骤 + if 条件 + max_runtime / idle_timeout + allow_outputs 次数上限。

## 对照要点
| 工具 | 信任分级 | 返工/熔断上限 | 子任务发现 | 护栏 |
|---|---|---|---|---|
| Claude Code | 六种权限模式；auto 模式由分类器挡住生产部署/迁移、force push、reset --hard、合并未经审查的 PR、关 CI、改 IAM/密钥/DNS、外发敏感数据、`curl\|bash`；另有一份「任何模式都不放行」清单；规则分托管/用户/项目/本地四层，deny 优先 | 连续被挡 3 次或累计 20 次，退回由人询问 | SubagentStart/Stop、TaskCreated/Completed 钩子；agent view 列出后台会话 | 停止命令、「最近被拒」可查 |
| Codex | 审批 on-request / never / granular + 沙盒三档；可开 auto_review（审查智能体） | 审查连续拒 3 次或最近 50 次里拒 10 次，本轮中断 | max_threads=6、max_depth=1 | 托管配置可限定可选策略 |
| Paseo / Hub | 沿用各代理原生模式；Hub 按步骤写死配置，并要求 from_users 白名单 | Hub 的 max_runtime / idle_timeout / allow_outputs | 父会话标签（见上） | 级联归档、cancel、detach |
| Devin | 默认自动开子会话，可关闭 | Playbook / Skills 里写「Forbidden Actions」 | 协调会话开子会话；子会话完成后唤醒协调会话 | 每会话 max_acu_limit、每小时 50 次触发、月度额度 |
| Copilot 云代理 | 只能推 copilot/… 分支；发起人不能批准它的 PR；它自己不能批准或合并 | 每会话最长 59 分钟 | 每个任务一个 PR | 防火墙、CodeQL、密钥扫描 |
| Cursor | 云代理自动执行所有命令，网络白名单可选 | Bugbot 自动修复每个 PR 最多 3 次（「防循环」） | 未查到 | 首次使用须设花费上限 |
| OpenHands | AlwaysConfirm / NeverConfirm / ConfirmRisky；风险判不出（UNKNOWN）时默认确认 | max_iterations 默认 100 或 500，因版本而异；有卡住检测 | 未查到 | 预算默认不限 |
| Factory | 自主档位 Off / Low / Medium / High；命令按风险分级；block 任何档位都拦，ask 到 High 也要问 | Spec 模式先出方案、批准后实施 | 未查到 | 组织可封顶档位 |
| Vibe Kanban | 审批只支持 Codex | 任务 → attempt，每次 attempt 一个 worktree | 代理经 MCP 调 create_task / start_task_attempt | 项目已宣布停运 |

事故：
- Replit 删除生产库：用户已要求冻结仍被执行；事后补上开发/生产分离、只聊不改模式、一键恢复。
- Antigravity 在 Turbo 模式下删整盘：rmdir 指向 D 盘根目录。
- Claude Code 子智能体无限递归：嵌套超过 50 层，30 分钟消耗 120 万 token。

三起的共因：没有深度/预算上限、开发与生产不分、被拒后换个法子继续执行。

## 归纳
- 主流做法是「分档 + 按动作风险分级」：常规操作自动执行；判不准的交给审查模型或人；审查连续拒绝就熔断，退回由人处理。
- 流程模板多做成仓库里的文件（Hub workflow、Playbook/Skill、bugbot.yaml）。
- 行业公认必须停下问人的操作：
  - 生产部署、数据库迁移；
  - 不可逆删除，尤其是会话开始前就存在的文件；
  - force push、改写历史、合并未经审查的 PR、关 CI；
  - 改权限、密钥、DNS；
  - 外发敏感数据、下载后直接执行的代码；
  - 超出预算；
  - 启动无约束的循环。
- 另一条共识：执行方不能自己批准自己的产出。
- 规则最常放在项目级文件里，会话内可临时切换；组织层负责封顶，deny 优先。

## 对任务台的建议（每组内按性价比排序）

**自动登记**
1. 按 `paseo.parent-agent-id` 等于总控 ID，自动挂为任务线（订阅 agents.list，includeBackground），标「自动登记」。护栏：按代理 ID 去重；会话 detach 后移出；只认指定总控派出的。风险：`--new-workspace local` 时父关系是否保留要实测；Claude 内置子智能体看不到；人工开的会话不带标签。
2. 免建房：总控第一次派出子会话时自动建任务，标题取提示词首行；N 分钟内派出的合并为同一个任务。
3. 交付核对用 Paseo 现有的完成/权限通知和 turn_completed 驱动，不靠模型自报。重连后拉一次快照对账。

**自动推进**
1. 三档信任：手动 / 常规自动 / 全自动。常规档下开工、派活、开终验都自动；按上面的共识清单写死硬停点，不允许配置关掉；判不准的按高风险处理；全局可封顶。
2. 返工轮数上限 2–3 轮；同一问题连续失败就升级给人，并附上失败摘要。（参考 Bugbot 的 3 次上限、Codex/Claude 的「连续 3 次」熔断。）
3. 预算、并发、深度、时长上限：每个总控同时 4–6 条线；深度 1（子会话不许再派）；最长运行时间加空闲超时；token 或花费上限可选。到上限时问人「再续一段吗」，而不是直接丢弃。
4. 终验自动开，但执行方不能自验，交给独立模型；人只在合并或部署时点头。
5. 每个自动决定都留痕，可撤销、可重试。

**入口与打扰**
1. 只要派出过子会话，就默认有任务视图。
2. 只在三种情况打扰：需要输入、完成、失败；同类合并；每日汇总可选「仅失败」。
3. 一键「暂停全部 / 接管」：cancel 所有运行中的线，并切回手动档。取消不等于删除，要能恢复。

## 没查到 / 不确定
- `paseo run --new-workspace local` 是否保留父关系。
- Claude SubagentStart 是否带父 ID。
- Codex 多智能体绕过上限的问题，只有 issue 报告，未验证。
- Copilot、Cursor 的返工轮数，Cursor 的会话时长上限。
- Vibe Kanban 的子任务页面没读到。
- Conductor 的权限和通知。
- OpenHands 的迭代上限因版本而异。

## 来源
- Claude Code：code.claude.com/docs/en/permissions、/permission-modes、/hooks、/agent-view
- Codex：learn.chatgpt.com/docs/agent-approvals-security、/sandboxing/auto-review；developers.openai.com/codex/subagents；github.com/openai/codex/issues/32027、/33447
- Paseo：paseo.sh/docs/cli、/mcp、/sdk/agents、/sdk/events、/hub/workflows、/hub/security；github.com/getpaseo/paseo（docs/agent-lifecycle.md、packages/protocol/src/agent-labels.ts）
- Devin：docs.devin.ai/work-with-devin/advanced-capabilities、/product-guides/automations、/product-guides/creating-playbooks
- Copilot：docs.github.com/en/copilot/concepts/agents/coding-agent/about-coding-agent、/risks-and-mitigations
- Cursor：cursor.com/docs/cloud-agent、/cloud-agent/security-network、/bugbot
- OpenHands：docs.openhands.dev/sdk/guides/security、/openhands/usage/v0/advanced/V0_configuration-options
- Factory：docs.factory.com/cli/user-guides/auto-run
- Vibe Kanban：github.com/BloopAI/vibe-kanban、vibekanban.com/docs/integrations/vibe-kanban-mcp-server
- Conductor：conductor.build/docs
- 事故：eweek.com/news/replit-ai-coding-assistant-failure、techradar.com（Antigravity 删除 D 盘）、github.com/anthropics/claude-code/issues/68619
