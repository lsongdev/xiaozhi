import { bindDialog, showDialog } from 'https://lsong.org/scripts/dom/dialog.js';
import { createDecoder, createEncoder } from 'https://lsong.org/scripts/audio/opus/index.js?release=5595336';

const form = document.querySelector('#connection');
const settings = document.querySelector('#settings');
const settingsButton = document.querySelector('#open-settings');
bindDialog(settings);
const openSettings = () => showDialog(settings, { initialFocus: '[data-dialog-close]' });
settingsButton.onclick = openSettings;
document.querySelector('#save-settings').onclick = () => {
  if (!form.reportValidity()) return;
  settings.close();
};
const connect = document.querySelector('#connect');
const remember = document.querySelector('#remember');
const forget = document.querySelector('#forget');
const savedStatus = document.querySelector('#saved-status');
const endpointInput = form.elements.endpoint;
const tokenInput = form.elements.token;
const storageKey = 'xiaozhi.connection.v1';
const rememberKey = 'xiaozhi.remember.v1';
let tokenEndpoint = null;

function forgetSaved() {
  try {
    localStorage.removeItem(storageKey);
    return true;
  } catch {
    return false;
  }
}

function setRememberPreference(enabled) {
  try {
    if (enabled) localStorage.removeItem(rememberKey);
    else localStorage.setItem(rememberKey, 'off');
  } catch {
    // This preference is best effort when browser storage is disabled.
  }
}

try {
  remember.checked = localStorage.getItem(rememberKey) !== 'off';
  const saved = remember.checked ? JSON.parse(localStorage.getItem(storageKey)) : null;
  if (saved && ['endpoint', 'deviceId', 'clientId', 'token'].every(key => typeof saved[key] === 'string' && saved[key])) {
    endpointInput.value = saved.endpoint;
    form.elements.device.value = saved.deviceId;
    form.elements.client.value = saved.clientId;
    tokenInput.value = saved.token;
    tokenEndpoint = saved.endpoint;
  }
} catch {
  // The browser may block storage, or the saved entry may be invalid.
}

endpointInput.addEventListener('input', () => {
  if (tokenEndpoint && endpointInput.value.trim() !== tokenEndpoint) {
    tokenInput.value = '';
    tokenEndpoint = null;
  }
});
remember.addEventListener('change', () => {
  setRememberPreference(remember.checked);
  if (remember.checked) savedStatus.textContent = '';
  if (!remember.checked) savedStatus.textContent = forgetSaved() ? '已关闭本机保存。' : '浏览器不允许清除已保存设置。';
});
forget.addEventListener('click', () => {
  const removed = forgetSaved();
  remember.checked = false;
  setRememberPreference(false);
  form.elements.device.value = '';
  form.elements.client.value = '';
  tokenInput.value = '';
  tokenEndpoint = null;
  endpointInput.value = endpointInput.defaultValue;
  savedStatus.textContent = removed ? '已清除本机保存的连接设置。' : '浏览器不允许清除已保存设置。';
});
const disconnect = document.querySelector('#disconnect');
const talk = document.querySelector('#talk');
const mode = document.querySelector('#mode');
const status = document.querySelector('#status');
const guidance = document.querySelector('#guidance');
const selectedMode = () => mode.querySelector(':checked').value;
const error = document.querySelector('#error');
const messages = document.querySelector('#messages');
const empty = document.querySelector('#empty');
const captureFormat = {format:'opus', sample_rate:16000, channels:1, frame_duration:60};
const states = {
  offline: '未连接', connecting: '正在连接', idle: '已连接',
  listening: '正在听', thinking: '等小智回复', speaking: '小智正在说',
};
let current = null;

function render() {
  const s = current;
  const state = s?.state || 'offline';
  const auto = selectedMode() === 'auto';
  status.textContent = states[state];
  status.dataset.state = state;
  const connected = state !== 'offline' && state !== 'connecting';
  const focus = document.activeElement;
  const keyboardFocus = focus?.matches(':focus-visible');
  connect.hidden = connected;
  connect.textContent = state === 'connecting' ? '正在连接…' : '连接小智';
  connect.setAttribute('aria-disabled', String(state === 'connecting'));
  talk.hidden = !connected;
  disconnect.disabled = !s;
  disconnect.textContent = state === 'connecting' ? '取消连接' : '结束会话';
  if (keyboardFocus && connected && focus === connect) talk.focus({preventScroll:true});
  if (keyboardFocus && !s && (focus === talk || focus === disconnect)) connect.focus({preventScroll:true});
  settingsButton.disabled = Boolean(s);
  mode.disabled = state === 'connecting' || Boolean(s?.hold || s?.audioPending || s?.autoActive) || !['offline','idle'].includes(state);
  talk.dataset.active = String(state === 'listening' || Boolean(s?.hold || s?.autoActive));
  talk.textContent = auto ? (s?.autoActive ? '暂停聆听' : '开始聆听')
    : state === 'listening' ? (s.hold?.kind === 'toggle' ? '点击发送' : '松开发送')
    : s?.hold ? '正在准备麦克风' : state === 'speaking' ? '按住打断并说话' : '按住说话';
  guidance.textContent = auto
    ? (s?.autoActive ? '小智会在回复后继续聆听，点暂停就会停止。' : '小智自动判断什么时候说完。')
    : '按住说话，松开发送。';
}
mode.addEventListener('change', render);
function show(s, state) {
  if (current !== s) return;
  s.state = state;
  render();
}
function append(speaker, content) {
  if (typeof content !== 'string' || !content.trim()) return;
  const item = document.createElement('li');
  const label = document.createElement('span');
  item.dataset.speaker = speaker;
  label.textContent = speaker;
  item.append(label, document.createTextNode(content));
  const follow = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 40;
  if (messages.children.length >= 100) messages.firstElementChild.remove();
  messages.append(item);
  empty.hidden = true;
  if (follow) messages.scrollTop = messages.scrollHeight;
}
function send(s, message) {
  if (s.socket.readyState === WebSocket.OPEN) s.socket.send(JSON.stringify(message));
}
function stopPlayback(s) {
  clearTimeout(s.resumeTimer);
  for (const node of s.playing) { try { node.stop(); } catch {} }
  s.playing.clear();
  s.nextAudio = s.ctx.currentTime;
}
function stopListening(s) {
  s.capture?.port.postMessage(false);
  s.stream?.getTracks().forEach(track => { track.enabled = false; });
}
function end(s, message = '', userEnded = false) {
  if (current !== s) return;
  // Invalidate this session before closing the socket or touching audio resources.
  // Pending permission, decoder, and playback callbacks cannot revive it.
  current = null;
  clearTimeout(s.setupTimer);
  clearTimeout(s.resumeTimer);
  s.socket.onopen = s.socket.onmessage = s.socket.onclose = s.socket.onerror = null;
  if (s.socket.readyState < WebSocket.CLOSING) {
    if (userEnded && s.stage === 'established' && s.state !== 'idle') {
      try { send(s, { type:'abort' }); } catch {}
    }
    try { s.socket.close(1000); } catch {}
  }
  s.stream?.getTracks().forEach(track => track.stop());
  stopPlayback(s);
  try { s.capture?.disconnect(); } catch {}
  try { s.encoder?.free(); } catch {}
  try { s.decoder?.free(); } catch {}
  s.ctx.close().catch(() => {});
  s.credentials = null;
  error.textContent = message;
  render();
}
function play(s, packet) {
  if (!s.decoder || s.state !== 'speaking') return;
  const pcm = s.decoder.decodeFloat(new Uint8Array(packet));
  const channels = s.decoder.channels;
  const buffer = s.ctx.createBuffer(channels, pcm.length / channels, s.decoder.sampleRate);
  for (let c = 0; c < channels; c++) {
    const output = buffer.getChannelData(c);
    for (let i = 0; i < output.length; i++) output[i] = pcm[i * channels + c];
  }
  const now = s.ctx.currentTime;
  if (s.nextAudio > now + 1.2) stopPlayback(s);
  const node = s.ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(s.ctx.destination);
  const at = Math.max(s.nextAudio, now + 0.035);
  s.nextAudio = at + buffer.duration;
  s.playing.add(node);
  node.onended = () => s.playing.delete(node);
  node.start(at);
}
async function prepareCapture(s) {
  if (s.capture) return true;
  if (!navigator.mediaDevices?.getUserMedia || !s.ctx.audioWorklet) {
    throw new Error('当前浏览器不支持麦克风或 AudioWorklet，请用 Safari 或 Chrome 打开。');
  }
  const stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
  if (current !== s) { stream.getTracks().forEach(t => t.stop()); return false; }
  s.stream = stream;
  stopListening(s);
  await s.ctx.audioWorklet.addModule('./capture.js');
  if (current !== s) return false;
  const encoder = await createEncoder({sampleRate:16000,channels:1,frameSize:960});
  if (current !== s) { encoder.free(); return false; }
  s.encoder = encoder;
  const capture = new AudioWorkletNode(s.ctx, 'xiaozhi-capture');
  const source = s.ctx.createMediaStreamSource(stream);
  // A connected muted sink keeps the worklet rendering without microphone feedback.
  const mute = s.ctx.createGain();
  mute.gain.value = 0;
  source.connect(capture).connect(mute).connect(s.ctx.destination);
  capture.port.onmessage = ({data}) => {
    if (current === s && s.state === 'listening' && s.socket.readyState === WebSocket.OPEN && s.socket.bufferedAmount < 65536) {
      try { s.socket.send(s.encoder.encodeFloat(data)); }
      catch { end(s, '麦克风音频编码失败。'); }
    }
  };
  s.capture = capture;
  return true;
}
async function listen(s, kind, stillActive) {
  if (current !== s || s.audioPending) return;
  s.audioPending = true;
  render();
  try {
    await s.ctx.resume();
    if (!(await prepareCapture(s)) || current !== s || !stillActive()) return;
    const interrupted = s.state === 'speaking' || s.state === 'thinking';
    if (interrupted) send(s,{type:'abort'});
    stopPlayback(s);
    s.mode = kind;
    s.acceptReply = true;
    send(s,{type:'listen',state:'start',mode:kind});
    s.stream.getTracks().forEach(track => { track.enabled = true; });
    s.capture.port.postMessage(true);
    show(s,'listening');
  } catch (e) {
    if (current !== s) return;
    s.autoActive = false;
    s.hold = null;
    s.stream?.getTracks().forEach(track => track.stop());
    s.stream = null;
    error.textContent = e.name === 'NotAllowedError' ? '未获得麦克风权限。' : (e.message || '无法启用麦克风。');
    show(s,'idle');
  } finally {
    s.audioPending = false;
    render();
  }
}
async function handle(s, data) {
  if (current !== s) return;
  if (data instanceof ArrayBuffer) { play(s,data); return; }
  let message;
  try { message = JSON.parse(data); } catch { return; }
  if (!message || typeof message !== 'object') return;
  const {type, state, text: content} = message;
  if (type === 'ready' && s.stage === 'relay') {
    s.stage = 'server';
    send(s,{type:'hello',version:1,transport:'websocket',audio_params:captureFormat});
  } else if (type === 'hello' && s.stage === 'server') {
    s.stage = 'initializing';
    const {sample_rate, channels} = message.audio_params || {};
    const decoder = await createDecoder({
      sampleRate:[8000,12000,16000,24000,48000].includes(sample_rate) ? sample_rate : 16000,
      channels: channels === 2 ? 2 : 1,
    });
    if (current !== s) { decoder.free(); return; }
    s.decoder = decoder;
    clearTimeout(s.setupTimer);
    s.stage = 'established';
    if (remember.checked) {
      try {
        localStorage.setItem(storageKey, JSON.stringify(s.credentials));
        savedStatus.textContent = '已记住这次连接。';
      } catch {
        savedStatus.textContent = '浏览器不允许保存，下次需要重新填写。';
      }
    }
    s.credentials = null;
    show(s,'idle');
  } else if (s.stage === 'established' && s.acceptReply && type === 'stt') {
    append('你',content);
  } else if (s.stage === 'established' && s.acceptReply && type === 'tts') {
    if (state === 'start') { stopListening(s); show(s,'speaking'); }
    if (state === 'sentence_start' && s.state === 'speaking') append('小智',content);
    if (state === 'stop' && s.state === 'speaking') {
      show(s,'thinking');
      s.resumeTimer = setTimeout(() => {
        if (current !== s || s.state !== 'thinking') return;
        if (s.autoActive && s.capture) void listen(s, 'auto', () => s.autoActive);
        else { s.acceptReply = false; show(s,'idle'); }
      }, Math.max(0, (s.nextAudio - s.ctx.currentTime) * 1000));
    }
  }
}

connect.addEventListener('click', event => {
  if (current) { event.preventDefault(); return; }
  if (form.checkValidity()) return;
  event.preventDefault();
  openSettings();
  form.reportValidity();
});
form.addEventListener('submit', event => {
  event.preventDefault();
  if (current) return;
  error.textContent = '';
  const values = new FormData(form);
  let ctx;
  try {
    const endpoint = new URL(values.get('endpoint'));
    if (endpoint.protocol !== 'wss:' && !(endpoint.protocol === 'ws:' && ['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname))) {
      throw new Error('请使用 wss://；仅本机测试允许 ws://。');
    }
    if (endpoint.search || endpoint.hash || endpoint.username || endpoint.password) throw new Error('连接地址不能包含凭据、参数或片段。');
    if (tokenEndpoint && tokenEndpoint !== endpoint.href) {
      tokenInput.value = '';
      tokenEndpoint = null;
      throw new Error('连接地址已更改，请重新输入设备 Token。');
    }
    const credentials = {
      endpoint: endpoint.href, deviceId: values.get('device').trim(),
      clientId: values.get('client').trim(), token: values.get('token').trim(),
    };
    if (!credentials.deviceId || !credentials.clientId || !credentials.token) {
      throw new Error('请填写设备 ID、客户端 ID 和设备 Token。');
    }
    tokenEndpoint = endpoint.href;
    ctx = new AudioContext();
    ctx.resume().catch(() => {});
    const socket = new WebSocket(endpoint);
    socket.binaryType = 'arraybuffer';
    const s = {ctx,socket,credentials,state:'connecting',stage:'relay',playing:new Set(),nextAudio:0};
    current = s;
    if (settings.open) settings.close();
    s.setupTimer = setTimeout(() => end(s,'等待小智响应超时，请检查设备凭据。'),15000);
    socket.onopen = () => {
      socket.onopen = null;
      const { deviceId, clientId, token } = credentials;
      send(s, { type:'connect', deviceId, clientId, token });
    };
    socket.onmessage = ({data}) => handle(s,data).catch(() => end(s,'处理小智音频或消息时出错。'));
    socket.onerror = () => end(s,'WebSocket 连接失败，请检查中继地址。');
    socket.onclose = () => end(s,s.stage === 'established' ? '连接已结束。' : '小智未接受连接，请检查设备 ID、客户端 ID 和 Token。');
    render();
  } catch (e) {
    ctx?.close().catch(() => {});
    error.textContent = e.message || '无法开始连接。';
  }
});
disconnect.onclick = () => { if (current) end(current, '', true); };
window.addEventListener('pagehide', () => { if (current) end(current, '', true); });
function pauseAuto(s) {
  s.autoActive = false;
  s.acceptReply = false;
  if (['listening','thinking','speaking'].includes(s.state)) send(s,{type:'abort'});
  stopListening(s);
  stopPlayback(s);
  show(s,'idle');
}

function startHold(kind, id) {
  const s = current;
  if (selectedMode() !== 'manual' || !s || s.hold || s.audioPending || s.stage !== 'established') return false;
  error.textContent = '';
  const hold = { kind, id };
  s.hold = hold;
  void listen(s, 'manual', () => s.hold === hold);
  return true;
}

function finishHold(kind, id, cancelled = false) {
  const s = current;
  if (!s?.hold || s.hold.kind !== kind || s.hold.id !== id) return;
  s.hold = null;
  if (s.state === 'listening') {
    stopListening(s);
    send(s, cancelled ? {type:'abort'} : {type:'listen',state:'stop'});
    if (cancelled) s.acceptReply = false;
    show(s, cancelled ? 'idle' : 'thinking');
  } else render();
}
talk.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || !startHold('pointer',event.pointerId)) return;
  talk.setPointerCapture(event.pointerId);
});
talk.addEventListener('pointerup', event => finishHold('pointer',event.pointerId));
for (const name of ['pointercancel','lostpointercapture']) {
  talk.addEventListener(name, event => finishHold('pointer',event.pointerId,true));
}
talk.addEventListener('contextmenu', event => event.preventDefault());
talk.addEventListener('keydown', event => {
  if (event.code !== 'Space' || selectedMode() !== 'manual') return;
  event.preventDefault();
  if (!event.repeat) startHold('key','Space');
});
talk.addEventListener('keyup', event => {
  if (event.code !== 'Space' || selectedMode() !== 'manual') return;
  event.preventDefault();
  finishHold('key','Space');
});
talk.addEventListener('blur', () => finishHold('key','Space',true));
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || !current) return;
  if (current.autoActive) pauseAuto(current);
  if (current.hold) finishHold(current.hold.kind,current.hold.id,true);
});
talk.onclick = event => {
  const s = current;
  if (!s || s.stage !== 'established') return;
  if (selectedMode() === 'auto') {
    if (s.autoActive) pauseAuto(s);
    else if (!s.audioPending) {
      error.textContent = '';
      s.autoActive = true;
      void listen(s, 'auto', () => s.autoActive);
    }
  } else if (event.detail === 0) {
    // Enter and assistive activation can toggle without needing to hold.
    if (s.hold?.kind === 'toggle') finishHold('toggle',0);
    else startHold('toggle',0);
  }
};
render();
