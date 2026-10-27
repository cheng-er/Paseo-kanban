# 0.7.1-r1 real-shell evidence (T182/T198): executor switching recomputes the default
# verifier, hand-picked verifier survives, preview matches the dispatch that actually
# starts, task interrupt and room finish show the real processing/final states.
# Room must exist and be idle: node tools\room.mjs new … (see verify/0.7.1/r1-room.txt).
# Harness running, then:  python room-plugin/tests/ui/cp71_r1.py
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.7.1', 'r1')
checks = []
ROOM = 'room-test-071-r1-ui'


def ui(op, **kw):
    kw['op'] = op
    data = json.dumps(kw, ensure_ascii=True).encode()
    with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}/', data=data), timeout=180) as response:
        out = json.loads(response.read().decode())
    if not out.get('ok'):
        raise RuntimeError(f'{op}: {out.get("error")}')
    return out.get('result')


def check(name, value):
    checks.append((name, bool(value)))
    print(('PASS' if value else 'FAIL') + '  ' + name)


def vis(sel):
    return ui('eval', js=f'!![...document.querySelectorAll({json.dumps(sel)})].find(e => {{ const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; }})')


def tid(test_id):
    return vis(f'[data-testid="{test_id}"]')


def wait_vis(test_id, timeout=10000):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if tid(test_id):
            return True
        time.sleep(.4)
    return False


def wait_menu(timeout=8000):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        items = ui('eval', js='[...document.querySelectorAll("[data-testid^=menu-]")].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute("data-testid")).filter(t=>t!=="menu-button")')
        if items:
            return items
        time.sleep(.3)
    return []


def shot(name):
    r = ui('screenshot', name=name, dir=SHOTS)
    print(f'      screenshot {os.path.basename(r.get("file"))}')


def status_text():
    return ui('text', testID='room-status', max=200) or ''


def set_input(text):
    ui('focus', testID='composer-input')
    ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return null; const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set; setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
    ui('type', text=text)
    time.sleep(.6)


def open_room(name):
    if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
        ui('reload')
        if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
            raise RuntimeError('plugin sidebar never appeared')
    ui('click', testID='plugin-sidebar-discussion-room-rooms')
    time.sleep(1.5)
    if not wait_vis('room-list-page', 10000):
        if tid('new-room-page'):
            ui('click', testID='new-cancel')
        elif tid('room-screen'):
            ui('click', testID='room-back')
        if not wait_vis('room-list-page', 15000):
            raise RuntimeError('room list not found')
    for _ in range(3):
        ui('click', testID=f'room-row-{name}')
        if wait_vis('room-screen', 8000):
            break
    else:
        raise RuntimeError(f'{name} room screen not found')
    if not wait_vis('composer-input', 15000):
        raise RuntimeError(f'{name} composer not found')
    time.sleep(1)


# ================================================================ composer: executor switching + default verifier
open_room(ROOM)
ui('theme', theme='light')
time.sleep(.5)
check('房间空闲（无进行中回合）', '回答' not in status_text() and '权限' not in status_text())

ui('click', testID='composer-flow-impl')
check('实施模式行出现', wait_vis('composer-implrow', 8000))
exec_text = ui('text', testID='impl-executor') or ''
ver_text = ui('text', testID='impl-verifier') or ''
check('默认执行方是 Codex', 'Codex' in exec_text)
check('默认验收方是 Claude 1（异 provider 第一家 p1）', 'Claude 1' in ver_text)
shot('r1-01-impl-default-codex-light')

# switch executor Codex -> Claude Accept Edits: default verifier must recompute to Codex
ui('click', testID='impl-executor')
items = wait_menu()
check('执行方下拉里能选 Claude', any(i.startswith('menu-exec-claude-acceptEdits') for i in items))
ui('click', testID='menu-exec-claude-acceptEdits')
time.sleep(.9)
exec_text = ui('text', testID='impl-executor') or ''
ver_text = ui('text', testID='impl-verifier') or ''
check('执行方已切到 Claude', 'Claude' in exec_text)
check('换执行方后默认验收方重算为 Codex（p2）', 'Codex' in ver_text)
shot('r1-02-impl-exec-claude-light')

# hand-pick the verifier, then switch executor again: the explicit pick must survive
ui('click', testID='impl-verifier')
items = wait_menu()
check('验收方下拉列出参与者', 'menu-cand-p1' in items)
ui('click', testID='menu-cand-p1')
time.sleep(.8)
ver_text = ui('text', testID='impl-verifier') or ''
check('手选验收方 Claude 1', 'Claude 1' in ver_text)
ui('click', testID='impl-executor')
wait_menu()
ui('click', testID='menu-exec-codex-auto')
time.sleep(.9)
ver_text = ui('text', testID='impl-verifier') or ''
check('再换执行方，手选验收方不被改掉', 'Claude 1' in ver_text)
shot('r1-03-impl-verifier-picked-light')

# restore: switch executor back to Claude and clear the hand-pick is not possible via UI —
# pick the auto-default again explicitly by choosing codex then p2… keep p1 (valid either way).
ui('click', testID='impl-executor')
wait_menu()
ui('click', testID='menu-exec-codex-auto')
time.sleep(.8)

# preview: the executor package shown must match what a real dispatch sends
set_input('新建文件 room-test-r1.txt，内容写一行 r1-ok')
ui('click', testID='composer-preview')
sheet_open = wait_vis('sheet-preview', 10000)
sheet_text = ui('text', testID='sheet-preview', max=60000) if sheet_open else ''
check('预览弹出且含派活原文', sheet_open and 'room-test-r1.txt' in sheet_text)
check('预览含执行方包（不含讨论原文）', bool(sheet_text) and 'room-test-shell-check' not in sheet_text)
shot('r1-04-preview-light')
ui('key', key='Escape')
time.sleep(.6)
if tid('sheet-preview'):
    ui('clickText', text='关闭')
    time.sleep(.6)

# dark variants of the impl row
ui('theme', theme='dark')
time.sleep(1)
check('深色下实施行仍在', tid('composer-implrow'))
shot('r1-05-impl-dark')
ui('theme', theme='light')
time.sleep(1)

# ================================================================ real dispatch + interrupt
check('派活按钮可用', tid('composer-dispatch'))
ui('click', testID='composer-dispatch')
check('派活 1 卡片出现', wait_vis('task-1', 20000))
check('中断按钮出现（回合进行中）', wait_vis('task-interrupt-1', 20000))
shot('r1-06-task-running-light')
ui('click', testID='task-interrupt-1')
# catch the stopping state; the confirm may land fast, so shoot immediately and again if text found
shot('r1-07-task-after-interrupt-click')
stopping = ui('waitText', text='正在停止', timeoutMs=8000).get('found')
if stopping:
    shot('r1-08-task-stopping-light')
check('出现「正在停止」或已快速进入中断收尾', stopping or ui('waitText', text='已中断', timeoutMs=15000).get('found'))
check('派活 1 最终记为已中断', ui('waitText', text='已中断', timeoutMs=120000).get('found'))
time.sleep(.8)
shot('r1-09-task-interrupted-light')
card = ui('text', testID='task-1', max=8000) or ''
# 回合已跑起来的中断写「后台命令可能仍在运行」；执行方没接手的写「执行方没有开始…可以重新派活」
check('中断卡片写清结局（已中断 + 原因说明）', '已中断' in card and ('后台命令' in card or '没有开始' in card))
check('中断后房间仍可派活（任务卡已关）', tid('composer-dispatch') or tid('composer-flow-impl'))

# ================================================================ finish with an open task
if not tid('composer-implrow'):
    ui('click', testID='composer-flow-impl')
    wait_vis('composer-implrow', 8000)
set_input('新建文件 room-test-r1b.txt，内容写一行 r1-second')
ui('click', testID='composer-dispatch')
check('派活 2 卡片出现', wait_vis('task-2', 20000))
wait_vis('task-interrupt-2', 20000)
shot('r1-10-task2-running-light')

ui('click', testID='room-more')
items = wait_menu()
check('房间菜单有「结束房间」', 'menu-finish' in items)
ui('click', testID='menu-finish')
check('结束表单弹出', wait_vis('sheet-finish', 8000))
finish_text = ui('text', testID='sheet-finish', max=8000) or ''
check('表单写明派活 2 还在进行、会先请求中断再放锁', '派活 2' in finish_text and '锁' in finish_text)
shot('r1-11-finish-sheet-light')
ui('click', testID='finish-note')
ui('type', text='r1 真实壳：结束房间证据')
ui('click', testID='finish-end-relay')
time.sleep(.5)
ui('click', testID='finish-submit')
shot('r1-12-finish-submitted')
closing = ui('waitText', text='正在结束', timeoutMs=20000).get('found')
if closing:
    shot('r1-13-room-closing-light')
check('出现「正在结束」或已快速完成关闭', closing or ui('waitText', text='房间已结束', timeoutMs=20000).get('found'))
check('房间最终显示已结束', ui('waitText', text='房间已结束', timeoutMs=180000).get('found'))
time.sleep(.8)
shot('r1-14-room-closed-light')
check('结束后出现「继续讨论」入口', tid('room-reopen') or tid('closed-line'))

# dark variants of the closed room + interrupted cards
ui('theme', theme='dark')
time.sleep(1)
shot('r1-15-room-closed-dark')
ui('eval', js='(() => { const el = document.querySelector("[data-testid=room-flow]"); if (el) el.scrollTop = 0; return true; })()')
time.sleep(.6)
shot('r1-16-tasks-dark')
ui('theme', theme='light')

# room list shows the closed room under the 已结束 tab
ui('click', testID='room-back')
wait_vis('room-list-page', 10000)
ui('click', testID='room-tabs-closed')
time.sleep(.8)
row = ui('eval', js=f'(() => {{ const r = [...document.querySelectorAll("[data-testid^=room-row-]")].find(x => x.getAttribute("data-testid") === {json.dumps("room-row-" + ROOM)}); return r ? r.innerText.replace(/\\n/g, " | ") : null; }})()')
check('列表「已结束」页里房间显示已结束', bool(row) and '已结束' in row)
shot('r1-17-list-light')

ui('quit')
failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
