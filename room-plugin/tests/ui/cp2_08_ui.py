# 0.8 checkpoint two UI cases (T320, T321, T324, T327, T329) + prototype screenshots.
# Seeds must be in place:  node tests\ui\seed_08.ts  &&  paseo plugin reload discussion-room
# Harness running, then:  python room-plugin/tests/ui/cp2_08_ui.py
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.8', 'cp2')
checks = []
ROOM = 'room-test-08'
ROOM_BUSY = 'room-test-08-busy'
ROOM_FAIL = 'room-test-08-fail'
ROOM_DONE = 'room-test-08-done'
ROOM_CLOSED = 'room-test-08-closed'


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


def wait_text(text, timeout=15000):
    return ui('waitText', text=text, timeoutMs=timeout).get('found')


def wait_menu(timeout=8000):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        items = ui('eval', js='[...document.querySelectorAll("[data-testid^=menu-]")].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute("data-testid")).filter(t=>t!=="menu-button")')
        if items:
            return items
        time.sleep(.3)
    return []


def menu_text(tid_):
    return ui('eval', js=f'(() => {{ const e = [...document.querySelectorAll("[data-testid={tid_}]")].find(e=>e.getBoundingClientRect().width>0); return e ? e.innerText : null; }})()')


def ids_prefix(prefix, inside=None):
    scope = f'[data-testid="{inside}"]' if inside else 'document'
    js = f'(() => {{ const s = [...document.querySelectorAll({json.dumps(scope)})].find(e=>e.getBoundingClientRect().width>0); const root = s ?? document; return [...root.querySelectorAll("[data-testid^={prefix}]")].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute("data-testid")); }})()'
    return ui('eval', js=js) or []


def sheet_text(tid_):
    return ui('eval', js=f'(() => {{ const e = [...document.querySelectorAll("[data-testid={tid_}]")].find(e=>e.getBoundingClientRect().width>0); return e ? e.innerText : null; }})()')


def shot(name):
    r = ui('screenshot', name=name, dir=SHOTS)
    print(f'      screenshot {os.path.basename(r.get("file"))}')


def open_room(name, tab=None):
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
    if tab:
        ui('click', testID=f'room-tabs-{tab}')
        time.sleep(.8)
    for _ in range(3):
        ui('click', testID=f'room-row-{name}')
        if wait_vis('room-screen', 8000):
            break
    else:
        raise RuntimeError(f'{name} room screen not found')
    time.sleep(1)


def back_to_list():
    for _ in range(3):
        ui('click', testID='room-back')
        if wait_vis('room-list-page', 4000):
            time.sleep(.5)
            return
        ui('key', key='Escape')
        time.sleep(.4)
    raise RuntimeError('back_to_list failed')


# clean baseline: wipe any leftover new-room draft so the form starts empty
subprocess.run(['node', os.path.join(HERE, '..', '..', 'tools', 'draft-clear.mjs')],
               cwd=os.path.join(HERE, '..', '..'), capture_output=True, timeout=30)

# pick up the deployed bundle (plugin was reloaded before this run)
ui('reload')
time.sleep(4)
ui('theme', theme='light')
time.sleep(.5)

# ================================================================ T321: new-room form (prototype steps 2–5)
if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
    ui('reload')
    wait_vis('plugin-sidebar-discussion-room-rooms', 20000)
ui('click', testID='plugin-sidebar-discussion-room-rooms')
time.sleep(1.5)
if not wait_vis('room-list-page', 10000):
    if tid('room-screen'):
        ui('click', testID='room-back')
    wait_vis('room-list-page', 10000)

ui('click', testID='new-room')
check('T321 新建讨论页打开', wait_vis('new-room-page', 8000))
check('T321 默认两行参与者', tid('prow-0') and tid('prow-1') and not tid('prow-2'))
cfg0 = sheet_text('prow-0-cfg') or ''
check('T321 行内是配置摘要行（模型 · 思考 · 权限 · 写权限）', '（默认）' in cfg0 or '跟随默认' in cfg0)
shot('02-new-room-light')

# -- row edit opens the shared sheet (ctx new)
ui('click', testID='prow-0-edit')
check('T321 行「更改」打开配置小窗', wait_vis('new-cfg-sheet', 8000))
mdefault = sheet_text('new-cfg-sheet-model-default') or ''
check('T320 小窗第一项「跟随默认 · 现在是 X」', '跟随默认' in mdefault and '现在是' in mdefault)
# R220: the list is capped at five rows; expand before picking models further down
ui('click', testID='new-cfg-sheet-models-more')
wait_vis('new-cfg-sheet-model-claude-opus-4-6', 8000)
ui('click', testID='new-cfg-sheet-model-claude-opus-4-6')
time.sleep(.5)
th = ids_prefix('new-cfg-sheet-thinking-', 'new-cfg-sheet')
check('T320 换 Opus 4.6 后思考项 = off/low/medium/high/max', sorted(x.split('thinking-')[-1] for x in th) == ['high', 'low', 'max', 'medium', 'off'])
ui('click', testID='new-cfg-sheet-model-claude-fable-5-1')
time.sleep(.5)
th2 = ids_prefix('new-cfg-sheet-thinking-', 'new-cfg-sheet')
check('T320 换 Fable 5.1 后思考项随模型变（有 xhigh/ultracode、无 off）', 'new-cfg-sheet-thinking-xhigh' in th2 and 'new-cfg-sheet-thinking-off' not in th2)
ui('click', testID='new-cfg-sheet-model-claude-haiku-4-5')
time.sleep(.5)
sheet_body = sheet_text('new-cfg-sheet') or ''
check('T320 Haiku 4.5 提示「不能调思考强度」', '不能调思考强度' in sheet_body)
check('T320 无思考模型时强度分段消失', not tid('new-cfg-sheet-thinking'))
check('T321 权限单选存在（每项一句人话）', len(ids_prefix('new-cfg-sheet-perm-', 'new-cfg-sheet')) >= 2)
shot('03-cfg-sheet-new-light')
# settle on a real pick: Fable 5.1 + 低
ui('click', testID='new-cfg-sheet-model-claude-fable-5-1')
time.sleep(.4)
ui('click', testID='new-cfg-sheet-thinking-low')
time.sleep(.3)
ui('click', testID='new-cfg-sheet-done')
time.sleep(.8)
cfg0b = sheet_text('prow-0-cfg') or ''
check('T321 改完一行摘要更新', 'Fable 5.1' in cfg0b)

# -- add participant menu, ACP marked (T321; no room is created)
ui('click', testID='add-participant')
items = wait_menu()
check('T321 添加菜单出现且有 Kimi 项', 'menu-add-kimi' in items)
kimi_item = menu_text('menu-add-kimi') or ''
check('T321 菜单里 ACP 有标明', 'ACP' in kimi_item)
shot('04-add-menu-light')
ui('click', testID='menu-add-kimi')
time.sleep(.8)
check('T321 加了 Kimi 行', tid('prow-2'))
cfg2 = sheet_text('prow-2-cfg') or ''
check('T321 Kimi 行标注「经 ACP 接入」', 'ACP' in cfg2)
check('T321 加行没有建房（还在表单页）', tid('new-room-page'))

# the footer session count only shows once the form is complete — fill the required fields
ui('click', testID='field-project-select')
time.sleep(.8)
ui('click', testID='menu-project-other')
time.sleep(.6)
ui('focus', testID='field-project')
ui('type', text='D:\\work\\_room-test\\08')
ui('focus', testID='field-short')
ui('type', text='界面验收房')
ui('focus', testID='field-text')
ui('type', text='这句话会成为房间约束')
time.sleep(.8)
note = sheet_text('form-note') or ''
check('T321 底栏写会新开 3 个会话', '3 个会话' in note and '外加记录员' in note)

# -- advanced settings expand/collapse in the same row style
ui('click', testID='field-advanced')
time.sleep(.6)
check('T321 高级设置展开出记录员行', tid('prow-rec') and tid('row-limits'))
check('T321 上限拆成提问次数 + token 两个输入框', tid('field-ask-limit') and tid('field-token-budget'))
check('T321 记录目录预览在', tid('record-resolved'))
shot('05-advanced-light')
ui('click', testID='field-advanced')
time.sleep(.5)
check('T321 再点收起', not tid('row-recorder'))

ui('click', testID='new-cancel')
wait_vis('room-list-page', 8000)

# ================================================================ T320: room-ctx sheet on a participant
open_room(ROOM)
ui('click', testID='who-p1')
time.sleep(.8)
items = wait_menu()
check('R212 参与者小菜单三项', 'menu-cfg' in items and 'menu-open' in items and 'menu-rm' in items)
pop = menu_text('menu-cfg') or ''
check('R212 小菜单有「更改配置」', '更改配置' in pop)
open_item = menu_text('menu-open') or ''
check('R212 「打开原生会话」带看不到提示', '看不到' in open_item)
shot('13-who-popover-light')
ui('click', testID='menu-cfg')
check('T320 房间内配置小窗打开', wait_vis('cfg-sheet-room', 8000))
mdefault = sheet_text('cfg-sheet-room-model-default') or ''
check('T320 房间小窗「跟随默认 · 现在是 X」', '现在是' in mdefault)
shot('14-cfg-sheet-room-light')
# save a real change: Fable 5.1 + thinking 低 (mode untouched = current)
ui('click', testID='cfg-sheet-room-model-claude-fable-5-1')
time.sleep(.5)
ui('click', testID='cfg-sheet-room-thinking-low')
time.sleep(.3)
ui('click', testID='cfg-sheet-room-done')
time.sleep(1.2)
check('T320 完成后小窗关闭', not tid('cfg-sheet-room'))
check('R212 配置变更系统行出现', wait_text('下一次提问起生效', 8000))
shot('15-config-row-light')
back_to_list()

# ================================================================ T324: answering participant refuses config change
open_room(ROOM_BUSY)
ui('click', testID='who-p1')
time.sleep(.8)
items = wait_menu()
check('T324 正在回答时菜单在', 'menu-cfg' in items)
cfg_item = menu_text('menu-cfg') or ''
check('T324 「更改配置」禁用并写原因（它正在回答，答完再改）', '答完再改' in cfg_item or '正在回答' in cfg_item)
shot('16-busy-popover-light')
ui('key', key='Escape')
time.sleep(.5)
back_to_list()

# ================================================================ T327: failed verification card
open_room(ROOM_FAIL)
check('T327 派活卡片出现', wait_vis('task-1', 8000))
head_ids = ids_prefix('impl-head-')
head_line = ui('eval', js=f'(() => {{ const e = document.querySelector("[data-testid={head_ids[0]}]"); return e ? e.innerText : null; }})()') if head_ids else None
task_head = sheet_text('task-1') or ''
check('T326 说明行带「模型 · 思考」', bool(head_line) and '思考' in head_line and '新会话' in head_line)
check('T326 卡片执行方带「模型 · 思考」', '思考' in task_head and '执行' in task_head)
report = sheet_text('task-report-1') or ''
check('T327 验收报告区默认展开且结论「1 项不符」', '1 项不符' in report)
i_fail = report.find('数字要改成 2')
i_pass = report.find('文件没有改坏')
check('T327 不符项在前且带原因', i_fail >= 0 and i_pass >= 0 and i_fail < i_pass and '版本.txt 里还是 1' in report)
next_block = sheet_text('task-next-1') or ''
check('T327 「验完就停在这里」块出现', '验完就停在这里，不会自动返工' in next_block)
check('T327 三个动作都在', tid('task-redo-1') and tid('task-ask-1') and tid('task-ends-1'))
shot('20-fail-card-light')
ui('click', testID='task-redo-1')
check('T327 让执行方改 → 实施模式', wait_vis('composer-implrow', 5000))
tray = sheet_text('quote-tray') or ''
check('T327 引用了验收条目', wait_vis('quote-tray', 5000) and '派活 1' in tray)
shot('21-fail-impl-light')
ui('click', testID='quote-clear')
time.sleep(.4)
ui('click', testID='composer-flow-ask')
wait_vis('composer-to', 5000)
ui('click', testID='task-ask-1')
tray2 = sheet_text('quote-tray') or ''
check('T327 先问问大家 → 讨论模式 + 引用条', wait_vis('composer-to', 5000) and '派活 1' in tray2)
ui('click', testID='quote-clear')
time.sleep(.4)
ui('click', testID='task-ends-1')
check('T327 其他几种结局小窗', wait_vis('task-ends-sheet-1', 5000))
ends = sheet_text('task-ends-sheet-1') or ''
check('T327 六种结局都在（r1 原型原文）', all(k in ends for k in ['验收通过', '项不符', '结论不明', '失败', '已中断', '项目空闲']))
shot('24-ends-sheet-light')
ui('key', key='Escape')
time.sleep(.6)
back_to_list()

# ================================================================ R215: session-list drawer
open_room(ROOM_DONE)
ui('click', testID='room-drawer')
wait_vis('drawer', 8000)
ui('click', testID='drawer-tab-participants')
time.sleep(.6)
drawer = sheet_text('drawer-participants') or ''
check('R215 会话清单行出现（含执行方）', '执行方' in drawer)
check('R215 清单有打开原生会话动作', len(ids_prefix('session-open-', 'drawer-participants')) > 0)
shot('27-session-list-light')
ui('click', testID='drawer-close')
time.sleep(.5)
back_to_list()

# closed room: archived pills + closed note
open_room(ROOM_CLOSED, tab='closed')
ui('click', testID='room-drawer')
wait_vis('drawer', 8000)
ui('click', testID='drawer-tab-participants')
time.sleep(.6)
closed_drawer = sheet_text('drawer-participants') or ''
check('R216 已结束房间的会话清单标「已归档」', '已归档' in closed_drawer)
check('R216 四行会话（两参与者+记录员+执行方）', len(ids_prefix('drawer-session-', 'drawer-participants')) == 4)
shot('38-closed-drawer-light')
ui('click', testID='drawer-close')
time.sleep(.4)
check('R216 关闭房间有续接入口', tid('room-reopen'))
back_to_list()

# ================================================================ T329: drafts survive reload
open_room(ROOM)
ui('focus', testID='composer-input')
ui('type', text='0.8 草稿存活验证')
ui('click', testID='composer-flow-impl')
wait_vis('composer-implrow', 5000)
ui('click', testID='impl-executor')
check('R213 执行方格打开共享小窗', wait_vis('exec-cfg-sheet', 8000))
check('R213 小窗有「谁来做」与会话两段', len(ids_prefix('exec-cfg-sheet-prov-', 'exec-cfg-sheet')) > 0 and tid('exec-cfg-sheet-session'))
ui('click', testID='exec-cfg-sheet-prov-codex')
time.sleep(.6)
shot('18-exec-sheet-light')
if tid('exec-cfg-sheet-models-more'):
    ui('click', testID='exec-cfg-sheet-models-more')
    wait_vis('exec-cfg-sheet-model-gpt-5.5', 8000)
ui('click', testID='exec-cfg-sheet-model-gpt-5.5')
time.sleep(.5)
ui('click', testID='exec-cfg-sheet-thinking-xhigh')
time.sleep(.3)
ui('click', testID='exec-cfg-sheet-done')
time.sleep(.8)
exec_text = sheet_text('impl-executor') or ''
check('R213 执行方格显示选过的配置', '5.5' in exec_text or 'gpt' in exec_text)
shot('17-impl-row-light')
time.sleep(2.0)  # let the draft debounce write
ui('reload')
time.sleep(1)
open_room(ROOM)
wait_vis('composer-implrow', 10000)
draft_text = ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.value : null; })()')
check('T329 刷新后草稿正文在', draft_text == '0.8 草稿存活验证')
check('T329 刷新后仍是实施模式', tid('composer-implrow'))
exec_text2 = sheet_text('impl-executor') or ''
check('T329 执行方配置草稿保持', bool(exec_text) and exec_text2 == exec_text)
# restore a neutral draft for later runs
ui('focus', testID='composer-input')
ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return null; const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set; setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
ui('click', testID='composer-flow-ask')
time.sleep(1.5)
back_to_list()

# ================================================================ dark theme (R218 spot checks)
open_room(ROOM_FAIL)
ui('theme', theme='dark')
time.sleep(1.2)
shot('20-fail-card-dark')
back_to_list()
ui('click', testID='new-room')
wait_vis('new-room-page', 8000)
shot('02-new-room-dark')
ui('click', testID='new-cancel')
wait_vis('room-list-page', 8000)
ui('theme', theme='light')
time.sleep(.8)

ui('quit')
failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
