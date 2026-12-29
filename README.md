# Amadeus × Codex

在 Amadeus 的 Windows 桌面对话中使用本机 Codex 登录。可以一边听日语台词、看中日双语字幕，一边在对话区查看完整的技术回答。需要检查本地项目时，可以单独给当前对话授权。

**来源与版本**　这是 [@chenzijia12300](https://github.com/chenzijia12300) 维护的非官方改版，基于 [@shaanastasia795-cyber 的 Amadeus](https://github.com/shaanastasia795-cyber/Amadeus) [v1.0.1 · bd6d734](https://github.com/shaanastasia795-cyber/Amadeus/tree/bd6d734174abca56802b47e286def3fd602faf5e)。首版改动日期为 2026-12-29。保留上游提交历史，原有 Live2D 交互、3D Lab、本地记忆、情绪、遗忘、中文语音识别和日语音色系统来自上游项目。

[使用说明](CODEX.md) · [源码构建](BUILD.md) · [上游原版说明](README.upstream.md) · [源码许可](LICENSE) · [素材边界](ASSETS.md) · [第三方声明](THIRD_PARTY.md)

## Windows x64 下载

[下载 Codex 启动包 ZIP](https://github.com/chenzijia12300/Amadeus-Codex/releases/download/v1.0.1-codex.1/Amadeus-Codex-v1.0.1-codex.1-win-x64.zip) · [发布说明与 SHA-256](https://github.com/chenzijia12300/Amadeus-Codex/releases/tag/v1.0.1-codex.1) · [原版 v1.0.1 资源来源](https://github.com/shaanastasia795-cyber/Amadeus/releases/tag/v1.0.1)

1. 阅读 [素材使用说明](ASSETS.md)。从上游取得获准使用的 `Amadeus-v1.0.1-win-x64.exe`，已有该版本可直接使用。
2. 将本页的启动包解压到可写目录，双击 `Amadeus-Codex.exe`。若原版 EXE 和它放在一起，会自动识别。也可以在首次启动时选择原版文件。
3. 在「设置 → 对话模型」选择「本机 Codex」，测试连接并保存。需要本机已登录的 Codex 与相应模型权限。电脑访问默认关闭，日语合成环境另配。

启动器只读校验并复用本机原版资源，不运行或改写原版 EXE。默认使用独立的 `%LOCALAPPDATA%\Amadeus-Codex` 目录。通常只需首次启动时提供原版文件，重装或修复时请保留它。详见 [首次启动说明](START.txt)。

## 这次改了什么

| 能力 | 在桌面里怎样使用 | 关键实现 |
| --- | --- | --- |
| 本机 Codex | 用已登录的 ChatGPT 账号连接 GPT-6.3 Astra High，也可切回原来的 Chat Completions 接口 | [App Server 客户端](Amadeus/core/codex_client.py) 通过标准输入输出交换 JSON-RPC 消息 |
| 多轮续聊 | 恢复原会话，继续上次话题。固定设定在建线程时提交，后续只补新消息、缺失的历史和变化的状态 | [动态上下文](Amadeus/core/brain.py) 与 [线程绑定](Amadeus/core/studio.py) 保留记忆召回和情绪变化。遗忘等操作会解除旧绑定 |
| 用量与进度 | 查看连接、搜索、命令执行、回答生成等阶段。点「用量」查看输入、缓存命中、输出及上下文估算 | [用量记录](Amadeus/core/codex_activity.py) 计算每轮的增量，避免重复累计 |
| 电脑访问 | 默认仅聊天。可以确认一次 `/work` 任务，或在桌面端为当前对话选择仅键盘、键盘和语音两档完全访问 | [权限判断](Amadeus/server.py) 隔离普通与完全访问线程。附图、主动开场、后台记忆整理不获得完全访问 |
| 双语字幕 | 中文在上，日语在下。角色画面随播放翻页，聊天区保留全文，长答案的步骤和代码可单独复制 | [字幕分页](Amadeus/web/captions.js) 结合窗口宽度和标点切分，同一音频片段内按日语字数估算时间 |
| 逐句朗读 | 第一句合成后即可播放，同时准备后续语音。支持预热、打断、缓存重播和 8 / 16 / 32 步切换 | [播放调度](Amadeus/web/audio.js) 与 [日语合成](Amadeus/core/voice_worker.py) |

## 从源码开始

1. 按 [构建说明](BUILD.md) 准备 Windows x64、Python 3.12、Node.js、WebView2 及获准使用的资源。GitHub Releases 另提供编译好的启动器。上游发布的 EXE 用于恢复对应版本的资源，不含这里的 Codex 改动。
2. 安装并登录本机 Codex。当前代码检查账号是否可用 `gpt-6.3-astra` 和 `high` 推理强度。CLI 未被自动识别时，可通过 `AMADEUS_CODEX_EXE` 指定其绝对路径。
3. 启动自行构建的桌面程序，在「设置 → 对话模型」选择「本机 Codex · GPT-6.3 Astra」，测试连接并保存接口。日语合成还需另行配置 GPT-SoVITS。
4. 首次建议使用「仅聊天」。若只需回复技术问题，无需给电脑操作权限。

> [!WARNING]
> **完全访问会允许 Codex 以当前 Windows 用户的权限读写文件、启动程序并访问网络，命令不再逐条确认。** 切换为语音授权后，环境声和识别错误也可能触发操作。只在可信环境使用，完成后可切回「仅聊天」。模型请求会联网，工具结果可能随请求发送给模型。请阅读[数据和权限说明](CODEX.md#数据和权限)。

## 首版实测

| 测试 | 结果 | 如何理解 |
| --- | --- | --- |
| 同一组四轮短对话 | 每轮新建线程时，输入缓存命中率为 29.24%。复用线程时为 88.67%。未命中输入从 42,117 降至 6,893 tokens | 对比两种 Codex 实现。首轮缓存状态不同，总输入从 59,525 增至 60,814 tokens。单次样本不能直接换算成费用或额度 |
| RTX 3060 Ti，固定种子的五句日语 | 合成 14.20 秒音频，16 步用时 14.20 秒，8 步用时 9.19 秒，耗时下降约 35.3% | 不含模型加载。快速档可能影响语气词和音质细节 |
| 真实 Codex 与本地语音合成 | 一轮预热后的测试中，发问 28.68 秒后收到首句完整台词，再过 2.10 秒检测到音频信号，比正文完成早约 1.06 秒 | 这次主要等待模型出句。浏览器测量不含物理扬声器延迟 |

本次 Windows 环境通过 233 项 Python 测试、41 项前端测试及 34 项桌面自检。另在隔离环境验证了读取临时本机网页、写入测试文件、连续追问与撤销权限。测试方法见 [CODEX.md](CODEX.md#验证方法)。

## 许可与致谢

感谢上游作者和贡献者。原项目及本仓库对程序源码的修改沿用 [GPL-3.0-only](LICENSE)。项目与原作权利人、上游维护者及 OpenAI 没有官方隶属关系。独立组件保留各自许可，详见 [THIRD_PARTY.md](THIRD_PARTY.md)。

角色模型、语音权重、参考录音、场景和 SDK 另有授权要求，详见 [ASSETS.md](ASSETS.md)。本仓库和公开启动包不附带这些运行资源、含素材的完整 EXE、账号凭据、真实对话或私人记忆。原版的下载和配置说明可在 [上游 README](README.upstream.md) 查阅。
