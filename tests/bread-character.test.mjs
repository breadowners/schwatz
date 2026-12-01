import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('../public/bread-character.js', import.meta.url), 'utf8');
const { createBreadCharacter, speechEnvelope } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

function wav() {
  const buffer = new ArrayBuffer(44 + 140 * 2), view = new DataView(buffer);
  const text = (at, value) => [...value].forEach((letter, index) => view.setUint8(at + index, letter.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, buffer.byteLength - 8, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, 1000, true);
  view.setUint32(28, 2000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, 280, true);
  // Two silent windows, followed by two windows of speech.
  for (let index = 70; index < 140; index++) view.setInt16(44 + index * 2, index % 2 ? 8000 : -8000, true);
  return buffer;
}

test('speech envelope closes the mouth during silence and follows audible PCM samples', () => {
  const envelope = speechEnvelope(wav());
  assert.equal(envelope.seconds, 0.035);
  assert.deepEqual(envelope.levels.slice(0, 2), [0, 0]);
  assert.ok(envelope.levels[2] > 0.9);
  assert.equal(speechEnvelope(new ArrayBuffer(8)), null);
  assert.equal(speechEnvelope(wav().slice(0, 60)), null);
});

test('the face stops on interruption and delayed analysis cannot restart an old clip', async () => {
  const originalFrame = globalThis.requestAnimationFrame, originalCancel = globalThis.cancelAnimationFrame;
  let nextFrame;
  globalThis.requestAnimationFrame = callback => { nextFrame = callback; return 1; };
  globalThis.cancelAnimationFrame = () => { nextFrame = null; };
  try {
    const properties = {};
    const root = { dataset: {}, style: { setProperty(name, value) { properties[name] = value; } } };
    const character = createBreadCharacter(root, {});
    const audio = { paused: false, ended: false, currentTime: 0.08 };
    await character.speak(audio, { arrayBuffer: async () => wav() });
    assert.equal(root.dataset.state, 'speaking');
    assert.ok(Number(properties['--mouth-open']) > 0.9);
    character.setState('thinking');
    assert.equal(root.dataset.state, 'speaking', 'a pending tutor cannot override active speech');
    audio.paused = true; nextFrame();
    assert.equal(root.dataset.state, 'idle');
    assert.equal(properties['--mouth-open'], '0');
    let resolve;
    audio.paused = false;
    const pending = character.speak(audio, { arrayBuffer: () => new Promise(done => { resolve = done; }) });
    character.stop(); character.setState('listening');
    resolve(wav()); await pending;
    assert.equal(root.dataset.state, 'listening');
    assert.equal(nextFrame, null);
  } finally {
    globalThis.requestAnimationFrame = originalFrame; globalThis.cancelAnimationFrame = originalCancel;
  }
});
