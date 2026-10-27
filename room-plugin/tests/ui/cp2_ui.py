# 0.7 checkpoint two UI cases (T146–T150, T154–T157 + board screenshots 1a/1b/1c/4/5/6/7).
# Seeds must be in place:  node tests\ui\seed_cp2.ts  &&  paseo plugin reload discussion-room
# Harness running, then:  python room-plugin/tests/ui/cp2_ui.py
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.7', 'cp2')
checks = []
ROOM = 'room-test-cp2'
ROOM_DONE = 'room-test-cp2-done'
ROOM_LEGACY = 'room-test-cp2-legacy'
ROOM_BAD = 'room-test-cp2-bad'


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


def wait(test_id, timeout=30000, win=1):
    return ui('waitFor', testID=test_id, timeoutMs=timeout, win=win).get('found')


def vis(sel):
    # The host keeps an earlier surface mounted but hidden after a reload — require
    # real layout AND visibility, not just existence (harness.cjs VISIBLE).
    return ui('eval', js=f'!![...document.querySelectorAll({json.dumps(sel)})].find(e => {{ const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; }})')


def tid(test_id):
    return vis(f'[data-testid="{test_id}"]')


def wait_vis(test_id, timeout=10000):
    """Poll tid() — real visibility, immune to the stale hidden surface after reload."""
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if tid(test_id):
            return True
        time.sleep(.4)
    return False


def wait_any(*test_ids, timeout=10000):
    """Poll until any listed testID is visible (composer mounts asynchronously)."""
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if any(tid(t) for t in test_ids):
            return True
        time.sleep(.4)
    return False


def wait_menu(timeout=8000):
    """Wait until a popover menu's items are in the DOM."""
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


def back_to_list():
    ui('click', testID='room-back')
    wait_vis('room-list-page', 10000)
    time.sleep(.5)


# ================================================================ room-test-cp2: composer
open_room(ROOM)
ui('theme', theme='light')
time.sleep(.5)

# -- T146: switch to implement mode and back (drafts persist impl mode, so
# normalize to ask first — persistence itself is covered by T156)
wait_any('composer-to', 'composer-implrow')
if tid('composer-implrow'):
    ui('click', testID='composer-flow-ask')
    wait_vis('composer-to', 5000)
check('T146 提问模式有「发给」芯片', tid('composer-to') and not tid('composer-implrow'))
ui('click', testID='composer-flow-impl')
check('T146 实施模式出现设置行', wait_vis('composer-implrow', 5000))
check('T146 「发给」与「附带」隐藏', not tid('composer-to') and not tid('composer-mode-auto'))
check('T146 按钮是「派活」', tid('composer-dispatch') and not tid('composer-send'))
shot('1b-composer-impl-light')
ui('click', testID='composer-flow-ask')
check('T146 切回提问恢复「发给」「附带」与「发送」', wait_any('composer-to', timeout=5000) and tid('composer-mode-auto') and tid('composer-send'))
shot('1a-composer-ask-light')

# -- T147: executor Codex → verifier defaults per defaultVerifier (Claude 甲)
ui('click', testID='composer-flow-impl')
wait_vis('composer-implrow', 5000)
ui('click', testID='impl-executor')
menu_items = wait_menu()
check('T147 执行方下拉里能选 Codex', any(i.startswith('menu-exec-codex') for i in menu_items))
ui('click', testID='menu-exec-codex-auto')
time.sleep(.8)
verifier_text = ui('text', testID='impl-verifier')
check('T147 验收方默认 Claude（不同 provider 的第一家）', verifier_text and 'Claude' in verifier_text)

# -- T149: pick Kimi (ACP) → warning; back to Codex → normal hint
ui('click', testID='impl-executor')
wait_menu()
ui('click', testID='menu-exec-kimi-default')
check('T149 选 Kimi 出现 ACP 警示', wait_vis('composer-acp-warn', 5000))
ui('click', testID='impl-executor')
wait_menu()
ui('click', testID='menu-exec-codex-auto')
time.sleep(.8)
check('T149 换回 Codex 警示消失', not tid('composer-acp-warn') and tid('composer-hint'))

# -- writer-first (board 1c): normalize — a persisted draft may already have it on
if tid('impl-writer'):
    ui('click', testID='impl-writer-on')
    time.sleep(1)
    check('写说明开关关掉后写说明下拉消失', not tid('impl-writer'))
ui('click', testID='impl-writer-on')
check('写说明开关打开后出现写说明下拉', wait_vis('impl-writer', 5000))
shot('1c-composer-spec-light')
ui('click', testID='impl-writer-on')
time.sleep(1)

# -- T150: preview shows the executor package without the opening question or discussion
ui('focus', testID='composer-input')
ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return null; const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set; setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
ui('type', text='把 README 里一个词改成同义词')
time.sleep(.6)
ui('click', testID='composer-preview')
sheet_open = wait_vis('sheet-preview', 8000)
sheet_text = ui('text', testID='sheet-preview', max=60000) if sheet_open else ui('text', selector='body', max=60000)
check('T150 预览弹出', sheet_open or '派活' in (sheet_text or ''))
check('T150 预览含派活包与任务原文', bool(sheet_text) and '把 README 里一个词改成同义词' in sheet_text)
check('T150 执行包不含开场题目', bool(sheet_text) and 'room-test 的开场题目' not in sheet_text)
check('T150 执行包不含未引用的讨论', bool(sheet_text) and '第二个问题' not in sheet_text and '甲对开场题目的回答' not in sheet_text)
ui('key', key='Escape')
time.sleep(.6)
if tid('sheet-preview'):
    ui('clickText', text='关闭')
    time.sleep(.6)

# -- T155: reply menu → 引用到派活
ui('click', testID='composer-flow-ask')
wait_vis('composer-to', 5000)
menus = ui('eval', js='[...document.querySelectorAll("[data-testid^=reply-more-]")].map(e => e.getAttribute("data-testid"))')
target_menu = menus[0] if menus else None
check('T155 回答有操作菜单', bool(target_menu))
if target_menu:
    ui('click', testID=target_menu)
    items = wait_menu()
    impl_item = next((i for i in items if i.startswith('menu-impl-')), None)
    check('T155 菜单里有「引用到派活」', bool(impl_item))
    if impl_item:
        ui('click', testID=impl_item)
        check('T155 点击后切到实施模式', wait_vis('composer-implrow', 5000))
        check('T155 引用条出现', wait_vis('quote-tray', 5000))
        ui('click', testID='quote-clear')
        time.sleep(.5)

# -- T156: impl mode + settings survive reload and theme switch
ui('click', testID='composer-flow-impl')
time.sleep(.8)
if not tid('impl-writer'):
    ui('click', testID='impl-writer-on')
    time.sleep(.8)
ui('focus', testID='composer-input')
ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return null; const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set; setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
ui('type', text='草稿里的任务')
time.sleep(2.5)  # let the draft write
ui('reload')
# reload lands back on the room list; re-enter the room before checking the draft
open_room(ROOM)
# give the draft hydrate a beat — implrow appears only after the disk draft merges
wait_vis('composer-implrow', 10000) or wait_vis('composer-to', 4000)
if not tid('composer-implrow'):
    dump = ui('eval', js='[...document.querySelectorAll("[data-testid]")].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute("data-testid")).slice(0,60)')
    print('      T156-diag visible ids:', json.dumps(dump, ensure_ascii=False)[:900])
check('T156 刷新后仍是实施模式', tid('composer-implrow'))
check('T156 写说明开关保持', tid('impl-writer'))
draft_text = ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.value : null; })()')
check('T156 任务正文保持', draft_text == '草稿里的任务')
ui('theme', theme='dark')
time.sleep(1)
check('T156 切深色后仍是实施模式', tid('composer-implrow'))
ui('theme', theme='light')
time.sleep(1)
# clear the draft text so later dispatches start clean
ui('focus', testID='composer-input')
ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return null; const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set; setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
time.sleep(2)
# reset impl mode + writer switch so the next run starts deterministic
if tid('impl-writer'):
    ui('click', testID='impl-writer-on')
    time.sleep(.6)
if tid('composer-implrow'):
    ui('click', testID='composer-flow-ask')
    time.sleep(.8)

# ================================================================ room-test-cp2-done: T148 + board 4
back_to_list()
open_room(ROOM_DONE)
check('派活 1 卡片出现（已完成）', tid('task-1') and tid('task-pill-1'))
verify_open = ui('eval', js='(() => { const s = [...document.querySelectorAll("[data-testid=task-report-1]")].find(e => e.getBoundingClientRect().width > 0); return s ? s.innerText : null; })()')
check('验收报告默认展开（含结论）', bool(verify_open) and '结论' in verify_open)
shot('4-done-light')
ui('theme', theme='dark')
time.sleep(1)
shot('4-done-dark')
ui('theme', theme='light')
time.sleep(.8)
# T148 (negative seed side): the seeded executor session was never a real Paseo session,
# so the daemon marked it removed on load — the dropdown must NOT offer reuse here.
# The positive 沿用/新会话 half runs in the live driver after a real dispatch (cp2_live.py).
ui('click', testID='composer-flow-impl')
wait_vis('composer-implrow', 5000)
ui('click', testID='impl-executor')
done_items = wait_menu()
check('T148 已删除会话不出「沿用派活 N 的会话」', 'menu-sess-reuse' not in done_items)
check('T148 执行方项仍可点选（无沿用副标）', 'menu-exec-codex-auto' in done_items)
ui('key', key='Escape')
time.sleep(.5)

# ================================================================ room-test-cp2-legacy: T154 + board 7
back_to_list()
open_room(ROOM_LEGACY)
check('T154 旧接力卡片出现', tid('relay-1'))
check('T154 「旧版 · 只读」标记', tid('relay-legacy-1'))
check('T154 只读说明文案', tid('relay-body-1') and '不能再操作' in (ui('text', testID='relay-body-1') or ''))
no_ops = ui('eval', js='(() => { const s = [...document.querySelectorAll("[data-testid=relay-1]")].find(e => e.getBoundingClientRect().width > 0); if (!s) return null; return [...s.querySelectorAll("[data-testid]")].map(e => e.getAttribute("data-testid")).filter(t => !/docrow|files-open|relay-1|legacy|pill|body/.test(t)); })()')
check('T154 卡片里没有操作按钮（查看/展开除外）', no_ops is not None and len(no_ops) == 0)
shot('7-legacy-light')
back_to_list()

# ================================================================ room-test-cp2-bad: board 5 states
open_room(ROOM_BAD)
bad_note = ui('text', testID='task-1', max=8000)
check('已中断卡片显示原因与后台命令提示', bool(bad_note) and '已中断' in bad_note and '后台命令可能仍在运行' in bad_note)
shot('5-states-light')
back_to_list()

# ================================================================ list (board 6)
check('房间列表可见', tid('room-list-page'))
meta = ui('eval', js='(() => { const rows = [...document.querySelectorAll("[data-testid^=room-row-]")]; return rows.map(r => ({ id: r.getAttribute("data-testid"), t: r.innerText.replace(/\\n/g, " | ") })); })()')
done_meta = next((r for r in (meta or []) if r.get('id') == f'room-row-{ROOM_DONE}'), None)
check('R121 列表行显示项目名与状态胶囊', bool(done_meta) and 'cp2-done' in done_meta.get('t', ''))
# R121「派活 N」只覆盖进行中派活——在 cp2_live.py 真实派活期间断言。
shot('6-list-light')

ui('quit')
failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
