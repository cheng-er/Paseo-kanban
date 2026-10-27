# 0.6.1 rework, T107 (R94): two real windows on the new-room page share the seeded draft.
# Window B saves first; window A's save is refused and shows the conflict banner — while it
# stands, A's 「开始讨论」 is disabled (light screenshot). B reloads and still sees its text.
# A picks 「放弃我的改动」, the button unblocks, and creating the room works.
#
# Seed first:  node tests\ui\seed_t107.ts
# Harness:   node_modules\.bin\electron room-plugin\tests\ui\harness.cjs   (from shell\)
# then:      python room-plugin/tests/ui/t107_conflict.py
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
checks = []
SEED_TEXT = 'room-test-t107 的种子题目'
SURF = '[...document.querySelectorAll("[data-testid=new-room-page]")].find(e => e.getBoundingClientRect().width > 0)'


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


def wait(test_id, win, timeout=30000):
    return ui('waitFor', testID=test_id, timeoutMs=timeout, win=win).get('found')


def field_text(win):
    return ui('eval', js=f'(() => {{ const s = {SURF}; const el = s && s.querySelector("[data-testid=field-text]"); return el ? el.value : null; }})()', win=win)


def conflict_visible(win):
    return ui('eval', js='!![...document.querySelectorAll("[data-testid=draft-conflict]")].find(e => e.getBoundingClientRect().width > 0)', win=win)


def create_disabled(win):
    return ui('eval', js=f'(() => {{ const s = {SURF}; const b = s && s.querySelector("[data-testid=create-room]"); return b ? b.getAttribute("aria-disabled") : null; }})()', win=win)


def open_new_room(win):
    # A rerun must not keep last run's in-memory draft: reload resets the module state
    # so the hook rehydrates from disk.
    ui('reload', win=win)
    for _ in range(10):
        if wait('plugin-sidebar-discussion-room-rooms', win, 3000):
            break
        ui('reload', win=win)
    else:
        raise RuntimeError(f'win{win} plugin sidebar never appeared')
    ui('click', testID='plugin-sidebar-discussion-room-rooms', win=win)
    time.sleep(1.5)
    if not wait('room-list-page', win, 8000):
        if ui('eval', js='!![...document.querySelectorAll("[data-testid=new-room-page]")].find(e=>e.getBoundingClientRect().width>0)', win=win):
            ui('click', testID='new-cancel', win=win)
        elif ui('eval', js='!![...document.querySelectorAll("[data-testid=room-screen]")].find(e=>e.getBoundingClientRect().width>0)', win=win):
            ui('click', testID='room-back', win=win)
        if not wait('room-list-page', win, 15000):
            raise RuntimeError(f'win{win} room list not found')
    ui('click', testID='new-room', win=win)
    if not wait('new-room-page', win, 15000):
        raise RuntimeError(f'win{win} new-room page not found')
    wait('field-text', win, 15000)
    time.sleep(1)


# Both windows hydrate the same v1 draft before either saves.
open_new_room(1)
check('T107 窗口一读到种子草稿', (field_text(1) or '').startswith(SEED_TEXT))
ui('spawn2')
open_new_room(2)
check('T107 窗口二读到种子草稿', (field_text(2) or '').startswith(SEED_TEXT))

# B saves v2; A's save is then refused.
ui('focus', testID='field-text', win=2)
ui('type', text=' · 乙窗口补充', win=2)
time.sleep(3)
ui('focus', testID='field-text', win=1)
ui('type', text=' · 甲窗口补充', win=1)
time.sleep(3)
check('T107 窗口一出现冲突横幅', conflict_visible(1))
check('T107 冲突横幅在时「开始讨论」禁用', create_disabled(1) == 'true')

ui('theme', theme='light')
time.sleep(.5)
shot = ui('screenshot', name='t107-conflict-blocks-create-light', win=1)
print(f'      screenshot {shot.get("file")}')

# B reloads: its saved text is still there.
ui('reload', win=2)
wait('new-room-page', 2, 20000)
wait('field-text', 2, 15000)
time.sleep(1.5)
check('T107 窗口二重载后内容还在', '乙窗口补充' in (field_text(2) or ''))

# A discards: the banner clears, the form shows B's copy, create works.
ui('click', testID='draft-conflict-discard', win=1)
time.sleep(1.5)
check('T107 放弃后横幅消失', not conflict_visible(1))
check('T107 放弃后表单是窗口二的内容', '乙窗口补充' in (field_text(1) or '') and '甲窗口补充' not in (field_text(1) or ''))
check('T107 放弃后「开始讨论」恢复可用', create_disabled(1) in (None, 'false'))
ui('click', testID='create-room', win=1)
check('T107 放弃后能正常建房', wait('room-screen', 1, 30000))

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
