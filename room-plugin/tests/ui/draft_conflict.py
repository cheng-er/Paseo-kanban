# T87 + T88 UI driver: two windows, one room draft (see 检查点 r6).
# Harness must be running:  node_modules\.bin\electron room-plugin\tests\ui\harness.cjs
# then:  python room-plugin/tests/ui/draft_conflict.py
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
checks = []

DRAFTS = os.path.join(os.path.expanduser('~'), '.paseo', 'discussion-room', 'drafts')
ROOM_ID = '11111111-2222-4333-8444-555555555555'
DRAFT_FILE = os.path.join(DRAFTS, ROOM_ID + '.json')
VER_FILE = DRAFT_FILE + '.ver'


def ui(op, **kw):
    kw['op'] = op
    data = json.dumps(kw, ensure_ascii=True).encode()
    with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}/', data=data), timeout=180) as r:
        out = json.loads(r.read().decode())
    if not out.get('ok'):
        raise RuntimeError(f'{op}: {out.get("error")}')
    return out.get('result')


def check(name, value):
    checks.append((name, bool(value)))
    print(('PASS' if value else 'FAIL') + '  ' + name)


def vis(sel, win=1):
    # harness VISIBLE falls back to hidden stale surfaces — require real layout AND
    # computed visibility in the chosen window.
    return ui('eval', win=win, js=f'!![...document.querySelectorAll({json.dumps(sel)})].find(e => {{ const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; }})')


def tid(test_id, win=1):
    return vis(f'[data-testid="{test_id}"]', win)


def wait_vis(test_id, timeout=10000, win=1):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if tid(test_id, win):
            return True
        time.sleep(.4)
    return False


def click(test_id, win=1):
    """Click and assert the target actually existed (harness returns clicked:false silently)."""
    r = ui('click', testID=test_id, win=win)
    if not r.get('clicked'):
        raise RuntimeError(f'click missed: {test_id} win{win}')
    return r


def input_value(win=1):
    return ui('eval', win=win, js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== "hidden"); return el ? el.value : null; })()')


def draft_version():
    try:
        return int(open(VER_FILE, encoding='utf8').read().strip())
    except OSError:
        return 0


def draft_text():
    try:
        return json.loads(open(DRAFT_FILE, encoding='utf8').read()).get('composer', {}).get('text')
    except OSError:
        return None


def wait_draft(version=None, text=None, timeout=8000):
    """Poll the on-disk draft (the durable truth) instead of sleeping on the debounce."""
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if (version is None or draft_version() == version) and (text is None or draft_text() == text):
            return True
        time.sleep(.3)
    return False


def open_room(name, win=1):
    if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000, win):
        ui('reload', win=win)
        if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000, win):
            raise RuntimeError(f'win{win}: plugin sidebar never appeared')
    click('plugin-sidebar-discussion-room-rooms', win)
    time.sleep(1.5)
    if not wait_vis('room-list-page', 10000, win):
        if tid('new-room-page', win):
            click('new-cancel', win)
        elif tid('room-screen', win):
            click('room-back', win)
        if not wait_vis('room-list-page', 15000, win):
            raise RuntimeError(f'win{win}: room list not found')
    for _ in range(3):
        ui('click', testID=f'room-row-{name}', win=win)
        if wait_vis('room-screen', 8000, win):
            break
    else:
        raise RuntimeError(f'win{win}: {name} room screen not found')
    if not wait_vis('composer-input', 15000, win):
        raise RuntimeError(f'win{win}: {name} composer not found')
    time.sleep(1)


# ============================== setup ==============================
# Fresh durable state: a leftover draft would hydrate into both composers and
# pollute the base versions this test reasons about.
for p in (DRAFT_FILE, VER_FILE):
    if os.path.exists(p):
        os.unlink(p)

# Window 2 may still hold hidden stale room surfaces from earlier drivers —
# reload both pages so every testID lookup is unambiguous.
ui('spawn2')
ui('reload', win=1)
ui('reload', win=2)
open_room('room-test-t87', win=1)
open_room('room-test-t87', win=2)

# ============================== T88 ==============================
opts = ui('eval', js='[...document.querySelectorAll("[data-testid^=to-]")].filter(e => e.getBoundingClientRect().width > 0).map(e => ({ t: e.getAttribute("data-testid"), c: e.getAttribute("aria-checked") }))')
check('T88 「发给」chips 带 aria-checked', len(opts) > 0 and all(o['c'] in ('true', 'false') for o in opts))
opts2 = ui('eval', js='[...document.querySelectorAll("[data-testid^=composer-mode-]")].filter(e => e.getBoundingClientRect().width > 0).map(e => e.getAttribute("aria-checked"))')
check('T88 「附带」Seg 选项带 aria-checked', 'true' in opts2 and all(c in ('true', 'false') for c in opts2))

# ============================== T87 ==============================
# win1 saves first — clean write v1.
ui('focus', testID='composer-input', win=1)
ui('type', text='甲窗口写的', win=1)
check('窗口一保存落库 v1', wait_draft(version=1, text='甲窗口写的') and not tid('draft-conflict', 1))

# win2's base is still v0 → its save must conflict (R84), banner appears, its
# local text stays in the box.
ui('focus', testID='composer-input', win=2)
ui('type', text='乙窗口写的', win=2)
check('窗口二过期保存出现冲突横幅', wait_vis('draft-conflict', 10000, 2))
check('窗口二输入框保留自己的文本', input_value(2) == '乙窗口写的' and draft_version() == 1)

# win2 resolves with overwrite → v2 carries win2's text, banner clears.
click('draft-conflict-overwrite', 2)
check('用我这份覆盖写入窗口二的文本', wait_draft(version=2, text='乙窗口写的') and not tid('draft-conflict', 2))

# win1's next save is now the stale one (base 1 < server 2) → it gets the banner.
ui('focus', testID='composer-input', win=1)
ui('type', text='·更多', win=1)
check('窗口一随后的保存也收到冲突', wait_vis('draft-conflict', 10000, 1))

# win1 discards → the box loads win2's persisted text.
click('draft-conflict-discard', 1)
time.sleep(.5)
check('放弃我的改动载入窗口二的文本', not tid('draft-conflict', 1) and input_value(1) == '乙窗口写的')

print(json.dumps({'passed': sum(1 for _, ok in checks if ok), 'total': len(checks)}))
sys.exit(0 if all(ok for _, ok in checks) else 1)
