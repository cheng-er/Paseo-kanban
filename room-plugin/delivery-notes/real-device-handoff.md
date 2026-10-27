# 交给设计方实机测试

本次续接只运行离线验证。R772、R751完成情况见相邻交付记录。R753归Opus、R790归SWE-2；R608、§5、手机/v3及§6实机由设计方执行。日志偏差已裁定可续接。

## 隔离环境的可复制命令

以下命令仅供设计方执行，本次未运行。已有测试home和手机副本必须保留，不重新init、不wipe。先将三方提交整合到用于部署的源；下面的编译/部署脚本固定源为 `shell-room-0.13`，没有整合R753/R790时不能把此分支当成最终0.13。不要直接调用默认paseo或安装器。

```powershell
node D:\CCSwitch\RemoteAgent\room-0.13-test\install-memory-hook.cjs
node D:\CCSwitch\RemoteAgent\room-0.13-test\prepare-smoke.cjs
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\compile-plugin.ps1
node D:\CCSwitch\RemoteAgent\room-0.13-test\compile-status.cjs
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\start-daemon.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\check-daemon.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\deploy-guarded.ps1
```

compile后台输出在logs，`compile-status`须确认成功且编译进程退出再部署；部署前start/check须确认7019属于测试home。部署脚本三重断言目标、包装、7019监听和归属；包装显式PASEO_HOME并末尾追加 `--host 127.0.0.1:7019`。启停使用独立脚本，不使用 `paseo restart`。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\start-browser.ps1
node D:\CCSwitch\RemoteAgent\room-0.13-test\browser.cjs snapshot
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\start-mobile-reuse.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\mobile-ready-reuse.ps1
node D:\CCSwitch\RemoteAgent\room-0.13-test\mobile.cjs launch
node D:\CCSwitch\RemoteAgent\room-0.13-test\mobile.cjs snapshot
```

新写的两个reuse脚本仅作AST语法检查，未执行。`start-mobile-reuse`复用room013.avd、无wipe，固定5600、复核APK SHA-256、创建自己的P盘映射；netsim/emulator均Hidden并记录PID。等启动完成再执行ready；ready核对启动身份/AVD，仅在APK缺失时安装指定APK，仅reverse7019。旧start-mobile会要求不存在的副本，旧mobile-setup会重复安装，不用于本次复用。

浏览器固定18419网页、9419CDP及新临时profile，Edge具备要求的全部headless/inprivate等参数。已知直连浏览器7019会因Origin返回403；`browser.cjs`注入仅测试用18419/ws转发，SDK/Android直连正常。页面重载后再次snapshot注入并等重连，连接设置只能127.0.0.1:7019。不要修宿主。snapshot已限制控件元数据，但截图仍需只取面板/插件卡片/规则页，遮掉完整对话正文、使用信息及配对链接。

## 禁读钩子

源为 `room-0.13-test\hooks\deny-memory.cjs`；四个smoke工作区 `work\smoke-main`、`smoke-sol`、`smoke-devin`、`smoke-long` 的 `.claude\settings.json` 各指向它。install-memory-hook的三条合成输入自检应3/3，并且不读取任何真实memory；prepare-smoke复制本地配置进四个目录。必须先执行并检查配置再创建Claude。任何memory/AIMemory工具请求都拒绝，日志只记拒绝元数据。此前实际拒绝计数0，不能据此声称实机禁读验证已完成；自检不会增加实际拒绝计数。钩子按输入字符串保守匹配memory，存在无关单词误拦截的风险。

之前普通smoke会话已归档，不可重读其时间线。旧native-smoke身份文件指向它，固定请求编号也可能复用旧会话；设计方须新建身份/请求编号并只建必要的smoke会话。不要直接重跑旧native-smoke的ordinary步骤。

## §5逐步观察

1. 新普通Claude Haiku/bypass会话先普通对话，然后 `/讨论室` 接管：保留原会话，开场折叠，面板可打开，默认档位及规则表可核对，普通模式无残留讨论室入口。
2. 注册并修订两阶段计划：卡片显示阶段定义；进入阶段须显式同意，不因编辑计划自动进入。主目录/副本目录不能重叠。
3. 两条线分别Codex gpt-6.1-sol/low和Devin swe-2-max/terminal:false。这些是测试房间配置，不能改变产品默认。批次卡片同意/整批不派、面板与独立页拒绝都保留实际理由；冲突只处理赢得序号的一方，未处理项保留。
4. 交付四项核对可展开，模型名来自冻结实际回执；开终验/返工/改派后requested、effective、完整替换链、actual、原/新会话、调用方核对均对应本轮。选择不同提供方/模型后由服务端再次核对，Grok灰。重新开始保留实施/终验角色；手机详情页也能打开选择器且返回键关闭弹窗。
5. 暂停后同意/新派/返工/重启按钮灰，运行中的线继续；总控仍可合并接收回报和商量。解除暂停后才可新派。
6. 长任务派Codex，观察有实际回合的忙碌总控及确实积压的回报；默认N=10分钟，可仅在测试房间改短。静默/故障时面板或独立页顶部黄横幅、对话原地更新的插件卡、讨论室小按钮变黄同时出现。重启有丢失未保存上下文警告，仅取消一次总控，不取消任务线，不重复发已送达通知。
7. 用下面stop/start只重启7019测试守护进程，确认现有派活/交付卡原地补齐、ID稳定、无重复消息；恢复前缓存只读且按钮灰，完整核对后恢复操作。不得读取关闭/归档时间线，不自动代答权限请求。
8. 手机核对卡片打开面板、任务线/详情返回、弹窗层级、暂停与错误信息；两设备竞态第一方胜、第二方有明确状态。浅深色与v3对照至少覆盖任务单要求的步骤/场景；已有设置页截图不算产品v3证据。
9. §6逐项核对0.12既有规则、会话归属、明确归档、原时间/结果和普通模式；R753特别复查点及R790版本由对应实施方说明补充。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\stop-daemon.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\start-daemon.ps1
```

## R608测试包装探针

包装文件仅在testroot，未进入产品也未在本次运行。部署成功之后由设计方运行安装包装及显式7019reload；安装前必须再次通过check-daemon和三重目标检查。不要把wrapper复制进worktree。收集四场景：推入别页但面板仍挂载、真正unmount、Android后台/桌面隐藏、首帧零尺寸/隐藏；每场景对比60秒controller.get/list等RPC增量及mount/unmount/AppState/visibility/layout事件。unmount时队列可能到下次挂载才冲刷，应重新打开后取末次snapshot。探针只记录名称/次数/耗时/信号，不记录RPC输入和正文。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\deploy-guarded.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File D:\CCSwitch\RemoteAgent\room-0.13-test\start-r608-probe.ps1
D:\CCSwitch\RemoteAgent\room-0.13-test\probe-snapshot.cmd
```

结束探针再运行deploy-guarded恢复纯产品。SDK0.8的后台信号可靠性还没有实测结论，不能据包装存在声称通过，也不能未经实测直接加后台暂停机制。

## 风险、清理与接续核对清单

- R772/R751离线完成不等于实机完成；Modal焦点/键盘/返回键、移动选择器尺寸、宿主插件worker异常时横幅存续待设计方核对。Devin终端关闭的实际能力仍须实机，回执terminalStatus未核对不能当作成功。
- 既有测试输入修正（T710契约字面量、T770完成一轮、T502补工作区、T751复杂档、panelHarness rules、T503归档预期）仍交独立验收；本次没有继续调整这些输入。R754真实Git3秒超时的偶发失败保留记录，不改超时或断言。
- R753、R790未在本分支应用；最终版本/文档须设计方汇总。R608、§5、手机、浅深v3、§6仍全部待实机；无需再次等发起人裁定日志偏差。
- 新启后台进程必须按本次logs/processes.ndjson及PID文件逐个核对创建时间/命令行，只结束自己的PID或包含testroot的进程，排除父进程链。旧stop-owned-infrastructure含旧固定PID，不可直接复用。先停止测试daemon；Edge使用close-edge.cjs只关闭9419自己的浏览器；模拟器只对已确认的emulator-5600操作，reverse只移除7019；web/netsim依据本次PID身份停止。结束后打印PID清单和残留审计，确认Edge全退出才核对本次profile目录位于testroot并删除；最后remove-owned-mobile-drive.ps1核对映射后撤销P盘。保留手机副本供后续，不全量清理，不操作其他房间。
