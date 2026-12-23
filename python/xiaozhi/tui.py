from __future__ import annotations

import logging
import re
import threading
import time
from collections import deque
from dataclasses import dataclass

from rich.console import Console, ConsoleOptions, Group, RenderResult
from rich.layout import Layout
from rich.padding import Padding
from rich.panel import Panel
from rich.segment import Segment
from rich.spinner import Spinner
from rich.table import Table
from rich.cells import cell_len
from rich.text import Text

from .client import State
from .config import Config

KEYS = [("空格", "说话/结束/打断"), ("m", "切换模式"), ("q", "退出")]

STATE_VIEW = {
    State.DISCONNECTED: ("⚪", "已断开", "按空格重新连接", "grey50"),
    State.CONNECTING: ("", "连接中", "", "yellow"),
    State.IDLE: ("💤", "待命", "按空格开始说话", "blue"),
    State.LISTENING: ("🎤", "聆听中", "", "green"),
    State.SPEAKING: ("🔊", "小智说话中", "按空格打断", "magenta"),
}


@dataclass
class Message:
    role: str  # user / assistant / system
    text: str


class Tail:
    """只渲染内容的最后 N 行（N = 可用高度），实现聊天区“自动滚动到底部”。"""

    def __init__(self, renderable):
        self.renderable = renderable

    def __rich_console__(self, console: Console, options: ConsoleOptions) -> RenderResult:
        lines = console.render_lines(self.renderable, options.update(height=None), pad=False)
        height = options.height or len(lines)
        lines = lines[-height:]
        for _ in range(height - len(lines)):
            yield Segment.line()
        for line in lines:
            yield from line
            yield Segment.line()


class Wrapped:
    """按显示宽度折行：中文可在任意字符间断开，英文单词尽量保持完整。"""

    TOKEN = re.compile(r"[A-Za-z0-9_'\-]+|\s|.")

    def __init__(self, text: str):
        self.text = text

    def __rich_console__(self, console: Console, options: ConsoleOptions) -> RenderResult:
        width = options.max_width
        for para in self.text.splitlines() or [""]:
            line, used = "", 0
            for tok in self.TOKEN.findall(para):
                w = cell_len(tok)
                if used + w > width and line:
                    yield Text(line.rstrip())
                    line, used = "", 0
                    if tok.isspace():
                        continue
                line += tok
                used += w
            yield Text(line)


class LogBuffer(logging.Handler):
    """把日志收集到内存，避免直接打印破坏全屏界面。"""

    def __init__(self, maxlen: int = 200):
        super().__init__()
        self.records: deque[logging.LogRecord] = deque(maxlen=maxlen)
        self.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s", "%H:%M:%S"))

    def emit(self, record: logging.LogRecord):
        self.records.append(record)


class TUI:
    def __init__(self, config: Config, logs: LogBuffer):
        self.config = config
        self.logs = logs
        self.state = State.DISCONNECTED
        self.level = lambda: 0.0  # 由外部注入麦克风音量读取函数
        self._messages: list[Message] = []
        self._assistant_open = False  # 当前轮回答是否还在继续追加句子
        self._lock = threading.Lock()
        self._spinner = Spinner("dots", style="yellow")

    # ---- 回调（来自网络线程） ----

    def on_state(self, state: State):
        with self._lock:
            if state is State.LISTENING:
                self._assistant_open = False
            if state is State.DISCONNECTED and self.state is not State.DISCONNECTED:
                failed = self.state is State.CONNECTING
                self._messages.append(Message("system", "连接失败" if failed else "连接已断开"))
            self.state = state

    def on_text(self, role: str, text: str):
        if not text:
            return
        with self._lock:
            if role == "assistant" and self._assistant_open and self._messages[-1].role == "assistant":
                self._messages[-1].text += text
                return
            self._messages.append(Message(role, text))
            self._assistant_open = role == "assistant"

    def notice(self, text: str):
        with self._lock:
            self._messages.append(Message("system", text))

    # ---- 渲染 ----

    def __rich__(self) -> Layout:
        layout = Layout()
        parts = [Layout(self._chat(), name="chat", ratio=1)]
        if self.config.verbose:
            parts.append(Layout(self._log_panel(), name="logs", size=10))
        parts.append(Layout(self._status_bar(), name="status", size=3))
        layout.split_column(*parts)
        return layout

    def _chat(self) -> Panel:
        with self._lock:
            messages = list(self._messages)
        if messages:
            parts = []
            for i, m in enumerate(messages):
                if i:
                    parts.append(Text(""))
                parts.append(self._render_message(m))
            body = Group(*parts)
        else:
            body = Text("还没有对话，按空格开始说话吧～", style="grey50", justify="center")
        mode = "手动模式" if self.config.manual else "自动模式"
        return Panel(
            Tail(body),
            title="[bold]小智 AI[/]",
            title_align="left",
            subtitle=f"[grey50]{mode}[/]",
            subtitle_align="right",
            border_style="bright_black",
        )

    @staticmethod
    def _render_message(m: Message):
        if m.role == "system":
            return Text(f"— {m.text} —", style="grey50 italic", justify="center")
        name, style = ("你", "bold cyan") if m.role == "user" else ("小智", "bold magenta")
        return Group(Text(name, style=style), Padding(Wrapped(m.text), (0, 0, 0, 2)))

    def _log_panel(self) -> Panel:
        fmt = self.logs.format
        styles = {"ERROR": "red", "WARNING": "yellow", "INFO": "grey62", "DEBUG": "grey42"}
        text = Text("\n").join(Text(fmt(r), style=styles.get(r.levelname, "")) for r in list(self.logs.records))
        return Panel(Tail(text), title="日志", title_align="left", border_style="bright_black")

    def _status_bar(self) -> Panel:
        state = self.state
        icon, label, hint, color = STATE_VIEW[state]
        if state is State.LISTENING and self.config.manual:
            hint = "说完按空格"
        error = None if self.config.verbose else self._recent_error()

        left = Table.grid(padding=(0, 1))
        left.add_column(no_wrap=True)
        left.add_column(no_wrap=True)
        left.add_column(no_wrap=True)
        lead = self._spinner if state is State.CONNECTING else Text(icon)
        if error:
            extra = Text(error, style="red", overflow="ellipsis")
        elif state is State.LISTENING:
            extra = self._meter(self.level())
        else:
            extra = Text(hint, style="grey50")
        left.add_row(lead, Text(label, style=f"bold {color}"), extra)

        keys = Text(no_wrap=True, justify="right")
        for i, (k, desc) in enumerate(KEYS):
            if i:
                keys.append("  ")
            keys.append(f" {k} ", style="reverse")
            keys.append(f" {desc}", style="grey62")

        bar = Table.grid(expand=True)
        bar.add_column(ratio=1)
        bar.add_column(justify="right")
        bar.add_row(left, keys)
        return Panel(bar, border_style=color)

    def _recent_error(self, within: float = 5.0) -> str | None:
        """未开启 -v 时，在状态栏短暂显示最近的警告/错误。"""
        for r in reversed(self.logs.records):
            if time.time() - r.created > within:
                return None
            if r.levelno >= logging.WARNING:
                return r.getMessage()
        return None

    @staticmethod
    def _meter(level: float, width: int = 16) -> Text:
        filled = round(level * width)
        meter = Text()
        meter.append("▮" * filled, style="green")
        meter.append("▯" * (width - filled), style="grey35")
        return meter
