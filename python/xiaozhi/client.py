from __future__ import annotations

import json
import logging
import threading
from enum import Enum
from typing import Callable

import websocket

from .audio import AudioIO
from .config import Config

log = logging.getLogger(__name__)


class State(Enum):
    DISCONNECTED = "disconnected"
    CONNECTING = "connecting"
    IDLE = "idle"
    LISTENING = "listening"
    SPEAKING = "speaking"


class XiaozhiClient:
    """小智 WebSocket 协议客户端。

    状态流转：
        DISCONNECTED -> CONNECTING -> (收到 hello) IDLE
        IDLE <-> LISTENING（上传麦克风音频）
        收到 tts start -> SPEAKING，tts stop -> IDLE（自动模式下立即重新 LISTENING）
    """

    def __init__(
        self,
        config: Config,
        audio: AudioIO,
        on_state: Callable[[State], None] = lambda s: None,
        on_text: Callable[[str, str], None] = lambda role, text: None,
    ):
        self.config = config
        self.audio = audio
        self.on_state = on_state
        self.on_text = on_text

        self.state = State.DISCONNECTED
        self.session_id: str | None = None
        self._lock = threading.RLock()
        self._ws: websocket.WebSocketApp | None = None
        self._ws_thread: threading.Thread | None = None

        self._stopped = threading.Event()
        self._capture_thread = threading.Thread(target=self._capture_loop, name="audio-capture", daemon=True)
        self._capture_thread.start()

    @property
    def manual(self) -> bool:
        return self.config.manual

    # ---- 对外操作 ----

    def connect(self):
        with self._lock:
            if self._ws_thread and self._ws_thread.is_alive():
                return
            self._set_state(State.CONNECTING)
            self._ws = websocket.WebSocketApp(
                self.config.ws_url,
                header=self.config.headers(),
                on_open=self._on_open,
                on_message=self._on_message,
                on_error=self._on_error,
                on_close=self._on_close,
            )
            self._ws_thread = threading.Thread(target=self._ws.run_forever, name="websocket", daemon=True)
            self._ws_thread.start()

    def toggle(self):
        """主按键：根据当前状态做“最自然”的那件事。"""
        with self._lock:
            match self.state:
                case State.DISCONNECTED:
                    self.connect()
                case State.SPEAKING:
                    self.abort()
                    self.start_listen()
                case State.LISTENING:
                    self.stop_listen()
                case State.IDLE:
                    self.start_listen()

    def set_manual(self, manual: bool):
        with self._lock:
            if manual == self.manual:
                return
            if self.state is State.LISTENING:
                self.stop_listen()
            self.config.manual = manual
            if not manual and self.state is State.IDLE:
                self.start_listen()

    def start_listen(self):
        with self._lock:
            if self.state not in (State.IDLE, State.SPEAKING):
                return
            self._send_json({"type": "listen", "state": "start", "mode": "manual" if self.manual else "auto"})
            self._set_state(State.LISTENING)

    def stop_listen(self):
        with self._lock:
            if self.state is not State.LISTENING:
                return
            self._send_json({"type": "listen", "state": "stop"})
            self._set_state(State.IDLE)

    def abort(self):
        with self._lock:
            self._send_json({"type": "abort"})
            self.audio.clear_playback()

    def close(self):
        self._stopped.set()
        if self._ws:
            self._ws.close()
        if self._ws_thread:
            self._ws_thread.join(timeout=3)
        self._capture_thread.join(timeout=1)

    # ---- 内部 ----

    def _set_state(self, state: State):
        if state is self.state:
            return
        log.debug("state: %s -> %s", self.state.value, state.value)
        self.state = state
        self.on_state(state)

    def _send_json(self, msg: dict):
        if self.session_id:
            msg = {"session_id": self.session_id, **msg}
        try:
            self._ws.send(json.dumps(msg))
            log.info("send: %s", msg)
        except Exception as e:
            log.error("发送消息失败: %s", e)

    def _capture_loop(self):
        # 持续读取麦克风，仅在 LISTENING 时上传，避免缓冲区积压旧音频
        while not self._stopped.is_set():
            try:
                frame = self.audio.read_opus()
            except Exception as e:
                log.error("读取麦克风失败: %s", e)
                self._stopped.wait(0.1)
                continue
            if self.state is State.LISTENING:
                try:
                    self._ws.send(frame, opcode=websocket.ABNF.OPCODE_BINARY)
                except Exception as e:
                    log.error("发送音频失败: %s", e)

    def _on_open(self, ws):
        log.info("WebSocket connected")
        self._send_json({
            "type": "hello",
            "version": 1,
            "transport": "websocket",
            "audio_params": {
                "format": "opus",
                "sample_rate": self.config.sample_rate,
                "channels": self.config.channels,
                "frame_duration": self.config.frame_duration,
            },
        })

    def _on_message(self, ws, message):
        if isinstance(message, bytes):
            self.audio.play_opus(message)
            return
        try:
            msg = json.loads(message)
        except json.JSONDecodeError:
            log.error("无法解析消息: %r", message)
            return
        log.info("recv: %s", msg)

        with self._lock:
            match msg.get("type"):
                case "hello":
                    self.session_id = msg.get("session_id")
                    self._set_state(State.IDLE)
                    if not self.manual:
                        self.start_listen()
                case "stt":
                    self.on_text("user", msg.get("text", ""))
                case "tts":
                    self._handle_tts(msg)
                case "goodbye":
                    if msg.get("session_id") == self.session_id:
                        self.session_id = None

    def _handle_tts(self, msg: dict):
        match msg.get("state"):
            case "start":
                self._set_state(State.SPEAKING)
            case "sentence_start":
                self._set_state(State.SPEAKING)
                if text := msg.get("text"):
                    self.on_text("assistant", text)
            case "stop":
                # 打断后可能已经切到 LISTENING，此时忽略
                if self.state is State.SPEAKING:
                    self._set_state(State.IDLE)
                    if not self.manual:
                        self.start_listen()

    def _on_error(self, ws, error):
        log.error("WebSocket 错误: %s", error)

    def _on_close(self, ws, code, reason):
        log.info("WebSocket closed: %s %s", code, reason)
        with self._lock:
            self.session_id = None
            self.audio.clear_playback()
            self._set_state(State.DISCONNECTED)
