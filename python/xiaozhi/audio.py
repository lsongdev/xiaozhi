from __future__ import annotations

import logging
import math
import queue
import threading
from array import array

import opuslib
import pyaudio

log = logging.getLogger(__name__)


class AudioIO:
    """麦克风采集 + Opus 编解码 + 独立线程播放。"""

    def __init__(self, sample_rate: int, channels: int, frame_size: int):
        self.frame_size = frame_size
        self.level = 0.0  # 最近一帧麦克风音量，0~1
        self._pa = pyaudio.PyAudio()
        self._log_devices()

        stream_args = dict(
            format=pyaudio.paInt16,
            channels=channels,
            rate=sample_rate,
            frames_per_buffer=frame_size,
        )
        self._mic = self._pa.open(input=True, **stream_args)
        self._speaker = self._pa.open(output=True, **stream_args)
        self._encoder = opuslib.Encoder(sample_rate, channels, opuslib.APPLICATION_AUDIO)
        self._decoder = opuslib.Decoder(sample_rate, channels)

        # 播放放在独立线程，避免阻塞 WebSocket 接收
        self._playback: queue.Queue[bytes] = queue.Queue()
        self._closed = threading.Event()
        self._player = threading.Thread(target=self._play_loop, name="audio-player", daemon=True)
        self._player.start()

    def _log_devices(self):
        try:
            log.info("Default input device: %s", self._pa.get_default_input_device_info()["name"])
            log.info("Default output device: %s", self._pa.get_default_output_device_info()["name"])
        except OSError as e:
            log.warning("无法获取默认音频设备: %s", e)

    def read_opus(self) -> bytes:
        """阻塞读取一帧麦克风数据并编码为 Opus。"""
        pcm = self._mic.read(self.frame_size, exception_on_overflow=False)
        samples = array("h", pcm)
        rms = math.sqrt(sum(x * x for x in samples) / len(samples)) if samples else 0.0
        self.level = min(1.0, rms / 6000)
        return self._encoder.encode(pcm, self.frame_size)

    def play_opus(self, data: bytes):
        self._playback.put(data)

    def clear_playback(self):
        """丢弃尚未播放的音频（打断时使用）。"""
        while True:
            try:
                self._playback.get_nowait()
            except queue.Empty:
                return

    def _play_loop(self):
        while not self._closed.is_set():
            try:
                data = self._playback.get(timeout=0.1)
            except queue.Empty:
                continue
            try:
                self._speaker.write(self._decoder.decode(data, self.frame_size))
            except Exception as e:
                log.error("解码或播放音频时出错: %s", e)

    def close(self):
        self._closed.set()
        self._player.join()
        for stream in (self._mic, self._speaker):
            stream.stop_stream()
            stream.close()
        self._pa.terminate()
