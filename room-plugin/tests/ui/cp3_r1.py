# 0.3 checkpoint-one r1: W1-W3 and W5 in the real shell harness.
# Output records equality booleans only; it never prints draft or room bodies.
import json
import os
import subprocess
import sys
import time
import urllib.request

sys.stdout.reconfigure(encoding='utf-8')
HERE = os.path.dirname(os.path.abspath(__file__))
REMOTE_ROOT = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
PASEO = r'C:\Program Files\Paseo\resources\bin\paseo.cmd'
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
ROOM = sys.argv[1]
STAGE = sys.argv[2]
ROW = sys.argv[3]
ROOM_TEXT = 'DRAFT-R1-ROOM'
NEW_NAME = 'room-test-r1-new'
NEW_TEXT = 'DRAFT-R1-NEW'
DATA = os.path.join(os.environ['USERPROFILE'], '.paseo', 'discussion-room', 'drafts')
ROOM_DRAFT = os.path.join(DATA, f'{ROOM}.json')
NEW_DRAFT = os.path.join(DATA, 'new-room.json')
MARKER = r'D:\work\_room-test\r1-ui\room-draft-mtime.json'
checks = []


def ui(op, **kw):
    kw['op'] = op
    data = json.dumps(kw, ensure_ascii=True).encode()
    with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}/', data=data), timeout=180) as response:
        out = json.loads(response.read().decode())
    if not out.get('ok'):
        raise RuntimeError(f'{op}: {out.get("error")}')
    return out.get('result')


def check(name, ok):
    checks.append((name, bool(ok)))
    print(('PASS' if ok else 'FAIL') + '  ' + name + f' = {bool(ok)}')


def wait(test_id, timeout=30000):
    if not ui('waitFor', testID=test_id, timeoutMs=timeout).get('found'):
        raise RuntimeError(f'not found: {test_id}')


def visible(test_id):
    return ui('eval', js=f'!![...document.querySelectorAll("[data-testid={test_id}]")].find(e=>{{const r=e.getBoundingClientRect();return r.width>0&&r.height>0}})')


def value(test_id):
    return ui('eval', js=f'(()=>{{const e=[...document.querySelectorAll("[data-testid={test_id}]")].find(x=>x.getBoundingClientRect().width>0);return e?.value??null}})()')


def text(test_id):
    return ui('text', testID=test_id) or ''


def replace(test_id, content):
    ui('focus', testID=test_id)
    ui('key', key='A', modifiers=['control'])
    ui('type', text=content)


def erase(test_id):
    ui('focus', testID=test_id)
    ui('key', key='A', modifiers=['control'])
    ui('key', key='Backspace')


def draft_equals(file, fields):
    try:
        data = json.load(open(file, encoding='utf-8'))
        return all(data.get(key) == expected for key, expected in fields.items())
    except (FileNotFoundError, json.JSONDecodeError):
        return False


def room_draft_equals():
    try:
        data = json.load(open(ROOM_DRAFT, encoding='utf-8'))
        return data.get('composer', {}).get('text') == ROOM_TEXT
    except (FileNotFoundError, json.JSONDecodeError):
        return False


def room_mtime():
    return os.stat(ROOM_DRAFT).st_mtime_ns


def open_room():
    ui('click', testID='plugin-sidebar-discussion-room-rooms')
    time.sleep(1)
    if visible('new-room-page'):
        ui('click', testID='new-cancel')
    if visible('room-screen'):
        ui('click', testID='room-back')
    wait('room-list-page')
    time.sleep(2)
    ui('click', testID=f'room-row-{ROW}')
    wait('room-screen')
    wait('room-flow')


if STAGE == 'before-close':
    baseline = room_mtime()
    open_room()
    time.sleep(3.2)
    check('W1a 打开已有磁盘草稿后输入框相等', value('composer-input') == ROOM_TEXT)
    check('W1a 打开后磁盘内容相等', room_draft_equals())
    check('W1a 打开后没有写盘', room_mtime() == baseline)

    ui('reload')
    time.sleep(3.2)
    check('W1b 第一次网页刷新后输入框相等', value('composer-input') == ROOM_TEXT)
    check('W1b 第一次网页刷新后磁盘不变', room_draft_equals() and room_mtime() == baseline)
    ui('reload')
    time.sleep(3.2)
    check('W1b 第二次网页刷新后输入框相等', value('composer-input') == ROOM_TEXT)
    check('W1b 第二次网页刷新后磁盘不变', room_draft_equals() and room_mtime() == baseline)

    subprocess.run([PASEO, 'plugin', 'reload', 'discussion-room'], cwd=REMOTE_ROOT, check=True, stdout=subprocess.DEVNULL)
    time.sleep(5)
    ui('reload')
    time.sleep(3.2)
    check('W1c 插件重载再网页刷新后输入框相等', value('composer-input') == ROOM_TEXT)
    check('W1c 插件重载再网页刷新后磁盘不变', room_draft_equals() and room_mtime() == baseline)
    json.dump({'mtime': baseline}, open(MARKER, 'w', encoding='utf-8'))
    ui('quit')

elif STAGE == 'after-open':
    baseline = json.load(open(MARKER, encoding='utf-8'))['mtime']
    ui('click', testID='plugin-sidebar-discussion-room-rooms')
    wait('room-screen', 60000)
    time.sleep(3.2)
    check('W1c 关壳再打开后输入框相等', value('composer-input') == ROOM_TEXT)
    check('W1c 关壳再打开后磁盘不变', room_draft_equals() and room_mtime() == baseline)

    # W2 focus: empty remains empty while open; close discards it and reopens at current focus.
    ui('click', testID='room-more')
    time.sleep(.4)
    ui('click', testID='menu-focus')
    wait('sheet-focus')
    erase('focus-text')
    check('W2 焦点删空后为空', value('focus-text') == '')
    ui('type', text='新')
    check('W2 焦点从空输入一字', value('focus-text') == '新')
    ui('click', testID='sheet-focus-close')
    ui('click', testID='room-more')
    time.sleep(.4)
    ui('click', testID='menu-focus')
    wait('sheet-focus')
    check('W2 焦点关闭再开显示当前值', value('focus-text') == '当前焦点')
    ui('click', testID='sheet-focus-close')

    # W2 summary correction.
    ui('click', testID='room-drawer')
    wait('drawer')
    ui('click', testID='drawer-tab-summary')
    ui('click', testID='summary-open')
    wait('sheet-summary')
    ui('click', testID='summary-correct')
    erase('summary-correct-text')
    check('W2 更正摘要删空后为空', value('summary-correct-text') == '')
    ui('type', text='新')
    check('W2 更正摘要从空输入一字', value('summary-correct-text') == '新')
    ui('click', testID='sheet-summary-close')
    ui('click', testID='drawer-close')

    # W2 manual summary.
    ui('click', testID='banner-action-summary_write')
    wait('sheet-summary-write')
    erase('summary-write-text')
    check('W2 手写摘要删空后为空', value('summary-write-text') == '')
    ui('type', text='新')
    check('W2 手写摘要从空输入一字', value('summary-write-text') == '新')
    ui('click', testID='sheet-summary-write-close')

    # W3: cancel keeps the ask-limit draft, while token budget opens at its own defaults.
    ui('click', testID='room-drawer')
    wait('drawer')
    ui('click', testID='drawer-tab-usage')
    ui('click', testID='raise-ask')
    wait('sheet-raise')
    replace('raise-to', '41')
    replace('raise-note', '甲')
    ui('click', testID='sheet-raise-close')
    ui('click', testID='raise-token')
    wait('sheet-raise')
    check('W3 token 表单使用自己的默认上限', value('raise-to') == '800000')
    check('W3 token 表单没有提问表单理由', value('raise-note') == '')
    ui('click', testID='sheet-raise-close')
    ui('click', testID='raise-ask')
    wait('sheet-raise')
    check('W3 提问表单保留自己的上限', value('raise-to') == '41')
    check('W3 提问表单保留自己的理由', value('raise-note') == '甲')
    ui('click', testID='sheet-raise-close')

    # W5: one status sentence for Claude; no user-instruction sentence for Codex.
    ui('click', testID='drawer-tab-participants')
    expected = '守护进程重启后换了新会话，仍未加载用户级说明'
    phrases = ['未加载用户级说明', '这一轮在原会话里答的，加载了用户级说明']
    p1 = text('drawer-participant-p1')
    p2 = text('drawer-participant-p2')
    check('W5 Claude 只显示换会话说明', expected in p1 and p1.count('用户级说明') == 1)
    check('W5 Codex 不显示三种开关说明', all(phrase not in p2 for phrase in phrases))
    ui('theme', theme='light')
    ui('screenshot', name='cp3-r1-w5-light')
    ui('theme', theme='dark')
    ui('screenshot', name='cp3-r1-w5-dark')
    ui('theme', theme='light')
    ui('click', testID='drawer-close')

    # W1d: a half-filled new-room form survives two refreshes without another disk write.
    ui('click', testID='room-back')
    wait('room-list-page')
    ui('click', testID='new-room')
    wait('new-room-page')
    replace('field-short', NEW_NAME)
    replace('field-text', NEW_TEXT)
    time.sleep(1.5)
    new_baseline = os.stat(NEW_DRAFT).st_mtime_ns
    check('W1d 新建表单已写入测试文字', draft_equals(NEW_DRAFT, {'shortName': NEW_NAME, 'text': NEW_TEXT}))
    ui('reload')
    time.sleep(3.2)
    check('W1d 第一次刷新输入框相等', value('field-short') == NEW_NAME and value('field-text') == NEW_TEXT)
    check('W1d 第一次刷新磁盘不变', draft_equals(NEW_DRAFT, {'shortName': NEW_NAME, 'text': NEW_TEXT}) and os.stat(NEW_DRAFT).st_mtime_ns == new_baseline)
    ui('reload')
    time.sleep(3.2)
    check('W1d 第二次刷新输入框相等', value('field-short') == NEW_NAME and value('field-text') == NEW_TEXT)
    check('W1d 第二次刷新磁盘不变', draft_equals(NEW_DRAFT, {'shortName': NEW_NAME, 'text': NEW_TEXT}) and os.stat(NEW_DRAFT).st_mtime_ns == new_baseline)

else:
    raise RuntimeError('stage must be before-close or after-open')

failed = sum(not ok for _, ok in checks)
print(json.dumps({'stage': STAGE, 'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
