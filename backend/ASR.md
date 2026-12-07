# 本地语音转写

比赛后端的 `POST /api/asr` 在本机运行 faster-whisper base（CPU INT8），用 OpenCC 将中文结果统一为简体。音频仅通过进程内存和标准输入传递。模型只从本机读取，不会随录音请求下载。浏览器需要在 localhost 或 HTTPS 页面获得麦克风权限。

Windows 从项目根目录配置一个独立的 Python 3.11 环境。以下命令将依赖安装到工作区的 .catalog-work/asr。已有该目录时复用。

```powershell
python -m venv ..\.catalog-work\asr
$asrPython = (Resolve-Path ..\.catalog-work\asr\Scripts\python.exe).Path
& $asrPython -m pip install -r backend/lib/asr/requirements.txt
```

模型使用本机 Hugging Face 缓存中的 `Systran/faster-whisper-base`。新机器可事先联网获取模型，或用 ASR_MODEL_DIR 指向已取得的本地 CTranslate2 模型目录（含 model.bin 和 tokenizer.json）。

```powershell
& $asrPython -c "from huggingface_hub import snapshot_download; snapshot_download('Systran/faster-whisper-base')"
```

后端自动发现以上工作区环境。使用其他安装位置时设置 `ASR_PYTHON` 为解释器的完整路径。语音是可选能力，其他 API 可独立运行。

单次请求须为 16 kHz、单声道、16 位 PCM WAV。提交 JSON 字段 format、sample_rate 和 audio_base64。处理完成返回 text、duration_ms 和 provider。超过 20 秒返回 HTTP 413，格式错误 400，未识别到任何语音 422，未配置模型或本机正在处理其他录音 503。识别超时或无法完成时返回 502，前端提供文字输入。用户录音与识别文本不写日志或文件。

[模型实现](https://github.com/SYSTRAN/faster-whisper)　[模型来源与许可证](https://huggingface.co/Systran/faster-whisper-base)
