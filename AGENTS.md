# AGENTS.md

给在本仓库工作的 coding agent 的约定。

## 项目

- 这是一个独立的 Git 仓库：`/Users/heleyang/Movies/bilibili/video-notes`。不要操作上层 `downloads/` 仓库。
- 源码在 `src/video_notes/`，测试在 `tests/`，设计背景见上级目录 `docs/research/video-to-notes-research.md`。
- 不新增第三方依赖，除非确有必要；HTTP 客户端保持纯 `urllib`。

## 常用命令

```bash
uv sync
uv run python -m unittest discover -s tests -v
uv run video-notes doctor
uv run video-notes models        # 需要 OPENAI_BASE_URL / OPENAI_API_KEY，例如本机 Magpie 网关
```

## 修改规则

- 版本号三处保持同步：`pyproject.toml`、`src/video_notes/__init__.py`、`CHANGELOG.md`。
- 破坏性变更（删除/改名 CLI 参数或 `--json` 字段、改变输出语义）必须升 MINOR（`0.x` 阶段）并在 `CHANGELOG.md` 标注 **Breaking**。
- `--json` 的 stdout 只能是 JSON；进度日志一律走 stderr。
- 不要把 `.venv/`、`notes/`、`.env`、Cookie、模型缓存提交进 Git。
- 新增行为优先补 `tests/` 下的标准库 `unittest` 测试；测试不得访问外网或真实模型网关。
