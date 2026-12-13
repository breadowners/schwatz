import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const monitor = source.slice(source.indexOf('function monitorSilence('), source.indexOf('async function handleRecording('));

test('automatic sending respects snappy, natural, and longer learner pauses', () => {
  for (const duration of [1000, 1200, 2000, 3000]) {
    let now = 1000, amplitude = 0.1, next, stopped = 0;
    const analyser = { getFloatTimeDomainData(samples) { samples.fill(amplitude); } };
    class AudioContext {
      createAnalyser() { return analyser; }
      createMediaStreamSource() { return { connect() {} }; }
    }
    const state = { recording: true, heardSpeech: false, autoStoppedSilent: false };
    const context = vm.createContext({
      state, window: { AudioContext },
      $: () => ({ value: String(duration) }), Float32Array,
      performance: { now: () => now }, requestAnimationFrame(fn) { next = fn; return 1; },
      finishRecording() { stopped++; },
    });
    vm.runInContext(monitor + '\nmonitorSilence({}, 0);', context);
    next();
    assert.equal(state.heardSpeech, true);
    amplitude = 0; now = 1000 + duration - 20; next();
    assert.equal(stopped, 0, 'do not cut off a pause earlier than selected');
    now = 1000 + duration + 20; next();
    assert.equal(stopped, 1);
    assert.equal(state.autoStoppedSilent, false);
  }
});

test('hands-free silence timeout sets autoStoppedSilent so no empty audio is billed', () => {
  let now = 1000, next, stopped = 0;
  const analyser = { getFloatTimeDomainData(samples) { samples.fill(0); } };
  class AudioContext {
    createAnalyser() { return analyser; }
    createMediaStreamSource() { return { connect() {} }; }
  }
  const state = { recording: true, heardSpeech: false, autoStoppedSilent: false };
  const context = vm.createContext({
    state, window: { AudioContext },
    $: () => ({ value: '1200' }), Float32Array,
    performance: { now: () => now }, requestAnimationFrame(fn) { next = fn; return 1; },
    finishRecording() { stopped++; },
  });
  vm.runInContext(monitor + '\nmonitorSilence({}, 0);', context);
  next();
  assert.equal(stopped, 0);
  now = 16000; next();
  assert.equal(stopped, 1);
  assert.equal(state.heardSpeech, false);
  assert.equal(state.autoStoppedSilent, true);
});
