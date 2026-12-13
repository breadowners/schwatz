import test from 'node:test';
import assert from 'node:assert/strict';
import {
  audioFormatFromMime,
  base64ToBlob,
  blobToBase64,
  compareTranscript,
  interruptedUpload,
  readNdjsonStream,
} from '../public/audio-upload.js';

test('audioFormatFromMime maps browser MediaRecorder MIME types', () => {
  assert.equal(audioFormatFromMime('audio/webm;codecs=opus'), 'webm');
  assert.equal(audioFormatFromMime('audio/mp4'), 'mp4');
  assert.equal(audioFormatFromMime('audio/ogg;codecs=opus'), 'ogg');
  assert.equal(audioFormatFromMime('audio/wav'), 'wav');
  assert.equal(audioFormatFromMime('audio/mpeg'), 'mp3');
  assert.equal(audioFormatFromMime(''), 'webm');
});

test('blobToBase64 and base64ToBlob round-trip binary audio accurately', async () => {
  const bytes = new Uint8Array([0, 1, 2, 127, 128, 254, 255]);
  const b64 = await blobToBase64(new Blob([bytes], { type: 'audio/webm' }));
  const restored = base64ToBlob(b64, 'audio/mpeg');
  assert.equal(restored.type, 'audio/mpeg');
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()), bytes);
});

test('readNdjsonStream parses chunked NDJSON events incrementally', async () => {
  const chunks = [
    '{"type":"transcript","text":"Moien!"}\n{"type":"reply_',
    'text","spoken":"Moien! Wéi geet et?"}\n',
    '{"type":"done","spoken":"Moien! Wéi geet et?"}\n',
  ];
  const encoder = new TextEncoder();
  let idx = 0;
  const response = {
    body: {
      getReader() {
        return {
          async read() {
            if (idx >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: encoder.encode(chunks[idx++]) };
          },
        };
      },
    },
  };
  const events = [];
  await readNdjsonStream(response, event => events.push(event));
  assert.deepEqual(events.map(e => e.type), ['transcript', 'reply_text', 'done']);
  assert.equal(events[0].text, 'Moien!');
  assert.equal(events[1].spoken, 'Moien! Wéi geet et?');
});

test('compareTranscript normalises punctuation and highlights differing words', () => {
  const exact = compareTranscript('Ech hätt gär ee Kaffi.', 'ech hätt gär ee kaffi');
  assert.equal(exact.exact, true);
  assert.equal(exact.words.every(w => w.matched), true);

  const partial = compareTranscript('Ech wëll ee Kaffi.', 'Ech wëllen ee Kaffi');
  assert.equal(partial.exact, false);
  assert.equal(partial.words[1].matched, false);
  assert.equal(partial.words[3].matched, true);
});

test('interruptedUpload identifies transient network and gateway failures', () => {
  assert.equal(interruptedUpload({ name: 'NetworkError' }), true);
  assert.equal(interruptedUpload({ status: 502 }), true);
  assert.equal(interruptedUpload({ status: 400 }), false);
  assert.equal(interruptedUpload({ status: 422 }), false);
});
