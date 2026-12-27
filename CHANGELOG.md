# Changelog

本项目遵循 `MAJOR.MINOR.PATCH` 版本号；`0.x` 阶段的 MINOR 升级可能包含破坏性变更，会在此明确标注 **Breaking**。

## [0.3.0] - 2026-12-27

### Breaking

- 云端 STT 在启用分片（`--stt-chunk-seconds > 0`）且音频被切成多片时，转写稿中每个分片文本前会标注 `[MM:SS]` 起始时间；单片转写输出保持不变。

### Fixed

- 音频分片不再按固定秒数硬切：默认在目标切点附近 ±10 秒内优先吸附到静音停顿中点，并按精确边界重编码为 16 kHz 单声道 32 kbps MP3，避免词句被切在分片两端导致转写漏字。
- 静音检测依次尝试 -30 / -25 / -20 dB；找不到合适停顿时回退到目标切点。
- 新增跨分片语音的回归测试，使用 mock 网关验证切点落在停顿处且多片转写保留时间戳。

## [0.2.0] - 2026-12-27

### Breaking

- 重写为 TypeScript / Node.js CLI（Node ≥ 22.18，`pnpm build` 输出 `dist/`），不再提供 Python 包与 `uv` 入口；Python 版本保留在 tag `v0.1.0`。
- 移除本地 `faster-whisper` 转写后端与 `--whisper-model` 等参数；`--stt-backend` 取值改为 `auto|openai|none`，音频转写统一走 OpenAI 兼容 `/audio/transcriptions`。
- `yt-dlp` 改为外部命令（不再由 Python 依赖安装），可用 `VIDEO_NOTES_YTDLP` 指定路径；`ffmpeg` / `ffprobe` 仍为外部依赖。
- `--stt-chunk-seconds` 默认值由 1200 改为 100：实测本机 Magpie 的 `codex/codex-transcribe` 对 ≥180 秒音频返回空文本，100 秒切片稳定。

### Added

- TypeScript 源码与 `node --test` 测试套件（54 个用例，含本地 mock 网关），`pnpm typecheck` 双 tsconfig 严格检查。
- `models --kind <kind>` 按类型筛选网关模型（如 `transcription`）。
- 转写返回空文本时报错并提示调小 `--stt-chunk-seconds` 或更换 `--stt-model`。
- 运行期只有一个第三方依赖 `marked`；测试与构建使用 `typescript` 与 `@types/node`。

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
