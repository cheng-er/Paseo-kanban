# 0.3 checkpoint one, T46: verify in-memory remount state and disk-backed reload state with
# the real shell harness. Daemon restart and whole-window reopen are run by the caller so the
# mandatory pre-restart session check and harness lifecycle remain explicit.
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
REMOTE_ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
PASEO = r'C:\Program Files\Paseo\resources\bin\paseo.cmd'
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
ROOM = sys.argv[1]
checks = []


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


def wait(test_id, timeout=30000):
    if not ui('waitFor', testID=test_id, timeoutMs=timeout).get('found'):
        raise RuntimeError(f'not found: {test_id}')


def visible(test_id):
    return ui('eval', js=f'!![...document.querySelectorAll("[data-testid={test_id}]")].find(e=>{{const r=e.getBoundingClientRect();return r.width>0&&r.height>0}})')


def value(test_id):
    return ui('eval', js=f'(()=>{{const e=[...document.querySelectorAll("[data-testid={test_id}]")].find(x=>x.getBoundingClientRect().width>0);return e?.value??null}})()')


def replace(test_id, text):
    ui('focus', testID=test_id)
    ui('key', key='A', modifiers=['control'])
    ui('type', text=text)


def open_room():
    ui('click', testID='plugin-sidebar-discussion-room-rooms')
    time.sleep(1)
    if visible('new-room-page'):
        ui('click', testID='new-cancel')
    if visible('room-screen'):
        ui('click', testID='room-back')
    wait('room-list-page')
    time.sleep(2)
    ui('click', testID=f'room-row-{ROOM}')
    wait('room-screen')
    wait('room-flow')
    time.sleep(1)


open_room()
if visible('quote-clear'):
    ui('click', testID='quote-clear')
quote = ui('eval', js='[...document.querySelectorAll("[data-testid^=quote-]")].map(e=>e.getAttribute("data-testid")).find(x=>x!=="quote-tray"&&x!=="quote-clear")')
check('room has a reply available for quoting', bool(quote))
if quote:
    ui('click', testID=quote)
ui('click', testID='to-p1')
replace('composer-input', 'DRAFT-T46-SCRIPT')
ui('click', testID='room-drawer')
wait('drawer')
ui('click', testID='drawer-tab-files')
ui('theme', theme='dark')
check('theme keeps room and composer', visible('room-screen') and value('composer-input') == 'DRAFT-T46-SCRIPT')
check('theme keeps drawer tab and quote', visible('drawer-files') and (not quote or visible('quote-tray')))
ui('screenshot', name='cp3-t46-dark')

ui('click', testID='drawer-close')
ui('click', testID='room-more')
time.sleep(.4)
ui('click', testID='menu-finish')
wait('sheet-finish')
replace('finish-note', 'DRAFT-T46-FORM')
ui('theme', theme='light')
check('theme keeps open form and its text', visible('sheet-finish') and value('finish-note') == 'DRAFT-T46-FORM')
ui('screenshot', name='cp3-t46-light')
ui('click', testID='sheet-finish-close')

# Leaving for a native session remounts the plugin surface. Return through the plugin sidebar.
ui('click', testID='room-drawer')
wait('drawer')
ui('click', testID='drawer-tab-participants')
ui('click', testID='open-p1')
time.sleep(.6)
if visible('confirm-open-closed'):
    ui('click', testID='confirm-open-closed')
time.sleep(1.5)
ui('click', testID='plugin-sidebar-discussion-room-rooms')
time.sleep(1.5)
check('leave and return keeps room, draft and drawer', visible('room-screen') and value('composer-input') == 'DRAFT-T46-SCRIPT' and visible('drawer'))
ui('click', testID='drawer-close')

time.sleep(1.5)  # R49 debounce
subprocess.run([PASEO, 'plugin', 'reload', 'discussion-room'], cwd=REMOTE_ROOT, check=True, stdout=subprocess.DEVNULL)
time.sleep(4)
check('plugin reload returns to room with composer', visible('room-screen') and value('composer-input') == 'DRAFT-T46-SCRIPT')
ui('click', testID='room-more')
time.sleep(.4)
ui('click', testID='menu-finish')
wait('sheet-finish')
check('plugin reload keeps form text for reopening', value('finish-note') == 'DRAFT-T46-FORM')
ui('click', testID='sheet-finish-close')

ui('reload')
time.sleep(2)
check('web reload returns to room with composer', visible('room-screen') and value('composer-input') == 'DRAFT-T46-SCRIPT')

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
