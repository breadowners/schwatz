import { createDailyPractice } from './daily-practice.js?v=22';
import { createListeningView } from './listening-ui.js?v=25';
import { createBreadCharacter } from './bread-character.js?v=21';
import { createTextPages, watchPracticeViewport } from './text-pages.js?v=21';
import {
  audioFormatFromMime,
  base64ToBlob,
  blobToBase64,
  compareTranscript,
  interruptedUpload,
  readNdjsonStream,
} from './audio-upload.js?v=29';

const $ = id => document.getElementById(id);
const icons = {
  settings: '<path d="m12 3 1.3 2.3 2.6.1 1.3 2.3-1.2 2.3 1.2 2.3-1.3 2.3-2.6.1L12 17l-1.3-2.3-2.6-.1-1.3-2.3L8 10 6.8 7.7l1.3-2.3 2.6-.1L12 3Z"/><circle cx="12" cy="10" r="2.6"/>',
  chat: '<path d="M19 11a7 7 0 0 1-7 7H5l-3 3v-9a8 8 0 0 1 8-8h2a7 7 0 0 1 7 7Z"/><path d="M7 10h7M7 13h4"/>',
  wave: '<path d="M3 10v4M7 6v12M11 3v18M15 7v10M19 5v14M23 10v4"/>',
  book: '<path d="M12 5v15M12 5C9 3 5 3 2 4v15c3-1 7-1 10 1 3-2 7-2 10-1V4c-3-1-7-1-10 1Z"/>',
  restaurant: '<path d="M4 3v7c0 3 6 3 6 0V3M7 3v18M19 3v18M19 3c-4 4-4 9 0 9"/>',
  phone: '<path d="m7 3-4 2c-1 7 9 17 16 16l2-4-5-3-2 2c-3-1-5-3-6-6l2-2-3-5Z"/>',
  train: '<rect x="5" y="3" width="14" height="15" rx="4"/><path d="M5 10h14M12 3v7M8 18l-2 3M16 18l2 3M8 14h1M15 14h1"/>',
  home: '<path d="m3 10 9-7 9 7M5 9v12h14V9M9 21v-7h6v7"/>',
  restart: '<path d="M4 8V3M4 8h5M4 8a8 8 0 1 1-1 8"/>',
  play: '<path d="m9 4 12 8-12 8V4Z"/>',
  pause: '<path d="M8 4v16M16 4v16"/>',
  volume: '<path d="m11 4-5 5H2v6h4l5 5V4ZM15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  bulb: '<path d="M8 15a6 6 0 1 1 8 0v3H8v-3ZM9 22h6M8 18h8"/>',
  keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h1m3 0h1m3 0h1m3 0h1M6 13h1m3 0h1m3 0h1m3 0h1M7 16h10"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
};
function icon(name) { return `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.chat}</svg>`; }
document.querySelectorAll('[data-icon]').forEach(el => { el.innerHTML = icon(el.dataset.icon); });

const state = {
  scenarios: [], selected: 'restaurant', mode: 'conversation', started: false, finished: false,
  messages: [], corrections: [], status: null,
  busy: false, recording: false, recorder: null, stream: null, chunks: [],
  heardSpeech: false, autoStoppedSilent: false,
  lastRecording: null, recordingURL: null, playing: null, audioURL: null,
  generation: 0, controller: null, timer: null, audioContext: null, monitor: null,
  speechAudio: null, speechClip: null,
  vocabulary: [], vocabIndex: 0, vocabGroup: '', customTarget: '',
  pendingReply: false, userGesture: false,
  byokKey: '', keyController: null,
};

state.character = createBreadCharacter($('bread-character'), $('character-status'));
state.textPages = [];
createTextPages($('repeat-copy'));
watchPracticeViewport();

const optionIds = ['hands-free', 'auto-speak', 'slow-voice', 'show-translations', 'check-transcript', 'auto-stop'];
let savedModel = '';
try {
  const saved = JSON.parse(localStorage.getItem('schwatz-settings') || '{}');
  optionIds.forEach(id => {
    if (typeof saved[id] === 'boolean') {
      // Reset older hands-free / auto-stop defaults unless explicitly chosen in v4+.
      if ((id === 'hands-free' || id === 'auto-stop') && (saved.settingsVersion || 0) < 4) return;
      $(id).checked = saved[id];
    }
  });
  if (typeof saved.model === 'string') {
    const cleaned = saved.model.replace(/^byok\/openrouter\//, '');
    if ((saved.settingsVersion || 0) >= 5 || cleaned !== 'google/gemini-3.1-flash-lite') {
      savedModel = cleaned;
    }
  }
  if ((saved.settingsVersion || 0) >= 3 && [1000, 1200, 2000, 3000].includes(saved.pauseMs)) {
    $('pause-duration').value = String(saved.pauseMs);
  }
} catch { /* Storage may be unavailable; defaults still apply. */ }

function saveSettings() {
  savedModel = $('model-select').value;
  try {
    localStorage.setItem('schwatz-settings', JSON.stringify({
      ...Object.fromEntries(optionIds.map(id => [id, $(id).checked])),
      model: savedModel,
      pauseMs: Number($('pause-duration').value) || 2000,
      settingsVersion: 5,
    }));
  } catch {}
}

optionIds.forEach(id => $(id).addEventListener('change', () => {
  if (id === 'hands-free' && $('hands-free').checked) $('auto-stop').checked = true;
  saveSettings();
}));
$('pause-duration').addEventListener('change', saveSettings);
$('model-select').addEventListener('change', () => { saveSettings(); updateModelInfo(); });

function selectedScenario() { return state.scenarios.find(s => s.id === state.selected); }
function hasApiAccess() {
  if (!state.status) return false;
  if (state.status.auth_required && !state.status.authenticated) return false;
  return Boolean(state.status.server_key_configured || state.byokKey);
}
function microphoneReady() { return hasApiAccess(); }

function showError(message, retry = false, retryRecording = false) {
  $('error-text').textContent = message;
  $('error-box').hidden = false;
  $('retry-button').hidden = !retry;
  $('retry-recording-button').hidden = !retryRecording;
}
function clearError() { $('error-box').hidden = true; }

function updateModelInfo() {
  if (state.mode === 'listening') {
    $('connection-text').textContent = 'Listening';
    $('runtime-label').textContent = 'INLL · original audio';
    return;
  }
  const selected = $('model-select').value;
  const label = state.status?.model_labels?.[selected] || selected || 'OpenRouter';
  const ready = hasApiAccess();
  if (state.status?.auth_required && !state.status?.authenticated) {
    $('connection-text').textContent = 'Locked';
  } else if (!ready) {
    $('connection-text').textContent = 'Key needed';
  } else {
    $('connection-text').textContent = 'Online';
  }
  $('model-detail').textContent = state.byokKey
    ? 'Using your personal OpenRouter key in this tab for speech recognition, conversation and voice.'
    : state.status?.server_key_configured
      ? 'Server OpenRouter API connected for speech recognition, conversation and voice.'
      : 'No server key configured. Add a personal OpenRouter key below to start.';
  $('runtime-label').textContent = `${label} · OpenRouter API`;
}

const SILENT_WAV = 'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
function unlockAudio() {
  if (state.speechAudio) return;
  const audio = new Audio();
  state.speechAudio = audio;
  try {
    audio.src = SILENT_WAV;
    const p = audio.play();
    if (p?.then) p.then(() => audio.pause()).catch(() => {});
  } catch {}
}

function setBusy(busy, label = 'Thinking…', detail = '') {
  state.busy = busy;
  state.character?.setState(busy ? 'thinking' : state.recording ? 'listening' : 'idle');
  $('mic-label').textContent = busy ? label : 'Tap to speak';
  $('mic-detail').textContent = busy ? detail : ($('hands-free').checked && state.mode !== 'repeat' ? 'Hands-free on' : '');
  if (!state.recording) $('mic-button').setAttribute('aria-label', 'Start recording');
  $('mic-button').classList.toggle('busy', busy);
  $('mic-button').disabled = busy || !microphoneReady() || !state.started;
  $('send-typed').disabled = busy;
  $('send-transcript').disabled = busy;
  $('model-select').disabled = busy || state.recording;
  $('type-button').hidden = state.mode === 'repeat';
  $('hint-button').hidden = state.mode !== 'conversation';
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.byokKey && path.startsWith('/api/')) {
    headers['X-Provider-Key'] = state.byokKey;
  }
  let response;
  try {
    response = await fetch(path, { ...options, headers });
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    const failure = new Error('The connection was interrupted. Please retry.');
    failure.name = 'NetworkError';
    throw failure;
  }
  if (!response.ok) {
    let message = `Request failed (${response.status}).`;
    try {
      const body = await response.json();
      message = typeof body.detail === 'string' ? body.detail : 'Please check your input and retry.';
    } catch {}
    const failure = new Error(message);
    failure.status = response.status;
    if (response.status === 401 && state.status?.auth_required && !$('auth-dialog').open) {
      openAuthDialog();
    }
    throw failure;
  }
  return response;
}

function openAuthDialog() {
  $('auth-error').hidden = true;
  if (!$('auth-dialog').open) $('auth-dialog').showModal();
  $('access-code').focus();
}

async function loadStatus() {
  try {
    state.status = await (await api('/api/status')).json();
    const ready = state.mode === 'listening' || hasApiAccess();
    $('connection').className = `connection ${ready ? 'ready' : ''}`;
    const models = state.status.models || [];
    const previous = savedModel || (state.started ? $('model-select').value : state.status.model);
    $('model-select').replaceChildren(...models.map(id => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = state.status.model_labels?.[id] || id;
      return option;
    }));
    $('model-select').value = models.includes(previous) ? previous : (state.status.model || models[0] || '');
    updateModelInfo();
    $('setup-detail').textContent = `STT: ${state.status.recognition}. Voice: ${state.status.voice}. ${state.status.privacy}`;
    if (state.status.auth_required && !state.status.authenticated) {
      $('start-button').textContent = 'Unlock to start';
      $('start-button').disabled = false;
      openAuthDialog();
    } else if (!hasApiAccess()) {
      $('start-button').textContent = 'Add API key';
      $('start-button').disabled = false;
    } else {
      $('start-button').textContent = 'Start conversation';
      $('start-button').disabled = false;
    }
    if (!state.busy && !state.recording) setBusy(false);
  } catch {
    $('connection').className = 'connection error';
    $('connection-text').textContent = 'Disconnected';
    $('setup-detail').textContent = 'Cannot reach the Schwätz server. Check your connection and reload.';
    setTimeout(loadStatus, 5000);
  }
}

function renderScenarios() {
  $('level-select').replaceChildren(...state.practice.levels.map(level => {
    const option = document.createElement('option');
    option.value = level;
    option.textContent = level === 'A2' ? 'A2 · Sproochentest speaking' : level;
    return option;
  }));
  $('level-select').value = state.practice.level;
}

function renderPractice() {
  const scenario = selectedScenario();
  $('scenario-title').textContent = scenario.title;
  $('mission').textContent = scenario.mission;
  $('daily-topic').textContent = scenario.title;
  $('practice-picture').hidden = !scenario.picture;
  if (scenario.picture) $('practice-picture').src = scenario.picture;
}

function stopAudio() {
  state.character?.stop();
  if (state.playing) {
    state.playing.pause();
    state.playing.onended = null;
    state.playing.onerror = null;
    state.playing = null;
  }
  if (state.audioURL) {
    URL.revokeObjectURL(state.audioURL);
    state.audioURL = null;
  }
}

function resetSession() {
  state.generation++;
  state.controller?.abort();
  state.controller = null;
  state.pendingReply = false;
  stopAudio();
  cancelRecording();
  state.speechClip = null;
  state.messages = [];
  state.corrections = [];
  state.started = false;
  state.userGesture = false;
  state.finished = false;
  document.body.classList.remove('conversation-finished');
  document.body.classList.toggle('phone-practice', state.mode !== 'listening');
  $('character-stage').hidden = state.mode === 'listening';
  $('finish-button').hidden = true;
  $('conversation-summary').hidden = true;
  $('summary-corrections').hidden = true;
  $('summary-corrections').replaceChildren();
  state.textPages.forEach(pages => pages.destroy());
  state.textPages = [];
  $('conversation').replaceChildren();
  $('conversation').hidden = true;
  $('welcome').hidden = false;
  $('conversation-history-list').replaceChildren();
  $('conversation-history').hidden = true;
  $('conversation-history').open = false;
  $('speaking-dock').hidden = true;
  $('transcript-check').hidden = true;
  $('type-panel').hidden = true;
  $('audio-actions').hidden = true;
  $('export-button').hidden = true;
  $('repeat-result').replaceChildren();
  if (state.recordingURL) URL.revokeObjectURL(state.recordingURL);
  state.recordingURL = null;
  state.lastRecording = null;
  clearError();
  setBusy(false);
}

function selectScenario(id) {
  resetSession();
  state.selected = id;
  renderScenarios();
  renderPractice();
  if (state.mode === 'repeat') openRepeat();
  $('hint-button').hidden = state.mode === 'review';
}

function archivePreviousAssistantTurn() {
  const conversation = $('conversation');
  if (conversation.querySelector('.message.assistant')) {
    $('conversation-history-list').append(...conversation.childNodes);
  }
}

function addMessage(role, content, data = {}) {
  const conversation = $('conversation');
  if (role === 'assistant') archivePreviousAssistantTurn();
  const message = document.createElement('article');
  message.className = `message ${role}${data.streaming ? ' streaming' : ''}`;
  const name = document.createElement('div');
  name.className = 'message-name';
  name.textContent = role === 'user' ? 'You' : 'Schwätz';
  const body = document.createElement('div');
  body.className = 'message-body';
  body.textContent = content;
  const copy = document.createElement('div');
  copy.className = 'message-copy';
  copy.append(body);
  message.append(name, copy);
  if (role === 'assistant' && !data.streaming) {
    decorateAssistantMessage(message, copy, content, data);
  }
  conversation.append(message);
  if (role === 'assistant' && !data.streaming) {
    state.textPages.push(createTextPages(copy));
  }
  conversation.scrollTop = conversation.scrollHeight;
  return message;
}

function decorateAssistantMessage(message, copy, content, data) {
  message.classList.remove('streaming');
  const controls = document.createElement('div');
  controls.className = 'message-controls';
  const replay = document.createElement('button');
  replay.className = 'text-button';
  replay.innerHTML = icon('volume') + ' Replay';
  replay.addEventListener('click', () => { state.userGesture = true; playText(content, false); });
  const translate = document.createElement('button');
  translate.className = 'text-button';
  translate.textContent = 'English';
  const translation = document.createElement('p');
  translation.className = 'translation';
  translation.textContent = data.translation || '';
  translation.hidden = !$('show-translations').checked || !data.translation;
  translate.addEventListener('click', () => { translation.hidden = !translation.hidden; });
  if (!data.translation) translate.hidden = true;
  const practise = document.createElement('button');
  practise.className = 'text-button';
  practise.textContent = 'Practise';
  practise.addEventListener('click', () => { setMode('repeat'); useCustomTarget(data.better_sentence || content); });
  copy.append(translation);
  controls.append(replay, translate, practise);
  message.append(controls);
  if (data.better_sentence) {
    const feedback = document.createElement('div');
    feedback.className = 'wording-feedback';
    const label = document.createElement('strong');
    label.textContent = 'Better phrasing';
    const better = document.createElement('div');
    better.className = 'better-sentence';
    better.textContent = data.better_sentence;
    feedback.append(label, better);
    if (data.feedback) {
      const explanation = document.createElement('div');
      explanation.textContent = data.feedback;
      feedback.append(explanation);
    }
    const listen = document.createElement('button');
    listen.className = 'text-button';
    listen.textContent = 'Hear it';
    listen.addEventListener('click', () => playText(data.better_sentence, false, true));
    feedback.append(listen);
    message.append(feedback);
  }
}

async function playAudioBlob(blob, cacheKey, allowNextRecording, slow = false) {
  const generation = state.generation;
  stopAudio();
  state.speechClip = cacheKey ? { key: cacheKey, blob } : null;
  setBusy(true, 'Speaking…', '');
  const audio = state.speechAudio ||= new Audio();
  state.audioURL = URL.createObjectURL(blob);
  audio.src = state.audioURL;
  state.playing = audio;
  audio.playbackRate = slow || $('slow-voice').checked ? 0.85 : 1.0;
  audio.onplay = () => { state.character?.speak(audio, blob); };
  audio.onpause = () => { state.character?.stop(); };
  audio.onended = () => {
    if (generation !== state.generation) return;
    stopAudio();
    setBusy(false);
    if (allowNextRecording && microphoneReady() && $('hands-free').checked && state.userGesture && !document.hidden && !state.finished) {
      startRecording();
    }
  };
  audio.onerror = () => {
    if (generation === state.generation) {
      stopAudio();
      setBusy(false);
      showError('Audio playback failed. Tap Replay to listen.');
    }
  };
  try {
    await audio.play();
    if (generation === state.generation) {
      clearError();
      $('mic-button').disabled = !microphoneReady();
      $('mic-label').textContent = 'Tap to interrupt';
      $('mic-detail').textContent = '';
    }
  } catch (error) {
    if (error.name === 'AbortError' || generation !== state.generation) return;
    stopAudio();
    setBusy(false);
    showError(error.name === 'NotAllowedError'
      ? 'Tap Replay to allow audio playback in your browser.'
      : error.message);
  }
}

async function playText(text, allowNextRecording, slow = false) {
  if (state.recording || (state.pendingReply && !allowNextRecording)) return;
  const generation = state.generation;
  stopAudio();
  if (!$('auto-speak').checked && allowNextRecording) {
    setBusy(false);
    if (microphoneReady() && $('hands-free').checked && state.userGesture && !document.hidden) startRecording();
    return;
  }
  setBusy(true, 'Speaking…');
  const controller = new AbortController();
  state.controller = controller;
  try {
    const key = `speak:${text}`;
    let blob = state.speechClip?.key === key ? state.speechClip.blob : null;
    if (!blob) {
      const response = await api('/api/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, slow }),
        signal: controller.signal,
      });
      blob = await response.blob();
    }
    if (generation !== state.generation) return;
    await playAudioBlob(blob, key, allowNextRecording, slow);
  } catch (error) {
    if (error.name === 'AbortError' || generation !== state.generation) return;
    stopAudio();
    setBusy(false);
    showError(error.message);
  }
}

async function startSession() {
  clearError();
  state.userGesture = true;
  if (state.status?.auth_required && !state.status?.authenticated) {
    openAuthDialog();
    return;
  }
  if (!hasApiAccess()) {
    $('own-key-section').open = true;
    $('settings-dialog').showModal();
    $('provider-key').focus();
    return;
  }
  // Prime the Audio element synchronously during the user click for Safari/iOS.
  unlockAudio();
  state.selected = state.practice.choose();
  renderPractice();
  const scenario = selectedScenario();
  state.started = true;
  $('finish-button').hidden = false;
  $('welcome').hidden = true;
  $('conversation').hidden = false;
  $('speaking-dock').hidden = false;
  state.messages = [{ role: 'assistant', content: scenario.opening }];
  addMessage('assistant', scenario.opening, { translation: scenario.translation });
  await playText(scenario.opening, true);
}

function finishSession() {
  if (!state.started || !['conversation', 'review'].includes(state.mode)) return;
  state.generation++;
  state.controller?.abort();
  state.controller = null;
  stopAudio();
  cancelRecording();
  document.activeElement?.blur();
  state.pendingReply = false;
  state.started = false;
  state.userGesture = false;
  state.finished = true;
  $('conversation-history-list').append(...$('conversation').childNodes);
  $('conversation-history').hidden = false;
  $('conversation-history').open = true;
  for (const id of ['character-stage', 'speaking-dock', 'transcript-check', 'type-panel', 'finish-button']) $(id).hidden = true;
  $('conversation-summary').hidden = false;
  $('export-button').hidden = false;
  const replies = state.messages.filter(m => m.role === 'user').length;
  state.practice?.complete(state.selected, replies);
  $('conversation-count').textContent = `${replies} ${replies === 1 ? 'reply' : 'replies'} · ${selectedScenario().title}`;
  renderSummaryCorrections();
  clearError();
  setBusy(false);
  document.body.classList.remove('phone-practice');
  document.body.classList.add('conversation-finished');
  state.textPages.forEach(pages => pages.refresh());
  window.scrollTo({ top: 0 });
}

function renderSummaryCorrections() {
  const container = $('summary-corrections');
  container.replaceChildren();
  if (!state.corrections.length) {
    container.hidden = true;
    return;
  }
  const heading = document.createElement('h3');
  heading.textContent = 'Notes from this conversation';
  container.append(heading);
  for (const item of state.corrections) {
    const row = document.createElement('div');
    row.className = 'summary-correction-item';
    const better = document.createElement('div');
    better.className = 'better-sentence';
    better.textContent = item.better_sentence;
    row.append(better);
    if (item.feedback) {
      const note = document.createElement('p');
      note.textContent = item.feedback;
      row.append(note);
    }
    const listen = document.createElement('button');
    listen.className = 'text-button';
    listen.textContent = 'Hear it';
    listen.addEventListener('click', () => playText(item.better_sentence, false, true));
    row.append(listen);
    container.append(row);
  }
  container.hidden = false;
}

async function finishAssistantTurn(data, generation, streamingBubble = null) {
  if (generation !== state.generation) return;
  const spoken = data.spoken || data.reply;
  state.messages.push({ role: 'assistant', content: spoken });
  if (data.better_sentence) {
    state.corrections.push({
      said: state.messages.filter(m => m.role === 'user').at(-1)?.content || '',
      better_sentence: data.better_sentence,
      feedback: data.feedback || '',
    });
  }
  if (streamingBubble) {
    const body = streamingBubble.querySelector('.message-body');
    const copy = streamingBubble.querySelector('.message-copy');
    if (body) body.textContent = spoken;
    decorateAssistantMessage(streamingBubble, copy, spoken, data);
    state.textPages.push(createTextPages(copy));
    $('conversation').scrollTop = $('conversation').scrollHeight;
  } else {
    addMessage('assistant', spoken, data);
  }
  $('export-button').hidden = false;
  state.pendingReply = false;

  if (!$('auto-speak').checked) {
    setBusy(false);
    if (microphoneReady() && $('hands-free').checked && state.userGesture && !document.hidden) startRecording();
    return;
  }
  if (data.audio) {
    const blob = base64ToBlob(data.audio, data.audio_mime || 'audio/mpeg');
    await playAudioBlob(blob, `speak:${spoken}`, true);
  } else if (data.audio_error) {
    setBusy(false);
    showError(data.audio_error);
  } else {
    await playText(spoken, true);
  }
}

async function submitTurn(text, retry = false) {
  text = text.trim();
  if (!text || state.busy || state.finished) return;
  clearError();
  $('transcript-check').hidden = true;
  const generation = state.generation;
  if (!retry) {
    state.messages.push({ role: 'user', content: text });
    addMessage('user', text);
  }
  state.pendingReply = true;
  setBusy(true, 'Replying…', '');
  const controller = new AbortController();
  state.controller = controller;
  try {
    const response = await api('/api/turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        scenario: state.selected,
        messages: state.messages.slice(-24),
        model: $('model-select').value,
        mode: state.mode === 'review' ? 'review' : 'conversation',
        speak: $('auto-speak').checked,
      }),
      signal: controller.signal,
    });
    const data = await response.json();
    await finishAssistantTurn(data, generation);
  } catch (error) {
    if (error.name === 'AbortError' || generation !== state.generation) return;
    state.pendingReply = false;
    setBusy(false);
    showError(error.message, true);
  }
}

async function submitVoiceTurn(blob, generation) {
  clearError();
  setBusy(true, 'Listening…', 'Understanding your reply');
  const controller = new AbortController();
  state.controller = controller;
  state.pendingReply = true;
  let receivedTranscript = false;
  let streamingBubble = null;
  try {
    const audio = await blobToBase64(blob);
    if (generation !== state.generation) return;
    const response = await api('/api/voice-turn', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audio,
        format: audioFormatFromMime(blob.type),
        scenario: state.selected,
        messages: state.messages.slice(-23),
        model: $('model-select').value,
        mode: state.mode === 'review' ? 'review' : 'conversation',
        speak: $('auto-speak').checked,
      }),
      signal: controller.signal,
    });
    await readNdjsonStream(response, async event => {
      if (generation !== state.generation) return;
      if (event.type === 'transcript') {
        receivedTranscript = true;
        state.messages.push({ role: 'user', content: event.text });
        addMessage('user', event.text);
        setBusy(true, 'Replying…', '');
      } else if (event.type === 'reply_text') {
        streamingBubble = addMessage('assistant', event.spoken, { streaming: true });
      } else if (event.type === 'done') {
        await finishAssistantTurn(event, generation, streamingBubble);
      } else if (event.type === 'error') {
        const err = new Error(event.detail || 'Could not complete this turn. Please retry.');
        err.status = event.status || 502;
        throw err;
      }
    });
    if (generation === state.generation && state.pendingReply) {
      throw new Error('The reply stream ended early. Please retry.');
    }
  } catch (error) {
    if (error.name === 'AbortError' || generation !== state.generation) return;
    if (streamingBubble) streamingBubble.remove();
    state.pendingReply = false;
    setBusy(false);
    if (receivedTranscript) {
      showError(error.message, true, false);
    } else {
      const canRetryRecording = Boolean(state.lastRecording);
      showError(
        interruptedUpload(error)
          ? 'Your recording could not reach the server. Tap Retry recording.'
          : error.message,
        false,
        canRetryRecording,
      );
    }
  }
}

function cleanupMicrophone() {
  clearInterval(state.timer);
  state.timer = null;
  cancelAnimationFrame(state.monitor);
  state.monitor = null;
  state.stream?.getTracks().forEach(track => track.stop());
  state.stream = null;
  state.audioContext?.close().catch(() => {});
  state.audioContext = null;
  state.recording = false;
  state.character?.setState('idle');
  $('mic-button').classList.remove('recording');
  $('mic-button').innerHTML = icon('mic');
  $('mic-button').setAttribute('aria-label', 'Start recording');
  $('record-clock').textContent = '';
}

function cancelRecording() {
  if (state.recorder && state.recorder.state !== 'inactive') {
    state.recorder.onstop = null;
    state.recorder.stop();
  }
  state.recorder = null;
  cleanupMicrophone();
}

function finishRecording() {
  if (state.recorder?.state === 'recording') state.recorder.stop();
}

async function startRecording() {
  if (state.recording) { finishRecording(); return; }
  if (state.pendingReply) {
    showError('Please retry your previous reply or start a new conversation.');
    return;
  }
  // Pressing the mic interrupts spoken output (barge-in), but doesn't cancel an in-flight API call.
  if (state.busy && !state.playing) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    showError('Microphone access requires HTTPS.');
    return;
  }
  if (!window.MediaRecorder) {
    showError('This browser cannot record audio. Please use current Safari, Chrome, or Firefox.');
    return;
  }
  stopAudio();
  unlockAudio();
  setBusy(false);
  clearError();
  $('transcript-check').hidden = true;
  state.userGesture = true;
  state.heardSpeech = false;
  state.autoStoppedSilent = false;
  const generation = state.generation;
  setBusy(true, 'Opening microphone…', '');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (generation !== state.generation || document.hidden) {
      stream.getTracks().forEach(t => t.stop());
      return;
    }
    state.stream = stream;
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']
      .find(t => MediaRecorder.isTypeSupported(t));
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    state.recorder = recorder;
    state.chunks = [];
    state.recording = true;
    recorder.ondataavailable = event => { if (event.data.size) state.chunks.push(event.data); };
    recorder.onerror = () => { cancelRecording(); setBusy(false); showError('Recording stopped unexpectedly. Please retry.'); };
    recorder.onstop = async () => {
      const silentTimeout = state.autoStoppedSilent && !state.heardSpeech;
      const blob = new Blob(state.chunks, { type: recorder.mimeType || 'audio/webm' });
      cleanupMicrophone();
      state.recorder = null;
      if (generation !== state.generation) return;
      if (silentTimeout) {
        setBusy(false);
        return;
      }
      state.lastRecording = blob;
      if (state.recordingURL) URL.revokeObjectURL(state.recordingURL);
      state.recordingURL = URL.createObjectURL(blob);
      $('audio-actions').hidden = false;
      await handleRecording(blob, generation);
    };
    recorder.start(200);
    state.busy = false;
    $('mic-button').disabled = false;
    $('mic-button').classList.add('recording');
    state.character?.setState('listening');
    $('mic-button').innerHTML = icon('stop');
    $('mic-button').setAttribute('aria-label', 'Stop recording and send');
    $('mic-label').textContent = $('auto-stop').checked ? 'Listening…' : 'Recording · Tap stop to send';
    $('mic-detail').textContent = $('auto-stop').checked ? 'Pause to send, or tap to stop.' : 'Take your time, then tap stop.';
    const started = performance.now();
    state.timer = setInterval(() => {
      const seconds = Math.floor((performance.now() - started) / 1000);
      $('record-clock').textContent = `0:${String(seconds).padStart(2, '0')}`;
      if (seconds >= (state.mode === 'repeat' ? 20 : 60)) finishRecording();
    }, 250);
    if ($('auto-stop').checked || $('hands-free').checked) monitorSilence(stream, started);
  } catch (error) {
    cleanupMicrophone();
    setBusy(false);
    showError(
      error.name === 'NotAllowedError'
        ? 'Allow microphone access in your browser, then tap the microphone again.'
        : error.name === 'NotFoundError'
          ? 'No microphone was found. Connect one or use Type instead.'
          : `Could not start recording: ${error.message}`,
    );
  }
}

function monitorSilence(stream, started) {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    const context = new AudioContext();
    state.audioContext = context;
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    let heardSpeech = false;
    let lastSound = started;
    let noiseFloor = 0.003;
    const pauseMs = Number($('pause-duration').value) || 2000;
    function check() {
      if (!state.recording) return;
      analyser.getFloatTimeDomainData(samples);
      const rms = Math.sqrt(samples.reduce((total, sample) => total + sample * sample, 0) / samples.length);
      const now = performance.now();
      if (!heardSpeech && now - started < 300) {
        noiseFloor = Math.min(0.012, Math.max(noiseFloor, rms));
      }
      const threshold = Math.max(0.005, noiseFloor * 2.2);
      if (rms > threshold) { heardSpeech = true; state.heardSpeech = true; lastSound = now; }
      if (heardSpeech && now - lastSound > pauseMs && now - started > pauseMs) {
        finishRecording();
        return;
      }
      if (!heardSpeech && now - started > 15000) {
        state.autoStoppedSilent = true;
        finishRecording();
        return;
      }
      state.monitor = requestAnimationFrame(check);
    }
    state.monitor = requestAnimationFrame(check);
  } catch { /* Stop button and 60s limit still apply. */ }
}

async function handleRecording(blob, generation) {
  if (state.mode === 'repeat') {
    await checkRepeatRecording(blob, generation);
    return;
  }
  if ($('check-transcript').checked) {
    setBusy(true, 'Transcribing…');
    const controller = new AbortController();
    state.controller = controller;
    try {
      const response = await api('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': blob.type || 'audio/webm' },
        body: blob,
        signal: controller.signal,
      });
      const data = await response.json();
      if (generation !== state.generation) return;
      setBusy(false);
      $('heard-text').value = data.text;
      $('transcript-check').hidden = false;
      $('heard-text').focus();
    } catch (error) {
      if (error.name === 'AbortError' || generation !== state.generation) return;
      setBusy(false);
      showError(error.message, false, Boolean(state.lastRecording));
    }
    return;
  }
  await submitVoiceTurn(blob, generation);
}

// --- Sounds (Listen & Repeat via OpenRouter STT + TTS) ---
function groupWords() { return state.vocabulary.filter(item => item.group === state.vocabGroup); }
function repeatTarget() {
  if (state.customTarget) return state.customTarget;
  return groupWords()[state.vocabIndex]?.text || '';
}
function useCustomTarget(text) {
  text = text.trim();
  if (!text) return;
  cancelRecording();
  state.generation++;
  state.controller?.abort();
  stopAudio();
  setBusy(false);
  state.customTarget = text;
  $('repeat-text').textContent = text;
  $('repeat-translation').textContent = 'Your phrase · say it once';
  $('spoken-target').textContent = text;
  $('repeat-result').replaceChildren();
  $('custom-target').value = text;
  $('reference-button').disabled = !hasApiAccess();
}
function openRepeat() {
  $('welcome').hidden = true;
  $('conversation').hidden = true;
  $('repeat-panel').hidden = false;
  $('speaking-dock').hidden = false;
  state.started = true;
  $('scenario-title').textContent = 'Listen & repeat';
  $('practice-label').textContent = 'Sounds';
  $('hint-button').hidden = true;
  $('type-button').hidden = true;
  $('source-button').hidden = true;
  renderWord();
  setBusy(false);
}
function renderWord() {
  state.customTarget = '';
  $('custom-target').value = '';
  const words = groupWords();
  state.vocabIndex = Math.max(0, Math.min(state.vocabIndex, words.length - 1));
  const word = words[state.vocabIndex];
  $('repeat-text').textContent = word?.text || 'No vocabulary found';
  $('repeat-translation').textContent = word?.translation || '';
  $('spoken-target').textContent = repeatTarget();
  $('word-position').textContent = `${words.length ? state.vocabIndex + 1 : 0} / ${words.length}`;
  $('repeat-result').replaceChildren();
  $('previous-word').disabled = !state.vocabIndex;
  $('next-word').disabled = state.vocabIndex >= words.length - 1;
  $('reference-button').disabled = !word;
}

async function checkRepeatRecording(blob, generation) {
  setBusy(true, 'Checking…');
  const controller = new AbortController();
  state.controller = controller;
  try {
    const response = await api('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'audio/webm' },
      body: blob,
      signal: controller.signal,
    });
    const data = await response.json();
    if (generation !== state.generation) return;
    setBusy(false);
    renderRepeatComparison(repeatTarget(), data.text);
  } catch (error) {
    if (error.name === 'AbortError' || generation !== state.generation) return;
    setBusy(false);
    showError(error.message, false, Boolean(state.lastRecording));
  }
}

function renderRepeatComparison(target, heard) {
  const diff = compareTranscript(target, heard);
  const box = document.createElement('section');
  box.className = `sound-feedback ${diff.exact ? 'no_clear_difference' : 'possible_difference'}`;
  const label = document.createElement('strong');
  label.className = 'field-label';
  label.textContent = diff.exact ? 'Transcript matched' : 'Compare with target';
  const summary = document.createElement('p');
  summary.textContent = diff.exact
    ? `Heard: “${diff.heard}” — matched the target words.`
    : `Heard: “${diff.heard}” — listen again and compare the highlighted words.`;
  const tokens = document.createElement('div');
  tokens.className = 'word-diff';
  for (const w of diff.words) {
    const chip = document.createElement('span');
    chip.className = w.matched ? 'word-ok' : 'word-miss';
    chip.textContent = w.token;
    tokens.append(chip);
  }
  const hear = document.createElement('button');
  hear.className = 'text-button';
  hear.textContent = 'Hear target slowly';
  hear.addEventListener('click', () => playText(target, false, true));
  const note = document.createElement('small');
  note.textContent = 'Based on Luxembourgish speech recognition (transcript comparison, not a phonetic grade).';
  box.append(label, summary, tokens, hear, note);
  $('repeat-result').replaceChildren(box);
  if (!diff.exact && $('auto-speak').checked) playText(target, false, true);
}

// --- Mode & UI event wiring ---
const listeningView = createListeningView({
  api,
  onError: showError,
  getModel: () => $('model-select').value || state.status?.model,
});

function setMode(mode) {
  listeningView.close();
  resetSession();
  state.mode = mode;
  state.selected = state.practice.choose();
  renderPractice();
  document.body.classList.toggle('phone-practice', mode !== 'listening');
  document.querySelectorAll('.mode-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.mode === mode);
    tab.setAttribute('aria-current', tab.dataset.mode === mode ? 'page' : 'false');
  });
  if (mode !== 'conversation' && mode !== 'review') $('practice-picture').hidden = true;
  $('repeat-panel').hidden = true;
  $('source-button').hidden = mode === 'repeat' || mode === 'listening';
  $('type-button').hidden = false;
  $('character-stage').hidden = mode === 'listening';
  $('character-stage').dataset.mode = mode;
  $('listening-panel').hidden = mode !== 'listening';
  $('restart-button').hidden = mode === 'listening';
  $('repeat-options').hidden = mode !== 'repeat';
  $('listening-topics').hidden = mode !== 'listening';
  $('conversation-options').hidden = mode === 'repeat' || mode === 'listening';
  $('scenario-title').textContent = selectedScenario().title;
  $('practice-label').textContent = 'Speaking';
  $('hint-button').hidden = false;
  $('mission').textContent = selectedScenario().mission;
  if (mode === 'repeat') openRepeat();
  if (mode === 'listening') {
    $('welcome').hidden = true;
    $('practice-label').textContent = 'Listening';
    $('scenario-title').textContent = 'Listen & understand';
    listeningView.open();
  }
  history.replaceState(null, '', mode === 'listening' ? '#listening' : location.pathname + location.search);
  loadStatus();
}

$('start-button').addEventListener('click', startSession);
$('finish-button').addEventListener('click', finishSession);
$('new-conversation-button').addEventListener('click', () => { state.practice.choose(true); setMode('conversation'); });
$('level-select').addEventListener('change', () => selectScenario(state.practice.setLevel($('level-select').value)));
$('restart-button').addEventListener('click', () => setMode(state.mode));
$('mic-button').addEventListener('click', startRecording);
$('send-transcript').addEventListener('click', () => submitTurn($('heard-text').value, false));
$('send-typed').addEventListener('click', () => {
  const text = $('typed-text').value;
  if (!text.trim()) return;
  $('typed-text').value = '';
  $('type-panel').hidden = true;
  $('typed-text').blur();
  submitTurn(text);
});
$('typed-text').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); $('send-typed').click(); }
});
$('type-button').addEventListener('click', () => {
  $('type-panel').hidden = !$('type-panel').hidden;
  if (!$('type-panel').hidden) $('typed-text').focus();
});
$('hint-button').addEventListener('click', () => {
  $('hint-text').textContent = selectedScenario().hint;
  $('hint-dialog').showModal();
});
$('retry-button').addEventListener('click', () => {
  if (state.busy || state.recording) return;
  submitTurn(state.messages.at(-1)?.content || '', true);
});
$('retry-recording-button').addEventListener('click', () => {
  if (!state.lastRecording || state.busy || state.recording || state.pendingReply || state.finished) return;
  clearError();
  handleRecording(state.lastRecording, state.generation);
});
$('my-audio-button').addEventListener('click', async () => {
  if (!state.recordingURL || state.recording || (state.busy && !state.playing)) return;
  stopAudio();
  setBusy(false);
  const audio = new Audio(state.recordingURL);
  state.playing = audio;
  audio.onended = stopAudio;
  try { await audio.play(); } catch { showError('Could not play your recording.'); }
});
document.querySelectorAll('.mode-tab').forEach(tab => tab.addEventListener('click', () => setMode(tab.dataset.mode)));
$('settings-button').addEventListener('click', () => { loadStatus(); $('settings-dialog').showModal(); });
document.querySelectorAll('.close-dialog').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
$('source-button').addEventListener('click', async () => {
  try {
    const source = await (await api(`/api/source/${state.selected}`)).json();
    $('source-path').textContent = `${source.path} · ${source.section}`;
    $('source-text').textContent = source.text;
    $('source-dialog').showModal();
  } catch (error) { showError(error.message); }
});
$('vocab-group').addEventListener('change', () => {
  cancelRecording(); state.generation++; state.vocabGroup = $('vocab-group').value; state.vocabIndex = 0; stopAudio(); setBusy(false); renderWord();
});
for (const [id, change] of [['previous-word', -1], ['next-word', 1]]) {
  $(id).addEventListener('click', () => {
    cancelRecording(); state.generation++; state.vocabIndex += change; stopAudio(); setBusy(false); renderWord();
  });
}
$('reference-button').addEventListener('click', async () => {
  const word = groupWords()[state.vocabIndex];
  if (!word || state.recording) return;
  state.userGesture = true;
  await playText(repeatTarget(), false, $('slow-voice').checked);
});
$('use-custom-target').addEventListener('click', () => useCustomTarget($('custom-target').value));
$('practice-recording').addEventListener('change', async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file || state.mode !== 'repeat' || state.busy || state.recording) return;
  if (file.size > 8 * 1024 * 1024) { showError('Use a short audio file under 8 MB.'); return; }
  stopAudio(); clearError();
  const generation = state.generation;
  const type = /\.wav$/i.test(file.name) ? 'audio/wav' : /\.(m4a|mp4)$/i.test(file.name) ? 'audio/mp4' : /\.mp3$/i.test(file.name) ? 'audio/mpeg' : file.type;
  const blob = new Blob([file], { type });
  state.lastRecording = blob;
  if (state.recordingURL) URL.revokeObjectURL(state.recordingURL);
  state.recordingURL = URL.createObjectURL(blob);
  $('audio-actions').hidden = false;
  await handleRecording(blob, generation);
});
$('export-button').addEventListener('click', () => {
  const lines = [
    `# ${selectedScenario().title}`,
    '',
    ...state.messages.map(m => `**${m.role === 'user' ? 'Me' : 'Partner'}:** ${m.content}`),
  ];
  if (state.corrections.length) {
    lines.push('', '## Notes & corrections', ...state.corrections.map(c => `- **${c.better_sentence}** — ${c.feedback}`));
  }
  const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/markdown' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `Schwatz-${state.selected}-${new Date().toISOString().slice(0, 10)}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { cancelRecording(); stopAudio(); if (!state.pendingReply) setBusy(false); }
});
window.addEventListener('pagehide', () => {
  cancelRecording(); stopAudio();
  state.keyController?.abort(); state.keyController = null; state.byokKey = '';
});

// --- Passcode unlock ---
async function submitAccessCode() {
  const code = $('access-code').value.trim();
  if (!code) { $('auth-error').textContent = 'Enter the passcode.'; $('auth-error').hidden = false; return; }
  $('unlock-button').disabled = true;
  $('auth-error').hidden = true;
  try {
    await api('/api/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    $('access-code').value = '';
    $('auth-dialog').close();
    await loadStatus();
  } catch (error) {
    $('auth-error').textContent = error.message;
    $('auth-error').hidden = false;
  } finally {
    $('unlock-button').disabled = false;
  }
}
$('unlock-button').addEventListener('click', submitAccessCode);
$('access-code').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); submitAccessCode(); }
});

// --- Optional personal OpenRouter key ---
async function connectOwnKey() {
  if (state.busy || state.recording) { $('key-status').textContent = 'Finish the current turn first.'; return; }
  const key = $('provider-key').value.trim();
  $('provider-key').value = '';
  if (!key || key.length < 20 || key.length > 512 || /[^\x21-\x7e]/.test(key)) {
    $('key-status').textContent = 'Paste a valid OpenRouter API key without spaces.';
    return;
  }
  state.keyController?.abort();
  const controller = new AbortController();
  state.keyController = controller;
  $('connect-key').disabled = true;
  $('key-status').textContent = 'Checking key…';
  try {
    await api('/api/key/verify', {
      method: 'POST',
      headers: { 'X-Provider-Key': key },
      signal: controller.signal,
    });
    if (state.keyController !== controller) return;
    state.byokKey = key;
    $('disconnect-key').hidden = false;
    $('key-status').textContent = 'Connected for this tab.';
    await loadStatus();
  } catch (error) {
    if (error.name !== 'AbortError' && state.keyController === controller) {
      $('key-status').textContent = error.message;
    }
  } finally {
    if (state.keyController === controller) $('connect-key').disabled = false;
  }
}
function disconnectOwnKey() {
  state.keyController?.abort();
  state.keyController = null;
  state.byokKey = '';
  $('disconnect-key').hidden = true;
  $('key-status').textContent = 'Disconnected.';
  loadStatus();
}
$('connect-key').addEventListener('click', connectOwnKey);
$('disconnect-key').addEventListener('click', disconnectOwnKey);
$('provider-key').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); connectOwnKey(); }
});

async function init() {
  try {
    const [scenarios, words] = await Promise.all([
      api('/api/scenarios').then(r => r.json()),
      api('/api/vocabulary').then(r => r.json()),
    ]);
    state.scenarios = scenarios;
    state.vocabulary = words;
    let storage;
    try { storage = localStorage; } catch {}
    state.practice = createDailyPractice(scenarios, storage);
    state.selected = state.practice.choose();
    renderScenarios();
    renderPractice();
    const groups = [...new Set(words.map(w => w.group))];
    state.vocabGroup = groups[0] || '';
    $('vocab-group').replaceChildren(...groups.map(group => {
      const option = document.createElement('option');
      option.value = group;
      option.textContent = group;
      return option;
    }));
    setMode(location.hash === '#listening' ? 'listening' : 'conversation');
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  } catch (error) {
    showError(error.message);
  }
}
init();
