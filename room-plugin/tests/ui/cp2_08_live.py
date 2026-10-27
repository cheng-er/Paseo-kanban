# 0.8 checkpoint two live cases: T322, T323, T325 (two windows), T326, T328.
# Creates real rooms with real Claude/Codex sessions — each run takes several minutes.
# Prereqs: plugin deployed + reloaded; harness running; D:\work\_room-test\cp2-live exists
# (the driver creates it). Run: python room-plugin/tests/ui/cp2_08_live.py
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.normpath(os.path.join(HERE, '..', '..'))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.8', 'cp2')
checks = []
LIVE_DIR = 'D:\\work\\_room-test\\cp2-live'
ROOM = 'live08d'
ROOM_KEEP = 'live08d-keep'
ROOM_RESTORE = 'live08d-restore'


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
    return ui('eval', win=win, js=f'!![...document.querySelectorAll({json.dumps(sel)})].find(e => {{ const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden"; }})')


def tid(test_id, win=1):
    return vis(f'[data-testid="{test_id}"]', win)


def wait_vis(test_id, timeout=10000, win=1):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        if tid(test_id, win):
            return True
        time.sleep(.4)
    return False


def wait_text(text, timeout=15000, win=1):
    return ui('waitText', win=win, text=text, timeoutMs=timeout).get('found')


def wait_menu(timeout=8000, win=1):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        items = ui('eval', win=win, js='[...document.querySelectorAll("[data-testid^=menu-]")].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute("data-testid")).filter(t=>t!=="menu-button")')
        if items:
            return items
        time.sleep(.3)
    return []


def sheet_text(tid_, win=1):
    return ui('eval', win=win, js=f'(() => {{ const e = [...document.querySelectorAll("[data-testid={tid_}]")].find(e=>e.getBoundingClientRect().width>0); return e ? e.innerText : null; }})()')


def shot(name, win=1):
    r = ui('screenshot', win=win, name=name, dir=SHOTS)
    print(f'      screenshot {os.path.basename(r.get("file"))}', flush=True)


def rpc(method, payload=None):
    args = ['node', os.path.join(PLUGIN, 'tools', 'room-rpc.mjs'), method]
    if payload is not None:
        args.append(json.dumps(payload))
    out = subprocess.run(args, cwd=PLUGIN, capture_output=True, timeout=90)
    if out.returncode != 0:
        raise RuntimeError(f'{method} failed: {out.stderr.decode("utf8", "replace")[:400]}')
    return json.loads(out.stdout.decode())


def agents_check(ids):
    out = subprocess.run(['node', os.path.join(PLUGIN, 'tools', 'agents-check.mjs'), json.dumps(ids)],
                         cwd=PLUGIN, capture_output=True, timeout=60)
    return [json.loads(l) for l in out.stdout.decode().splitlines() if l.strip()]


def room_id_of(short):
    for r in rpc('room.list').get('rooms', []):
        if r.get('shortName') == short:
            return r['roomId']
    return None


def view_of(short):
    rid = room_id_of(short)
    return rpc('room.get', {'roomId': rid}).get('view') if rid else None


def record_events(v):
    try:
        with open(os.path.join(v['recordDir'], 'room.jsonl'), encoding='utf-8') as f:
            return [json.loads(l) for l in f if l.strip()]
    except OSError:
        return []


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


def wait_event(short, name, timeout_ms, desc):
    """The record tails land after the view flips — e.g. room_closed is followed by an
    async sessions_archived. Poll the record file until the event shows up."""
    deadline = time.time() + timeout_ms / 1000
    while time.time() < deadline:
        try:
            v = view_of(short)
            if v:
                hits = [e for e in record_events(v) if e.get('event') == name]
                if hits:
                    return hits
        except Exception:
            pass
        time.sleep(3)
    print(f'      timeout waiting: {desc}', flush=True)
    return []


def fill(test_id, text, win=1):
    """Deterministic field write (harness fill op): native setter + input event."""
    r = ui('fill', win=win, testID=test_id, text=text)
    if not r.get('filled'):
        raise RuntimeError(f'fill {test_id}: {r}')


def create_room(win=1):
    """Submit the new-room form; resolve a stale-draft conflict if one shows up."""
    ui('click', win=win, testID='create-room')
    time.sleep(1.5)
    if tid('draft-conflict', win):
        ui('click', win=win, testID='draft-conflict-overwrite')
        time.sleep(.8)
        ui('click', win=win, testID='create-room')
    return wait_vis('room-screen', 30000, win)


def open_room(name, tab=None, win=1):
    if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000, win):
        ui('reload', win=win)
        if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000, win):
            raise RuntimeError('plugin sidebar never appeared')
    ui('click', win=win, testID='plugin-sidebar-discussion-room-rooms')
    time.sleep(1.5)
    if not wait_vis('room-list-page', 10000, win):
        if tid('new-room-page', win):
            ui('click', win=win, testID='new-cancel')
        elif tid('room-screen', win):
            ui('click', win=win, testID='room-back')
        if not wait_vis('room-list-page', 15000, win):
            raise RuntimeError('room list not found')
    if tab:
        ui('click', win=win, testID=f'room-tabs-{tab}')
        time.sleep(.8)
    for _ in range(4):
        ui('click', win=win, testID=f'room-row-{name}')
        if wait_vis('room-screen', 8000, win):
            break
        time.sleep(1)
    else:
        raise RuntimeError(f'{name} room screen not found')
    time.sleep(1)


def back_to_list(win=1):
    for _ in range(3):
        ui('click', win=win, testID='room-back')
        if wait_vis('room-list-page', 4000, win):
            time.sleep(.5)
            return
        ui('key', win=win, key='Escape')
        time.sleep(.4)
    raise RuntimeError('back_to_list failed')


def fill_room_form(short, first):
    ui('click', testID='field-project-select')
    time.sleep(.8)
    ui('click', testID='menu-project-other')
    time.sleep(.6)
    fill('field-project', LIVE_DIR)
    fill('field-short', short)
    fill('field-text', first)


def new_room(short, first):
    if not wait_vis('room-list-page', 10000):
        raise RuntimeError('room list not found')
    ui('click', testID='new-room')
    wait_vis('new-room-page', 8000)
    fill_room_form(short, first)


def all_agent_ids(short):
    vv = view_of(short)
    if not vv:
        return set()
    ids = {p['agentId'] for p in vv.get('participants', []) if p.get('agentId')}
    rec = (vv.get('recorder') or {}).get('agentId')
    if rec:
        ids.add(rec)
    for p in vv.get('executors') or []:
        if p.get('agentId'):
            ids.add(p['agentId'])
    for e in record_events(vv):
        if e.get('event') in ('participant_created', 'participant_rebuilt'):
            ids.update(x for x in (e.get('agent_id'), e.get('old_agent_id')) if x)
        if e.get('event') == 'sessions_archived':
            ids.update(e.get('agent_ids') or [])
    return ids


# ---------------- setup: project dir + clean draft + sidebar ----------------
os.makedirs(LIVE_DIR, exist_ok=True)
with open(os.path.join(LIVE_DIR, '版本.txt'), 'w', encoding='utf-8') as f:
    f.write('1\n')
subprocess.run(['node', os.path.join(PLUGIN, 'tools', 'draft-clear.mjs')], cwd=PLUGIN, capture_output=True, timeout=30)
# Reload after the draft reset: if a restored route had already mounted the new-room page,
# it would hold an older base version and raise a draft conflict on create.
ui('reload')
time.sleep(3)
ui('theme', theme='light')
time.sleep(.5)

# ================================================================ T322: real room with a picked thinking
if not wait_vis('plugin-sidebar-discussion-room-rooms', 30000):
    ui('reload')
    wait_vis('plugin-sidebar-discussion-room-rooms', 30000)
ui('click', testID='plugin-sidebar-discussion-room-rooms')
time.sleep(1.5)
if not wait_vis('room-list-page', 15000) and tid('room-screen'):
    ui('click', testID='room-back')
    wait_vis('room-list-page', 15000)
ui('click', testID='new-room')
check('T322 新建讨论页', wait_vis('new-room-page', 8000))
ui('click', testID='prow-1-edit')
wait_vis('new-cfg-sheet', 8000)
# the model list loads async — the thinking Seg only renders once it arrives
wait_vis('new-cfg-sheet-thinking-low', 20000)
th = ui('eval', js='[...document.querySelectorAll("[data-testid^=new-cfg-sheet-thinking-]")].map(e=>e.getAttribute("data-testid"))') or []
check('T322 Codex 行小窗有思考强度选项', 'new-cfg-sheet-thinking-low' in th)
ui('click', testID='new-cfg-sheet-thinking-low')
time.sleep(.4)
ui('click', testID='new-cfg-sheet-done')
time.sleep(.8)
cfg1 = sheet_text('prow-1-cfg') or ''
check('T322 行摘要显示思考 低', '低' in cfg1)
fill_room_form(ROOM, '各自只回复一个字：好')
time.sleep(.8)
shot('50-t322-form')
check('T322 建房进入房间页', create_room())
# both answers land inside the question card (batch.recipients[].reply), not as top-level items
v = wait_view(ROOM, lambda x: any(i['type'] == 'host' and i.get('batch') and i['batch']['recipients'] and all(r.get('reply') for r in i['batch']['recipients']) for i in x['timeline']), 360_000, '两家回答')
check('T322 两家都回答', bool(v))
if v:
    ev_created = [e for e in record_events(v) if e.get('event') == 'participant_created' and e.get('participant_id') == 'p2']
    check('T322 participant_created 记录 thinking=low', bool(ev_created) and ev_created[-1].get('thinking') == 'low')
    p2 = next((p for p in v['participants'] if p['id'] == 'p2'), None)
    applied = ((p2 or {}).get('config') or {}).get('applied') or {}
    check('T322 p2 已应用配置 thinking=low', applied.get('thinking') == 'low')
    chip = sheet_text('who-p2') or ''
    check('T322 顶栏 Codex 格带强度', '低' in chip)
    if p2 and p2.get('agentId'):
        agents = agents_check([p2['agentId']])
        check('T322 Paseo 会话信息 thinkingOptionId=low', bool(agents) and agents[0].get('thinkingOptionId') == 'low')
shot('51-t322-room')

# ================================================================ T323: mid-room config change
ui('click', testID='who-p1')
time.sleep(.8)
wait_menu()
ui('click', testID='menu-cfg')
check('T323 房间内配置小窗打开', wait_vis('cfg-sheet-room', 8000))
wait_vis('cfg-sheet-room-thinking-low', 20000)   # thinking Seg renders after the model list arrives
ui('click', testID='cfg-sheet-room-thinking-low')
time.sleep(.4)
ui('click', testID='cfg-sheet-room-done')
time.sleep(1.2)
check('T323 改配置系统行出现', wait_text('下一次提问起生效', 10000))
# ask p1 alone; its reply carries the new tag
fill('composer-input', '只回复两个字：收到')
ui('click', testID='to-p1')   # chips start off — select Claude alone
time.sleep(.5)
ui('click', testID='composer-send')
v = wait_view(ROOM, lambda x: any(i['type'] == 'reply' and i['reply']['participantId'] == 'p1' and i['seq'] > 0 and (i['reply'].get('config') or {}).get('thinking') == 'low' for i in x['timeline']), 360_000, '新配置的回复')
check('T323 下一问照常回答且回复旁是新配置（思考 低）', bool(v))
applied = [e for e in record_events(v or view_of(ROOM)) if e.get('event') == 'participant_config_applied']
check('T323 applied 事件 thinking=low', bool(applied) and applied[-1].get('thinking') == 'low')
shot('52-t323-reply-tag')

# ================================================================ T325: two windows, stale sheet refused
ui('spawn2')
time.sleep(2)
open_room(ROOM, win=2)
ui('click', win=2, testID='who-p1')
time.sleep(.8)
wait_menu(win=2)
ui('click', win=2, testID='menu-cfg')
check('T325 窗口二打开 p1 配置小窗', wait_vis('cfg-sheet-room', 8000, win=2))
before = len([e for e in record_events(view_of(ROOM)) if e.get('event') == 'participant_config_changed'])
# window 1 changes p1 for real
ui('click', testID='who-p1')
time.sleep(.8)
wait_menu()
ui('click', testID='menu-cfg')
wait_vis('cfg-sheet-room', 8000)
wait_vis('cfg-sheet-room-thinking-medium', 20000)
ui('click', testID='cfg-sheet-room-thinking-medium')
time.sleep(.4)
ui('click', testID='cfg-sheet-room-done')
time.sleep(1.5)
check('T325 窗口一变更成功（系统行）', wait_text('下一次提问起生效', 10000))
mid = len([e for e in record_events(view_of(ROOM)) if e.get('event') == 'participant_config_changed'])
check('T325 窗口一写了一笔 participant_config_changed', mid == before + 1)
# window 2's stale sheet submits — must be refused, nothing written
ui('click', win=2, testID='cfg-sheet-room-done')
time.sleep(1.5)
refused = wait_text('刷新后重试', 8000, win=2) or wait_text('配置已经变过', 4000, win=2)
check('T325 窗口二「完成」被拒并提示刷新', refused)
after = len([e for e in record_events(view_of(ROOM)) if e.get('event') == 'participant_config_changed'])
check('T325 拒绝不写事件', after == mid)
ui('key', win=2, key='Escape')   # leave the stale sheet so it does not linger in the shared draft
shot('53-t325-stale-refused', win=2)

# ================================================================ T326: dispatch with a picked thinking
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
exec_txt = sheet_text('impl-executor') or ''
check('T326 执行方格带所选配置', '思考' in exec_txt)
fill('composer-input', '把项目目录里 版本.txt 的数字 1 改成 2，其他都不要动。')
ui('click', testID='composer-dispatch')
v = wait_view(ROOM, lambda x: any(t.get('closedLabel') for t in x.get('tasks', [])), 720_000, '派活 1 收束')
check('T326 派活 1 完成（验收通过或已收束）', bool(v))
if v:
    head = next((i for i in v['timeline'] if i['type'] == 'host' and i.get('implement')), None)
    task = v['tasks'][0] if v.get('tasks') else {}
    check('T326 说明行带「模型 · 思考」', bool(head) and '思考' in head['implement']['head'])
    check('T326 卡片执行方带「模型 · 思考」', '思考' in (task.get('roles') or {}).get('executorTag', ''))
    check('T326 验收通过', (task.get('sections') or {}).get('verify', {}).get('passed') is True)
shot('54-t326-task')
# second dispatch offers reuse — a successful task_start clears the composer draft
# (impl.on included), so re-enter impl mode before opening the executor sheet
if not tid('composer-implrow'):
    ui('click', testID='composer-flow-impl')
    wait_vis('composer-implrow', 5000)
ui('click', testID='impl-executor')
sheet_open = wait_vis('exec-cfg-sheet', 8000)
if not sheet_open:
    ui('click', testID='impl-executor')
    sheet_open = wait_vis('exec-cfg-sheet', 8000)
reuse_lbl = sheet_text('exec-cfg-sheet-session-reuse') or ''
check('T326 第二次派活显示「沿用派活 1 的会话」', '沿用派活 1 的会话' in reuse_lbl)
if '沿用派活 1 的会话' not in reuse_lbl:
    dbg = (view_of(ROOM).get('taskStart') or {}).get('reusable')
    print(f'      reuse debug: sheet_open={sheet_open} implrow={tid("composer-implrow")} executor={tid("impl-executor")} '
          f'reuse_lbl={reuse_lbl!r} reusable={json.dumps(dbg, ensure_ascii=False)}', flush=True)
ui('key', key='Escape')
time.sleep(.6)

# ================================================================ T328: real finish with archive
def prefs_finish():
    try:
        with open(os.path.expandvars(r'%USERPROFILE%\.paseo\discussion-room\prefs.json'), encoding='utf-8') as f:
            return json.load(f).get('finishSessions')
    except OSError:
        return None


expect_n = len([r for r in (view_of(ROOM).get('sessionList') or []) if not r.get('archived')])
ui('click', testID='room-more')
time.sleep(.6)
items = wait_menu()
check('T328 更多菜单有结束房间', 'menu-finish' in items)
ui('click', testID='menu-finish')
wait_vis('sheet-finish', 8000)
fate = sheet_text('finish-sessions') or ''
check(f'T328 会话去向段显示 {expect_n} 个会话', f'{expect_n} 个会话' in fate)
# the default follows prefs.finishSessions (archive when unset) — assert against the live pref
seg_arch = ui('eval', js='(() => { const e = document.querySelector("[data-testid=finish-sessions-seg-archive]"); return e ? e.getAttribute("aria-checked") === "true" : null; })()')
want_arch = (prefs_finish() or 'archive') == 'archive'
check(f'T328 默认跟随上次选择（现在是 {"归档" if want_arch else "留着"}）', seg_arch is want_arch)
if not want_arch:
    ui('click', testID='finish-sessions-seg-archive')
    time.sleep(.4)
fill('finish-note', '0.8 检查点二实机验收')
shot('55-t328-finish-sheet')
ui('click', testID='finish-submit')
v = wait_view(ROOM, lambda x: bool(x.get('closed')), 360_000, '房间关闭')
check('T328 房间已结束', bool(v))
ids = []
if v:
    # the archive tail lands after room_closed — poll the record for it
    arch = wait_event(ROOM, 'sessions_archived', 120_000, 'sessions_archived 落盘')
    ids = (arch[-1].get('agent_ids') or []) if arch else []
    check(f'T328 sessions_archived 落定 {expect_n} 个会话', len(ids) == expect_n)
    agents = agents_check(ids)
    check('T328 Paseo 侧会话全部已归档', len(ids) > 0 and len(agents) == len(ids) and all(a.get('archivedAt') for a in agents))
wait_text('你结束了房间', 15000)
ui('click', testID='room-drawer')
wait_vis('drawer', 8000)
ui('click', testID='drawer-tab-participants')
wait_text('已归档', 15000)
drawer = sheet_text('drawer-participants') or ''
rows = ui('eval', js='[...document.querySelectorAll("[data-testid^=drawer-session-]")].filter(e=>e.getBoundingClientRect().width>0).length')
check(f'T328 资料·会话清单 {expect_n} 行标已归档', rows == expect_n and drawer.count('已归档') >= expect_n)
shot('56-t328-archived-drawer')
ui('click', testID='drawer-close')
time.sleep(.5)

# second room finished with 留着 — flips the remembered choice
back_to_list()
ui('click', testID='new-room')
wait_vis('new-room-page', 8000)
fill_room_form(ROOM_KEEP, '占位句')
time.sleep(.8)
create_room()
ui('click', testID='room-more')
time.sleep(.6)
wait_menu()
ui('click', testID='menu-finish')
wait_vis('sheet-finish', 8000)
ui('click', testID='finish-sessions-seg-keep')
time.sleep(.4)
fate_keep = sheet_text('finish-sessions') or ''
check('T328 选「留着」说明随选变', '留着：' in fate_keep)
fill('finish-note', '留着会话测试')
ui('click', testID='finish-submit')
v2 = wait_view(ROOM_KEEP, lambda x: bool(x.get('closed')), 300_000, 'keep 房关闭')
if not v2:
    st = ui('eval', js='(() => { const b = document.querySelector("[data-testid=finish-submit]"); const n = document.querySelector("[data-testid=finish-note]"); const inp = n && (n.matches("input,textarea") ? n : n.querySelector("input,textarea")); return { sheet: !!document.querySelector("[data-testid=sheet-finish]"), submitAria: b ? b.getAttribute("aria-disabled") : null, noteValue: inp ? inp.value : null }; })()')
    print(f'      keep submit state: {st}', flush=True)
check('T328 「留着」房间已结束', bool(v2))
if v2:
    check('T328 记录会话去向为 kept', v2.get('closedSessions') == 'kept' or
          any(e.get('event') == 'room_closed' and e.get('sessions') == 'kept' for e in record_events(v2)))
    keep_ids = [p['agentId'] for p in v2.get('participants', []) if p.get('agentId')]
    rec = (v2.get('recorder') or {}).get('agentId')
    if rec:
        keep_ids.append(rec)
    agents = agents_check(keep_ids)
    check('T328 「留着」的会话未归档', bool(agents) and all(not a.get('archivedAt') for a in agents))

# third room: the finish sheet must default to 留着 now; switch back to archive to restore prefs
back_to_list()
ui('reload')
time.sleep(3)
wait_vis('plugin-sidebar-discussion-room-rooms', 20000)
ui('click', testID='plugin-sidebar-discussion-room-rooms')
time.sleep(1.5)
wait_vis('room-list-page', 15000)
ui('click', testID='new-room')
wait_vis('new-room-page', 8000)
fill_room_form(ROOM_RESTORE, '占位句')
time.sleep(.8)
create_room()
ui('click', testID='room-more')
time.sleep(.6)
wait_menu()
ui('click', testID='menu-finish')
wait_vis('sheet-finish', 8000)
seg_keep = ui('eval', js='(() => { const e = document.querySelector("[data-testid=finish-sessions-seg-keep]"); return e ? e.getAttribute("aria-checked") === "true" : null; })()')
check('T328 上次选「留着」后默认变成留着', seg_keep is True)
ui('click', testID='finish-sessions-seg-archive')
time.sleep(.4)
fill('finish-note', '恢复默认归档')
ui('click', testID='finish-submit')
v3 = wait_view(ROOM_RESTORE, lambda x: bool(x.get('closed')), 300_000, 'restore 房关闭')
check('T328 恢复归档默认并结束', bool(v3))

# ---------------- cleanup: delete the test sessions this driver created (smoke convention) ----------------
try:
    all_ids = set()
    for short in (ROOM, ROOM_KEEP, ROOM_RESTORE, 'live08', 'live08b-keep', 'live08c', 'live08c-keep', 'live08c-restore'):
        all_ids |= all_agent_ids(short)
    cli = r'C:\Program Files\Paseo\resources\bin\paseo.cmd'
    for aid in sorted(all_ids):
        subprocess.run(['cmd.exe', '/d', '/s', '/c', f'"{cli}" delete {aid}'], capture_output=True, timeout=120)
    print(f'      cleanup: deleted {len(all_ids)} test sessions', flush=True)
except Exception as ex:
    print(f'      cleanup failed: {ex}', flush=True)

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
