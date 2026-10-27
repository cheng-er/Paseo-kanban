（Opus 子智能体调研，2026-10-26，主会话代存。共看了 10 个方案，主要依据官方文档、仓库源码和 README；社区反馈另标「二手」。）

## 核心结论
- 好方案的共同做法：每个文件开头一句话说明用途，按需加载；产出用固定模板；任务写成能勾选的清单；只设少数几道硬闸门。
- 最常见的两种失败：不分活的大小一律走全套流程；规则写得太长，模型干脆忽略。
- 想让便宜模型照做，靠固定格式加脚本校验，不靠一遍遍加重语气。

## 对照要点
- **Anthropic Agent Skills / skill-creator**
  - 一个技能一个目录，核心是 SKILL.md。name 不超过 64 字符；description 不超过 1024 字符，用第三人称写「做什么 + 什么时候用」。
  - 加载分层：开场只读名字和描述，命中才读正文，附属文件需要时再读，引用只嵌套一层。
  - 自由度分三档：脆弱的操作给现成脚本；检查清单让模型抄出来逐项勾；再加「校验 → 修 → 再校验」循环。
  - skill-creator 的流程：先写 2–3 个测试用例，有技能、无技能各跑一遍对比打分；再用约 20 条「该触发 / 不该触发」的问句调准描述。
  - 来源：platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices；github.com/anthropics/skills（skill-creator）
- **Claude Code**
  - CLAUDE.md 建议控制在 200 行以内；`.claude/rules/*.md` 可用 paths 按文件路径加载。
  - 写在提示词里的规则不保证执行；hooks 和拒绝规则每次都会执行。一条规则老被忽略，就把它改成 hook。
  - Stop hook 返回退出码 2，就把模型打回去重做。
  - 审查交给没看过原对话的新子智能体，并且只给它只读工具。
  - 来源：code.claude.com/docs/en/best-practices
- **obra/superpowers**
  - 由很多小技能组成，靠描述自动触发。
  - 流程：brainstorming 产出设计稿（`docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`）→ writing-plans 产出计划（`docs/superpowers/plans/YYYY-MM-DD-<feature>.md`，每步一行 `- [ ] **Step N**`，先写测试）→ 每个任务派一个新子智能体 → 每个任务审查 → 收尾。
  - 硬闸门：设计没被批准，什么都不许建。
  - 铁律：没有先失败的测试，就不写产品代码；没有新鲜的验证证据，就不许说做完了。
  - 配套：红旗清单，加一张「借口 vs 现实」表；计划里禁止写 TBD 之类的占位；有 Critical / Important 级问题就不许推进。
  - 状态只有四种：DONE / DONE_WITH_CONCERNS / BLOCKED / NEEDS_CONTEXT。
  - 来源：github.com/obra/superpowers
- **GitHub Spec Kit**
  - 用斜杠命令逐步推进。
  - spec.md 的写法：用户故事分 P1 / P2；验收用 Given / When / Then；需求编号 FR-001；没想清楚的地方标 `[NEEDS CLARIFICATION]`；成功标准编号 SC-001。
  - plan.md 之外还有 research.md、data-model.md、contracts/。
  - tasks.md 每行格式：`- [ ] T001 [P] [US1] 描述 + 路径`，[P] 表示可并行。
  - 闸门：plan 前后各做一次原则检查。
  - 模板里给了三种目录骨架：单项目、Web、移动 + API。
  - 来源：github.com/github/spec-kit
- **AWS Kiro**
  - steering 文件（product / tech / structure）有四种加载方式：always、fileMatch、manual、auto。
  - `.kiro/specs/<name>/` 下三份文件：requirements.md（EARS 句式「WHEN… THE SYSTEM SHALL…」）、design.md、tasks.md。修 bug 用 bugfix.md，写清现状、期望、哪些不能变。
  - 每个阶段之间要人审查。Quick Spec 一次生成全部文件，不设闸门。
  - 任务按依赖分波并行。
  - 来源：kiro.dev/docs/specs、kiro.dev/docs/steering
- **BMAD（v7）**
  - 按角色分工：分析师 / PM / PO / 架构师 / 开发 / UX。
  - 按活的大小分四档：小改 / 一次会话 / 史诗级 / 项目级。
  - 产物：tickets.toml 加 story-plan.md。
  - 实施方最多只能把状态标到 built，只有用户或总控能标 done。
  - 审查只追加带日期的记录，不改状态。
  - 来源：docs.bmad-method.org
- **Cursor rules**
  - `.mdc` 文件，用 description / globs / alwaysApply 控制何时加载。
  - 建议每份不超过 500 行；同一个错误反复出现才加规则；代码风格交给 linter。
  - 来源：cursor.com/docs/context/rules
- **AGENTS.md / Codex**
  - 纯 Markdown，离当前目录最近的那份优先，Codex 默认上限 32 KiB。
  - Codex 技能放在 `.agents/skills`，可以用 `$` 显式调用，也可以靠描述隐式触发。
  - 来源：agents.md；learn.chatgpt.com/docs/agent-configuration/agents-md
- **Cline / Roo Code**
  - Cline 的 memory-bank 有 6 个文件，其中 progress.md、activeContext.md 记录进度。
  - Roo 用工具权限区分角色：Architect 只能改 .md，Ask 只读，Orchestrator 只负责派活。
  - 来源：docs.cline.bot；roocodeinc.github.io/Roo-Code
- **Aider / Devin**
  - Aider：CONVENTIONS.md 以只读方式加载。
  - Devin playbook 分五块：步骤 / 完成条件 / 建议 / 禁止动作 / 需要用户提供的东西；2026-10-24 起改名为 Skills。
  - 来源：aider.chat；docs.devin.ai

## 归纳

**共同的好设计**
- 渐进加载，按需读取。
- 固定模板：需求编号、勾选式任务行、Given / When / Then。
- 设计要经人确认，才进入下一步。
- 审查交给新会话。
- 说「完成」必须附证据。
- 状态只能由上级来改。
- 按活的大小分档。

**常见失败**
- 流程过重：
  - Kiro：一个小 bug 膨胀成 4 个用户故事、16 条验收标准。
  - Spec Kit：生成一大堆 markdown，审阅者宁可直接看代码；token 消耗约为 OpenSpec 的 2 倍（单人单项目测试）。
  - superpowers：一行小改要花十多分钟（二手）。
- 模型不照做：会重复造已经有的类，或者过度套用原则。
- 上下文文件越长效果越差：ETH 2026 的研究发现，用了 AGENTS.md 类文件后成功率略降、成本上涨 20% 以上（arXiv 2602.11988）。
- 一再加大写的 IMPORTANT：模型反而会过度套用。

**流程技能和领域规则的写法**
- 流程技能：一个阶段一个技能，依次写「何时用 + 闸门 → 检查清单 → 产出模板和路径 → 下一步」。
- 领域规则：按文件路径挂载，一个领域一个文件，只写从代码里看不出来的东西（命令、坑、禁区）。

**让便宜模型照做**
- 自由度压低：给模板、给枚举值、只给一个默认做法。
- 每个文件不超过 500 行。
- 加红旗清单。
- 用脚本校验格式，并给出具体的报错。
- 硬规则放进 hook 或脚本。
- 铁律只留 2–3 条，并配上机器检查。
- 在 Haiku 档模型上实测。

## 对我们的建议（按性价比排序）

1. **先分档**，防止流程过重：
   - 小改（半小时内、单个文件）：只交改动加验证证据；
   - 标准（一次会话）：简明规格 → 计划 → 实施 → 审查；
   - 大件（多次会话）：再加设计稿和分阶段。
   
   总控登记时定好档位，面板上显示出来。
2. **产出物格式**：每个任务一个文件夹 `.ai/tasks/日期-<slug>/`，里面放：
   - `task.md`：YAML 前置字段，写档位 / 类型 / 当前阶段 / 状态。状态只能从这几个里选：待开工、进行中、待确认、待审查、需修改、已完成、已搁置。
   - `spec.md`：需求按 R1… 编号，每条带 Given / When / Then 验收；没想清楚的写 `[待澄清: …]`，有这个标记就不能过闸。
   - `plan.md`：每行 `- [ ] T01 [R1] 描述 — 文件路径 — 验证命令`，面板数勾显示进度。
   - `review.md`：首行写「结论：通过 / 需修改 / 不通过」。
   - `log.md`：只追加，每行「时间 角色 动作 证据」。
   - 再配一个格式校验脚本，不合格就打回。
3. **闸门**：
   - 测试 / 类型检查做成机器闸（hook 或脚本）；
   - 规格和计划由主持人确认（面板上一个按钮）；
   - 审查交给只读的新会话；
   - 实施方最多标到「待审查」，「已完成」只有总控或主持人能标。
4. **领域细则**：总规范主文件不超过 200 行，只写分档、阶段、闸门；领域细则放 `rules/前端.md` 这样的文件，用 `paths:` 挂载，再用一个短的 AGENTS.md 指过去，兼顾 Codex。同一个错误出现两次，才往细则里加一条。
5. **技能写法**：一个阶段一个技能，分五段（何时用 / 检查清单 / 模板 / 红旗 / 下一步），不超过 150 行；先写 3 个测试场景，在便宜模型上跑通再上线。

## 没查到 / 不确定
- BMAD v6 和 v7 的格式不同，不要混用。
- Kiro tasks.md 的具体格式只在第三方资料里见到。
- Spec Kit 的 converge 细节，以及 clarify / analyze / checklist 是否还保留，没有核实。
- Factory、Devin Skills、Roo 的 .roomodes 细节没有查到。
- superpowers 的负面反馈是二手的。
- token 对比只来自单人单项目的测试。
