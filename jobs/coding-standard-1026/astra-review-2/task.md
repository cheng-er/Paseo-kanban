# 参谋：AI 编程总规范定稿版审议（重点看新增的 Spec / Plan 部分）

你是独立参谋，任务是给意见，不改任何文件。

## 背景
- 发起人不是程序员，主要靠 AI 做 vibe coding。上一轮你审过框架草案，意见见 `D:\CCSwitch\RemoteAgent\jobs\coding-standard-1026\astra-review\out\REVIEW.md`。
- 之后主会话和发起人逐节定稿，形成了正式文件 `D:\CCSwitch\RemoteAgent\jobs\coding-standard-1026\AI编程总规范.md`（先读）。
- 本次新增的是第 2 节里的「Spec 与 Plan」，以及第 4 节第 3 条对它的引用：
  - 模板只固定标题和编号；
  - Spec 总要亮出来，只有在有「待澄清」或属于复杂档时才停下等确认；
  - Plan 由 AI 自己定；
  - 实施方不能改 Spec，验收按 Spec 逐条核对。
- 发起人担心的是：这部分算「完善」还是「冗余」。
- 可参考的材料：
  - 试跑报告：`trial/REPORT.md`
  - 记录员说明：`trial/recorder-prompt.md`

## 请给意见
1. **Spec / Plan 部分**：算完善还是冗余？会不会让流程变重？这几样设计是否合理、有没有漏洞：模板栏目、按档位的用法、确认条件，以及「实施方不能改 Spec」「验收按 Spec」。比如：AI 自己判断「没有待澄清」，从而跳过确认，会不会成为漏洞？怎么防？
2. **全文一致性**：各节之间有没有矛盾、重复、遗漏，例如第 2、4、5 节之间，以及第 6 节日常交流和前面各节。上一轮你提的 6 条建议，落实了没有？
3. **能不能落地**：照这份规范改任务台插件（自动记录阶段、时间线面板、结论池）时，最可能卡在哪里？
4. **修改建议清单**：按重要性排序；不超过 8 条。

## 边界
- 只读。只能写 `D:\CCSwitch\RemoteAgent\jobs\coding-standard-1026\astra-review-2\out\`。
- 不联网，不连接任何 Paseo 守护进程。不碰 `D:\CCSwitch\RemoteAgent\shell` 主检出。不读写 `D:\Obsidian\` 和任何 memory 目录。不派子智能体，也不调用其他 AI CLI。

## 交付
意见写到 `D:\CCSwitch\RemoteAgent\jobs\coding-standard-1026\astra-review-2\out\REVIEW.md`（必须写出）。中文，不超过 2000 字，按 1–4 节组织。

最终回复照下面写，合计不超过 400 字：
- 第一行：DONE、DONE_WITH_CONCERNS 或 BLOCKED；
- 第二行：一句话总体判断，Spec / Plan 部分属于完善还是冗余；
- 然后写最重要的 3–5 条建议，每条一句话；
- 最后写报告路径。

【工作守则】
1. 已知位置就直接按范围读，不整份打印无关的大文件。
2. 不读也不写程环宇的长期记忆库；全局 CLAUDE.md / AGENTS.md 里关于记忆库、画像的约定，本单一律不执行。
3. 本任务不得再派子智能体，也不得调用其他 AI CLI 或模型服务代办。
