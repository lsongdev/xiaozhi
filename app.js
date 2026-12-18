import { createDecoder, createEncoder } from './vendor/dist/index.js';

const form = document.querySelector('#connection');
const settings = document.querySelector('#settings');
const connect = document.querySelector('#connect');
const disconnect = document.querySelector('#disconnect');
const talk = document.querySelector('#talk');
const mode = document.querySelector('#mode');
const status = document.querySelector('#status');
const error = document.querySelector('#error');
const messages = document.querySelector('#messages');
const empty = document.querySelector('#empty');
const captureFormat = {format:'opus', sample_rate:16000, channels:1, frame_duration:60};
const text = {
  offline: ['未连接','开始说话'],
  connecting: ['正在连接','开始说话'],
  idle: ['已连接','开始说话'],
  listening: ['正在听','结束说话'],
  thinking: ['等小智回复','取消等待'],
  speaking: ['小智正在说','打断并说话'],
};
let current = null;

function render() {
  const state = current?.state || 'offline';
  [status.textContent, talk.textContent] = text[state];
  connect.hidden = Boolean(current);
  disconnect.hidden = !current;
  talk.disabled = state === 'offline' || state === 'connecting' || Boolean(current?.audioPending);
  mode.disabled = state !== 'offline' && state !== 'idle';
}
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
  if (messages.children.length >= 100) messages.firstElementChild.remove();
  messages.append(item);
  empty.hidden = true;
  messages.scrollTop = messages.scrollHeight;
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
function end(s, message = '') {
  if (current !== s) return;
  current = null;
  clearTimeout(s.setupTimer);
  stopPlayback(s);
  stopListening(s);
  s.stream?.getTracks().forEach(track => track.stop());
  s.capture?.disconnect();
  s.encoder?.free();
  s.decoder?.free();
  s.ctx.close().catch(() => {});
  if (s.socket.readyState < WebSocket.CLOSING) s.socket.close();
  error.textContent = message;
  settings.open = true;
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
async function listen(s) {
  if (current !== s || s.audioPending) return;
  s.audioPending = true;
  render();
  try {
    await s.ctx.resume();
    if (!(await prepareCapture(s)) || current !== s) return;
    if (s.state === 'speaking' || s.state === 'thinking') send(s,{type:'abort'});
    stopPlayback(s);
    s.mode = mode.value;
    send(s,{type:'listen',state:'start',mode:s.mode});
    s.stream.getTracks().forEach(track => { track.enabled = true; });
    s.capture.port.postMessage(true);
    show(s,'listening');
  } catch (e) {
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
    settings.open = false;
    show(s,'idle');
  } else if (s.stage === 'established' && type === 'stt') {
    append('你',content);
  } else if (s.stage === 'established' && type === 'tts') {
    if (state === 'start') { stopListening(s); show(s,'speaking'); }
    if (state === 'sentence_start' && s.state === 'speaking') append('小智',content);
    if (state === 'stop' && s.state === 'speaking') {
      show(s,'thinking');
      s.resumeTimer = setTimeout(() => {
        if (current !== s || s.state !== 'thinking') return;
        if (s.mode === 'auto' && s.capture) void listen(s);
        else show(s,'idle');
      }, Math.max(0, (s.nextAudio - s.ctx.currentTime) * 1000));
    }
  }
}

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
    ctx = new AudioContext();
    ctx.resume().catch(() => {});
    const socket = new WebSocket(endpoint);
    socket.binaryType = 'arraybuffer';
    const s = {ctx,socket,state:'connecting',stage:'relay',playing:new Set(),nextAudio:0};
    current = s;
    s.setupTimer = setTimeout(() => end(s,'等待小智响应超时，请检查设备凭据。'),15000);
    socket.onopen = () => send(s,{type:'connect',deviceId:values.get('device').trim(),clientId:values.get('client').trim(),token:values.get('token').trim()});
    socket.onmessage = ({data}) => handle(s,data).catch(() => end(s,'处理小智音频或消息时出错。'));
    socket.onerror = () => end(s,'WebSocket 连接失败，请检查中继地址。');
    socket.onclose = () => end(s,s.stage === 'established' ? '连接已结束。' : '小智未接受连接，请检查设备 ID、客户端 ID 和 Token。');
    render();
  } catch (e) {
    ctx?.close().catch(() => {});
    error.textContent = e.message || '无法开始连接。';
  }
});
disconnect.onclick = () => { if (current) end(current); };
talk.onclick = () => {
  const s = current;
  if (!s) return;
  if (s.state === 'listening') {
    stopListening(s);
    send(s,{type:'listen',state:'stop'});
    show(s,'thinking');
  } else if (s.state === 'thinking') {
    send(s,{type:'abort'});
    stopPlayback(s);
    show(s,'idle');
  } else if (s.state === 'idle' || s.state === 'speaking') {
    error.textContent = '';
    void listen(s);
  }
};
