import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { Settings } from "./config.ts";
import { VideoNotesError } from "./errors.ts";
import { resolveSource } from "./media.ts";
import { writeReports, type Logger, type ReportFiles } from "./report.ts";
import { summarizeDocument } from "./summarize.ts";

export interface PipelineResult {
  ok: true;
  input: string;
  title: string;
  source_type: string;
  source_id: string;
  webpage_url: string | null;
  uploader: string | null;
  duration_seconds: number | null;
  transcript_source: string;
  transcript_chars: number;
  model: string;
  base_url: string;
  files: ReportFiles;
  usage: Record<string, number>;
  elapsed_seconds: number;
}

export async function runPipeline(
  inputValue: string,
  options: {
    settings: Settings;
    outputDir: string;
    formats: string;
    log?: Logger;
  },
): Promise<PipelineResult> {
  const { settings, outputDir, formats } = options;
  const log = options.log ?? (() => {});
  if (!settings.model) {
    throw new VideoNotesError(
      "No chat model configured. Pass --model or export VIDEO_NOTES_MODEL; " +
        "run `video-notes models` to inspect available model IDs.",
    );
  }
  const started = performance.now();
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "video-notes-"));
  try {
    const document = await resolveSource(inputValue, tempDir, settings, { log });
    const summary = await summarizeDocument(document, settings, settings.model, log);
    const files = await writeReports(document, summary.body, {
      model: settings.model,
      outputDir,
      formats,
      noteLanguage: settings.noteLanguage,
      log,
    });
    const elapsed = Math.round((performance.now() - started) * 1000) / 1_000_000;
    return {
      ok: true,
      input: inputValue,
      title: document.title,
      source_type: document.sourceType,
      source_id: document.sourceId,
      webpage_url: document.webpageUrl,
      uploader: document.uploader,
      duration_seconds: document.duration,
      transcript_source: document.transcriptSource,
      transcript_chars: Array.from(document.transcript).length,
      model: settings.model,
      base_url: settings.baseUrl,
      files,
      usage: summary.usage,
      elapsed_seconds: elapsed,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
