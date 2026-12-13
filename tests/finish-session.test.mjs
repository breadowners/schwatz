import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const finish = source.slice(source.indexOf('function finishSession('), source.indexOf('async function finishAssistantTurn('));

function makeEl(tag = 'div') {
  return {
    tagName: tag, hidden: true, childNodes: [], children: [], textContent: '', className: '',
    append(...nodes) { this.childNodes.push(...nodes); this.children.push(...nodes); },
    replaceChildren(...nodes) { this.childNodes = [...nodes]; this.children = [...nodes]; },
    addEventListener() {},
  };
}

function harness(corrections = []) {
  const elements = new Map(), calls = [], history = ['opening'];
  const state = {
    started: true, mode: 'conversation', generation: 4,
    pendingReply: true,
    messages: [{ role: 'assistant', content: 'Moien!' }, { role: 'user', content: 'Ech ass midd.' }],
    corrections,
    textPages: [{ refresh() { calls.push('refresh'); } }],
    controller: { abort() { calls.push('abort'); } },
  };
  const $ = id => {
    if (!elements.has(id)) {
      const el = makeEl();
      if (id === 'conversation-history-list') el.append = (...nodes) => history.push(...nodes);
      elements.set(id, el);
    }
    return elements.get(id);
  };
  $('conversation').childNodes = ['learner'];
  const context = vm.createContext({
    state, $,
    document: {
      body: { classList: { remove() {}, add() {} } },
      activeElement: { blur() {} },
      createElement: tag => makeEl(tag),
    },
    stopAudio() { calls.push('stop audio'); },
    cancelRecording() { calls.push('stop microphone'); },
    selectedScenario: () => ({ title: 'At the restaurant' }),
    clearError() {}, setBusy() {}, playText() {},
    window: { scrollTo() {} },
  });
  vm.runInContext(finish, context);
  return { state, $, calls, history, finish: () => context.finishSession() };
}

test('Finish cancels in-flight work, keeps the transcript, and reveals history', () => {
  const h = harness();
  h.finish();
  assert.equal(h.state.generation, 5);
  assert.deepEqual(h.calls.slice(0, 3), ['abort', 'stop audio', 'stop microphone']);
  assert.deepEqual(h.history, ['opening', 'learner']);
  assert.equal(h.state.messages.length, 2);
  assert.equal(h.state.started, false);
  assert.equal(h.state.finished, true);
  assert.equal(h.$('speaking-dock').hidden, true);
  assert.equal(h.$('conversation-history').hidden, false);
  assert.equal(h.$('conversation-history').open, true);
  assert.equal(h.$('conversation-summary').hidden, false);
  assert.equal(h.$('summary-corrections').hidden, true);
});

test('Finish displays collected corrections in the session summary', () => {
  const h = harness([{ said: 'Ech wëllen ee Kaffi.', better_sentence: 'Ech wëll ee Kaffi.', feedback: 'Use Ech wëll.' }]);
  h.finish();
  assert.equal(h.$('summary-corrections').hidden, false);
  assert.equal(h.$('summary-corrections').children.length, 2);
});

test('Sounds uses bare vocabulary and preserves custom phrases', () => {
  const target = source.slice(source.indexOf('function groupWords('), source.indexOf('function useCustomTarget('));
  const state = { vocabulary: [{ text: 'spullen', group: 'chores' }], vocabGroup: 'chores', vocabIndex: 0, customTarget: '' };
  const context = vm.createContext({ state });
  vm.runInContext(target, context);
  assert.equal(context.repeatTarget(), 'spullen');
  state.customTarget = 'Ech spullen net gär.';
  assert.equal(context.repeatTarget(), 'Ech spullen net gär.');
});
