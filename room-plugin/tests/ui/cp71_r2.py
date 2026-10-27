# 0.7.1-r2 real-shell evidence (T215): a room closed twice (finish -> reopen -> say ->
# finish). Shows the closed room with the completed task card and the reopen/close
# timeline in light and dark, supplying the task-cards view the r1-16 caption missed.
# Room must exist and be closed: see verify/0.7.1/r2/t215-*.txt. Harness running, then:
#   python room-plugin/tests/ui/cp71_r2.py
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.7.1', 'r2')
checks = []
ROOM = 'room-test-071-r2-ui'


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
    ui('click', testID='room-tabs-closed')
    time.sleep(.8)
    for _ in range(3):
        ui('click', testID=f'room-row-{name}')
        if wait_vis('room-screen', 8000):
            break
    else:
        raise RuntimeError(f'{name} room screen not found')
    time.sleep(1)


open_room(ROOM)
status = ui('text', testID='room-status', max=200) or ''
check('房间显示已结束', '已结束' in status)

# light: scroll to the task card, then the close-cycle timeline at the bottom
ui('theme', theme='light')
time.sleep(.8)
ui('eval', js='(() => { const el = document.querySelector("[data-testid=task-1]"); if (el) el.scrollIntoView({block:"center"}); return !!el; })()')
time.sleep(.6)
check('派活 1 卡片可见（已完成）', tid('task-1'))
shot('r2-01-task-done-light')
card = ui('text', testID='task-1', max=8000) or ''
check('派活卡片显示已完成', '已完成' in card)

ui('eval', js='(() => { const el = document.querySelector("[data-testid=room-flow]"); if (el) el.scrollTop = el.scrollHeight; return true; })()')
time.sleep(.6)
shot('r2-02-room-closed-light')
body = ui('eval', js='document.body.innerText.slice(0, 120000)') or ''
check('时间线含两轮结束（续接后再结束）', 'r2-cycle1-final' in body and 'r2-reopen-cycle2' in body and 'r2-cycle2-final' in body)

# dark variants
ui('theme', theme='dark')
time.sleep(1)
ui('eval', js='(() => { const el = document.querySelector("[data-testid=task-1]"); if (el) el.scrollIntoView({block:"center"}); return !!el; })()')
time.sleep(.6)
shot('r2-03-task-done-dark')
ui('eval', js='(() => { const el = document.querySelector("[data-testid=room-flow]"); if (el) el.scrollTop = el.scrollHeight; return true; })()')
time.sleep(.6)
shot('r2-04-room-closed-dark')

ui('quit')
failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
