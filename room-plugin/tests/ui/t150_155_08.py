# 0.8 checkpoint two, T150 + T155 equivalents on seed room room-test-08:
# T150: composer preview sheet shows the package each recipient would get.
# T155: a reply's more-menu has 「引用到派活」, which switches to impl mode quoting it.
# Harness must be running first.
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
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


open_room('room-test-08')

# Normalize to ask mode (drafts persist impl mode).
if tid('composer-implrow'):
    ui('click', testID='composer-flow-ask')
    wait_vis('composer-to', 5000)

# -- T150: preview of what recipients would get. The preview button needs a recipient;
# to-chips may already be on from a persisted draft — only click when off.
to_state = ui('eval', js='[...document.querySelectorAll("[data-testid^=to-]")].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute("aria-checked"))')
if not to_state or not any(c == 'true' for c in to_state):
    if tid('to-p1'):
        ui('click', testID='to-p1')
        time.sleep(.4)
ui('fill', testID='composer-input', text='预览检查一句话')
time.sleep(.6)
ui('click', testID='composer-preview')
sheet_open = wait_vis('sheet-preview', 8000)
sheet_text = ui('text', testID='sheet-preview', max=60000) if sheet_open else ''
check('T150 预览弹出', sheet_open)
# The grouped preview counts the pending question under 「你的问题」(items intentionally
# empty in core/context.ts — the question is the payload, not context).
check('T150 预览按来源分组且计入了这次的问题', '你的问题' in (sheet_text or '') and '按来源分组' in (sheet_text or ''))
ui('key', key='Escape')
time.sleep(.6)
if tid('sheet-preview'):
    ui('clickText', text='关闭')
    time.sleep(.6)
# clear the draft text
ui('fill', testID='composer-input', text='')
time.sleep(.5)

# -- T155: reply more-menu → 引用到派活.
menus = ui('eval', js='[...document.querySelectorAll("[data-testid^=reply-more-]")].map(e => e.getAttribute("data-testid"))')
target = menus[0] if menus else None
check('T155 回答有操作菜单', bool(target))
if target:
    ui('click', testID=target)
    items = wait_menu()
    impl_item = next((i for i in items if i.startswith('menu-impl-')), None)
    check('T155 菜单里有「引用到派活」', bool(impl_item))
    if impl_item:
        ui('click', testID=impl_item)
        check('T155 点击后切到实施模式', wait_vis('composer-implrow', 5000))
        check('T155 引用条出现', wait_vis('quote-tray', 5000))
        ui('click', testID='quote-clear')
        time.sleep(.5)
        ui('click', testID='composer-flow-ask')
        wait_vis('composer-to', 5000)

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
