import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');

test('tap-to-speak and manual stop are default so multi-sentence replies are never cut off', () => {
  assert.match(html, /id="hands-free" type="checkbox">/);
  assert.match(html, /id="auto-speak" type="checkbox" checked/);
  assert.match(html, /id="auto-stop" type="checkbox">/);
  assert.match(html, /value="2000" selected/);
});

test('loadStatus populates OpenRouter models and respects server key and passcode state', async () => {
  const slice = source.slice(source.indexOf('function selectedScenario('), source.indexOf('function renderScenarios('));
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, {
      value: '', textContent: '', className: '', disabled: false, checked: false, hidden: false, open: false,
      children: [], replaceChildren(...kids) { this.children = kids; }, focus() {}, showModal() { this.open = true; },
      setAttribute() {}, classList: { toggle() {} },
    });
    return elements.get(id);
  };
  const state = { mode: 'conversation', started: false, busy: false, recording: false, status: null, byokKey: '', scenarios: [] };
  const statusPayload = {
    api_mode: true, auth_required: false, authenticated: true, server_key_configured: true,
    models: ['google/gemini-3.1-flash-lite', 'openai/gpt-4.1-mini'],
    model: 'google/gemini-3.1-flash-lite',
    model_labels: { 'google/gemini-3.1-flash-lite': 'Gemini 3.1 Flash-Lite · Fast', 'openai/gpt-4.1-mini': 'GPT-4.1 Mini' },
    recognition: 'OpenRouter · elevenlabs/scribe-v2',
    voice: 'OpenRouter · elevenlabs/eleven-v4-turbo',
    privacy: 'Audio is not saved.',
  };

  const context = vm.createContext({
    state, $, savedModel: '',
    document: { createElement: () => ({ value: '', textContent: '' }) },
    fetch: async () => ({ ok: true, json: async () => statusPayload }),
    setTimeout() {},
  });
  vm.runInContext(slice, context);
  await context.loadStatus();

  assert.equal($('connection-text').textContent, 'Online');
  assert.equal($('model-select').value, 'google/gemini-3.1-flash-lite');
  assert.equal($('start-button').textContent, 'Start conversation');
  assert.equal($('start-button').disabled, false);
});
