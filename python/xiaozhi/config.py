from __future__ import annotations

import argparse
import os
from dataclasses import dataclass


@dataclass
class Config:
    ws_url: str = "wss://api.tenclass.net/xiaozhi/v1/"
    access_token: str = "test-token"
    device_mac: str = "32:23:42:24:52:25"
    device_uuid: str = "test-uuid"
    manual: bool = False  # True: 手动模式（按键结束说话）, False: 自动模式（服务端 VAD）
    verbose: bool = False

    # 音频参数
    sample_rate: int = 16000
    channels: int = 1
    frame_duration: int = 60  # ms

    @property
    def frame_size(self) -> int:
        return self.sample_rate * self.frame_duration // 1000

    def headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.access_token}",
            "Protocol-Version": "1",
            "Device-Id": self.device_mac,
            "Client-Id": self.device_uuid,
        }


def parse_args(argv: list[str] | None = None) -> Config:
    d = Config()
    p = argparse.ArgumentParser(prog="xiaozhi", description="小智 AI 终端客户端")
    p.add_argument("--url", default=os.getenv("XIAOZHI_WS_URL", d.ws_url), help="WebSocket 地址")
    p.add_argument("--token", default=os.getenv("XIAOZHI_TOKEN", d.access_token), help="Access Token")
    p.add_argument("--mac", default=os.getenv("XIAOZHI_DEVICE_MAC", d.device_mac), help="设备 MAC (Device-Id)")
    p.add_argument("--uuid", default=os.getenv("XIAOZHI_CLIENT_ID", d.device_uuid), help="Client-Id")
    p.add_argument("--manual", action="store_true", help="以手动模式启动（按空格开始/结束说话）")
    p.add_argument("-v", "--verbose", action="store_true", help="输出调试日志")
    a = p.parse_args(argv)
    return Config(
        ws_url=a.url,
        access_token=a.token,
        device_mac=a.mac,
        device_uuid=a.uuid,
        manual=a.manual,
        verbose=a.verbose,
    )
