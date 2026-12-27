# AGENTS.md

给在本仓库工作的 coding agent 的约定。

## 项目

- 这是一个独立的 Git 仓库：`/Users/heleyang/Movies/bilibili/video-notes`（remote `git@github.com:chillcharlie357/video-notes.git`）。
- TypeScript CLI：源码在 `src/`，测试在 `test/`，构建产物在 `dist/`（git 忽略），设计背景见上级目录 `../docs/research/video-to-notes-research.md`。
- 运行期只依赖 `marked`；HTTP 用 Node 内置 `fetch`，测试用 `node:test`。新增依赖前先确认确有必要。
- `yt-dlp`、`ffmpeg`、`ffprobe` 是外部命令，不随项目安装。

## 常用命令

```bash
pnpm install
pnpm typecheck       # tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit
pnpm test            # node --test test/*.test.ts（Node ≥ 22.18 原生运行 TS）
pnpm build           # tsc -p tsconfig.json → dist/
node dist/bin.js doctor --check-api
node dist/bin.js models --kind transcription   # 需要 OPENAI_BASE_URL / OPENAI_API_KEY，例如本机 Magpie 网关
```

## 修改规则

- 版本号三处保持同步：`package.json`、`src/version.ts`、`CHANGELOG.md`。
- 破坏性变更（删除/改名 CLI 参数或 `--json` 字段、改变输出语义）必须升 MINOR（`0.x` 阶段）并在 `CHANGELOG.md` 标注 **Breaking**。
- `--json` 的 stdout 只能是 JSON；进度日志一律走 stderr。
- 不要把 `node_modules/`、`dist/`、`notes/`、`.env`、Cookie、模型缓存提交进 Git。
- 新增行为优先补 `test/` 下的 `node:test` 测试；测试不得访问外网或真实模型网关，用 `test/mock-gateway.ts`。
- 代码使用严格 TS（`strict`、`verbatimModuleSyntax`、`erasableSyntaxOnly`、显式 `.ts` 扩展名导入），保持可被 Node 直接类型擦除运行。
- 修改 HTML 净化逻辑（`src/report.ts`）时必须保留 XSS 回归用例。
- 本地 Magpie 的 `codex/codex-transcribe` 对过长音频会返回空文本，默认 `--stt-chunk-seconds` 保持 100；改大前先在真实网关上验证。

## Agent skills

### Issue tracker

Issues live in GitHub Issues (`chillcharlie357/video-notes`), managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five canonical labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout: `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
