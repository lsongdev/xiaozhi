# 小智语音

一个静态网页小智客户端。页面通过 [Workers API 的 /xiaozhi](https://github.com/lsongdev/cf-workers-api/blob/master/docs/xiaozhi.md) 中继连接官方服务，浏览器负责麦克风采集、Opus 编解码和播放。请用自己的已绑定设备信息；连接成功后默认在当前浏览器记住连接设置；可以关闭保存或手动清除。共享设备请关闭。手动模式需要点击结束说话，自动模式由服务端检测说话结束。

本地预览可用 `python3 -m http.server 8788`。运行 `npm test` 验证 16 kHz、60 ms 分帧和原始 Opus 包。

`vendor/` 中的 libopus-wasm 固定为 0.4.1，包含原软件及依赖的许可证与声明。
