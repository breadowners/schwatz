import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../public/travel-store.js', import.meta.url), 'utf8');
const {downloadPack, findPack, removePacks, PACK_PREFIX, MANIFEST} = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

function harness() {
  const stores = new Map(), calls = [];
  const storage = {
    async keys() { return [...stores.keys()]; },
    async open(name) {
      if (!stores.has(name)) {
        const entries = new Map();
        stores.set(name, {async put(path, response) { entries.set(path, response.clone()); },
          async match(path) { return entries.get(path)?.clone(); }});
      }
      return stores.get(name);
    },
    async delete(name) { return stores.delete(name); },
  };
  const json = value => new Response(JSON.stringify(value));
  const request = async (path, options) => {
    calls.push({path, options});
    if (path === '/api/vocabulary') return json([{id: 3, text: 'Moien', translation: 'Hello', audio: 'private/vault/path'}, {id: 8, text: 'Merci'}]);
    if (path === '/api/listening') return json({episodes: [
      {id: 'chores', title: 'Housework', audio_available: true},
      {id: 'missing', title: 'Unavailable', audio_available: false, audio_url: 'https://external.test/audio'},
    ]});
    if (path === '/api/listening/chores') return json({transcript: [{text: 'Moien', translation: 'Hello'}], questions: [{answer: 1}]});
    return new Response('audio-bytes', {headers: {'Content-Type': 'audio/mpeg'}});
  };
  return {storage, calls, request};
}

test('explicit travel download saves local audio and study text, skips unavailable episodes and excludes private paths and answers', async () => {
  const h = harness(), progress = [];
  const pack = await downloadPack({...h, wordLimit: 1, onProgress: value => progress.push(value)});
  assert.equal(pack.data.vocabulary.length, 1);
  assert.equal(pack.data.episodes.length, 1);
  assert.equal(pack.data.missingEpisodes, 1);
  assert.equal(pack.data.episodes[0].transcript[0].text, 'Moien');
  assert.equal(pack.data.vocabulary[0].audio, '/api/reference-audio/3');
  assert.ok(!JSON.stringify(pack.data).includes('private/vault'));
  assert.ok(!JSON.stringify(pack.data).includes('questions'));
  assert.equal((await pack.cache.match('/api/reference-audio/3')).headers.get('Content-Type'), 'audio/mpeg');
  assert.equal(await (await pack.cache.match('/api/listening/chores/audio')).text(), 'audio-bytes');
  assert.ok(h.calls.every(call => call.path.startsWith('/api/') && !call.options.headers));
  assert.equal(progress.at(-1).completed, 2);
  assert.equal(progress.at(-1).bytes, 22);
  assert.equal((await findPack(h.storage)).name, pack.name);
});

test('failed or cancelled replacement deletes partial data and preserves the completed pack', async () => {
  const h = harness();
  const old = await downloadPack(h);
  for (const failure of ['network', 'empty', 'abort', 'quota']) {
    const controller = new AbortController();
    await assert.rejects(downloadPack({...h, signal: controller.signal, request: async (path, options) => {
      if (path.endsWith('/audio')) {
        if (failure === 'network') return new Response('unavailable', {status: 503});
        if (failure === 'empty') return new Response('');
        if (failure === 'quota') throw new DOMException('Full', 'QuotaExceededError');
        controller.abort(); controller.signal.throwIfAborted();
      }
      return h.request(path, options);
    }}));
    assert.deepEqual(await h.storage.keys(), [old.name]);
    assert.equal((await findPack(h.storage)).name, old.name);
  }
});

test('successful replacement and removal affect travel data only; unfinished packs are ignored', async () => {
  const h = harness();
  await h.storage.open('schwatz-shell-v20');
  const partial = await h.storage.open(PACK_PREFIX + 'partial');
  await partial.put('/audio', new Response('incomplete'));
  assert.equal(await findPack(h.storage), null);
  const old = await downloadPack(h);
  const replacement = await downloadPack({...h, wordLimit: 1});
  assert.ok(!(await h.storage.keys()).includes(old.name));
  assert.ok(await replacement.cache.match(MANIFEST));
  await removePacks(h.storage);
  assert.deepEqual(await h.storage.keys(), ['schwatz-shell-v20']);
});
