# 小智语音

小智 AI 的 Web 和 Python 终端客户端。

## Web 客户端

一个静态网页小智客户端。页面通过 [Workers API 的 /xiaozhi](https://github.com/lsongdev/cf-workers-api/blob/master/docs/xiaozhi.md) 中继连接官方服务，浏览器负责麦克风采集、Opus 编解码和播放。网页预填共享测试设备，也可换成自己的已绑定设备；连接成功后默认在当前浏览器记住连接设置；可以关闭保存或手动清除。共享设备请关闭。「按住说话」松开发送（键盘可按住空格），「免按键」由服务端判断什么时候说完，回复后继续聆听，直到手动暂停。「结束会话」断开连接并关闭麦克风。浏览器可将网页添加到主屏幕，以独立窗口打开。

本地预览可用 `python3 -m http.server 8788`。运行 `npm test` 验证 16 kHz、60 ms 分帧。

Opus 编解码直接加载 [公共 scripts 的 libopus-wasm](https://github.com/lsongdev/scripts/tree/master/audio/opus)。许可证和 Opus 编解码测试也在公共仓库。

## Python 终端客户端

Python 客户端直接连接小智 WebSocket 服务，不需要浏览器或中继，支持自动/手动语音对话及全屏终端界面。

```sh
cd python
python3 -m venv .venv
source .venv/bin/activate
# macOS: brew install portaudio opus
# Debian/Ubuntu: sudo apt install portaudio19-dev libopus0
python -m pip install -r requirements.txt
python -m xiaozhi
```

更多配置、启动参数和按键说明见 [Python 客户端文档](python/README.md)。
