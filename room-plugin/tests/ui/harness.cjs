'use strict';
// UI harness: the real shell window (src/main/shell-window.js) with a disposable
// profile, paired programmatically with the local daemon, driven over a local HTTP
// control port so screenshots and clicks can be scripted step by step.
//
//   node_modules\.bin\electron room-plugin\tests\ui\harness.cjs            (from shell\)
//   curl -s localhost:<port>/ -d '{"op":"screenshot","name":"x"}'
//
// The pairing link never leaves memory and is never logged (the shell's logger
// redacts everything after #offer=). Nothing here runs in the product; the page
// scripting is test-only.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { app, ipcMain, nativeTheme } = require('electron');

// Keep painting while other windows cover the harness, otherwise capturePage returns a stale frame.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const OUT = path.resolve(__dirname, 'out');
const profile = path.join(OUT, 'profile');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setAppUserModelId('sh.paseo.shell.room-test');

const config = require(path.join(ROOT, 'src/main/config'));
const { ShellWindow } = require(path.join(ROOT, 'src/main/shell-window'));
const PORT_FILE = path.join(OUT, 'harness-port.txt');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let window;
// T87 needs a second real window on the same profile; every op takes `win` (default 1).
let window2;

const pick = cmd => (cmd && cmd.win === 2 ? window2 : window);

async function inPage(js, w) {
  return (w ?? window).page.webContents.executeJavaScript(js, true);
}

// The host keeps an earlier surface instance mounted but hidden after a reload; every
// lookup takes the first match that is laid out (falls back to the first match).
const VISIBLE = `((sel) => { const all = [...document.querySelectorAll(sel)]; return all.find(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; }) ?? all[0] ?? null; })`;

async function rectOf(selector, w) {
  return inPage(`(() => { const el = ${VISIBLE}(${JSON.stringify(selector)}); if (!el) return null;
    el.scrollIntoView({ block: 'center', inline: 'nearest' }); const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()`, w);
}

function selectorFor(cmd) {
  if (cmd.testID) return `[data-testid="${cmd.testID}"]`;
  return cmd.selector;
}

const ops = {
  async status(cmd) {
    const w = pick(cmd);
    return { url: w.page.webContents.getURL().replace(/#.*$/, '#<redacted>'), mode: w.mode, theme: nativeTheme.themeSource, bounds: w.win.getBounds() };
  },
  async navigate(cmd) {
    await inPage(`window.history.pushState({}, '', ${JSON.stringify(cmd.path)}); window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state })); true`, pick(cmd));
    return { route: cmd.path };
  },
  async wait({ ms }) { await sleep(ms); return { waited: ms }; },
  async waitFor(cmd) {
    const selector = selectorFor(cmd);
    const deadline = Date.now() + (cmd.timeoutMs || 30000);
    while (Date.now() < deadline) {
      if (await inPage(`${VISIBLE}(${JSON.stringify(selector)}) !== null`, pick(cmd))) return { found: true };
      await sleep(300);
    }
    return { found: false };
  },
  async waitText(cmd) {
    const deadline = Date.now() + (cmd.timeoutMs || 30000);
    while (Date.now() < deadline) {
      if (await inPage(`document.body.innerText.includes(${JSON.stringify(cmd.text)})`, pick(cmd))) return { found: true };
      await sleep(400);
    }
    return { found: false };
  },
  async click(cmd) {
    const rect = await rectOf(selectorFor(cmd), pick(cmd));
    if (!rect) return { clicked: false, reason: 'not found' };
    await sleep(150);
    const again = await rectOf(selectorFor(cmd), pick(cmd));
    const x = Math.round(again.x), y = Math.round(again.y);
    const wc = pick(cmd).page.webContents;
    wc.sendInputEvent({ type: 'mouseMove', x, y });
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    return { clicked: true, x, y };
  },
  async clickText(cmd) {
    const rect = await inPage(`(() => { const all = [...document.querySelectorAll('[role="button"], button, a, [tabindex]')].filter(e => e.innerText && e.innerText.trim() === ${JSON.stringify(cmd.text)});
      const el = all[${cmd.index ?? 0}]; if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, pick(cmd));
    if (!rect) return { clicked: false, reason: 'not found' };
    await sleep(150);
    const wc = pick(cmd).page.webContents;
    const x = Math.round(rect.x), y = Math.round(rect.y);
    wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    return { clicked: true, x, y };
  },
  async focus(cmd) {
    return inPage(`(() => { const el = ${VISIBLE}(${JSON.stringify(selectorFor(cmd))}); if (!el) return false; el.focus(); return true; })()`, pick(cmd));
  },
  // Set a field's value deterministically: focus the inner input/textarea, write through the
  // native setter so React sees it, then fire input. Beats focus+type when the sheet is still
  // animating or remounts mid-type (the keystrokes land on a detached element and are lost).
  async fill(cmd) {
    return inPage(`(() => {
      const host = ${VISIBLE}(${JSON.stringify(selectorFor(cmd))});
      const el = host ? (host.matches('input,textarea') ? host : host.querySelector('input,textarea')) : null;
      if (!el) return { filled: false, reason: 'no input' };
      el.focus();
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(cmd.text ?? '')});
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return { filled: el.value === ${JSON.stringify(cmd.text ?? '')} };
    })()`, pick(cmd));
  },
  async type(cmd) { await pick(cmd).page.webContents.insertText(cmd.text); return { typed: cmd.text.length }; },
  async key(cmd) {
    const wc = pick(cmd).page.webContents;
    for (let i = 0; i < (cmd.repeat ?? 1); i++) {
      wc.sendInputEvent({ type: 'keyDown', keyCode: cmd.key, modifiers: cmd.modifiers ?? [] });
      if (cmd.key.length === 1) wc.sendInputEvent({ type: 'char', keyCode: cmd.key, modifiers: cmd.modifiers ?? [] });
      wc.sendInputEvent({ type: 'keyUp', keyCode: cmd.key, modifiers: cmd.modifiers ?? [] });
      await sleep(80);
    }
    return { key: cmd.key, repeat: cmd.repeat ?? 1 };
  },
  async activeElement(cmd) {
    return inPage(`(() => { const el = document.activeElement; return el ? { tag: el.tagName, testID: el.getAttribute('data-testid'), role: el.getAttribute('role'), label: el.getAttribute('aria-label'), text: (el.innerText || el.value || '').slice(0, 60) } : null; })()`, pick(cmd));
  },
  async text(cmd) {
    const sel = cmd.testID ? `[data-testid="${cmd.testID}"]` : cmd.selector || 'body';
    const lookup = sel === 'body' ? 'document.body' : `${VISIBLE}(${JSON.stringify(sel)})`;
    return inPage(`(() => { const el = ${lookup}; return el ? el.innerText.slice(0, ${cmd.max ?? 20000}) : null; })()`, pick(cmd));
  },
  async eval(cmd) { return inPage(cmd.js, pick(cmd)); },
  async mode(cmd) { const w = pick(cmd); w.setMode(cmd.mode); await sleep(1200); return { mode: w.mode, bounds: w.win.getBounds() }; },
  async bounds(cmd) { const w = pick(cmd); const b = w.win.getBounds(); w.win.setBounds({ ...b, width: cmd.width, height: cmd.height }); await sleep(800); return w.win.getBounds(); },
  // Phone-width check without shrinking the shell window below its minimum.
  async emulate(cmd) {
    const wc = pick(cmd).page.webContents;
    if (!cmd.width) { wc.disableDeviceEmulation(); await sleep(1500); return { emulation: false }; }
    wc.enableDeviceEmulation({ screenPosition: 'mobile', screenSize: { width: cmd.width, height: cmd.height }, viewSize: { width: cmd.width, height: cmd.height }, deviceScaleFactor: 0, viewPosition: { x: 0, y: 0 }, scale: 1 });
    await sleep(2500);
    return { emulation: { width: cmd.width, height: cmd.height }, inner: await inPage('({ w: window.innerWidth, h: window.innerHeight })', pick(cmd)) };
  },
  async theme({ theme }) { nativeTheme.themeSource = theme; await sleep(1200); return { theme: nativeTheme.themeSource, dark: nativeTheme.shouldUseDarkColors }; },
  async show(cmd) {
    const w = pick(cmd);
    if (w.win.isMinimized()) w.win.restore();
    if (!w.win.isVisible()) w.win.showInactive();
    await sleep(600);
    return { minimized: w.win.isMinimized(), visible: w.win.isVisible(), bounds: w.win.getBounds() };
  },
  // T87: a second real window on the same profile and daemon, paired with its own offer.
  async spawn2() {
    if (window2) return { spawned: false, reason: 'window 2 exists' };
    const { DaemonClient } = require(path.join(ROOT, 'room-plugin/node_modules/@getpaseo/client/dist/daemon-client.js'));
    const listen = JSON.parse(fs.readFileSync(path.join(require('node:os').homedir(), '.paseo', 'config.json'), 'utf8')).daemon.listen;
    const api = new DaemonClient({ url: `ws://${listen}/ws`, clientId: 'room-test-ui-pair-2', clientType: 'cli', reconnect: { enabled: false } });
    await api.connect();
    const offer = await api.getDaemonPairingOffer({});
    await api.close();
    if (!offer.url) throw new Error('no pairing URL returned for window 2');
    window2 = new ShellWindow().create();
    window2.win.setTitle('Paseo 讨论室 · 界面测试 2');
    window2.win.setBounds({ x: 100, y: 100, width: 1182, height: 860 });
    window2.applyOffer(offer.url);
    await sleep(3000);
    return { spawned: true };
  },
  async screenshot(cmd) {
    // A minimized or hidden window paints no frames: bring it back, then force a fresh frame (never wait forever).
    await ops.show(cmd);
    await inPage('new Promise(r => { const t = setTimeout(() => r(false), 3000); requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(t); r(true); })); })', pick(cmd));
    const image = await pick(cmd).page.webContents.capturePage();
    const target = path.resolve(cmd.dir || path.join(OUT, 'screenshots'), `${cmd.name}.png`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, image.toPNG());
    const size = image.getSize();
    return { file: target, width: size.width, height: size.height };
  },
  async reload(cmd) { pick(cmd).page.webContents.reload(); await sleep(3000); return { reloaded: true }; },
  async quit() { setTimeout(() => app.quit(), 200); return { quitting: true }; },
};

app.whenReady().then(async () => {
  require(path.join(ROOT, 'src/main/logger')).init();
  config.load();
  config.set('pageUrl', process.env.ROOM_TEST_PAGE || 'http://106.75.251.99/');
  config.set('hideOnBlur', false);
  config.set('mode', 'standard');
  window = new ShellWindow().create();
  window.win.setTitle('Paseo 讨论室 · 界面测试');
  window.win.setBounds({ x: 40, y: 40, width: 1182, height: 860 });
  for (const channel of ['shell:state', 'shell:reduce-motion', 'shell:tip-open', 'shell:retry-connection', 'shell:hide', 'shell:hotkey-state', 'shell:toggle-portable', 'shell:get-settings']) {
    ipcMain.handle(channel, (_e, value) => {
      if (channel === 'shell:state') return window.broadcast();
      if (channel === 'shell:tip-open') return window.setTipOpen(Boolean(value));
      return null;
    });
  }
  const { DaemonClient } = require(path.join(ROOT, 'room-plugin/node_modules/@getpaseo/client/dist/daemon-client.js'));
  const listen = JSON.parse(fs.readFileSync(path.join(require('node:os').homedir(), '.paseo', 'config.json'), 'utf8')).daemon.listen;
  const api = new DaemonClient({ url: `ws://${listen}/ws`, clientId: 'room-test-ui-pair', clientType: 'cli', reconnect: { enabled: false } });
  await api.connect();
  const offer = await api.getDaemonPairingOffer({});
  await api.close();
  if (!offer.url) throw new Error('no pairing URL returned');
  window.applyOffer(offer.url);

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', async () => {
      let result;
      try {
        const cmd = JSON.parse(body || '{"op":"status"}');
        const op = ops[cmd.op];
        if (!op) throw new Error(`unknown op ${cmd.op}`);
        result = { ok: true, result: await op(cmd) };
      } catch (error) {
        result = { ok: false, error: error.message };
      }
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(result));
    });
  });
  server.listen(0, '127.0.0.1', () => {
    fs.writeFileSync(PORT_FILE, String(server.address().port));
    console.log(`harness control port ${server.address().port}`);
  });
}).catch(error => { console.error(error.message); app.quit(); });
