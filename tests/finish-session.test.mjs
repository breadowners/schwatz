import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const finish = source.slice(source.indexOf('function finishSession('), source.indexOf('function warmSelectedModel('));

function harness(heldReply = null) {
  const elements = new Map(), calls = [], history = ['opening'];
  const state = { started: true, mode: 'conversation', generation: 4, heldReply,
    pendingReply: true, awaitingTutor: true, messages: [{role:'assistant',content:'Moien!'}, {role:'user',content:'Ech ass midd.'}],
    textPages: [{refresh(){calls.push('refresh');}}],
    controller: {abort(){calls.push('speech abort');}}, turnController: {abort(){calls.push('turn abort');}},
    warmController: {abort(){calls.push('warm abort');}} };
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { hidden: true, childNodes: [], append(...nodes){history.push(...nodes);} });
    return elements.get(id);
  };
  $('conversation').childNodes = ['learner'];
  const context = vm.createContext({state, $, document: {body: {classList: {remove(){},add(){}}}},
    stopAudio(){calls.push('stop audio');}, cancelRecording(){calls.push('stop microphone');},
    addMessage(role,text){$('conversation').childNodes.push(text);},
    selectedScenario:()=>({title:'At the restaurant'}), clearError(){}, setBusy(){}, window:{scrollTo(){}} });
  vm.runInContext(finish, context);
  return {state, $, calls, history, finish:()=>context.finishSession()};
}

test('Finish cancels in-flight work, keeps the transcript, and leaves practice before showing history', () => {
  const h = harness(); h.finish();
  assert.equal(h.state.generation, 5);
  assert.deepEqual(h.calls.slice(0,5), ['speech abort','turn abort','warm abort','stop audio','stop microphone']);
  assert.deepEqual(h.history, ['opening','learner']);
  assert.equal(h.state.messages.length, 2);
  assert.equal(h.state.started, false); assert.equal(h.state.finished, true);
  assert.equal(h.state.awaitingTutor, false); assert.equal(h.state.turnController, null);
  assert.equal(h.$('speaking-dock').hidden, true); assert.equal(h.$('conversation-history').hidden, false);
  assert.equal(h.$('conversation-history').open, true); assert.equal(h.$('conversation-summary').hidden, false);
});

test('finishing a correction preserves the held tutor reply exactly once', () => {
  const h = harness({reply:'Wéi geet et Iech?',translation:'How are you?'});
  h.finish(); h.finish();
  assert.deepEqual(h.history, ['opening','learner','Wéi geet et Iech?']);
  assert.equal(h.state.messages.length, 3);
});

test('Sounds uses bare vocabulary and preserves custom phrases', () => {
  const target = source.slice(source.indexOf('function groupWords('), source.indexOf('function useCustomTarget('));
  const state = { vocabulary:[{text:'spullen',group:'chores'}],vocabGroup:'chores',vocabIndex:0,customTarget:'' };
  const context = vm.createContext({state}); vm.runInContext(target,context);
  assert.equal(context.repeatTarget(),'spullen');
  state.customTarget='Ech spullen net gär.';
  assert.equal(context.repeatTarget(),'Ech spullen net gär.');
});
