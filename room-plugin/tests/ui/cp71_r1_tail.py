# Re-check the two corrected assertions on the now-closed r1 room (tail of cp71_r1).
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
    # closed rooms live under the 已结束 tab
    if tid('room-tabs-closed'):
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
card = ui('text', testID='task-1', max=8000) or ''
check('中断卡片写清结局（已中断 + 原因说明）', '已中断' in card and ('后台命令' in card or '没有开始' in card))
ui('theme', theme='light')
shot('r1-18-task-interrupted-closed-light')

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
