# 0.2 checkpoint one: screenshots of 审定稿 pages 1–6, 11, 12 and the old-room read-only page,
# taken from a live room, for the per-page comparison in DELIVERY.md (T28).
#
# Start the harness first (from shell\): node_modules\.bin\electron room-plugin\tests\ui\harness.cjs
#   python room-plugin/tests/ui/cp1_pages.py <room short name> <legacy short name> [light|dark|both]
#
# The room needs: one question sent to three participants and answered, a single reply marked final,
# and at least one participant who has not seen everything (for the preview). Typing only fills the
# composer; nothing is sent. Screenshots go to tests/ui/out/screenshots/cp1-*.png.
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()


def ui(op, **kw):
    kw['op'] = op
    data = json.dumps(kw, ensure_ascii=True).encode()
    with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}/', data=data), timeout=180) as r:
        out = json.loads(r.read().decode('utf-8'))
    if not out.get('ok'):
        raise RuntimeError(f'{op} failed: {out}')
    return out['result']


def ids(prefix):
    return ui('eval', js=f'[...document.querySelectorAll("[data-testid^={prefix}]")].filter(e=>{{const r=e.getBoundingClientRect();return r.width>0&&r.height>0}}).map(e=>e.getAttribute("data-testid"))')


def must(found, what):
    if not found.get('found'):
        raise RuntimeError(f'not found: {what}')


def scroll_flow(where):
    target = '0' if where == 'top' else 'el.scrollHeight'
    ui('eval', js=f'(() => {{ const el = [...document.querySelectorAll("[data-testid=room-flow]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return false; el.scrollTop = {target}; return true; }})()')
    time.sleep(0.8)


def open_rooms():
    ui('click', testID='plugin-sidebar-discussion-room-rooms')
    time.sleep(.8)
    current = ui('eval', js='({newRoom:!![...document.querySelectorAll("[data-testid=new-room-page]")].find(e=>e.getBoundingClientRect().width>0),room:!![...document.querySelectorAll("[data-testid=room-screen]")].find(e=>e.getBoundingClientRect().width>0)})')
    if current['newRoom']:
        ui('click', testID='new-cancel')
    if current['room']:
        ui('click', testID='room-back')
    must(ui('waitFor', testID='room-list-page', timeoutMs=30000), 'room list')
    time.sleep(1.5)


def shot(name):
    return ui('screenshot', name=name)['file']


def run(theme, room, legacy):
    ui('theme', theme=theme)
    open_rooms()
    # Page 1: list with the old-room card.
    shot(f'cp1-p1-list-{theme}')
    # Old room read only.
    ui('click', testID=f'room-row-{legacy}')
    must(ui('waitFor', testID='legacy-room', timeoutMs=20000), 'legacy room')
    time.sleep(1.2)
    shot(f'cp1-legacy-{theme}')
    ui('click', testID='room-back')
    must(ui('waitFor', testID='room-list-page', timeoutMs=20000), 'list after legacy')
    # Page 2: new room.
    ui('click', testID='new-room')
    must(ui('waitFor', testID='new-room-page', timeoutMs=20000), 'new room')
    time.sleep(1.2)
    shot(f'cp1-p2-new-{theme}')
    ui('click', testID='new-cancel')
    must(ui('waitFor', testID='room-list-page', timeoutMs=20000), 'list after new')
    # Page 3: side-by-side answers.
    ui('click', testID=f'room-row-{room}')
    must(ui('waitFor', testID='room-flow', timeoutMs=20000), 'room')
    time.sleep(2)
    scroll_flow('top')
    shot(f'cp1-p3-fan-{theme}')
    # Page 4: quote one answer, ask one participant.
    fan_quotes = [x for x in ids('quote-') if x != 'quote-tray' and x != 'quote-clear']
    cols = ids('fan-col-')
    to = ids('to-')
    ui('click', testID=fan_quotes[1] if len(fan_quotes) > 1 else fan_quotes[0])
    ui('click', testID=to[1])
    ui('focus', testID='composer-input')
    ui('type', text='请只用一句话回答：你同意他的选择吗？')
    time.sleep(0.6)
    shot(f'cp1-p4-quote-{theme}')
    ui('click', testID='quote-clear')
    ui('click', testID=to[1])
    ui('eval', js='(() => { const el=[...document.querySelectorAll("[data-testid=composer-input]")].find(e=>e.getBoundingClientRect().width>0); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set; set.call(el,""); el.dispatchEvent(new Event("input",{bubbles:true})); return true; })()')
    # Page 5: preview of an automatic package.
    ui('click', testID=to[2])
    ui('focus', testID='composer-input')
    ui('type', text='请只用一句话回答：上面两位的做法，你觉得哪个更稳？')
    ui('click', testID='composer-preview')
    must(ui('waitFor', testID='sheet-preview', timeoutMs=20000), 'preview')
    time.sleep(0.8)
    shot(f'cp1-p5-preview-{theme}')
    ui('click', testID='preview-close')
    ui('click', testID=to[2])
    ui('eval', js='(() => { const el=[...document.querySelectorAll("[data-testid=composer-input]")].find(e=>e.getBoundingClientRect().width>0); const set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set; set.call(el,""); el.dispatchEvent(new Event("input",{bubbles:true})); return true; })()')
    # Page 6: the final version card.
    scroll_flow('bottom')
    shot(f'cp1-p6-final-{theme}')
    # Page 11: drawer, participants tab.
    ui('click', testID='room-drawer')
    must(ui('waitFor', testID='drawer', timeoutMs=10000), 'drawer')
    ui('click', testID='drawer-tab-participants')
    time.sleep(0.6)
    shot(f'cp1-p11-drawer-{theme}')
    for tab in ('pins', 'summary', 'usage', 'files'):
        ui('click', testID=f'drawer-tab-{tab}')
        time.sleep(0.4)
        shot(f'cp1-p11-drawer-{tab}-{theme}')
    ui('click', testID='drawer-close')
    # Page 12: finish dialog (not submitted).
    ui('click', testID='room-more')
    time.sleep(0.4)
    ui('click', testID='menu-finish')
    must(ui('waitFor', testID='sheet-finish', timeoutMs=10000), 'finish sheet')
    ui('focus', testID='finish-note')
    ui('type', text='采用 rsync；三家都独立选了它。')
    time.sleep(0.5)
    shot(f'cp1-p12-finish-{theme}')
    ui('click', testID='sheet-finish-close')
    ui('click', testID='room-back')


if __name__ == '__main__':
    room, legacy = sys.argv[1], sys.argv[2]
    themes = ['light', 'dark'] if len(sys.argv) < 4 or sys.argv[3] == 'both' else [sys.argv[3]]
    for t in themes:
        run(t, room, legacy)
    print('ok')
