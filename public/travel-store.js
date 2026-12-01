// Only an explicit download saves study material. Recordings, keys and chats
// never enter this cache. A new pack replaces the previous one only on success.
export const PACK_PREFIX = 'schwatz-travel-';
export const MANIFEST = '/travel-pack.json';

export async function findPack(storage = caches) {
  const names = (await storage.keys()).filter(name => name.startsWith(PACK_PREFIX)).sort().reverse();
  for (const name of names) {
    const cache = await storage.open(name);
    const response = await cache.match(MANIFEST);
    if (response) return {name, cache, data: await response.json()};
  }
  return null;
}

export async function downloadPack({storage = caches, request = fetch, signal, wordLimit = 20, onProgress = () => {}} = {}) {
  const name = PACK_PREFIX + Date.now() + '-' + crypto.randomUUID();
  const cache = await storage.open(name);
  async function get(path) {
    signal?.throwIfAborted();
    const response = await request(path, {signal, cache: 'no-store'});
    if (!response.ok) throw new Error('The Mac could not supply all the practice audio. Keep it connected and try again.');
    return response;
  }
  try {
    const words = await (await get('/api/vocabulary')).json();
    const catalog = await (await get('/api/listening')).json();
    const vocabulary = words.slice(0, wordLimit).map(word => ({text: word.text, translation: word.translation,
      group: word.group, audio: `/api/reference-audio/${Number(word.id)}`}));
    const episodes = catalog.episodes.filter(episode => episode.audio_available).map(episode => ({
      id: episode.id, title: episode.title, guide: episode.guide, publisher: episode.publisher,
      audio: `/api/listening/${encodeURIComponent(episode.id)}/audio`, transcript: [],
    }));
    if (!vocabulary.length && !episodes.length) throw new Error('No practice material is available on this server yet.');
    const total = vocabulary.length + episodes.length;
    let completed = 0, bytes = 0;
    for (const item of [...vocabulary, ...episodes]) {
      onProgress({completed, total, bytes});
      if ('id' in item) {
        const detail = await (await get(`/api/listening/${encodeURIComponent(item.id)}`)).json();
        item.transcript = detail.transcript || [];
        item.translationNote = detail.translation_note || '';
      }
      const response = await get(item.audio);
      const blob = await response.blob();
      if (!blob.size) throw new Error('An audio download was empty. Please try again.');
      await cache.put(item.audio, new Response(blob, {headers: {'Content-Type': blob.type || 'audio/mpeg'}}));
      bytes += blob.size;
      completed++;
      onProgress({completed, total, bytes});
    }
    signal?.throwIfAborted();
    const data = {savedAt: new Date().toISOString(), vocabulary, episodes, bytes,
      missingEpisodes: catalog.episodes.length - episodes.length};
    // The manifest is the commit marker: interrupted packs are never selected.
    await cache.put(MANIFEST, new Response(JSON.stringify(data), {headers: {'Content-Type': 'application/json'}}));
    for (const old of await storage.keys()) {
      if (old.startsWith(PACK_PREFIX) && old !== name) await storage.delete(old);
    }
    return {name, cache, data};
  } catch (error) {
    await storage.delete(name);
    throw error;
  }
}

export async function removePacks(storage = caches) {
  for (const name of await storage.keys()) if (name.startsWith(PACK_PREFIX)) await storage.delete(name);
}
