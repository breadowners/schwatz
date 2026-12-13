import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const slice = source.slice(source.indexOf('async function playAudioBlob('), source.indexOf('async function startSession('));

function harness(playImpl = async () => {}) {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id, { checked: false, disabled: false, textContent: '' });
    return elements.get(id);
  };
  $('auto-speak').checked = true;
  $('hands-free').checked = true;
  $('slow-voice').checked = false;

  const players = [], errors = [], events = [];
  class FakeAudio {
    constructor() { players.push(this); this.playbackRate = 1; }
    pause() { this.paused = true; }
    play() { return playImpl(this); }
  }

  const state = {
    generation: 1, recording: false, pendingReply: false, finished: false,
    userGesture: true, speechAudio: null, speechClip: null, playing: null,
    audioURL: null, controller: null, character: { speak() {}, stop() {} },
  };

  const context = vm.createContext({
    state, $, Audio: FakeAudio, AbortController,
    URL: { createObjectURL: () => 'blob:audio', revokeObjectURL() {} },
    document: { hidden: false },
    stopAudio() { state.playing = null; },
    setBusy(busy, label) { events.push({ busy, label }); },
    clearError() {},
    showError(msg) { errors.push(msg); },
    microphoneReady: () => true,
    startRecording() { events.push('startRecording'); },
    api: async (path, opts) => {
      events.push({ fetch: path, body: JSON.parse(opts.body) });
      return { blob: async () => new Blob(['mp3'], { type: 'audio/mpeg' }) };
    },
  });
  vm.runInContext(slice, context);
  return { state, $, players, errors, events, context };
}

test('playAudioBlob plays audio and automatically starts listening in hands-free mode', async () => {
  const h = harness();
  await h.context.playAudioBlob(new Blob(['mp3']), 'speak:Moien!', true, false);
  assert.equal(h.players.length, 1);
  assert.equal(h.players[0].playbackRate, 1.0);
  h.players[0].onended();
  assert.ok(h.events.includes('startRecording'));
});

test('slow voice reduces playbackRate to 0.85 without re-fetching TTS', async () => {
  const h = harness();
  h.$('slow-voice').checked = true;
  await h.context.playText('Moien!', false, false);
  await h.context.playText('Moien!', false, true);
  assert.equal(h.events.filter(e => e.fetch === '/api/speak').length, 1);
  assert.equal(h.players[0].playbackRate, 0.85);
});

test('autoplay block surfaces clear Replay hint and preserves cached clip', async () => {
  const h = harness(async () => {
    const err = new Error('blocked');
    err.name = 'NotAllowedError';
    throw err;
  });
  await h.context.playAudioBlob(new Blob(['mp3']), 'speak:Moien!', true);
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0], /Replay/i);
  assert.equal(h.state.speechClip.key, 'speak:Moien!');
});

test('stale generation after reset does not start playback', async () => {
  const h = harness();
  h.context.api = async () => {
    h.state.generation++;
    return { blob: async () => new Blob(['mp3']) };
  };
  await h.context.playText('Moien!', true);
  assert.equal(h.players.length, 0);
});

test('browser CacheStorage serves repeat TTS clips with zero API calls', async () => {
  const store = new Map();
  const fakeCache = {
    async match(key) { return store.get(key) || null; },
    async put(key, res) { store.set(key, res); },
    async keys() { return [...store.keys()]; },
    async delete(key) { store.delete(key); },
  };
  const h = harness();
  h.context.caches = { open: async () => fakeCache };
  h.context.Response = Response;

  await h.context.playText('Moien!', false);
  h.state.speechClip = null; // Simulate page reload / new turn clearing tab memory.
  await h.context.playText('Moien!', false);

  assert.equal(h.events.filter(e => e.fetch === '/api/speak').length, 1);
  assert.equal(h.players.length, 1);
});
