# video-notes

把视频/音频链接、本地音视频文件或已有字幕/转写稿，整理成 Markdown 与 HTML 笔记的本地 TypeScript CLI 工具。

工作链路：

```text
URL / 本地音视频 / 字幕文件
        │
        ├─ yt-dlp 取元数据与字幕（手动字幕优先，其次自动字幕）
        ├─ 无可用字幕 → 只下载音频 → ffmpeg 转 16k 单声道 MP3
        │      → OpenAI 兼容 /audio/transcriptions（如 Magpie 的 codex/codex-transcribe）
        ▼
统一转写稿
        ▼
OpenAI 兼容 /chat/completions（如本地 Magpie 网关）→ 摘要笔记
        ▼
notes/<source-id>-<title>.md / .html / .transcript.txt
```

## 快速开始

需要 Node.js ≥ 22.18、`pnpm`，以及系统里的 `yt-dlp`、`ffmpeg` / `ffprobe`：

```bash
brew install yt-dlp ffmpeg   # Homebrew 安装的 yt-dlp 要定期 brew upgrade yt-dlp

cd /Users/heleyang/Movies/bilibili/video-notes
pnpm install
pnpm build
pnpm link --global          # 可选：注册全局 video-notes 命令
video-notes --version
```

运行期只有 `marked` 一个第三方依赖；TypeScript 与 `@types/node` 仅开发期使用。
旧版 Python（`uv` / `.venv` / `faster-whisper`）实现已移除，保存在 tag `v0.1.0`。

### 接入本地 Magpie 网关

```bash
export OPENAI_BASE_URL=http://127.0.0.1:3425/v1
export OPENAI_API_KEY=magpie

# 查看网关里可用的对话模型与转写模型
video-notes models
video-notes models --kind transcription   # → codex/codex-transcribe

# 选一个对话模型作为默认模型
export VIDEO_NOTES_MODEL=<模型ID>
export VIDEO_NOTES_STT_MODEL=codex/codex-transcribe   # 需要音频转写时

# 自检（--check-api 会真正请求 GET /models）
video-notes doctor --check-api
```

### 生成笔记

```bash
# B 站或 yt-dlp 支持的其他站点
video-notes run "https://www.bilibili.com/video/BVxxxxxxxx" -o notes

# 本地音频/视频
video-notes run ~/Downloads/talk.mp3 -o notes

# 已有字幕或转写稿（.srt / .vtt / .txt / .md），不下载、不转写
video-notes run ./talk.srt -o notes --format both
```

也可以不设 `VIDEO_NOTES_MODEL`，每次显式传 `--model`：

```bash
video-notes run "URL" -o notes --model <模型ID>
```

## 在 Codex 或其他 agent 里调用

agent 只需要执行一行命令并解析 stdout 的 JSON（进度日志走 stderr，加 `-q` 可完全静默）：

```bash
video-notes run "<URL 或本地文件>" -o "$PWD/notes" --format both --json -q

# 没有全局命令时直接调用构建产物
node /Users/heleyang/Movies/bilibili/video-notes/dist/bin.js \
  run "<URL 或本地文件>" -o "$PWD/notes" --format both --json -q
```

成功时 stdout 为：

```json
{
  "ok": true,
  "input": "https://...",
  "title": "视频标题",
  "source_type": "url",
  "source_id": "BVxxxxxxxx",
  "webpage_url": "https://...",
  "uploader": "UP 主",
  "duration_seconds": 754.0,
  "transcript_source": "subtitle:manual:zh-Hans",
  "transcript_chars": 5321,
  "model": "模型ID",
  "base_url": "http://127.0.0.1:3425/v1",
  "files": {
    "markdown": "/abs/path/notes/BVxxxxxxxx-标题.md",
    "html": "/abs/path/notes/BVxxxxxxxx-标题.html",
    "transcript": "/abs/path/notes/BVxxxxxxxx-标题.transcript.txt"
  },
  "usage": {"requests": 1, "prompt_tokens": 4200, "completion_tokens": 900, "total_tokens": 5100},
  "elapsed_seconds": 42.1
}
```

失败时退出码非 0，`--json` 输出 `{"ok": false, "error": "..."}`。给 agent 的提示词可以写成：

> 用 `video-notes run <输入> -o <输出目录> --json -q` 生成笔记，读取返回的 `files.markdown` 和 `files.html`，再把要点回复给我。

## 输入与输出

支持的输入：

- 视频/音频 URL：交给 `yt-dlp`，如 Bilibili、YouTube 等 yt-dlp 支持的站点。
- 本地音频/视频：走 ffmpeg 抽音频 + 转写。
- 本地转写文件：`.srt`、`.vtt`（解析为带 `[MM:SS]` 的时间戳文本）、`.txt`、`.md`（原文即转写稿）。

每次运行都会写出：

- `<source-id>-<title>.md`：Markdown 笔记（含来源、作者、时长、转写来源、模型、生成时间）。
- `<source-id>-<title>.html`：自包含 HTML 报告（内嵌响应式浅色/暗色样式，可离线打开）。
- `<source-id>-<title>.transcript.txt`：完整转写稿，便于复核与二次加工。

`--format md` 或 `--format html` 可只生成其中一种；转写稿始终保留。

## 常用参数

```text
--model MODEL                 对话模型 ID（或 VIDEO_NOTES_MODEL / OPENAI_MODEL）
--base-url URL                OpenAI 兼容根地址（或 VIDEO_NOTES_BASE_URL / OPENAI_BASE_URL）
--api-key KEY                 API key（或 VIDEO_NOTES_API_KEY / OPENAI_API_KEY）
--format md|html|both         输出格式，默认 both
--note-language zh|en|auto    笔记语言，默认 zh
--language zh|en|auto         音视频语言，默认 auto
--sub-langs "zh-Hans,en"      指定 yt-dlp 字幕语言
--cookies-from-browser chrome 读取浏览器 Cookie（B 站字幕/清晰度常需要登录）
--cookies-file cookies.txt    Netscape 格式 Cookie 文件
--stt-backend auto|openai|none
--stt-model MODEL             OpenAI 兼容 /audio/transcriptions 模型（或 VIDEO_NOTES_STT_MODEL）
--stt-base-url / --stt-api-key / --stt-chunk-seconds（默认 100 秒，0 不分片）
--max-duration-minutes 0      时长上限，0 不限
--max-transcript-chars 30000  超过该长度自动分段归纳再合并
--prompt / --prompt-file      追加到默认提示词的额外要求
--json / -q                   机器可读输出 / 关闭进度日志
```

## 转写策略

1. **字幕优先**：先试手动字幕，再试自动字幕；不下载视频本体。B 站字幕常要求登录，遇到 `Subtitles are only available when logged in` 时用 `--cookies-from-browser chrome`。
2. **音频兜底**：没有可用字幕时只下 `bestaudio/best`，ffmpeg 转为 16 kHz 单声道 32 kbps MP3。
3. **STT 后端**：
   - `auto`：配置了 `VIDEO_NOTES_STT_MODEL`（或 `--stt-model`）→ 调用 OpenAI 兼容 `/audio/transcriptions`；长音频按 `--stt-chunk-seconds`（默认 100 秒）切片，切点优先吸附到目标附近 ±10 秒内的静音停顿，重编码后顺序转写；多片转写稿会标注每片起始 `[MM:SS]`。
   - `--stt-backend none`：完全禁用转写，仅接受字幕/转写文件输入。
   - 不再内置本地 Whisper；需要离线转写时请在网关侧提供 OpenAI 兼容的转写模型。
4. **长转写稿**：超过 `--max-transcript-chars` 时按段落/句子边界切片（带少量重叠），逐段提取后再合并去重。

> 实测备注（2026-12-27，本机 Magpie）：`codex/codex-transcribe` 对 ≤120 秒的音频片段正常返回文本，对整段 212 秒音频返回空 `{"text":""}`，所以默认分片设为 100 秒；`workbuddy/workbuddy-transcribe` 当前返回 401（账号未登录），需在 WorkBuddy 侧重新登录。

## Bilibili 与合规提醒

- B 站的字幕、风控和清晰度规则会变化，`yt-dlp` 需要保持更新（`brew upgrade yt-dlp`）。
- 工具只下载音频（或字幕），不下载视频本体；但下载与转写仍受目标平台用户协议与版权约束，请仅用于个人学习/研究，不要二次分发原内容。
- Cookie 只通过本机 `--cookies-from-browser` / `--cookies-file` 传给 yt-dlp，不会写入输出或日志；不要把 Cookie 提交进 Git。

## Git 与版本约定

- 项目独立成库（`video-notes/` 自己的 `.git`，remote `git@github.com:chillcharlie357/video-notes.git`），与上层目录无关。
- 使用 `main` 分支线性迭代；每个可交付改动一个 commit，说明写在 commit message 与 `CHANGELOG.md`。
- 版本号遵循 `MAJOR.MINOR.PATCH`：`0.x` 阶段允许在 `MINOR` 中做破坏性更新（break update）；每次破坏性变更必须同时更新：
  - `package.json` 的 `version`
  - `src/version.ts` 的 `VERSION`
  - `CHANGELOG.md`
- `--json` 输出字段与已有命令行参数视为对外接口；删除/改名/改语义需在 `CHANGELOG.md` 中明确标注 **Breaking**。
- 不提交：`node_modules/`、`dist/`、`notes/`、`.env`、Cookie 文件与任何模型缓存（见 `.gitignore`）。

## 开发与测试

```bash
pnpm install
pnpm typecheck        # src 与 test 两套 tsconfig 的严格类型检查
pnpm test             # node --test，直接运行 .ts 测试（Node 原生类型擦除）
pnpm build            # 输出 dist/
video-notes doctor
```

测试使用 `node:test` 与本地 mock HTTP 服务（`test/mock-gateway.ts`），不访问真实网关或外网；真实 B 站下载与网关效果需手动验收。

## 已知限制

- 云端 STT 多分片转写稿只按分片标注起始 `[MM:SS]`，片内没有逐句时间戳；若连续语音在目标切点附近没有可用停顿，仍会回退到固定切点。字幕转写保留逐条 `[MM:SS]` 时间戳。
- 默认只处理单个视频，不展开播放列表/合集。
- HTML 由模型生成的 Markdown 渲染而来，已做标签/属性/链接协议白名单过滤（禁止脚本、事件属性、`javascript:`/`data:`/`vbscript:` 等），但仍建议只对自己信任的模型输出打开。
- 不做画面理解（OCR、截图、多模态），只基于字幕/语音转写。
