const TEMPORARY_STATUS = new Set([408, 502, 503, 504]);

export function interruptedUpload(error) {
  return ['TypeError', 'NetworkError'].includes(error?.name) || TEMPORARY_STATUS.has(error?.status);
}

export function audioFormatFromMime(mime) {
  const base = (mime || '').split(';')[0].trim().toLowerCase();
  if (base === 'audio/mp4' || base === 'audio/m4a' || base === 'audio/x-m4a') return 'mp4';
  if (base === 'audio/ogg') return 'ogg';
  if (base === 'audio/wav' || base === 'audio/x-wav') return 'wav';
  if (base === 'audio/mpeg' || base === 'audio/mp3') return 'mp3';
  return 'webm';
}

export async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64ToBlob(b64, mime = 'audio/mpeg') {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export async function readNdjsonStream(response, onEvent) {
  if (!response.body?.getReader) {
    const text = await response.text();
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (trimmed) await onEvent(JSON.parse(trimmed));
    }
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (line) await onEvent(JSON.parse(line));
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) await onEvent(JSON.parse(buffer.trim()));
}

const normaliseWord = word => word.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export function compareTranscript(target, heard) {
  const targetTokens = target.trim().split(/\s+/).filter(Boolean);
  const heardWords = new Set(heard.trim().split(/\s+/).map(normaliseWord).filter(Boolean));
  const words = targetTokens.map(token => {
    const clean = normaliseWord(token);
    return { token, matched: !clean || heardWords.has(clean) };
  });
  const normTarget = targetTokens.map(normaliseWord).filter(Boolean).join(' ');
  const normHeard = heard.trim().split(/\s+/).map(normaliseWord).filter(Boolean).join(' ');
  return {
    exact: Boolean(normTarget) && normTarget === normHeard,
    words,
    heard: heard.trim(),
  };
}
