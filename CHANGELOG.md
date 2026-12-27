# Changelog

本项目遵循 `MAJOR.MINOR.PATCH` 版本号；`0.x` 阶段的 MINOR 升级可能包含破坏性变更，会在此明确标注 **Breaking**。

## [0.1.0] - 2026-12-27

### Added

- 初始版本：`video-notes run|models|doctor` 三个子命令。
- 输入支持：yt-dlp 支持的视频/音频 URL、本地音视频、`.srt` / `.vtt` / `.txt` / `.md` 转写文件。
- 字幕优先（手动→自动），无字幕时仅下载音频并用 ffmpeg 转 16 kHz 单声道 MP3。
- 转写后端：本地 `faster-whisper`、OpenAI 兼容 `/audio/transcriptions`（自动分片）、`none`。
- OpenAI 兼容文本网关：`/models` 列表、`/chat/completions` 摘要；支持 `OPENAI_BASE_URL` / `OPENAI_API_KEY` / `VIDEO_NOTES_MODEL`。
- 长转写稿分段归纳与合并、附加提示词、笔记语言选择。
- 输出 Markdown 笔记、自包含响应式 HTML 报告、完整转写稿；原子写入。
- HTML 渲染后白名单净化（标签、属性、链接协议），防止模型输出注入脚本。
- `--json` 机器可读输出，便于在 Codex 等 agent 中调用；`doctor --check-api` 自检。
- 标准库 `unittest` 测试套件与本地 mock 网关。
