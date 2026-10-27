import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// On phones Paseo's native sheet renders in a host portal outside the plugin tree; the rework sheet crashed with
// "讨论室缓存缺少宿主身份" because the cache scope was not carried across, and its menus would open behind the sheet.
test('native sheets re-provide every plugin context and host their own menus', () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, '..', 'client', 'ui.tsx'), 'utf8');
  const branch = source.slice(source.indexOf('if (nativeModal) {'), source.indexOf('</Modal>'));
  for (const wrapper of ['<Ctx.Provider value={p}>', '<CacheScopeProvider value={partition}>', '<BusinessDisabled.Provider value={businessDisabled}>', '<PopoverHost>'])
    assert.ok(branch.includes(wrapper), wrapper);
});
