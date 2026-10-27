# 0.7 checkpoint two LIVE cases — a real dispatch through the UI harness.
#   T151 真实派活（Claude 写说明 + Codex 执行 + Claude 验收，卡片四阶段与记录一致）
#   T148 正半：派活 1 完成后执行方下拉出「沿用派活 1 的会话」与「新会话」，选新会话再派
#   T152 执行中点「中断」→ 卡片已中断 + 后台命令提示
#   R121/T153 派活进行中顶栏与列表两处状态一致、行内 meta 带「派活 N」
#   两窗口自查：窗口二停在旧画面点「中断」→ 被拒、不写事件、提示刷新
#
# 前置：
#   1. node tests\ui\live-helper.mjs run D:\work\_room-test\cp2-live tests\ui\out\live-room.json
#      （建好 room-test-cp2-live 并留在后台当权限替身；跑完用 cleanup 模式收尾）
#   2. harness 已启动（room-plugin\tests\ui\harness.cjs，端口见 out\harness-port.txt）
#   python room-plugin\tests\ui\cp2_live.py
import json
import os
import re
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


def wait_menu(win=1, timeout=8000):
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        items = ui('eval', win=win, js='[...document.querySelectorAll("[data-testid^=menu-]")].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute("data-testid")).filter(t=>t!=="menu-button")')
        if items:
            return items
        time.sleep(.3)
    return []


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


def back_to_list(win=1):
    ui('click', win=win, testID='room-back')
    wait_vis('room-list-page', 10000, win)
    time.sleep(.5)


def type_text(text, win=1):
    """Clear then type into the visible composer input."""
    ui('focus', win=win, testID='composer-input')
    ui('eval', win=win, js='(() => { const el = [...document.querySelectorAll("[data-testid=composer-input]")].find(e => e.getBoundingClientRect().width > 0); if (!el) return null; const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set; setter.call(el, ""); el.dispatchEvent(new Event("input", { bubbles: true })); return true; })()')
    ui('type', win=win, text=text)
    time.sleep(.6)


def events():
    return [json.loads(l) for l in open(JSONL, encoding='utf8') if l.strip()]


def pill_text(n, win=1):
    el = ui('eval', win=win, js=f'(() => {{ const s = [...document.querySelectorAll("[data-testid=task-pill-{n}]")].find(e => e.getBoundingClientRect().width > 0); return s ? s.innerText : null; }})()')
    return el


def wait_pill(n, *prefixes, timeout=480000, win=1):
    """Poll the task pill until its label starts with one of the given prefixes."""
    deadline = time.time() + timeout / 1000
    while time.time() < deadline:
        t = pill_text(n, win)
        if t and any(t.startswith(p) for p in prefixes):
            return t
        time.sleep(2)
    return None


def menu_pick_by_text(win, tag_filter):
    """List menu-* items {id, text}; click the first whose text matches tag_filter."""
    items = ui('eval', win=win, js='[...document.querySelectorAll("[data-testid^=menu-]")].filter(e=>e.getBoundingClientRect().width>0).map(e=>({id:e.getAttribute("data-testid"), t:e.innerText}))')
    for it in items or []:
        if tag_filter in it['t']:
            ui('click', win=win, testID=it['id'])
            return it['id']
    return None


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


# ================================================================ T151：真实派活 1
open_room(ROOM)
ui('theme', theme='light')
time.sleep(.5)
open(os.path.join(INFO['projectDir'], 'relay-test.txt'), 'w', encoding='utf8').write('a')

# 实施模式：执行方 Codex、写说明 Claude、验收方默认 Claude
ui('click', testID='composer-flow-impl')
check('T151 实施模式设置行出现', wait_vis('composer-implrow', 8000))
ui('click', testID='impl-executor')
wait_menu()
ui('click', testID='menu-exec-codex-auto')
time.sleep(.8)
if not tid('impl-writer'):
    ui('click', testID='impl-writer-on')
    wait_vis('impl-writer', 5000)
ui('click', testID='impl-writer')
wait_menu()
picked = menu_pick_by_text(1, 'Claude')
check('T151 写说明选到 Claude', bool(picked))
time.sleep(.8)
verifier_text = ui('text', testID='impl-verifier')
check('T151 验收方是 Claude', bool(verifier_text) and 'Claude' in verifier_text)

type_text('把项目目录里 relay-test.txt 的内容从 a 改成 b（只改这一个字符，不做其他改动）。验收标准只有一条：文件内容是 b。')
ui('click', testID='composer-dispatch')
print('      派活 1 已发出，等阶段推进…', flush=True)

# 四阶段依次出现；每个阶段都可能要等一两分钟
seen = {}
t = wait_pill(1, '写说明中', '执行中', '验收中', '已完成', timeout=300000)
check('T151 派活 1 开始推进（写说明中）', bool(t))
seen['sheet'] = t
if t and t.startswith('写说明中'):
    shot('2-running-sheet-light')
t = wait_pill(1, '执行中', '验收中', '已完成', timeout=480000)
check('T151 进入执行中', bool(t))
seen['execute'] = t
if t and t.startswith('执行中'):
    shot('2-running-exec-light')
    # R121/T153：派活进行中，顶栏状态与列表状态一致、行内 meta 带「派活 1」
    top_status = ui('text', testID='room-status')
    back_to_list()
    time.sleep(2.5)  # listPollMs 10s，等一轮
    list_status = ui('text', testID=f'room-status-{ROOM}')
    row_meta = ui('eval', js=f'(() => {{ const r = [...document.querySelectorAll("[data-testid=room-row-{ROOM}]")].find(e => e.getBoundingClientRect().width > 0); return r ? r.innerText.replace(/\\n/g, " | ") : null; }})()')
    # 两处各带「 · m:ss」计时，轮询时间差会让尾巴不同——剥掉再比
    strip_ms = lambda s: re.sub(r' · \d+:\d+', '', s or '')
    check('T153 顶栏与列表状态一致', bool(top_status) and bool(list_status) and strip_ms(top_status) == strip_ms(list_status) and '派活 1' in strip_ms(top_status))
    check('R121 列表 meta 显示「派活 1」', bool(row_meta) and '派活 1' in row_meta)
    shot('6-list-running-light')
    open_room(ROOM)
t = wait_pill(1, '验收中', '已完成', timeout=480000)
check('T151 进入验收中', bool(t))
seen['verify'] = t
if t and t.startswith('验收中'):
    shot('3-verifying-light')
t = wait_pill(1, '已完成', '已中断', '失败', timeout=480000)
check('T151 派活 1 关闭（已完成）', bool(t) and t.startswith('已完成'))
seen['closed'] = t
time.sleep(1.5)
shot('4-done-live-light')

# 记录侧：卡片四段与 jsonl 一致
ev = events()
r1_start = next((e for e in ev if e.get('event') == 'relay_started' and e.get('n') == 1), None)
check('T151 relay_started 是 flow:task（写单人 Claude、验收 Claude、执行 Codex）',
      bool(r1_start) and r1_start.get('flow') == 'task' and r1_start.get('writer') and r1_start.get('verifier') and r1_start.get('executor', {}).get('provider') == 'codex')
check('T151 三步派活都发了包', all(any(e.get('event') == 'dispatch_queued' and e.get('relay_step') == s for e in ev) for s in ('sheet', 'execute', 'verify')))
r1_close = next((e for e in ev if e.get('event') == 'relay_closed'), None)
check('T151 relay_closed completed 且验收通过', bool(r1_close) and r1_close.get('outcome') == 'completed' and (r1_close.get('verdict') or {}).get('passed') is True)
check('T151 锁获取并释放', any(e.get('event') == 'lock_acquired' for e in ev) and any(e.get('event') == 'lock_released' for e in ev))
content = open(os.path.join(INFO['projectDir'], 'relay-test.txt'), encoding='utf8').read().strip() if os.path.exists(os.path.join(INFO['projectDir'], 'relay-test.txt')) else ''
check('T151 执行方真改了文件（a → b）', content == 'b')
card = ui('text', testID='task-1', max=20000)
check('T151 卡片显示验收报告（结论通过）', bool(card) and '验收报告' in card and '通过' in card)

# T157 深色：画板 2（执行中卡片）已错过，画板 4 深色补拍；画板 2 深色靠派活 2 执行中补
ui('theme', theme='dark')
time.sleep(1)
shot('4-done-live-dark')
ui('theme', theme='light')
time.sleep(1)

# ================================================================ T148：沿用 / 新会话
ui('click', testID='composer-flow-impl')
wait_vis('composer-implrow', 8000)
ui('click', testID='impl-executor')
items2 = wait_menu()
check('T148 下拉出现「沿用派活 1 的会话」', 'menu-sess-reuse' in items2)
check('T148 下拉出现「新会话」', 'menu-sess-new' in items2)
reuse_label = ui('eval', js='(() => { const e = [...document.querySelectorAll("[data-testid=menu-sess-reuse]")].find(x => x.getBoundingClientRect().width > 0); return e ? e.innerText : null; })()')
check('T148 沿用项写明「沿用派活 1 的会话」', bool(reuse_label) and '沿用派活 1 的会话' in reuse_label)
ui('click', testID='menu-sess-new')
time.sleep(.8)

# ================================================================ T152 + 两窗口：派活 2 执行中中断
# 先开窗口二进房间（趁派活 2 还在写说明/排队），等执行中按钮出现再冻结它
r = ui('spawn2')
check('窗口二已创建', r.get('spawned') or 'exists' in str(r.get('reason', '')))
open_room(ROOM, win=2)

type_text('把项目目录里 relay-test.txt 的内容从 b 改成 c（只改这一个字符，不做其他改动）。验收标准只有一条：文件内容是 c。')
ui('click', testID='composer-dispatch')
print('      派活 2 已发出，等执行阶段…', flush=True)

# 等窗口二看见「中断」钮（执行段、锁已拿）
have_btn2 = wait_vis('task-interrupt-2', 600000, win=2)
check('T152 窗口二看到派活 2 执行中（中断钮可见）', have_btn2)

# 冻结窗口二的轮询（blur/visibilitychange → react-query 停 refetchInterval），制造旧画面
ui('eval', win=2, js=FREEZE)
time.sleep(.5)

# 窗口一点「中断」→ 派活 2 关成已中断
have_btn1 = wait_vis('task-interrupt-2', 30000, win=1)
if have_btn1:
    ui('click', testID='task-interrupt-2')
t = wait_pill(2, '已中断', '已完成', timeout=120000)
check('T152 派活 2 卡片显示已中断', bool(t) and t.startswith('已中断'))
time.sleep(1)
card2 = ui('eval', js='(() => { const s = [...document.querySelectorAll("[data-testid=task-2]")].find(e => e.getBoundingClientRect().width > 0); return s ? s.innerText : null; })()')
# 两种都对：回合在跑被中断 → 后台命令提示；排队未发被中断 → 执行方没有开始（R133）
check('T152 卡片写中断原因（后台命令或没有开始）', bool(card2) and '已中断' in card2 and ('后台命令可能仍在运行' in card2 or '执行方没有开始' in card2))
shot('5-interrupted-live-light')

# 窗口二仍是旧画面：状态字没跟过来（证明冻结生效）
stale_pill = pill_text(2, win=2)
check('两窗口 窗口二停在旧画面（仍显示执行中）', bool(stale_pill) and stale_pill.startswith(('执行中', '写说明中', '验收中', '等项目空闲')))

# 旧画面点「中断」→ 服务端拒、不写事件、界面给提示
before = len([e for e in events() if e.get('event') in ('interrupt_requested', 'relay_closed', 'interrupt_confirmed')])
if tid('task-interrupt-2', win=2):
    ui('click', win=2, testID='task-interrupt-2')
toast = ui('waitText', win=2, text='已经不在进行中', timeoutMs=12000).get('found')
time.sleep(2)
after = len([e for e in events() if e.get('event') in ('interrupt_requested', 'relay_closed', 'interrupt_confirmed')])
check('两窗口 旧窗口中断被拒（界面提示刷新）', toast)
check('两窗口 拒绝没有写事件', after == before)
shot('9-stale-interrupt-refused', win=2)

# 解冻后窗口二自己刷新到已中断
ui('eval', win=2, js=THAW)
t2 = wait_pill(2, '已中断', timeout=30000, win=2)
check('两窗口 解冻后窗口二刷新到已中断', bool(t2))

# ================================================================ T148 记录侧：派活 2 建了新执行方
ev = events()
r2_start = next((e for e in ev if e.get('event') == 'relay_started' and e.get('n') == 2), None)
r1_exec = (r1_start or {}).get('executor', {}).get('participant_id')
r2_exec = (r2_start or {}).get('executor', {}).get('participant_id')
check('T148 派活 2 用了新执行方（participant 不同）', bool(r2_start) and r1_exec != r2_exec)
created2 = next((e for e in ev if e.get('event') == 'participant_created' and e.get('participant_id') == r2_exec), None)
check('T148 新执行方开了新会话（新 agentId）', bool(created2) and bool(created2.get('agent_id')))
check('T152 派活 2 记录为 interrupted', any(e.get('event') == 'relay_closed' and e.get('relay_id') == (r2_start or {}).get('relay_id') and e.get('outcome') == 'interrupted' for e in ev))

failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
