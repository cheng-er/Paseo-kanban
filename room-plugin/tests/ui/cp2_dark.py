# R124: dark-theme capture of the seeded cp2 surfaces for visual review.
# Seeds in place + harness running, then:  python room-plugin/tests/ui/cp2_dark.py
import json
import os
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.7', 'cp2')


def ui(op, **kw):
    kw['op'] = op
    data = json.dumps(kw, ensure_ascii=True).encode()
    with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}/', data=data), timeout=180) as r:
        out = json.loads(r.read().decode())
    if not out.get('ok'):
        raise RuntimeError(f'{op}: {out.get("error")}')
    return out.get('result')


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
    print('      screenshot ' + os.path.basename(r.get('file')))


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


ui('theme', theme='dark')
time.sleep(.8)

open_room('room-test-cp2')
if tid('composer-implrow'):
    ui('click', testID='composer-flow-ask')
    wait_vis('composer-to', 5000)
ui('click', testID='composer-flow-impl')
wait_vis('composer-implrow', 5000)
shot('1b-composer-impl-dark')
back_to_list()

open_room('room-test-cp2-done')
wait_vis('task-1', 8000)
shot('4-done-dark2')
back_to_list()

open_room('room-test-cp2-bad')
wait_vis('task-1', 8000)
shot('5-interrupted-dark')
back_to_list()

open_room('room-test-cp2-legacy')
wait_vis('relay-1', 8000)
shot('7-legacy-dark')
back_to_list()

shot('6-list-dark')
ui('theme', theme='light')
print('done')
