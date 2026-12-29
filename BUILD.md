# 构建 Amadeus × Codex

本改版使用上游 Amadeus v1.0.1 的资源清单。下文恢复资源时使用获准取得的上游原版 EXE。要运行本仓库的改动，请使用本仓库源码重新构建，并按 [Codex 接入说明](CODEX.md) 配置模型。

以下命令面向 Windows x64 PowerShell，起始目录是含 `README.md` 和 `tools` 的仓库根目录。源码与大体积资源分开存放。需要获准使用的 1.0.1 桌面包以及独立取得的 Cubism Core。若没有相应授权或下载尚未开放，可以先阅读代码。

## 只构建公开启动器

如果你只想运行改版，请先看 [首次启动说明](START.txt)。自行编译启动器可使用 Windows x64、Python 3.12 标准库和 .NET Framework 4.8 的 64 位 C# 编译器。在仓库根目录执行以下命令，把路径改为你获准使用的上游原版 EXE。

```powershell
py -3.12 Amadeus\desktop\build_overlay.py 'D:\Apps\Amadeus-v1.0.1-win-x64.exe'
```

输出在 `Amadeus/desktop/build/overlay/Amadeus-Codex.exe`。构建过程校验原版文件，从中读取编译所需的 WebView2 引用，并把列明的 16 个程序文件编入启动器。原版资源只在用户机器上解包。首次运行需要 WebView2 运行时。完整桌面构建使用下文的独立流程，产物含另行授权的素材，请勿混作公开启动器上传。

验证时将启动器与原版放在同一文件夹，执行 `.\Amadeus-Codex.exe --check <新的测试目录>`，用独立配置运行桌面检查。请勿使用真实个人数据目录。可以从同一启动器移开原版后复用刚才的测试目录，验证不需要再次提供原版。缺少原版和文件哈希不匹配的首次启动应失败。

## 准备开发资源

安装 CPython 3.12 x64 和 Node.js 20。开发环境使用支持硬链接的本地文件系统，例如 NTFS。从其他版本升级时，请在干净的仓库副本中恢复，避免覆盖已有模型。恢复的资源约占 1.97 GiB，安装依赖和打包还需额外空间。

```powershell
$exe = 'D:\Apps\Amadeus-v1.0.1-win-x64.exe'
py -3.12 tools\restore_assets.py --check $exe
py -3.12 tools\restore_assets.py $exe
```

第一条 Python 命令只检查文件，第二条按清单恢复 158 个文件。脚本会校验指定版本 EXE 的 SHA-256 和内嵌包 CRC。已有相同文件会跳过，内容冲突时停止。此过程不运行 EXE，不需要反序列化权重。下载不同版本的 EXE 会导致校验失败。

| 目标目录 | 内容 |
| --- | --- |
| `Voice/` | 5 个定制权重、参考音及文本、试听和情绪配置 |
| `Kurisu_R16_1/` 和 `Kurisu_R17_Kling/` | 当前程序读取的角色文件、动作、转场和布局 |
| `Amadeus/web/lab/assets/` | 实验室场景 |
| `Amadeus/models/` | 语音识别、语音活动检测、向量检索库及权重 |

这些目录名是 1.0.1 代码引用的资源路径。请保持原名。上述资源均已排除在 Git 提交范围外。

从 [Live2D Cubism SDK for Web](https://www.live2d.com/zh-CHS/sdk/download/web/) 获取获准使用的兼容文件，保留其声明，放到 `交付/preview/live2dcubismcore.min.js`。恢复脚本不会提取或安装 Core。需要测试日语合成时，按 [上游运行说明](README.upstream.md) 配置 GPT-SoVITS，可用 `AMADEUS_GSV_HOME` 指向安装目录。

### 可选的 Blender 工程

如需编辑实验室的灯光、模型或动画，另取 `Amadeus-v1.0.1-Blender.zip`。将其中的 `Amadeus/World/blender/` 放到仓库相同位置。八个运行场景文件已经由上面的脚本从 EXE 恢复。导出脚本和取景说明见 [场景与光照](Amadeus/World/README.md)。

## 安装与测试

```powershell
Set-Location .\Amadeus
py -3.12 -m venv .venv
$python = '.\.venv\Scripts\python.exe'
& $python -m pip install -r requirements.lock
& $python -X utf8 scripts\setup_asr.py
& $python -X utf8 -m unittest discover -s tests
node --experimental-default-type=module --test tests/captions.mjs tests/performance.mjs tests/camera.mjs tests/lab.mjs tests/desktop_recovery.mjs tests/transport.mjs
```

`requirements.lock` 记录了本版本的依赖。安装需访问依赖源。`setup_asr.py` 会核验本地识别模型，并从上游下载缺少的文件，包括桌面包未内置的测试录音 `test_wavs/0.wav`。如果需要重新取得向量检索资源，可运行 `& $python -X utf8 desktop\embedding_assets.py`。全量测试依赖本地资源，缺少资源时可能失败或跳过。测试时请使用虚构信息和隔离的数据目录。

## 本地运行与构建

仍在 `Amadeus` 目录内，每次选择一条命令运行。网页模式用 Ctrl+C 退出。

```powershell
& $python -X utf8 run.py
& $python -X utf8 run.py --lab
& $python -X utf8 desktop\build.py
```

网页模式默认监听 `127.0.0.1:18790`，使用 `Amadeus/api.json` 和 `Amadeus/data/`。桌面版的配置和用户数据在 `%LOCALAPPDATA%\Amadeus`。也可在启动前设置 `AMADEUS_API_BASE`、`AMADEUS_MODEL` 和 `AMADEUS_API_KEY`，有非空环境配置时程序优先使用它们。不要把密钥写进源码或提交到版本库。网页模式无法开启完全访问。

桌面构建还依赖 .NET Framework 的 64 位 C# 编译器和 WebView2。构建脚本会验证资源并按需下载固定版本的 WebView2 SDK。默认输出为 `Amadeus/desktop/build/Amadeus.exe`。本地重建可能因 Python 发行版、SDK 和编译环境不同产生不同哈希。[源码许可](LICENSE)与[素材授权](ASSETS.md)分别适用。再分发前请核对各项权利。

## 可选的便携版

在仓库根目录使用自行构建的 EXE，旁边新建空文件 `portable.local` 即可启用。配置和对话数据在 `Amadeus/` 下，运行时和 WebView2 缓存在 `work/desktop/` 下。不要让桌面版和网页预览同时写入同一份数据。日语推理环境可放在 EXE 旁的 `GPT-SoVITS/`。
