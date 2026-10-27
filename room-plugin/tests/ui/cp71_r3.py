# 0.7.1-r3 real-shell evidence (T231): every step through real form/buttons.
# v3 fixes from the second attempt (room-test-071-r3-uib, record kept — its
# close-killed-running-task sequence is itself valid close-active evidence):
#   - card text contains the static label "自动验收" — substring '验收' matched
#     instantly and the script finished the room while the task was mid-execute.
#     Task state is now read from [data-testid=task-pill-1] only:
#       执行中 · m:ss | 验收中 · m:ss | 等项目空闲 · 占用：…
#       已完成 · 验收通过 | 已完成 · N 项不符 | 已结束
#   - finish must wait for the pill to reach 已完成 before opening the sheet,
#     so no open relay exists and finish-end-relay never appears.
# Harness running, then:  python room-plugin/tests/ui/cp71_r3.py
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.7.1', 'r3')
checks = []
ROOM = 'room-test-071-r3-uic'
PROJECT = r'D:\work\_room-test\r3-ui\project'
TASK_FILE = os.path.join(PROJECT, 'room-test-r3-ui.txt')


def ui(op, **kw):
    kw['op'] = op
    data = json.dumps(kw, ensure_ascii=True).encode()
    with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}/', data=data), timeout=240) as response:
        out = json.loads(response.read().decode())
    if not out.get('ok'):
        raise RuntimeError(f'{op}: {out.get("error")}')
    return out.get('result')


def check(name, value):
    checks.append((name, bool(value)))
    print(('PASS' if value else 'FAIL') + '  ' + name, flush=True)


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


def enabled(test_id):
    return ui('eval', js=f'(() => {{ const el = [...document.querySelectorAll("[data-testid={test_id}]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.getAttribute("aria-disabled") !== "true" : null; }})()')


def wait_enabled(test_id, timeout=150000):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if enabled(test_id):
            return True
        time.sleep(.8)
    return False


def pill_text(n=1):
    return ui('eval', js=f'(() => {{ const el = [...document.querySelectorAll("[data-testid=task-pill-{n}]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.textContent : null; }})()')


def card_text(n=1):
    return ui('eval', js=f'(() => {{ const el = [...document.querySelectorAll("[data-testid=task-{n}]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.textContent : null; }})()')


def wait_pill(substrs, timeout=420000, n=1):
    """Poll the task status pill. Returns (hit, saw_idle_wait, last_text)."""
    deadline = time.time() + timeout / 1000
    saw_idle = False
    while time.time() < deadline:
        pill = pill_text(n)
        card = card_text(n) or ''
        if (pill and '等项目空闲' in pill) or '等项目空闲' in card:
            saw_idle = True
        if pill and any(s in pill for s in substrs):
            return True, saw_idle, pill
        time.sleep(2)
    return False, saw_idle, pill_text(n)


def shot(name):
    r = ui('screenshot', name=name, dir=SHOTS)
    print(f'      screenshot {os.path.basename(r.get("file"))}', flush=True)


def set_field(test_id, text):
    ui('focus', testID=test_id)
    ui('eval', js=f'(() => {{ const el = [...document.querySelectorAll("[data-testid={test_id}]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return null; const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement : window.HTMLInputElement; const setter = Object.getOwnPropertyDescriptor(proto.prototype, "value").set; setter.call(el, ""); el.dispatchEvent(new Event("input", {{ bubbles: true }})); return true; }})()')
    ui('type', text=text)
    time.sleep(.5)


def testids_with_prefix(prefix):
    return ui('eval', js=f'[...document.querySelectorAll("[data-testid^={prefix}]")].filter(e => e.getBoundingClientRect().width > 0).map(e => e.getAttribute("data-testid"))') or []


def goto_list():
    if wait_vis('room-list-page', 8000):
        return
    if tid('new-room-page'):
        ui('click', testID='new-cancel')
    elif tid('room-screen'):
        ui('click', testID='room-back')
    if not wait_vis('room-list-page', 15000):
        raise RuntimeError('room list not found')


# ================================================================ plugin sidebar -> new-room form
if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
    ui('reload')
    if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
        raise RuntimeError('plugin sidebar never appeared')
ui('click', testID='plugin-sidebar-discussion-room-rooms')
time.sleep(1.5)
ui('theme', theme='light')

goto_list()
ui('click', testID='new-room')
check('新建表单打开', wait_vis('new-room-page', 15000))
time.sleep(.5)
if tid('draft-conflict-discard'):
    ui('click', testID='draft-conflict-discard')
    time.sleep(.8)

ui('click', testID='field-project-select')
time.sleep(1)
menu = testids_with_prefix('menu-')
check('项目弹层打开', bool(menu))
ui('click', testID='menu-project-other')
check('其他目录输入框出现', wait_vis('field-project', 8000))
set_field('field-project', PROJECT)
set_field('field-short', ROOM)

# participants: exactly one Claude chip + one Codex chip, nothing else
time.sleep(.5)
chips = [c for c in testids_with_prefix('participant-') if 'user-config' not in c]
print('      participant chips:', chips, flush=True)
claude_chip = next((c for c in chips if c.startswith('participant-claude')), None)
codex_chip = next((c for c in chips if c.startswith('participant-codex')), None)
check('表单里有 Claude 和 Codex 选项', bool(claude_chip and codex_chip))
want = {claude_chip, codex_chip}


def selected():
    return ui('eval', js='[...document.querySelectorAll("[data-testid^=participant-]")].filter(e => e.getBoundingClientRect().width > 0 && !e.getAttribute("data-testid").includes("user-config") && e.getAttribute("aria-checked") === "true").map(e => e.getAttribute("data-testid"))') or []


for _ in range(10):
    cur = set(selected())
    if cur == want:
        break
    target = next(iter(cur - want), None) or next(iter(want - cur))
    ui('click', testID=target)
    time.sleep(.7)
cur = set(selected())
check('参与者恰为一家 Claude + 一家 Codex', cur == want)
shot('r3-01-newroom-form-light')

set_field('field-text', 'room-test r3 ui probe: please reply with the single word r3-ack and nothing else.')
note = ui('text', testID='form-note', max=300) or ''
check('表单校验通过（可创建）', '还要' not in note)
ui('click', testID='create-room')
check('房间创建进入房页', wait_vis('room-screen', 40000))

# ================================================================ dispatch while opening answers may still be in flight
ui('click', testID='composer-flow-impl')
check('实施模式行出现', wait_vis('composer-implrow', 10000))
shot('r3-02-implrow-discussion-open-light')

ui('click', testID='impl-executor')
time.sleep(.9)
exec_items = testids_with_prefix('menu-exec-')
print('      executor options:', exec_items, flush=True)
pick = next((m for m in exec_items if 'codex-auto' in m), None) or next((m for m in exec_items if 'codex' in m and 'none' not in m), None) or (exec_items[0] if exec_items else None)
check('执行方可写选项存在', bool(pick))
if pick:
    ui('click', testID=pick)
    time.sleep(.5)

set_field('composer-input', 'create a file named room-test-r3-ui.txt containing the single line r3-ok, inside the project directory')
# taskStart may stay disabled while opening answers are in flight — wait for it to arm.
armed = wait_enabled('composer-dispatch', 150000)
check('派活按钮转为可用', armed)
ui('click', testID='composer-dispatch')
card_up = wait_vis('task-1', 40000)
if not card_up:
    time.sleep(1)
    ui('click', testID='composer-dispatch')
    card_up = wait_vis('task-1', 30000)
check('派活 1 卡片出现', card_up)

# R152/R153 live check: the pill must reach 执行中/验收中 without ever showing 等项目空闲.
hit, idle1, pill = wait_pill(['执行中', '验收中', '已完成'], timeout=180000)
check('派活进入执行阶段（pill）', hit)
print('      pill:', pill, flush=True)
check('没有出现「等项目空闲」自等待', not idle1)
shot('r3-03-task-executing-light')

done, idle2, pill = wait_pill(['已完成', '已结束'], timeout=420000)
check('任务走到完成（pill）', done and '已完成' in (pill or ''))
print('      pill:', pill, flush=True)
check('全程无「等项目空闲」', not idle2)
shot('r3-04-task-verify-or-done-light')
verdict = ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=task-verdict-1]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.textContent : null; })()')
print('      verdict:', verdict, flush=True)
check('验收通过', bool(verdict and '过' in verdict) or '验收通过' in (pill or ''))
check('执行方真的写了文件', os.path.exists(TASK_FILE))

# ================================================================ finish via the real sheet
ui('click', testID='room-more')
time.sleep(.8)
ui('click', testID='menu-finish')
check('结束表单弹出', wait_vis('sheet-finish', 10000))
set_field('finish-note', 'r3 ui evidence: dispatched while discussion open, ran on own lock, verified.')
shot('r3-05-finish-sheet-light')
if tid('finish-end-relay'):
    ui('click', testID='finish-end-relay')
    time.sleep(.5)
ui('click', testID='finish-submit')
check('房间显示已结束', ui('waitText', text='已结束', timeoutMs=180000).get('found'))
time.sleep(1)
shot('r3-06-room-closed-light')

ui('theme', theme='dark')
time.sleep(1)
ui('eval', js='(() => { const el = document.querySelector("[data-testid=task-1]"); if (el) el.scrollIntoView({block:"center"}); return !!el; })()')
time.sleep(.6)
shot('r3-07-task-done-dark')

ui('quit')
failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False), flush=True)
sys.exit(1 if failed else 0)
