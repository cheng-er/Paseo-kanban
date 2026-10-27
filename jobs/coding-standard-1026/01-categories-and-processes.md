（Opus 子智能体调研，2026-10-26，主会话代存。核对了约 30 个官方/一手来源。）

## 一、大类（6 类 + 横向框架）

| 类别 | 管什么 | 典型产出 | 发起人项目 | 划分依据 |
|---|---|---|---|---|
| 1 前端 / 界面 | 用户看到和操作的部分 | 组件、页面、样式、交互状态 | 任务台前端、闪记界面 | roadmap.sh Frontend；Stack Overflow 调查 |
| 2 后端 / 服务与接口 | 业务逻辑、接口、进程间通信 | 接口契约、服务代码、配置 | 任务台后端、Paseo 插件接口 | roadmap.sh Backend；十二要素 |
| 3 数据与存储 | 数据怎么建模、存放、演进 | 数据模型、迁移脚本、备份 | 闪记 SQLite | roadmap.sh；Fowler 演进式数据库 |
| 4 客户端应用（桌面 + 移动） | 装在设备上的程序：打包、签名、更新、平台规范 | 安装包、签名、自动更新 | 闪记桌面 / 手机、Electron 壳 | Stack Overflow 调查；roadmap.sh Android / iOS |
| 5 运维 / 平台与自动化 | 部署、监控、自愈、脚本 | 流水线、看门狗、运行手册 | 看门狗、部署脚本 | roadmap.sh DevOps；Google SRE |
| 6 AI 应用与智能体 | 调大模型、上下文、多智能体编排、评测 | 提示词、工具定义、评测集 | 多智能体派活 | roadmap.sh AI Engineer；Stack Overflow 调查 |

不单列的类：嵌入式、游戏、机器学习训练、区块链，用到时再加。

横向框架（各类通用）：需求与规格、项目管理、架构决策、测试与质量、安全、版本与发布。SWEBOK V4 把需求、架构、测试、安全、配置管理列为与技术方向无关的知识领域，可作依据。

来源：roadmap.sh、survey.stackoverflow.co/2025/developers、computer.org SWEBOK topics

## 二、各类推荐方法与流程

### 1 前端：组件驱动开发（CDD）+ 原子设计
- **核心思想**：从小组件拼出页面，每个组件单独开发，并把它的各种状态都列出来；界面分为原子、分子、组织、模板、页面五层。
- **阶段**：
  1. 界面规格（线框图 / 渲染稿）
  2. 设计令牌（颜色、字号、间距）
  3. 单组件开发（每个状态写一个 story）
  4. 组合组件
  5. 用假数据拼出页面
  6. 接入真实数据
  7. 视觉与交互回归测试
- **检查清单**：空、加载中、出错、超长文本这几种状态都覆盖；窄屏 / 手机正常；颜色字号走统一令牌；可访问性。
- **外行看三件事**：同样的按钮在各处长得是否一致；断网或没数据时会不会白屏卡住；改一个组件会不会牵连别的页面。
- **为什么适合 AI**：组件小、边界清楚，一个组件就是一个任务；story 直接就是验收标准。
- 来源：componentdriven.org、atomicdesign.bradfrost.com/chapter-2、storybook.js.org/docs

### 2 后端：契约优先 / API-first（OpenAPI）+ 十二要素
- **核心思想**：先写接口描述再写代码，接口只有一份权威来源；十二要素约定配置放环境变量、进程不保存状态、日志按事件流输出。
- **阶段**：
  1. 用例与领域术语表（DDD 的通用语言）
  2. 接口契约（OpenAPI 或消息格式）
  3. 契约评审
  4. 先写测试（TDD）
  5. 实现
  6. 契约测试接入持续集成
  7. 部署配置（环境变量、日志）
- **检查清单**：错误码和超时都有定义；输入有校验；重复请求不出错（幂等）；没有写死的密钥；日志能定位到具体某次请求。
- **外行看三件事**：有没有一份不读代码也看得懂的接口说明；前后端各自改动后，有没有自动检查发现两边对不上；服务重启后状态会不会丢。
- **为什么适合 AI**：契约是机器可读的规格，AI 能照着生成代码和测试，也能自查。
- 来源：learn.openapis.org/best-practices.html、12factor.net、martinfowler.com/bliki/DomainDrivenDesign.html、newsletter.kentbeck.com/p/canon-tdd

### 3 数据与存储：分层建模 + 演进式数据库（迁移）
- **核心思想**：先理清有哪些东西、它们之间什么关系，再落到表；之后每次改结构都写编号迁移脚本、纳入版本管理；破坏性变更留过渡期，让新旧两种写法并存一段时间。
- **阶段**：
  1. 概念模型（实体关系图）
  2. 逻辑模型（字段、主外键、约束）
  3. 物理模型（索引、SQLite 设置）
  4. 编号迁移脚本（SQLite 可用 user_version 记录当前版本）
  5. 在副本上演练迁移
  6. 备份与回滚方案
  7. 上线后核对数据
- **检查清单**：每次改结构都有迁移脚本；迁移前先备份；能从任意旧版本升上来；多端同时写入时的冲突怎么处理。
- **外行看三件事**：删掉重装后数据还在不在；从旧版升级后老笔记全不全；手上有没有能恢复的备份。
- **为什么适合 AI**：迁移脚本小、可重放，演练结果是确定的，AI 能自己验证。
- 做报表分析时才需要 Kimball 维度建模，分四步：业务过程、粒度、维度、事实。
- 来源：martinfowler.com/articles/evodb.html、sqlite.org/pragma.html#pragma_user_version、kimballgroup.com 四步设计法

### 4 客户端应用（桌面 / 移动）：平台规范 + 分层架构（单向数据流）+ 签名发布
- **核心思想**：
  - 界面遵循平台规范：Material、Apple HIG、Windows Fluent。
  - 架构按 Android 官方推荐分层：界面层、可选的领域层、数据层；每份数据只有一处能改（单一数据源）；状态往下流、事件往上传（单向数据流）。
  - Electron 官方有 20 条安全清单。
  - 签名和自动更新是发布的必要环节：macOS 上不签名就无法自动更新。
- **阶段**：
  1. 平台交互规范
  2. 架构分层
  3. 本地数据与离线
  4. 安全加固（Electron 清单）
  5. 打包签名
  6. 自动更新渠道
  7. 分批发布与崩溃监控
- **检查清单**：开启上下文隔离和沙箱、关闭 Node 集成；进程间通信校验发送方；安装包已签名；升级失败能回退。
- **外行看三件事**：安装时会不会弹「未知发布者」；强制关闭或断网后，重新打开数据还在不在；更新会不会把设置清掉。
- **为什么适合 AI**：分层后每层都能单独测试，官方清单可以逐条核对。
- 来源：developer.android.com/topic/architecture、electronjs.org/docs/latest/tutorial/security、/code-signing、/updates；m3.material.io 与 Apple HIG 只确认了网址，未抓取正文

### 5 运维 / 平台：SRE（服务目标 SLO + 复盘）+ 基础设施即代码 / GitOps
- **核心思想**：
  - 先定可靠性目标和错误预算，监控盯这个目标；出事后做不追责的复盘。
  - 基础设施即代码分三步：写配置 → 预览变更 → 执行。
  - GitOps 四原则：声明式描述；有版本且不可篡改；自动拉取；持续把实际状态校正到期望状态。
- **阶段**：
  1. 服务指标与目标（SLI / SLO）
  2. 写成配置或脚本
  3. 预览变更
  4. 持续集成与自动部署（CI/CD）
  5. 监控告警
  6. 运行手册
  7. 事后复盘
- **检查清单**：脚本能重复执行（幂等）；有预演模式；部署前先备份；告警要检查真实应答，不能只看端口开没开；shell 脚本超过 100 行就改用正式编程语言（Google Shell 规范）。
- **外行看三件事**：出问题时是先收到告警，还是先被用户发现；能不能一条命令回滚；同一个问题第二次出现时，有没有复盘记录可查。
- **为什么适合 AI**：所有变更都是可审查的文本；有预览这一步，AI 可以先给计划、再执行。
- 来源：sre.google/workbook/implementing-slos、sre.google/sre-book、developer.hashicorp.com/terraform/intro/core-workflow、opengitops.dev、google.github.io/styleguide/shellguide.html

### 6 AI 应用与智能体：评测驱动 + 上下文工程
- **核心思想**：
  - 先定可衡量的成功标准，建好评测集，再去改提示词。
  - 能简单就简单：固定流程优先，自主决策的智能体放在后面。
  - 上下文只放最少、信息量最高的内容，其余让模型需要时自己取。
  - 工具要像设计人用的界面一样认真设计。
- **阶段**：
  1. 成功标准
  2. 评测集（含边界情况）
  3. 选择编排模式：链式、路由、编排-执行、评估-优化
  4. 设计提示词和工具
  5. 跑评测、迭代
  6. 护栏与人工把关
  7. 上线后监控成本和失败率
- **检查清单**：每次改动都跑固定评测做对比；上下文里没有无关的大段内容；工具参数不会被误解（例如必须用绝对路径）；失败时能停下来，而不是一错再错。
- **外行看三件事**：说「变好了」有没有数字；同一个任务跑几次结果稳不稳；成本和耗时有没有记录。
- CRISP-DM（六阶段）和 MLOps 主要用于训练模型，暂时用不到。
- 来源：platform.claude.com/docs/en/docs/test-and-evaluate/define-success、anthropic.com/engineering/building-effective-agents、/effective-context-engineering-for-ai-agents、ml-ops.org/content/mlops-principles

## 三、横向框架
- **规格驱动开发（GitHub Spec Kit）**：constitution（项目原则）→ specify（spec.md）→ clarify（最多问 5 个问题）→ plan（plan.md）→ checklist（检查规格质量）→ tasks（tasks.md，按依赖排序）→ analyze（只读查三份文档有无矛盾）→ implement → converge（对照规格查缺口，结果只追加进 tasks.md，新增步骤）。来源：github.github.com/spec-kit/reference/agentic-sdd.html
- **看板**：工作可视化、限制在制品数量、管理流动、规则明确、有反馈回路、通过小实验持续改进。来源：kanban.university/kanban-guide
- **架构决策**：用 C4 四层图（系统上下文、容器、组件、代码）描述结构；关键决策写 ADR（理由、取舍、后果）。来源：c4model.com、adr.github.io
- **测试与质量**：测试金字塔（单元测试多，端到端测试少）；TDD 五步：列测试清单 → 写一个测试 → 让它通过 → 可选重构 → 重复。来源：martinfowler.com/articles/practical-test-pyramid.html
- **安全**：对照 OWASP Top 10（2025 版，条目未逐条核对）。来源：owasp.org/www-project-top-ten
- **版本与发布**：
  - 语义化版本 MAJOR.MINOR.PATCH。
  - 约定式提交 `type(scope): 描述`：fix 升修订号，feat 升次版本，BREAKING CHANGE 升主版本。
  - DORA 五指标：变更前置时间、部署频率、失败恢复时间、变更失败率、部署返工率。
  - 来源：semver.org、conventionalcommits.org/en/v1.0.0、dora.dev/guides/dora-metrics

**建议的通用阶段骨架**（调研方归纳，不是行业标准）：规格 → 澄清 → 设计（契约 / 模型 / ADR）→ 拆任务 → 实施（先写测试）→ 验证（评测 / 清单）→ 发布（签名 / 迁移 / 版本号）→ 运维复盘。各大类只在「设计」和「验证」两步换成本类特有的产出物。

## 四、分类分歧与取舍
- SWEBOK 按活动划分，roadmap.sh 和 Stack Overflow 按岗位 / 方向划分。这里纵向用技术方向，横向用 SWEBOK 的活动。
- 桌面和移动合为「客户端应用」：两者的方法几乎相同，闪记也是两端都有。
- 测试、安全、架构降为横向框架：一个人开发时，这些在每个项目里都会出现。
- 数据工程（管道、数仓）和应用数据库合为一类：目前只用到应用侧的 SQLite。

## 五、没查到 / 不确定
- 大厂岗位序列没有可引用的官方公开文档。
- CRISP-DM 原始文档未取到。
- Material / HIG / Fluent 未核对正文。
- Spec Kit 命令写法有两种（连字符 / 点号），以实际安装的版本为准。
- Storybook 能否用于 Paseo 插件（React Native 端）未核实。
- OWASP Top 10 2025 的条目未逐条核对。
- 「扩展-收缩」不是 Fowler 原文用语，原文叫 transition phase。
