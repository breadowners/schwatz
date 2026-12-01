const AUDIO_ENDPOINTS = new Set(['/api/transcribe', '/api/pronunciation']);
const TEMPORARY_STATUS = new Set([408, 502, 503, 504]);

export function interruptedUpload(error) {
  return ['TypeError', 'NetworkError'].includes(error?.name) || TEMPORARY_STATUS.has(error?.status);
}

function pause(signal) {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new DOMException('Recording cancelled.', 'AbortError')); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, 600);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

export async function readAudioResult(api, path, options) {
  // Only local speech analysis can repeat. Never replay a billed model request.
  if (!AUDIO_ENDPOINTS.has(path.split('?')[0]) || options.method !== 'POST') {
    throw new Error('Audio recovery is limited to local speech analysis.');
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    if (options.signal?.aborted) throw new DOMException('Recording cancelled.', 'AbortError');
    try {
      return await (await api(path, options)).json();
    } catch (error) {
      if (error.name === 'AbortError' || options.signal?.aborted) throw error;
      if (attempt === 1 || !interruptedUpload(error)) throw error;
      await pause(options.signal);
    }
  }
}
