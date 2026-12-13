import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { audioFormatFromMime, base64ToBlob, blobToBase64, interruptedUpload, readNdjsonStream } from '../public/audio-upload.js';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const turnSlice = source.slice(source.indexOf('async function finishAssistantTurn('), source.indexOf('function cleanupMicrophone('));

function makeEl() {
  return {
    hidden: false, textContent: '', value: '', scrollTop: 0, scrollHeight: 0,
    querySelector() { return { textContent: '' }; },
    remove() { this.removed = true; },
  };
}

function harness(apiImpl) {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, makeEl());
    return elements.get(id);
  };
  $('auto-speak').checked = true;
  $('hands-free').checked = true;
  $('model-select').value = 'google/gemini-3.1-flash-lite';

  const added = [], played = [], errors = [];
  const state = {
    selected: 'restaurant', mode: 'conversation', generation: 1,
    messages: [{ role: 'assistant', content: 'Moien!' }],
    corrections: [], busy: false, finished: false, pendingReply: false,
    userGesture: true, controller: null, lastRecording: new Blob([new Uint8Array(600)], { type: 'audio/webm' }),
    textPages: [],
  };

  const context = vm.createContext({
    state, $, AbortController, Blob, Uint8Array, JSON, Error,
    audioFormatFromMime, base64ToBlob, blobToBase64, interruptedUpload, readNdjsonStream,
    api: apiImpl,
    addMessage(role, content, data = {}) {
      const node = makeEl();
      added.push({ role, content, data, node });
      return node;
    },
    decorateAssistantMessage() {},
    createTextPages() { return { refresh() {} }; },
    clearError() {},
    showError(msg, retry = false, retryRec = false) { errors.push({ msg, retry, retryRec }); },
    setBusy(busy) { state.busy = busy; },
    microphoneReady: () => true,
    startRecording() { played.push('startRecording'); },
    playAudioBlob(blob, key, allowNext) { played.push({ key, size: blob.size, allowNext }); },
    playText(text, allowNext) { played.push({ fallbackText: text, allowNext }); },
    document: { hidden: false },
  });
  vm.runInContext(turnSlice, context);
  return { state, $, added, played, errors, context };
}

test('submitVoiceTurn streams transcript, live reply text, and inline audio in one round-trip', async () => {
  const mp3 = Buffer.from('fake-mp3-data').toString('base64');
  const ndjson = [
    JSON.stringify({ type: 'transcript', text: 'Ech wëllen ee Kaffi.', seconds: 0.4 }),
    JSON.stringify({ type: 'reply_text', spoken: "Quick tip: say 'Ech wëll ee Kaffi'. Gär! Nach eppes?" }),
    JSON.stringify({
      type: 'done',
      spoken: "Quick tip: say 'Ech wëll ee Kaffi'. Gär! Nach eppes?",
      translation: 'Sure! Anything else?',
      better_sentence: 'Ech wëll ee Kaffi.',
      feedback: "Use 'Ech wëll' instead of 'Ech wëllen'.",
      audio: mp3,
      audio_mime: 'audio/mpeg',
    }),
  ].join('\n') + '\n';

  let requestPath = '';
  const h = harness(async path => {
    requestPath = path;
    return { text: async () => ndjson };
  });

  await h.context.submitVoiceTurn(h.state.lastRecording, 1);

  assert.equal(requestPath, '/api/voice-turn');
  assert.equal(h.added[0].role, 'user');
  assert.equal(h.added[0].content, 'Ech wëllen ee Kaffi.');
  assert.equal(h.added[1].role, 'assistant');
  assert.equal(h.added[1].data.streaming, true);
  assert.equal(h.state.messages.length, 3);
  assert.equal(h.state.corrections.length, 1);
  assert.equal(h.state.corrections[0].better_sentence, 'Ech wëll ee Kaffi.');
  assert.equal(h.played.length, 1);
  assert.equal(h.played[0].allowNext, true);
  assert.equal(h.played[0].size, Buffer.from('fake-mp3-data').length);
  assert.equal(h.errors.length, 0);
});

test('submitVoiceTurn offers Retry reply if error happens after transcript', async () => {
  const ndjson = [
    JSON.stringify({ type: 'transcript', text: 'Moien!' }),
    JSON.stringify({ type: 'error', status: 502, detail: 'Model busy' }),
  ].join('\n') + '\n';

  const h = harness(async () => ({ text: async () => ndjson }));
  await h.context.submitVoiceTurn(h.state.lastRecording, 1);

  assert.equal(h.state.messages.at(-1).content, 'Moien!');
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0].retry, true);
  assert.equal(h.errors[0].retryRec, false);
});

test('submitVoiceTurn offers Retry recording if error happens before transcript', async () => {
  const h = harness(async () => {
    const err = new Error('The connection was interrupted.');
    err.name = 'NetworkError';
    throw err;
  });
  await h.context.submitVoiceTurn(h.state.lastRecording, 1);

  assert.equal(h.state.messages.length, 1);
  assert.equal(h.errors.length, 1);
  assert.equal(h.errors[0].retry, false);
  assert.equal(h.errors[0].retryRec, true);
});

test('submitTurn sends typed message and plays inline audio directly', async () => {
  const mp3 = Buffer.from('typed-mp3').toString('base64');
  const h = harness(async () => ({
    json: async () => ({
      spoken: 'Perfekt! Wéini wëllt Dir kommen?',
      translation: 'Perfect! When would you like to come?',
      better_sentence: '',
      feedback: '',
      audio: mp3,
      audio_mime: 'audio/mpeg',
    }),
  }));

  await h.context.submitTurn('Ech hätt gär en Dësch fir zwou Persounen.');
  assert.equal(h.state.messages.length, 3);
  assert.equal(h.played.length, 1);
  assert.equal(h.played[0].allowNext, true);
  assert.equal(h.state.corrections.length, 0);
});
