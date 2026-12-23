# 小智 Python 客户端

小智 AI 的 Python 终端客户端。以下命令在本仓库的 `python/` 目录中运行。

## 安装

```sh
sudo apt install portaudio19-dev libopus0   # macOS: brew install portaudio opus
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

## 运行

```sh
python main.py            # 自动模式：服务端 VAD 判断说话结束，回答后自动继续聆听
python main.py --manual   # 手动模式：按空格开始说话，再按空格结束
python main.py -v         # 在界面中显示日志面板
python -m xiaozhi         # 等价的模块入口
```

也可通过环境变量配置：`XIAOZHI_WS_URL`、`XIAOZHI_TOKEN`、`XIAOZHI_DEVICE_MAC`、`XIAOZHI_CLIENT_ID`。

## 界面

全屏终端界面（基于 [rich](https://github.com/Textualize/rich)）：上方是对话记录，自动滚动到最新；底部状态栏显示当前状态、麦克风音量和快捷键。加 `-v` 时会多一个日志面板；不加时，错误会在状态栏短暂提示。

## 按键（无需回车）

| 按键 | 作用 |
| --- | --- |
| 空格 | 待命时开始说话 / 聆听时结束 / 小智说话时打断 / 断开时重连 |
| m | 切换自动 / 手动模式 |
| q / Esc / Ctrl-C | 退出 |
