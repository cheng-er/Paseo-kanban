# Paseo看板

任务台最新代码、《AI 编程总规范》和下一轮改造资料的私有归档仓库。

- 归档日期：2026-10-27。
- GitHub 地址名：`Paseo-kanban`，中文项目名为“Paseo看板”。
- 最新代码：从本地 `shell` 仓库主干的 Git 提交导出，任务台版本 **0.19.0**、RPC 契约 **12**，包含主干已合入的审查修复；代码字节以提交中的文件为准。
- 改造状态：**方案确认中，尚未实施**。上传资料不表示确认了实施方案或批准部署。
- 已确认的首版范围：普通对话自动记录，无须先建任务台；旧历史按需补。

## 从哪里开始

1. [AI 编程总规范](jobs/coding-standard-1026/AI编程总规范.md)：已定稿的规则。原始文件及其 README 中的“部分定稿”字样尚未同步；本仓库保留原件，以最新正文及决定记录为依据。
2. [任务台改造方案确认稿](docs/任务台改造方案-2026-10-27.md)：本轮调研结论、候选架构、分阶段工作和验收标准。
3. [v11 设计稿](jobs/mock-shots/v11/v11.html)：用浏览器打开；[展开态截图](jobs/mock-shots/v11/shots/expanded-light-desktop.png)、[手机截图](jobs/mock-shots/v11/shots/list-light-mobile.png)。
4. [规范试跑与留出集复测报告](jobs/coding-standard-1026/trial/REPORT.md)、[记录员说明](jobs/coding-standard-1026/trial/recorder-prompt.md)。
5. [当前任务台代码说明](room-plugin/README.md)、[2026-10-24 审查修复](room-plugin/delivery-notes/audit-2026-10-24.md)。

## 目录

| 位置 | 内容 |
| --- | --- |
| `room-plugin/` | 任务台插件源代码、配置模板、技能、测试和工具；保留测试依赖的一份旧版账本夹具 |
| `tools/install-room-plugin.ps1` | 原项目的部署脚本；执行会写入本机 Paseo，需按规范另行批准部署 |
| `jobs/coding-standard-1026/` | 定稿规范、调研、两轮复审、过程稿和可复现试跑资料 |
| `jobs/automation-study-1026/` | 自动化调研汇总、代码可行性和真实使用数据结论 |
| `jobs/mock-shots/v11/` | v11 HTML 设计稿、渲染脚本和四张截图 |
| `docs/` | 本轮任务台改造方案确认稿 |
| `UPLOAD-MANIFEST.json` | 文件清单、来源提交和 SHA-256，区分原文件快照与本次编写的文档 |

本仓库保留资料原有相对目录；文档中的本机绝对路径用于追溯原始环境，在其他机器上需要自行映射。未收录完整 Claude/Codex 对话、作业配置、运行状态、凭据、依赖目录、构建产物及大批历史截图。

## 本地检查代码

使用支持直接执行 TypeScript 的 Node.js 版本，并安装项目锁定的依赖后，在 `room-plugin` 目录运行：

```powershell
npm ci
npm run typecheck
npm test
# 需要旧讨论室兼容回归时：
npm run test:all
```

插件编译、实机测试和部署依赖本地 Paseo、测试守护进程及平台环境，详见插件 README。本次上传核对文件与源快照一致性、数据格式和留出集评分，未重新执行插件全量测试。

## 复现记录员评分

在 `jobs/coding-standard-1026/trial` 中运行；不调用模型，也不需要读取原始对话：

```powershell
$env:GOLD = './gold-2.json'
node score.mjs out-ds-run1.jsonl out-ds-run2.jsonl out-ds-run3.jsonl
node score.mjs out-hk-run1.jsonl out-hk-run2.jsonl out-hk-run3.jsonl
```

原始留出集共 89 题；14 道歧义题单列，主分分母为 75。题目生成脚本会重写试题文件，核对既有结果只需运行评分脚本。
