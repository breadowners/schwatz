import {findPack, downloadPack, removePacks} from './travel-store.js?v=21';

const $ = id => document.getElementById(id);
let pack = null, controller = null, audioURL = null, items = [];
const audio = $('travel-audio');
const megabytes = bytes => (bytes / 1024 / 1024).toFixed(1) + ' MB';

function renderPack() {
  $('saved-practice').hidden = !pack;
  $('download-settings').open = !pack;
  $('download-title').textContent = pack ? 'Downloads' : 'Save audio';
  $('download-pack').textContent = pack ? 'Update saved audio' : 'Save for offline';
  $('empty-pack-note').hidden = !!pack;
  $('delete-pack').hidden = !pack;
  $('pack-status').textContent = pack
    ? `${pack.data.vocabulary.length + pack.data.episodes.length} saved · ${megabytes(pack.data.bytes)}`
    : 'No saved audio yet.';
  if (!pack) return;
  items = [...pack.data.vocabulary, ...pack.data.episodes];
  $('practice-item').replaceChildren(...items.map((item, index) => {
    const option = document.createElement('option'); option.value = index;
    option.textContent = item.text || `Listen: ${item.title}`; return option;
  }));
  $('practice-item').value = '0';
  showItem();
}

function renderTranscript(item) {
  const rows = item.transcript || [];
  $('travel-transcript').hidden = !rows.length;
  $('translation-note').textContent = item.translationNote || 'Saved English study translation.';
  $('travel-lines').replaceChildren(...rows.map(row => {
    const pair = document.createElement('div'); pair.className = 'listening-transcript-row';
    const original = document.createElement('p'); original.lang = 'lb'; original.textContent = row.text;
    const translation = document.createElement('p'); translation.textContent = row.translation;
    translation.className = 'listening-transcript-english';
    translation.lang = 'en';
    pair.append(original, translation); return pair;
  }));
}

async function showItem() {
  audio.pause(); audio.removeAttribute('src'); audio.load();
  if (audioURL) URL.revokeObjectURL(audioURL);
  audioURL = null;
  const item = items[Number($('practice-item').value)];
  if (!item || !pack) return;
  $('item-title').textContent = item.text || item.title;
  $('item-detail').textContent = item.translation || (item.id && !item.transcript?.length ? 'Translation not available for this recording.' : '');
  $('item-detail').lang = 'en';
  renderTranscript(item);
  const selectedPack = pack;
  const response = await pack.cache.match(item.audio);
  if (selectedPack !== pack || item !== items[Number($('practice-item').value)]) return;
  if (!response) { $('download-status').textContent = 'Saved audio is missing. Reconnect to the Mac and download again.'; return; }
  const blob = await response.blob();
  if (selectedPack !== pack || item !== items[Number($('practice-item').value)]) return;
  audioURL = URL.createObjectURL(blob); audio.src = audioURL;
  audio.playbackRate = Number($('travel-speed').value);
}

$('practice-item').addEventListener('change', showItem);
$('travel-speed').addEventListener('change', () => { audio.playbackRate = Number($('travel-speed').value); });
for (const [id, delta] of [['previous-item', -1], ['next-item', 1]]) {
  $(id).addEventListener('click', () => {
    $('practice-item').value = String((Number($('practice-item').value) + delta + items.length) % items.length);
    showItem();
  });
}
$('cancel-pack').addEventListener('click', () => controller?.abort());
$('delete-pack').addEventListener('click', async () => {
  audio.pause(); audio.removeAttribute('src'); audio.load();
  if (audioURL) URL.revokeObjectURL(audioURL);
  audioURL = null;
  try { await removePacks(); pack = null; items = []; renderPack(); $('download-status').textContent = 'Travel download removed from this browser.'; }
  catch { $('download-status').textContent = 'Could not remove the download. Try again.'; }
});
$('download-pack').addEventListener('click', async () => {
  controller = new AbortController();
  $('download-pack').disabled = $('delete-pack').disabled = true;
  $('cancel-pack').hidden = false; $('download-progress').hidden = false;
  $('download-status').textContent = 'Preparing audio…';
  try {
    pack = await downloadPack({signal: controller.signal, wordLimit: Number($('word-count').value), onProgress({completed, total, bytes}) {
      $('download-progress').max = total; $('download-progress').value = completed;
      $('download-status').textContent = `Saving ${completed} of ${total} · ${megabytes(bytes)}`;
    }});
    renderPack();
    const persistent = await navigator.storage?.persist?.().catch(() => false);
    $('storage-note').textContent = persistent ? 'The browser granted persistent storage for your download.' : 'Keep browser storage available and check your download before departure.';
    $('download-status').textContent = pack.data.missingEpisodes ? `Saved. ${pack.data.missingEpisodes} unavailable episodes skipped.` : 'Audio saved.';
  } catch (error) {
    $('download-status').textContent = error.name === 'AbortError' ? 'Download cancelled. Any previous completed download is still available.'
      : error.name === 'QuotaExceededError' ? 'Not enough browser storage. Free some space or choose 20 examples; any previous download is still available.'
      : 'Download failed. Keep the Mac and Tailscale connected, then retry. Any previous completed download is still available.';
  } finally {
    controller = null; $('download-pack').disabled = $('delete-pack').disabled = false;
    $('cancel-pack').hidden = true; $('download-progress').hidden = true;
  }
});

async function init() {
  if (!('serviceWorker' in navigator) || !('caches' in window) || !window.isSecureContext) {
    $('pack-status').textContent = 'Use the app’s HTTPS phone address in Safari or Chrome to save travel practice.'; return;
  }
  try {
    pack = await findPack(); renderPack();
    await navigator.serviceWorker.register('/sw.js');
    // Saving audio is enabled only after this version of the travel page is
    // cached, even when an older worker already controls the live app.
    const registration = await navigator.serviceWorker.ready;
    if (pack && await caches.match('/travel.html')) {
      $('download-pack').disabled = false;
      registration.update().catch(() => {});
      return;
    }
    await registration.update();
    const installing = registration.installing || registration.waiting;
    if (installing && installing.state !== 'activated') await new Promise((resolve, reject) => {
      installing.addEventListener('statechange', () => {
        if (installing.state === 'activated') resolve();
        if (installing.state === 'redundant') reject(new Error('Offline page installation failed'));
      });
    });
    if (!await caches.match('/travel.html')) throw new Error('The travel page was not saved');
    $('download-pack').disabled = false;
  } catch {
    $('download-status').textContent = 'Could not prepare offline storage. Reconnect and reload this page in a normal browser tab.';
  }
}
init();
