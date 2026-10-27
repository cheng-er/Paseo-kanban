# 0.3 checkpoint two T53/T58: exact provider notices in the real shell and context-usage rows.
import json
import os
import re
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


def wait(test_id, timeout=30000):
    if not ui('waitFor', testID=test_id, timeoutMs=timeout).get('found'):
        raise RuntimeError(f'not found: {test_id}')


def text(test_id):
    return ui('eval', js=f'(()=>{{const e=[...document.querySelectorAll("[data-testid={test_id}]")].find(x=>x.getBoundingClientRect().width>0);return e?.textContent??null}})()')


def visible(test_id):
    return ui('eval', js=f'!![...document.querySelectorAll("[data-testid={test_id}]")].find(e=>{{const r=e.getBoundingClientRect();return r.width>0&&r.height>0}})')


def open_room():
    ui('click', testID='plugin-sidebar-discussion-room-rooms')
    time.sleep(1)
    if visible('new-room-page'):
        ui('click', testID='new-cancel')
    if visible('room-screen'):
        ui('click', testID='room-back')
    wait('room-list-page')
    ui('click', testID=f'room-row-{ROOM}')
    wait('room-screen')
    time.sleep(1)


open_room()
ui('click', testID='room-drawer')
wait('drawer')
ui('click', testID='drawer-tab-participants')
claude = text('drawer-participant-p1') or ''
codex = text('drawer-participant-p2') or ''
check('T53 资料抽屉 Claude 文案逐字一致', '新会话已关闭用户级说明；守护进程重启后由讨论室重建新会话保持关闭' in claude)
check('T53 资料抽屉 Codex 文案逐字一致', '会加载你的用户级说明（~/.codex/AGENTS.md）' in codex)

ui('click', testID='drawer-tab-usage')
usage = text('context-usage-p1') or ''
check('T58 用量行有 used/max、换新次数与阈值', '/' in usage and re.search(r'已换新 [1-9]\d* 次', usage) and '阈值 50 token' in usage)
for theme in ('light', 'dark'):
    ui('theme', theme=theme)
    time.sleep(.5)
    ui('screenshot', name=f'cp4-context-usage-{theme}')
ui('click', testID='drawer-close')

ui('click', testID='room-more')
time.sleep(.3)
ui('click', testID='menu-relay')
wait('sheet-relay-start')
check('T53 接力 provider 文案逐字一致', text('relay-executor-user-config') == '会加载你的用户级说明（~/.codex/AGENTS.md）')
ui('click', testID='sheet-relay-start-close')

ui('click', testID='room-back')
wait('room-list-page')
ui('click', testID='new-room')
wait('new-room-page')
check('T53 新建房间 Claude 文案逐字一致', text('participant-user-config-claude') == 'Claude：新会话已关闭用户级说明；守护进程重启后由讨论室重建新会话保持关闭')
check('T53 新建房间 Codex 文案逐字一致', text('participant-user-config-codex') == 'Codex：会加载你的用户级说明（~/.codex/AGENTS.md）')
check('T53 新建房间 Kimi 文案逐字一致', text('participant-user-config-kimi') == 'Kimi：会加载你的用户级说明（若 ~/.kimi-code/AGENTS.md 或 ~/.agents/AGENTS.md 存在）')
ui('click', testID='new-cancel')

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
