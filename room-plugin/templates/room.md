---
id: room
version: 1
name: 讨论室
prompt_version: 2
participants:
  min: 2
  max: 6
stages:
  - id: topic
    name: 出题
    action: host_input
    stop: none
  - id: talk
    name: 讨论
    action: converse
    prompt: talker
    timeout: discussion_turn_ms
    stop: host
  - id: finish
    name: 结束
    action: finish
    artifact: 结论.md
    stop: end
---

# 讨论室

一个房间就是一段连续的对话。主持人写第一句话并选发给谁，之后每次 @ 几位参与者提一个问题：同时问几家时各自独立回答，互相看不到；默认把对方没收到过的别人的发言一起带上，引用时只带引用的那几条。

- 主持人钉住的消息是房间约束，每个包都带；撤销或替代时，收过旧约束的人会收到一次变更。
- 较早的对话由记录员写成一份带版本的摘要；主持人可以更正，收过旧版的人下次会收到新版。
- 任何一条参与者回复都可以标为最终版本，带版本号。
- 结束房间时写 `结论.md`。
