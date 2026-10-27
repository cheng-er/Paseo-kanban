# T152 continuation: interrupt a RUNNING executor turn (cp2_live.py's interrupt landed while the
# executor session was still spawning — queued cancel → 「执行方没有开始」, correct but not the
# background-command path). This driver waits for the execute dispatch_accepted before clicking
# interrupt, then re-runs the two-window stale click on the same dispatch.
#
# Fixes vs the previous version:
#   - dispatch events carry NO relay_id; the accepted poll now matches on the executor's
#     participant_id (the old loop matched relay_id, never saw acceptance, burned the whole
#     600s deadline and only looked for the button after the relay had already closed).
#   - relay number is read from the record instead of hardcoded (reruns just dispatch the next n).
#   - window 2 is explicitly shown first — a hidden window's react-query refetchInterval is
#     paused, so its view can silently stay stale and the button never appears.
#   - the freeze is verified via document.visibilityState.
# Pre: live-helper.mjs stand-in running, harness up. Window 2 is spawned here if missing.
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.7', 'cp2')
INFO = json.load(open(os.path.join(HERE, 'out', 'live-room.json'), encoding='utf8'))
ROOM = INFO['shortName']
JSONL = os.path.join(INFO['recordDir'], 'room.jsonl')
checks = []


def ui(op, win=1, **kw):
    kw['op'] = op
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


def shot(name, win=1):
    r = ui('screenshot', win=win, name=name, dir=SHOTS)
    print(f'      screenshot {os.path.basename(r.get("file"))}', flush=True)


def open_room(name, win=1):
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
    for _ in range(3):
        ui('click', win=win, testID=f'room-row-{name}')
        if wait_vis('room-screen', 8000, win):
            break
    else:
        raise RuntimeError(f'{name} room screen not found')
    if not wait_vis('composer-input', 15000, win):
        raise RuntimeError(f'{name} composer not found')
    time.sleep(1)


def events():
    return [json.loads(l) for l in open(JSONL, encoding='utf8') if l.strip()]


def pill_text(n, win=1):
    return ui('eval', win=win, js=f'(() => {{ const s = [...document.querySelectorAll("[data-testid=task-pill-{n}]")].find(e => e.getBoundingClientRect().width > 0); return s ? s.innerText : null; }})()')


def wait_pill(n, *prefixes, timeout=480000, win=1):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        t = pill_text(n, win)
        if t and any(t.startswith(p) for p in prefixes):
            return t
        time.sleep(2)
    return None


def card_text(n, win=1):
    return ui('eval', win=win, js=f'(() => {{ const s = [...document.querySelectorAll("[data-testid=task-{n}]")].find(e => e.getBoundingClientRect().width > 0); return s ? s.innerText : null; }})()')


FREEZE = '''(() => {
  try { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" }); } catch (e) {}
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("blur"));
  return document.visibilityState;
})()'''
THAW = '''(() => {
  try { delete document.visibilityState; } catch (e) {}
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
  return document.visibilityState;
})()'''

# ================================================================ 派活 N：执行中（回合真在跑）中断
open_room(ROOM)
spawn = ui('spawn2')
print(f'      spawn2: {spawn}', flush=True)
ui('show', win=2)  # 隐藏窗口的 react-query refetchInterval 是停的——先确保窗口二真可见
if not tid('room-screen', win=2):
    open_room(ROOM, win=2)
ui('theme', theme='light')
time.sleep(.5)

# 下一个派活编号从记录算（重跑自动 +1）
N = max([e.get('n') for e in events() if e.get('event') == 'relay_started' and e.get('n')], default=0) + 1
print(f'      目标是派活 {N}', flush=True)

ui('click', testID='composer-flow-impl')
wait_vis('composer-implrow', 8000)
# 写说明保持关掉：这一次要直接执行，别多等一段 Claude 写说明
if tid('impl-writer'):
    ui('click', testID='impl-writer-on')
    time.sleep(.8)
# 草稿冲突横幅若弹出，用我这份覆盖（保留刚打的字）
if tid('draft-conflict-overwrite'):
    ui('click', testID='draft-conflict-overwrite')
    time.sleep(.5)
ui('focus', testID='composer-input')
ui('eval', js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return null; const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set; setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
ui('type', text='先读项目目录里的 relay-test.txt，把内容从 c 改成 d；再在同一目录新建 note.txt、内容写 done；最后把两个文件都重读一遍确认。验收标准：relay-test.txt 内容是 d，note.txt 内容是 done。')
time.sleep(.6)
ui('click', testID='composer-dispatch')
print(f'      派活 {N} 已发出，等窗口二看到执行中…', flush=True)

# 窗口二看见「中断」钮（执行段 live）＝它的视图在实时更新
have_btn2 = wait_vis(f'task-interrupt-{N}', 30000, win=2)
check(f'两窗口 窗口二看到派活 {N} 执行中（中断钮可见）', have_btn2)

# 冻结窗口二的轮询（visibilityState→hidden → react-query 停 refetchInterval），制造旧画面
ui('eval', win=2, js=FREEZE)
frz = ui('eval', win=2, js='document.visibilityState')
check('窗口二冻结生效（visibilityState=hidden）', frz == 'hidden')
time.sleep(.5)

# 等 rN 的 execute dispatch 被接受（回合真在跑）再中断，才是「后台命令」路径
relay_id = None
exec_pid = None
accepted = False
deadline = time.time() + 180
while time.time() < deadline:
    ev = events()
    st = next((e for e in ev if e.get('event') == 'relay_started' and e.get('n') == N), None)
    if st:
        relay_id = st['relay_id']
        exec_pid = (st.get('executor') or {}).get('participant_id')
        if any(e.get('event') == 'dispatch_accepted' and e.get('participant_id') == exec_pid and e.get('seq', 0) > st['seq'] for e in ev):
            accepted = True
            break
    time.sleep(1.2)
check(f'派活 {N} 的执行回合真正开始（dispatch_accepted 落盘）', accepted)

# 窗口一点「中断」→ 派活 N 关成已中断
if wait_vis(f'task-interrupt-{N}', 10000, win=1):
    ui('click', testID=f'task-interrupt-{N}')
t = wait_pill(N, '已中断', '已完成', timeout=120000)
check(f'T152 派活 {N} 卡片显示已中断', bool(t) and t.startswith('已中断'))
time.sleep(1.5)
card = card_text(N)
check('T152 卡片写中断原因与后台命令提示', bool(card) and '已中断' in card and '后台命令可能仍在运行' in card)
shot('5-interrupted-live-light')

# 窗口二应仍停在「执行中」旧画面
stale_pill = pill_text(N, win=2)
check('两窗口 窗口二停在旧画面（仍显示执行中）', bool(stale_pill) and stale_pill.startswith(('执行中', '写说明中', '验收中', '等项目空闲')))
shot('9a-stale-view-frozen', win=2)

# 旧画面点「中断」→ 服务端拒、不写事件、界面给提示
before = len([e for e in events() if e.get('event') in ('interrupt_requested', 'relay_closed', 'interrupt_confirmed')])
if tid(f'task-interrupt-{N}', win=2):
    ui('click', win=2, testID=f'task-interrupt-{N}')
toast = ui('waitText', win=2, text='已经不在进行中', timeoutMs=12000).get('found')
time.sleep(2)
after = len([e for e in events() if e.get('event') in ('interrupt_requested', 'relay_closed', 'interrupt_confirmed')])
check('两窗口 旧窗口中断被拒（界面提示刷新）', toast)
check('两窗口 拒绝没有写事件', after == before)
shot('9-stale-interrupt-refused', win=2)

ui('eval', win=2, js=THAW)
t2 = wait_pill(N, '已中断', timeout=30000, win=2)
check('两窗口 解冻后窗口二刷新到已中断', bool(t2))

ev = events()
closed = [e for e in ev if e.get('event') == 'relay_closed' and e.get('relay_id') == relay_id]
check(f'T152 派活 {N} 记录为 interrupted', bool(closed) and closed[-1].get('outcome') == 'interrupted')

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
