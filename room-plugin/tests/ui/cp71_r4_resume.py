# 0.7.1-r4 continuation (T239): the first driver completed cycle1 + reopen; its composer-send
# stalled because a reopened room restores an empty recipient list. This resumes from that exact
# state: pick both recipients, send the cycle-2 message, finish again, assert the record.
import glob
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.7.1', 'r4')
checks = []
ROOM = 'room-test-071-r4-ui'
PROJECT = r'D:\work\_room-test\r4-ui\project'
RECORD_GLOB = os.path.join(os.environ['USERPROFILE'], '.paseo', 'discussion-room', 'records', '*-' + ROOM, 'room.jsonl')
EXPORT_GLOB = os.path.join(PROJECT, '输出', '讨论室', '*-' + ROOM)


def ui(op, **kw):
    kw['op'] = op
    data = json.dumps(kw, ensure_ascii=True).encode()
    with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}/', data=data), timeout=240) as response:
        out = json.loads(response.read().decode())
    if not out.get('ok'):
        raise RuntimeError(f'{op}: {out.get("error")}')
    return out.get('result')


def check(name, value):
    checks.append((name, bool(value)))
    print(('PASS' if value else 'FAIL') + '  ' + name, flush=True)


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


def enabled(test_id):
    return ui('eval', js=f'(() => {{ const el = [...document.querySelectorAll("[data-testid={test_id}]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.getAttribute("aria-disabled") !== "true" : null; }})()')


def wait_enabled(test_id, timeout=150000):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if enabled(test_id):
            return True
        time.sleep(.8)
    return False


def shot(name):
    r = ui('screenshot', name=name, dir=SHOTS)
    print(f'      screenshot {os.path.basename(r.get("file"))}', flush=True)


def set_field(test_id, text):
    ui('focus', testID=test_id)
    ui('eval', js=f'(() => {{ const el = [...document.querySelectorAll("[data-testid={test_id}]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return null; const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement : window.HTMLInputElement; const setter = Object.getOwnPropertyDescriptor(proto.prototype, "value").set; setter.call(el, ""); el.dispatchEvent(new Event("input", {{ bubbles: true }})); return true; }})()')
    ui('type', text=text)
    time.sleep(.5)


def testids_with_prefix(prefix):
    return ui('eval', js=f'[...document.querySelectorAll("[data-testid^={prefix}]")].filter(e => e.getBoundingClientRect().width > 0).map(e => e.getAttribute("data-testid"))') or []


def record_events():
    files = glob.glob(RECORD_GLOB)
    if not files:
        return []
    latest = max(files, key=os.path.getmtime)
    out = []
    for line in open(latest, encoding='utf-8').read().strip().split('\n'):
        if line.strip():
            out.append(json.loads(line))
    return out


def count_event(name, extra=None):
    return sum(1 for e in record_events() if e.get('event') == name and (extra is None or extra(e)))


def reopen_seq():
    return next((e['seq'] for e in record_events() if e.get('event') == 'room_reopened'), 0)


def participant_answers(min_seq=0):
    return count_event('turn_completed', lambda e: e.get('participant_id') != 'recorder' and e.get('seq', 0) > min_seq)


def wait_record(pred, timeout=300000, label='record condition'):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if pred():
            return True
        time.sleep(2)
    return False


# Resume: the reopened room page must be on screen already.
check('房间页在屏（续跑起点）', wait_vis('room-screen', 15000))

for chip in testids_with_prefix('to-'):
    on = ui('eval', js=f'(() => {{ const el = [...document.querySelectorAll("[data-testid={chip}]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.getAttribute("aria-checked") === "true" : null; }})()')
    if on is not True:
        ui('click', testID=chip)
        time.sleep(.5)
to_now = ui('eval', js='[...document.querySelectorAll("[data-testid^=to-]")].filter(e => e.getBoundingClientRect().width > 0 && e.getAttribute("aria-checked") === "true").map(e => e.getAttribute("data-testid"))') or []
print('      cycle2 recipients:', to_now, flush=True)
check('cycle2 收件人两家都选中', len(to_now) >= 2)

val = ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.value : null; })()') or ''
if 'r4-ack2' not in val:
    set_field('composer-input', 'r4-cycle2: please reply with the single word r4-ack2 and nothing else.')
check('发送按钮可用', wait_enabled('composer-send', 60000))
ui('click', testID='composer-send')
check('cycle2 消息落记录', wait_record(lambda: count_event('host_message', lambda e: e.get('seq', 0) > reopen_seq()) >= 1, 60000))
check('cycle2 两家回答完成', wait_record(lambda: participant_answers(reopen_seq()) >= 2))
time.sleep(1)
shot('r4-09-cycle2-answers-light')

ui('click', testID='room-more')
time.sleep(.8)
ui('click', testID='menu-finish')
check('第二次结束表单弹出', wait_vis('sheet-finish', 10000))
set_field('finish-note', 'r4-cycle2-final')
shot('r4-10-finish2-sheet-light')
if tid('finish-end-relay'):
    ui('click', testID='finish-end-relay')
    time.sleep(.5)
ui('click', testID='finish-submit')
check('cycle2 房间显示已结束', ui('waitText', text='已结束', timeoutMs=240000).get('found'))
time.sleep(1)
shot('r4-11-cycle2-closed-light')

# ================================================================ record + artifact assertions (read-only)
evs = record_events()
check('恰好一次 room_reopened', sum(1 for e in evs if e.get('event') == 'room_reopened') == 1)
check('恰好两次 room_closed', sum(1 for e in evs if e.get('event') == 'room_closed') == 2)
versions = sorted(e.get('version') for e in evs if e.get('event') == 'artifact_written' and e.get('kind') == 'conclusion')
check('结论产物版本 [1,2]', versions == [1, 2])
v1_snapshot_path = os.path.join(SHOTS, 'conclusion-v1.md')
v1_snapshot = open(v1_snapshot_path, encoding='utf-8').read() if os.path.exists(v1_snapshot_path) else None
v2_paths = [e.get('artifacts', [{}])[0].get('path') for e in evs if e.get('event') == 'artifact_written' and e.get('kind') == 'conclusion' and e.get('version') == 2]
v2_text = None
if v2_paths and v2_paths[0] and os.path.exists(v2_paths[0]):
    v2_text = open(v2_paths[0], encoding='utf-8').read()
    open(os.path.join(SHOTS, 'conclusion-v2.md'), 'w', encoding='utf-8').write(v2_text)
check('结论 v2 与 v1 不同（新一轮内容）', bool(v2_text) and v2_text != v1_snapshot)
check('v2 结语在结论中', bool(v2_text) and 'r4-cycle2-final' in v2_text)

exported = [e for e in evs if e.get('event') == 'conclusion_exported']
export_paths = [e.get('path') for e in exported if e.get('path')]
export_files = glob.glob(os.path.join(EXPORT_GLOB, '*.md'))
check('项目侧导出文件存在', bool(export_paths and all(os.path.exists(p) for p in export_paths)) or bool(export_files))
export_now = None
for p in export_paths or []:
    if os.path.exists(p):
        export_now = open(p, encoding='utf-8').read()
if export_now is None and export_files:
    export_now = open(max(export_files, key=os.path.getmtime), encoding='utf-8').read()
check('当前导出对应 v2 内容', bool(export_now) and 'r4-cycle2-final' in export_now)
check('当前导出不是 v1 快照', bool(export_now) and export_now != v1_snapshot)

ui('theme', theme='dark')
time.sleep(1)
shot('r4-12-cycle2-closed-dark')

ui('quit')
failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False), flush=True)
sys.exit(1 if failed else 0)
