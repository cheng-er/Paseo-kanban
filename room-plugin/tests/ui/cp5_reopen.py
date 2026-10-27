# 0.4 T75: real shell closed-room entry, exact confirmation copy, and active state after reopen.
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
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


def visible(test_id):
    return ui('eval', js=f'!![...document.querySelectorAll("[data-testid={test_id}]")].find(e=>{{const r=e.getBoundingClientRect();return r.width>0&&r.height>0}})')


def wait(test_id, timeout=30000):
    if not ui('waitFor', testID=test_id, timeoutMs=timeout).get('found'):
        raise RuntimeError(f'not found: {test_id}')


ui('click', testID='plugin-sidebar-discussion-room-rooms')
time.sleep(1)
if visible('room-screen'):
    ui('click', testID='room-back')
wait('room-list-page')
time.sleep(2)
ui('clickText', text='已结束')
time.sleep(1)
ui('click', testID=f'room-row-{ROOM}')
wait('room-screen')
check('T75 已结束页有继续讨论按钮', visible('room-reopen'))
ui('click', testID='room-more')
time.sleep(.4)
check('T75 更多菜单有同名项', visible('menu-reopen'))
ui('click', testID='menu-reopen')
wait('sheet-reopen')
sheet = ui('text', testID='sheet-reopen')
copy = ['会重新占用各参与者的会话', '提问次数、token 与换新次数不清零', '下次结束时结论会重新生成，项目里那份没改过就覆盖、改过就另存']
check('T75 确认表三句逐字一致', all(x in sheet for x in copy))
ui('theme', theme='light')
ui('screenshot', name='cp5-t75-light')
ui('focus', testID='reopen-note')
ui('type', text='界面续接')
ui('click', testID='reopen-submit')
time.sleep(3)
check('T75 续接后结束行消失', not visible('closed-line'))
check('T75 续接后回到可讨论界面', visible('composer-input'))
body = ui('text', selector='body')
check('T75 时间线显示续接事件', '房间已续接 · 界面续接' in body)

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
