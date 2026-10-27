# 0.5 slice one, T79: the new-room form's Seg chips driven by keyboard only —
# one Tab into the group, arrows select (wrapping, skipping disabled), Enter confirms.
#
# Start the harness first (from the repo root):
#   node_modules\.bin\electron room-plugin\tests\ui\harness.cjs
# then: python room-plugin/tests/ui/seg_keyboard.py
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
checks = []

# The host keeps an earlier surface mounted but hidden after a reload: every lookup is
# scoped to the first new-room-page that is actually laid out.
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


def wait(test_id, timeout=30000):
    return ui('waitFor', testID=test_id, timeoutMs=timeout).get('found')


def active():
    return ui('activeElement')


def selected(test_id):
    # The selected chip is the one with an opaque background (aria-checked is not rendered here).
    return ui('eval', js=f'(() => {{ const s = {SURF}; const e = s && s.querySelector(\'[data-testid="{test_id}"]\'); if (!e) return null; const b = getComputedStyle(e).backgroundColor; return b !== "transparent" && b !== "rgba(0, 0, 0, 0)"; }})()')


def chip_row_visible():
    return ui('eval', js=f'(() => {{ const s = {SURF}; return !!s && [...s.querySelectorAll("[data-testid^=to-]")].some(e => e.getBoundingClientRect().width > 0); }})()')


# The window starts on /open-project before the daemon link settles; reload until the
# plugin's sidebar item shows up.
for _ in range(10):
    if wait('plugin-sidebar-discussion-room-rooms', 3000):
        break
    ui('reload')
else:
    raise RuntimeError('plugin sidebar never appeared')

ui('click', testID='plugin-sidebar-discussion-room-rooms')
time.sleep(1.5)
if not wait('room-list-page', 8000):
    # a leftover surface may sit on the form or a room — back out to the list
    if ui('eval', js='!![...document.querySelectorAll("[data-testid=new-room-page]")].find(e=>e.getBoundingClientRect().width>0)'):
        ui('click', testID='new-cancel')
    elif ui('eval', js='!![...document.querySelectorAll("[data-testid=room-screen]")].find(e=>e.getBoundingClientRect().width>0)'):
        ui('click', testID='room-back')
    if not wait('room-list-page', 15000):
        raise RuntimeError('room list not found')
ui('click', testID='new-room')
wait('new-room-page')
time.sleep(1)

# Focus whatever sits right before the group's tab stop, then Tab once into the group.
# (A saved draft may leave either chip selected — take whichever one is in the tab order.)
start = ui('eval', js=f'''(() => {{
  const s = {SURF};
  const stop = [...s.querySelectorAll('[data-testid^="field-to-"]')].find(e => e.getAttribute('tabindex') === '0');
  if (!stop) return null;
  const els = [...s.querySelectorAll('[tabindex="0"], input, textarea')].filter(e => {{ const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }});
  const i = els.findIndex(e => e === stop);
  if (i <= 0) return null;
  els[i - 1].focus();
  return {{ stop: stop.getAttribute('data-testid'), before: els[i - 1].getAttribute('data-testid') || els[i - 1].tagName }};
}})()''')
print(f'      group tab stop: {start}')
stop_id = start.get('stop')
other_id = 'field-to-some' if stop_id == 'field-to-all' else 'field-to-all'
ui('key', key='Tab')
check('T79 一次 Tab 进组，落在选中项', active().get('testID') == stop_id)
ui('key', key='Tab')
after = active()
check('T79 整组只占一个 Tab 停靠点（跳过未选中项）', after.get('testID') not in (stop_id, other_id))
print(f'      Tab 之后落在 {after}')
ui('key', key='Tab', modifiers=['shift'])
check('T79 Shift+Tab 回到组内选中项', active().get('testID') == stop_id)

# Normalize to field-to-all for the directional walk (a draft may have restored 选几家).
if selected('field-to-all') is not True:
    ui('key', key='Left')
    time.sleep(.5)
    assert selected('field-to-all') is True, 'could not normalize selection to 全部参与者'

ui('key', key='Right')
time.sleep(.5)
check('T79 → 选中下一项', active().get('testID') == 'field-to-some' and selected('field-to-some') is True and chip_row_visible())
ui('key', key='Right')
time.sleep(.5)
check('T79 → 到头回绕', active().get('testID') == 'field-to-all' and selected('field-to-all') is True and not chip_row_visible())
ui('key', key='Left')
time.sleep(.5)
check('T79 ← 选上一项', active().get('testID') == 'field-to-some' and chip_row_visible())
ui('key', key='Enter')
time.sleep(.5)
check('T79 回车确认当前项', selected('field-to-some') is True and chip_row_visible())
ui('key', key='Down')
time.sleep(.5)
check('T79 ↓ 同样回绕到第一项', selected('field-to-all') is True and not chip_row_visible())
ui('key', key='Up')
time.sleep(.5)
check('T79 ↑ 回绕回最后一项', selected('field-to-some') is True and chip_row_visible())

ui('theme', theme='light')
time.sleep(.5)
shot = ui('screenshot', name='t79-seg-keyboard-light')
print(f'      screenshot {shot.get("file")}')

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
