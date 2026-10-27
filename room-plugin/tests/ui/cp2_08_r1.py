# 0.8 checkpoint two rework r1 cases: T331 (ends sheet verbatim), T332 (model list cap),
# T333 (advanced rows alignment). Seeds: node tests\ui\seed_08.ts && paseo plugin reload
# discussion-room. Harness running, then: python room-plugin/tests/ui/cp2_08_r1.py
import json
import os
import subprocess
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = open(os.path.join(HERE, 'out', 'harness-port.txt')).read().strip()
SHOTS = os.path.join(HERE, '..', '..', 'verify', '0.8', 'cp2', 'r1')
checks = []
ROOM_FAIL = 'room-test-08-fail'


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


def ids_prefix(prefix, inside=None):
    scope = f'[data-testid="{inside}"]' if inside else 'document'
    js = f'(() => {{ const s = [...document.querySelectorAll({json.dumps(scope)})].find(e=>e.getBoundingClientRect().width>0); const root = s ?? document; return [...root.querySelectorAll("[data-testid^={prefix}]")].filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute("data-testid")); }})()'
    return ui('eval', js=js) or []


def sheet_text(tid_):
    return ui('eval', js=f'(() => {{ const e = [...document.querySelectorAll("[data-testid={tid_}]")].find(e=>e.getBoundingClientRect().width>0); return e ? e.innerText : null; }})()')


def rect(test_id):
    return ui('eval', js=f'(() => {{ const e = [...document.querySelectorAll("[data-testid={test_id}]")].find(e=>e.getBoundingClientRect().width>0); if (!e) return null; const r = e.getBoundingClientRect(); return {{ x: r.left, y: r.top, w: r.width, h: r.height, bottom: r.bottom }}; }})()')


def shot(name):
    r = ui('screenshot', name=name, dir=SHOTS)
    print(f'      screenshot {os.path.basename(r.get("file"))}')


def open_room(name, tab=None):
    if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
        ui('reload')
        if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
            raise RuntimeError('plugin sidebar never appeared')
    ui('click', testID='plugin-sidebar-discussion-room-rooms')
    time.sleep(1.5)
    if not wait_vis('room-list-page', 10000):
        if tid('new-room-page'):
            ui('click', testID='new-cancel')
        elif tid('room-screen'):
            ui('click', testID='room-back')
        if not wait_vis('room-list-page', 15000):
            raise RuntimeError('room list not found')
    if tab:
        ui('click', testID=f'room-tabs-{tab}')
        time.sleep(.8)
    for _ in range(3):
        ui('click', testID=f'room-row-{name}')
        if wait_vis('room-screen', 8000):
            break
    else:
        raise RuntimeError(f'{name} room screen not found')
    time.sleep(1)


def back_to_list():
    for _ in range(3):
        ui('click', testID='room-back')
        if wait_vis('room-list-page', 4000):
            time.sleep(.5)
            return
        ui('key', key='Escape')
        time.sleep(.4)
    raise RuntimeError('back_to_list failed')


def open_new_room():
    if not wait_vis('plugin-sidebar-discussion-room-rooms', 20000):
        ui('reload')
        wait_vis('plugin-sidebar-discussion-room-rooms', 20000)
    ui('click', testID='plugin-sidebar-discussion-room-rooms')
    time.sleep(1.5)
    if not wait_vis('room-list-page', 10000):
        if tid('room-screen'):
            ui('click', testID='room-back')
        elif tid('new-room-page'):
            ui('click', testID='new-cancel')
        wait_vis('room-list-page', 10000)
    ui('click', testID='new-room')
    if not wait_vis('new-room-page', 8000):
        raise RuntimeError('new-room form not found')


# clean baseline: wipe any leftover new-room draft so the form starts empty
subprocess.run(['node', os.path.join(HERE, '..', '..', 'tools', 'draft-clear.mjs')],
               cwd=os.path.join(HERE, '..', '..'), capture_output=True, timeout=30)
ui('reload')
time.sleep(4)
ui('theme', theme='light')
time.sleep(.5)

# ================================================================ T331: ends sheet verbatim (prototype step 23)
open_room(ROOM_FAIL)
check('T331 派活卡片出现', wait_vis('task-1', 8000))
ui('click', testID='task-ends-1')
check('T331 「其他几种结局」小窗打开', wait_vis('task-ends-sheet-1', 5000))
ends = sheet_text('task-ends-sheet-1') or ''
check('T331 标题「一次派活的几种结局」', '一次派活的几种结局' in ends)
check('T331 副标题逐字', '不管哪一种，结束后项目都会放开、房间回到空闲，不会有东西拦着你。' in ends)
pills = [sheet_text(f'task-ends-pill-1-{i}') or '' for i in range(6)]
want_pills = ['已完成 · 验收通过', '已完成 · 2 项不符', '已完成 · 结论不明', '失败', '已中断', '等项目空闲 · 占用：另一个房间']
check('T331 六个胶囊逐字等于原型', pills == want_pills)
want_rows = [
    ('做完了，验收也过了', '什么都不用做。改动的文件和验收报告留在卡片里。'),
    ('做完了，验收有不符', '不会自动返工。「让执行方改」会引用报告再派一次，默认沿用它上次的会话；也可以先拿报告去问参与者，或者不管。'),
    ('验收方没写清结论', '报告照样给你看，由你判断；也可以换一家再验一次。'),
    ('执行方或验收方没交出东西', '比如回合出错、回复里没有交付说明。卡片写明卡在哪一步、原因是什么，可以原样再派一次。'),
    ('你点了中断，或者单轮超时', '卡片会提醒：它的后台命令可能还在跑，确认结束了再派下一次。执行方还没开始的话，会写「执行方没有开始」。'),
    ('另一个房间正在改同一个项目', '不算结局，是在排队。轮到了自动开始；不想等可以中断。'),
]
check('T331 六行标题与说明逐字等于原型', all(t in ends and d in ends for t, d in want_rows))
check('T331 没有编出来的说法', not any(k in ends for k in ['未验收', '正式结果', '中断这次派活', '就这样结束', '换一家再试', '放弃这个房间']))
check('T331 底部按钮是「关闭」', tid('task-ends-close-1'))
shot('23-ends-sheet')
ui('click', testID='task-ends-close-1')
time.sleep(.6)
check('T331 「关闭」收起小窗', not tid('task-ends-sheet-1'))
back_to_list()

# ================================================================ T332: model list capped at 5 rows (R220)
open_new_room()
ui('click', testID='prow-0-edit')
check('T332 Claude 配置小窗打开', wait_vis('new-cfg-sheet', 8000))
deadline = time.time() + 20000
rows = []
while time.time() < deadline:
    rows = ids_prefix('new-cfg-sheet-model-', 'new-cfg-sheet')
    if len(rows) > 1:
        break
    time.sleep(.4)
check('T332 默认模型行数 ≤5（跟随默认+前面若干个）', 1 < len(rows) <= 5)
check('T332 默认视图含「跟随默认」', 'new-cfg-sheet-model-default' in rows)
more = sheet_text('new-cfg-sheet-models-more') or ''
check('T332 「显示全部 N 个模型」按钮在', '显示全部' in more and '个模型' in more)
# thinking section must be reachable without scrolling the sheet
sheet_r = rect('new-cfg-sheet')
th_ids = ids_prefix('new-cfg-sheet-thinking-', 'new-cfg-sheet')
th_r = rect(th_ids[0]) if th_ids else None
check('T332 思考强度在小窗可视范围内', bool(sheet_r) and bool(th_r) and th_r['y'] < sheet_r['bottom'] + 2)
shot('03-cfg-sheet-collapsed')
ui('click', testID='new-cfg-sheet-models-more')
time.sleep(.8)
rows_all = ids_prefix('new-cfg-sheet-model-', 'new-cfg-sheet')
check('T332 展开后是全部模型（默认行+清单全部）', len(rows_all) > len(rows))
check('T332 展开后按钮变「收起」', tid('new-cfg-sheet-models-less'))
shot('03-cfg-sheet-expanded')
# pick a model far down the list, collapse, it stays in the default view
late = rows_all[-1]
ui('click', testID=late)
time.sleep(.5)
ui('click', testID='new-cfg-sheet-models-less')
time.sleep(.6)
rows_back = ids_prefix('new-cfg-sheet-model-', 'new-cfg-sheet')
check('T332 收起后回到 ≤5 行', 1 < len(rows_back) <= 5)
check('T332 排在后面的选中模型仍在默认视图', late in rows_back)
check('T332 「跟随默认」仍在', 'new-cfg-sheet-model-default' in rows_back)
ui('key', key='Escape')
time.sleep(.6)
ui('click', testID='new-cancel')
wait_vis('room-list-page', 8000)

# ================================================================ T333: advanced rows share the same columns
def ctrl_left(row_id):
    # the control column is FormRow's second child (label column is the first)
    return ui('eval', js=f'(() => {{ const e = [...document.querySelectorAll("[data-testid={row_id}]")].find(e=>e.getBoundingClientRect().width>0); if (!e || e.children.length < 2) return null; return e.children[1].getBoundingClientRect().left; }})()')


open_new_room()
ui('click', testID='field-advanced')
check('T333 高级设置展开', wait_vis('row-recorder', 8000))
name_left = ctrl_left('row-name')
check('T333 房间名控件列取到', name_left is not None)
for label, row_id in [('记录员', 'row-recorder'), ('附带方式', 'row-mode'), ('上限', 'row-limits'), ('记录目录', 'row-record')]:
    left = ctrl_left(row_id)
    check(f'T333 {label}控件列与房间名左边对齐(≤2px)', name_left is not None and left is not None and abs(left - name_left) <= 2)
check('T333 输入框本身也在控件列起点', bool(rect('field-short')) and bool(rect('field-record')) and abs(rect('field-short')['x'] - rect('field-record')['x']) <= 2)
shot('05-advanced-aligned')
ui('click', testID='new-cancel')
wait_vis('room-list-page', 8000)

ui('quit')
failed = sum(not ok for _, ok in checks)
print(json.dumps({'passed': len(checks) - failed, 'total': len(checks)}, ensure_ascii=False))
sys.exit(1 if failed else 0)
