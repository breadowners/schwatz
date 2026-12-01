import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('../public/audio-upload.js', import.meta.url), 'utf8');
const { readAudioResult } = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('a dropped first upload retries the same recording and returns its transcription', async () => {
  const recording = new Blob(['test-only-audio']), calls = [];
  const options = {method:'POST',body:recording};
  const result = await readAudioResult(async(path,request) => {
    calls.push([path,request.body]);
    if (calls.length === 1) throw new TypeError('Load failed');
    return {json:async()=>({text:'Moien!'})};
  }, '/api/transcribe', options);
  assert.deepEqual(result,{text:'Moien!'});
  assert.deepEqual(calls,[['/api/transcribe',recording],['/api/transcribe',recording]]);
});

test('a connection dropped while reading the response body also retries safely', async () => {
  let requests = 0;
  const result = await readAudioResult(async() => ({json:async() => {
    if (++requests === 1) throw new TypeError('Load failed');
    return {outcome:'no_clear_difference'};
  }}), '/api/pronunciation?target=Brout', {method:'POST',body:new Blob(['test'])});
  assert.equal(result.outcome,'no_clear_difference'); assert.equal(requests,2);
});

test('recording validation errors and paid model requests are never retried', async () => {
  let requests = 0;
  const invalid = Object.assign(new Error('No speech detected'),{status:422});
  await assert.rejects(readAudioResult(async()=>{requests++;throw invalid;}, '/api/transcribe', {method:'POST'}), invalid);
  assert.equal(requests,1);
  await assert.rejects(readAudioResult(async()=>{requests++;}, '/api/turn', {method:'POST'}), /limited to local speech/);
  assert.equal(requests,1);
});

test('reset or Finish cancels a queued upload retry', async () => {
  const controller = new AbortController(); let requests = 0;
  const result = readAudioResult(async()=>{requests++;throw new TypeError('Load failed');}, '/api/transcribe', {method:'POST',signal:controller.signal});
  await new Promise(resolve=>setTimeout(resolve,20)); controller.abort();
  await assert.rejects(result,error=>error.name==='AbortError');
  assert.equal(requests,1);
});

test('a persistent disconnect stops after one automatic retry', async () => {
  let requests = 0;
  await assert.rejects(readAudioResult(async()=>{requests++;throw new TypeError('Load failed');}, '/api/transcribe', {method:'POST'}), /Load failed/);
  assert.equal(requests,2);
});
