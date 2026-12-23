from __future__ import annotations

import logging
import sys
from contextlib import contextmanager

from rich.live import Live

from .audio import AudioIO
from .client import XiaozhiClient
from .config import Config, parse_args
from .tui import TUI, LogBuffer


@contextmanager
def keyboard():
    """进入单键模式，返回 read_key(timeout) -> str | None，无需按回车。"""
    if sys.platform == "win32":
        import msvcrt
        import time

        def read_key(timeout: float) -> str | None:
            end = time.monotonic() + timeout
            while time.monotonic() < end:
                if msvcrt.kbhit():
                    return msvcrt.getwch()
                time.sleep(0.02)
            return None

        yield read_key
        return

    import select
    import termios
    import tty

    fd = sys.stdin.fileno()
    old = termios.tcgetattr(fd)
    tty.setcbreak(fd)  # 保留 Ctrl-C 信号与换行输出

    def read_key(timeout: float) -> str | None:
        ready, _, _ = select.select([sys.stdin], [], [], timeout)
        return sys.stdin.read(1) if ready else None

    try:
        yield read_key
    finally:
        termios.tcsetattr(fd, termios.TCSADRAIN, old)


def run(config: Config):
    logs = LogBuffer()
    logging.basicConfig(level=logging.INFO if config.verbose else logging.WARNING, handlers=[logs])

    tui = TUI(config, logs)
    audio = AudioIO(config.sample_rate, config.channels, config.frame_size)
    tui.level = lambda: audio.level
    client = XiaozhiClient(config, audio, on_state=tui.on_state, on_text=tui.on_text)

    try:
        client.connect()
        with keyboard() as read_key, Live(tui, screen=True, refresh_per_second=15, transient=True):
            while True:
                key = read_key(0.05)
                if key is None:
                    continue
                key = key.lower()
                if key == " ":
                    client.toggle()
                elif key == "m":
                    client.set_manual(not config.manual)
                    tui.notice(f"已切换到{'手动' if config.manual else '自动'}模式")
                elif key in ("q", "\x1b"):
                    break
    except KeyboardInterrupt:
        pass
    finally:
        client.close()
        audio.close()


def main(argv: list[str] | None = None):
    run(parse_args(argv))
