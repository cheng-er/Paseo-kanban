# 0.7.1-r4 real-shell evidence (T239/R161): a dedicated room goes through
# finish -> reopen -> new message -> finish again, every step via real UI
# forms/buttons. Record/file checks are read-only inspections only.
# Harness running, then:  python room-plugin/tests/ui/cp71_r4.py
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


def goto_list():
    if wait_vis('room-list-page', 8000):
        return
    if tid('new-room-page'):
        ui('click', testID='new-cancel')
    elif tid('room-screen'):
        ui('click', testID='room-back')
    if not wait_vis('room-list-page', 15000):
        raise RuntimeError('room list not found')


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


# ================================================================ plugin sidebar -> new-room form
if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
    ui('reload')
    if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
        raise RuntimeError('plugin sidebar never appeared')
ui('click', testID='plugin-sidebar-discussion-room-rooms')
time.sleep(1.5)
ui('theme', theme='light')

goto_list()
ui('click', testID='new-room')
check('新建表单打开', wait_vis('new-room-page', 15000))
time.sleep(.5)
if tid('draft-conflict-discard'):
    ui('click', testID='draft-conflict-discard')
    time.sleep(.8)

ui('click', testID='field-project-select')
time.sleep(1)
check('项目弹层打开', bool(testids_with_prefix('menu-')))
ui('click', testID='menu-project-other')
check('其他目录输入框出现', wait_vis('field-project', 8000))
set_field('field-project', PROJECT)
set_field('field-short', ROOM)

# participants: exactly one Claude chip + one Codex chip, nothing else
time.sleep(.5)
chips = [c for c in testids_with_prefix('participant-') if 'user-config' not in c]
print('      participant chips:', chips, flush=True)
claude_chip = next((c for c in chips if c.startswith('participant-claude')), None)
codex_chip = next((c for c in chips if c.startswith('participant-codex')), None)
check('表单里有 Claude 和 Codex 选项', bool(claude_chip and codex_chip))
want = {claude_chip, codex_chip}


def selected():
    return ui('eval', js='[...document.querySelectorAll("[data-testid^=participant-]")].filter(e => e.getBoundingClientRect().width > 0 && !e.getAttribute("data-testid").includes("user-config") && e.getAttribute("aria-checked") === "true").map(e => e.getAttribute("data-testid"))') or []


for _ in range(10):
    cur = set(selected())
    if cur == want:
        break
    target = next(iter(cur - want), None) or next(iter(want - cur))
    ui('click', testID=target)
    time.sleep(.7)
check('参与者恰为一家 Claude + 一家 Codex', set(selected()) == want)

# A persisted draft can restore toAll=false with an empty recipient list — pick 全部参与者
# explicitly (it addresses exactly the two selected chips), then read it back.
ui('click', testID='field-to-all')
time.sleep(.6)
to_all = ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=field-to-all]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.getAttribute("aria-checked") === "true" : null; })()')
check('第一句话发给全部参与者', to_all is True)
shot('r4-01-newroom-form-light')

set_field('field-text', 'room-test r4 ui cycle1: please reply with the single word r4-ack and nothing else.')
# Draft-backed fields update asynchronously — confirm the text actually landed before judging.
for _ in range(8):
    val = ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=field-text]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.value : null; })()')
    if val and 'r4-ack' in val:
        break
    set_field('field-text', 'room-test r4 ui cycle1: please reply with the single word r4-ack and nothing else.')
    time.sleep(.8)
note = ui('text', testID='form-note', max=300) or ''
print('      form-note:', note, flush=True)
check('表单校验通过（可创建）', '还要' not in note)
ui('click', testID='create-room')
check('房间创建进入房页', wait_vis('room-screen', 40000))
shot('r4-02-room-created-light')

# ================================================================ cycle 1: opening answers, then finish
check('cycle1 两家开场回答完成', wait_record(lambda: participant_answers() >= 2))
shot('r4-03-cycle1-answers-light')

ui('click', testID='room-more')
time.sleep(.8)
ui('click', testID='menu-finish')
check('结束表单弹出', wait_vis('sheet-finish', 10000))
set_field('finish-note', 'r4-cycle1-final')
if tid('finish-summary'):
    ui('click', testID='finish-summary')
    time.sleep(.4)
    print('      finish-summary ticked (exercises the close-time recorder summary path)', flush=True)
shot('r4-04-finish1-sheet-light')
if tid('finish-end-relay'):
    ui('click', testID='finish-end-relay')
    time.sleep(.5)
ui('click', testID='finish-submit')
check('cycle1 房间显示已结束', ui('waitText', text='已结束', timeoutMs=240000).get('found'))
time.sleep(1)
shot('r4-05-cycle1-closed-light')

check('cycle1 room_closed 落记录', wait_record(lambda: count_event('room_closed') == 1, 60000))
check('cycle1 结论产物 v1 落记录', wait_record(lambda: count_event('artifact_written', lambda e: e.get('kind') == 'conclusion' and e.get('version') == 1) == 1, 60000))
v1_paths = [e.get('artifacts', [{}])[0].get('path') for e in record_events() if e.get('event') == 'artifact_written' and e.get('kind') == 'conclusion' and e.get('version') == 1]
v1_snapshot = None
if v1_paths and v1_paths[0] and os.path.exists(v1_paths[0]):
    v1_snapshot = open(v1_paths[0], encoding='utf-8').read()
    open(os.path.join(SHOTS, 'conclusion-v1.md'), 'w', encoding='utf-8').write(v1_snapshot)
check('结论 v1 快照留存', bool(v1_snapshot))

# ================================================================ reopen via the real button + sheet
check('继续讨论按钮出现', wait_vis('room-reopen', 15000))
shot('r4-06-reopen-button-light')
ui('click', testID='room-reopen')
check('续接表单弹出', wait_vis('sheet-reopen', 10000))
set_field('reopen-note', 'r4 reopen: continue for cycle2')
shot('r4-07-reopen-sheet-light')
ui('click', testID='reopen-submit')
check('续接回到讨论（输入框可用）', wait_enabled('composer-send', 120000) or wait_vis('composer-input', 30000))
time.sleep(1)
shot('r4-08-reopened-light')
check('room_reopened 落记录', wait_record(lambda: count_event('room_reopened') == 1, 60000))

# ================================================================ cycle 2: new message, answers, finish again
# After a reopen the composer recipient list comes back empty — pick both chips explicitly.
for chip in testids_with_prefix('to-'):
    on = ui('eval', js=f'(() => {{ const el = [...document.querySelectorAll("[data-testid={chip}]")].find(e => e.getBoundingClientRect().width > 0); return el ? el.getAttribute("aria-checked") === "true" : null; }})()')
    if on is not True:
        ui('click', testID=chip)
        time.sleep(.5)
to_now = ui('eval', js='[...document.querySelectorAll("[data-testid^=to-]")].filter(e => e.getBoundingClientRect().width > 0 && e.getAttribute("aria-checked") === "true").map(e => e.getAttribute("data-testid"))') or []
print('      cycle2 recipients:', to_now, flush=True)
check('cycle2 收件人两家都选中', len(to_now) >= 2)
set_field('composer-input', 'r4-cycle2: please reply with the single word r4-ack2 and nothing else.')
check('发送按钮可用', wait_enabled('composer-send', 60000))
ui('click', testID='composer-send')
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
