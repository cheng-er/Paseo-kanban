# Focused re-check of the T326 reuse label: a room whose task closed must offer
# 「沿用派活 1 的会话」 when the executor sheet is reopened with the same pick.
# task_start clears the composer draft (impl.on too), so impl mode is re-entered first.
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.normpath(os.path.join(HERE, '..', '..'))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
LIVE_DIR = 'D:\\work\\_room-test\\cp2-live'
ROOM = 'live08d-reuse'
checks = []


def ui(op, win=1, **kw):
    kw['op'] = op
    if win != 1:
        kw['win'] = win
    data = json.dumps(kw, ensure_ascii=True).encode()
    with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{PORT}/', data=data), timeout=180) as response:
        out = json.loads(response.read().decode())
    if not out.get('ok'):
        raise RuntimeError(f'{op}: {out.get("error")}')
    return out.get('result')


def check(name, value):
    checks.append((name, bool(value)))
    print(('PASS' if value else 'FAIL') + '  ' + name, flush=True)


def vis(sel, win=1):
    return ui('eval', win=win, js=f'!![...document.querySelectorAll({json.dumps(sel)})].find(e => {{ const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }})')


def tid(test_id, win=1):
    return vis(f'[data-testid="{test_id}"]', win)


def wait_vis(test_id, timeout=10000, win=1):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if tid(test_id, win):
            return True
        time.sleep(.4)
    return False


def sheet_text(tid_, win=1):
    return ui('eval', win=win, js=f'(() => {{ const e = [...document.querySelectorAll("[data-testid={tid_}]")].find(e=>e.getBoundingClientRect().width>0); return e ? e.innerText : null; }})()')


def fill(test_id, text, win=1):
    r = ui('fill', win=win, testID=test_id, text=text)
    if not r.get('filled'):
        raise RuntimeError(f'fill {test_id}: {r}')


def rpc(method, payload=None):
    args = ['node', os.path.join(PLUGIN, 'tools', 'room-rpc.mjs'), method]
    if payload is not None:
        args.append(json.dumps(payload))
    out = subprocess.run(args, cwd=PLUGIN, capture_output=True, timeout=90)
    if out.returncode != 0:
        raise RuntimeError(f'{method} failed: {out.stderr.decode("utf8", "replace")[:400]}')
    return json.loads(out.stdout.decode())


def room_id_of(short):
    for r in rpc('room.list').get('rooms', []):
        if r.get('shortName') == short:
            return r['roomId']
    return None


def view_of(short):
    rid = room_id_of(short)
    return rpc('room.get', {'roomId': rid}).get('view') if rid else None


def wait_view(short, pred, timeout_ms, desc):
    deadline = time.time() + timeout_ms / 1000
    while time.time() < deadline:
        try:
            v = view_of(short)
            if v and pred(v):
                return v
        except Exception:
            pass
        time.sleep(4)
    print(f'      timeout waiting: {desc}', flush=True)
    return None


def create_room(win=1):
    ui('click', win=win, testID='create-room')
    time.sleep(1.5)
    if tid('draft-conflict', win):
        ui('click', win=win, testID='draft-conflict-overwrite')
        time.sleep(.8)
        ui('click', win=win, testID='create-room')
    return wait_vis('room-screen', 30000, win)


# ---- setup: land on the new-room form with a fresh draft ----
subprocess.run(['node', os.path.join(PLUGIN, 'tools', 'draft-clear.mjs')], cwd=PLUGIN, capture_output=True, timeout=30)
if not wait_vis('plugin-sidebar-discussion-room-rooms', 30000):
    ui('reload')
    wait_vis('plugin-sidebar-discussion-room-rooms', 30000)
ui('click', testID='plugin-sidebar-discussion-room-rooms')
time.sleep(1.5)
if not wait_vis('room-list-page', 15000) and tid('room-screen'):
    ui('click', testID='room-back')
    wait_vis('room-list-page', 15000)
ui('click', testID='new-room')
wait_vis('new-room-page', 8000)
ui('click', testID='field-project-select')
time.sleep(.8)
ui('click', testID='menu-project-other')
time.sleep(.6)
fill('field-project', LIVE_DIR)
fill('field-short', ROOM)
fill('field-text', '各自只回复一个字：好')
time.sleep(.8)
check('reuse 建房进入房间页', create_room())
# wait for the opening batch so the room is fully started before dispatching
v = wait_view(ROOM, lambda x: any(i['type'] == 'host' and i.get('batch') and i['batch']['recipients'] and all(r.get('reply') for r in i['batch']['recipients']) for i in x['timeline']), 360_000, '两家回答')
check('reuse 两家都回答', bool(v))

# dispatch: codex executor, thinking high — same pick T326 uses
ui('click', testID='composer-flow-impl')
wait_vis('composer-implrow', 5000)
ui('click', testID='impl-executor')
wait_vis('exec-cfg-sheet', 8000)
ui('click', testID='exec-cfg-sheet-prov-codex')
time.sleep(.8)
wait_vis('exec-cfg-sheet-thinking-high', 20000)
ui('click', testID='exec-cfg-sheet-thinking-high')
time.sleep(.4)
ui('click', testID='exec-cfg-sheet-done')
time.sleep(.8)
fill('composer-input', '把项目目录里 版本.txt 的数字加 1，其他都不要动。')
ui('click', testID='composer-dispatch')
v = wait_view(ROOM, lambda x: any(t.get('closedLabel') for t in x.get('tasks', [])), 720_000, '派活 1 收束')
check('reuse 派活 1 收束', bool(v))

# task_start cleared the composer draft — re-enter impl, then reopen the executor sheet
if not tid('composer-implrow'):
    ui('click', testID='composer-flow-impl')
    wait_vis('composer-implrow', 5000)
ui('click', testID='impl-executor')
sheet_open = wait_vis('exec-cfg-sheet', 8000)
if not sheet_open:
    ui('click', testID='impl-executor')
    sheet_open = wait_vis('exec-cfg-sheet', 8000)
reuse_lbl = sheet_text('exec-cfg-sheet-session-reuse') or ''
check('reuse 第二次派活显示「沿用派活 1 的会话」', '沿用派活 1 的会话' in reuse_lbl)
if '沿用派活 1 的会话' not in reuse_lbl:
    dbg = (view_of(ROOM).get('taskStart') or {}).get('reusable')
    print(f'      reuse debug: sheet_open={sheet_open} implrow={tid("composer-implrow")} executor={tid("impl-executor")} '
          f'reuse_lbl={reuse_lbl!r} reusable={json.dumps(dbg, ensure_ascii=False)}', flush=True)

# abandon the scratch room, keeping sessions for the cleanup below
ui('key', key='Escape')
time.sleep(.5)
try:
    rid = room_id_of(ROOM)
    if rid:
        rpc('room.act', {'roomId': rid, 'action': 'abandon', 'payload': {'sessions': 'keep'}, 'requestId': 'reuse-abandon'})
        print('      scratch room abandoned', flush=True)
except Exception as ex:
    print(f'      abandon failed: {ex}', flush=True)
try:
    vv = view_of(ROOM)
    ids = {p['agentId'] for p in (vv or {}).get('participants', []) if p.get('agentId')}
    for p in (vv or {}).get('executors') or []:
        if p.get('agentId'):
            ids.add(p['agentId'])
    cli = r'C:\Program Files\Paseo\resources\bin\paseo.cmd'
    for aid in sorted(ids):
        subprocess.run(['cmd.exe', '/d', '/s', 'c', f'"{cli}" delete {aid}'], capture_output=True, timeout=120)
    print(f'      cleanup: deleted {len(ids)} test sessions', flush=True)
except Exception as ex:
    print(f'      cleanup failed: {ex}', flush=True)

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
