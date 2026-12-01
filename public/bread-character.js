// Animate the original Bread Owners portrait without changing its artwork.
// Mouth movement follows the local PCM speech clip; audio playback stays native.
export function speechEnvelope(buffer) {
  const view = new DataView(buffer);
  const text = (offset, length) => String.fromCharCode(...new Uint8Array(buffer, offset, length));
  if (view.byteLength < 44 || text(0, 4) !== 'RIFF' || text(8, 4) !== 'WAVE') return null;
  let format, channels, rate, bits, start, size;
  for (let offset = 12; offset + 8 <= view.byteLength;) {
    const length = view.getUint32(offset + 4, true);
    if (offset + 8 + length > view.byteLength) return null;
    const kind = text(offset, 4);
    if (kind === 'fmt ' && length >= 16) {
      format = view.getUint16(offset + 8, true); channels = view.getUint16(offset + 10, true);
      rate = view.getUint32(offset + 12, true); bits = view.getUint16(offset + 22, true);
    } else if (kind === 'data') { start = offset + 8; size = length; }
    offset += 8 + length + (length % 2);
  }
  if (!channels || !rate || start === undefined || !((format === 1 && bits === 16) || (format === 3 && bits === 32))) return null;
  const bytes = bits / 8, stride = bytes * channels, frames = Math.floor(size / stride);
  const windowSize = Math.max(1, Math.floor(rate * 0.035)), levels = [];
  for (let frame = 0; frame < frames; frame += windowSize) {
    let sum = 0, count = 0;
    for (let sample = frame; sample < Math.min(frame + windowSize, frames); sample += 3) {
      for (let channel = 0; channel < channels; channel++) {
        const offset = start + sample * stride + channel * bytes;
        const value = format === 1 ? view.getInt16(offset, true) / 32768 : view.getFloat32(offset, true);
        sum += value * value; count++;
      }
    }
    levels.push(Math.min(1, Math.sqrt(sum / Math.max(count, 1)) * 5));
  }
  return { levels, seconds: windowSize / rate };
}

export function createBreadCharacter(root, status) {
  if (!root) return { setState() {}, speak() {}, stop() {} };
  let frame = null, revision = 0, speakingAudio = null;
  const reducedMotion = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const labels = { idle: 'Your turn', thinking: 'Thinking…', listening: 'Listening…', speaking: 'Speaking…' };

  function setState(value) {
    if (value !== 'speaking' && speakingAudio && !speakingAudio.paused && !speakingAudio.ended) return;
    root.dataset.state = value;
    if (status) status.textContent = labels[value] || '';
  }

  function stop() {
    revision++; speakingAudio = null;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    root.style.setProperty('--mouth-open', '0');
    setState('idle');
  }

  async function speak(audio, blob) {
    stop();
    const current = revision;
    speakingAudio = audio;
    let envelope = null;
    // Do not delay play() or create an AudioContext: Safari keeps its normal
    // gesture permissions, and a failed analysis cannot mute the audio.
    if (blob?.arrayBuffer) {
      try { envelope = speechEnvelope(await blob.arrayBuffer()); } catch { /* Use a gentle fallback. */ }
    }
    if (current !== revision) return;
    function update() {
      if (current !== revision) return;
      if (audio.paused || audio.ended) { stop(); return; }
      setState('speaking');
      const time = audio.currentTime || 0;
      const level = envelope ? (envelope.levels[Math.floor(time / envelope.seconds)] || 0)
        : 0.25 + 0.55 * Math.abs(Math.sin(time * 13)) * Math.abs(Math.cos(time * 7));
      root.style.setProperty('--mouth-open', String(reducedMotion?.matches ? 0.4 : level));
      frame = requestAnimationFrame(update);
    }
    update();
  }

  return { setState, speak, stop };
}
