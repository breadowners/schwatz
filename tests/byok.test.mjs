import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const authAndKey = source.slice(source.indexOf('// --- Passcode unlock ---'), source.indexOf('async function init()'));

function harness(apiImpl) {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { value: '', hidden: false, disabled: false, textContent: '', open: true, close() { this.open = false; }, addEventListener() {} });
    return elements.get(id);
  };
  const state = { busy: false, recording: false, byokKey: '', keyController: null };
  let statusLoads = 0;
  const context = vm.createContext({
    state, $, AbortController,
    api: apiImpl,
    loadStatus: async () => { statusLoads++; },
  });
  vm.runInContext(authAndKey, context);
  return { state, $, context, statusLoads: () => statusLoads };
}

test('passcode unlock posts to /api/auth, clears input, and closes dialog', async () => {
  let sentBody = null;
  const h = harness(async (path, opts) => {
    assert.equal(path, '/api/auth');
    sentBody = JSON.parse(opts.body);
    return { json: async () => ({ authenticated: true }) };
  });
  h.$('access-code').value = 'my-passcode';
  await h.context.submitAccessCode();
  assert.deepEqual(sentBody, { code: 'my-passcode' });
  assert.equal(h.$('access-code').value, '');
  assert.equal(h.$('auth-dialog').open, false);
  assert.equal(h.statusLoads(), 1);
});

test('personal OpenRouter key stays only in tab memory and clears on disconnect', async () => {
  let verifiedHeader = null;
  const h = harness(async (path, opts) => {
    assert.equal(path, '/api/key/verify');
    verifiedHeader = opts.headers['X-Provider-Key'];
    return { json: async () => ({ connected: true }) };
  });
  const key = 'sk-or-v1-' + 'k'.repeat(40);
  h.$('provider-key').value = key;
  await h.context.connectOwnKey();
  assert.equal(h.$('provider-key').value, '');
  assert.equal(verifiedHeader, key);
  assert.equal(h.state.byokKey, key);
  assert.equal(h.$('disconnect-key').hidden, false);

  h.context.disconnectOwnKey();
  assert.equal(h.state.byokKey, '');
  assert.equal(h.$('disconnect-key').hidden, true);
});
