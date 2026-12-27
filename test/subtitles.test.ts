import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import {
  formatTimestamp,
  parseSubtitleFile,
  parseSubtitleText,
  parseTimestamp,
} from "../src/subtitles.ts";
import { withTempDir } from "./helpers.ts";

test("parseTimestamp supports hours and minutes", () => {
  assert.equal(parseTimestamp("00:00:01,500"), 1.5);
  assert.equal(parseTimestamp("01:02:03.250"), 3723.25);
  assert.equal(parseTimestamp("02:03.5"), 123.5);
  assert.equal(parseTimestamp("not-a-time"), null);
  assert.equal(parseTimestamp("1"), null);
});

test("formatTimestamp pads and clamps", () => {
  assert.equal(formatTimestamp(0), "00:00");
  assert.equal(formatTimestamp(65), "01:05");
  assert.equal(formatTimestamp(3725), "01:02:05");
  assert.equal(formatTimestamp(-5), "00:00");
});

const SRT =
  "\ufeff1\r\n" +
  "00:00:01,500 --> 00:00:04,000\r\n" +
  "<i>你好</i> 世界\r\n\r\n" +
  "2\r\n" +
  "00:00:04,000 --> 00:00:06,000\r\n" +
  "第二句\r\n" +
  "&amp; 第二行\r\n\r\n";

const VTT =
  "WEBVTT\n\n" +
  "NOTE 这是注释\n\n" +
  "cue-1\n" +
  "00:01.000 --> 00:02.500 align:start position:0%\n" +
  "<c.color>自动字幕</c>\n\n" +
  "00:03.000 --> 00:04.000\n" +
  "自动字幕\n\n" +
  "00:05.000 --> 00:06.000\n" +
  "下一句\n";

test("srt parsing with html entities and multiline", () => {
  assert.equal(parseSubtitleText(SRT), "[00:01] 你好 世界\n[00:04] 第二句 & 第二行");
});

test("vtt parsing skips notes and deduplicates", () => {
  assert.equal(parseSubtitleText(VTT), "[00:01] 自动字幕\n[00:05] 下一句");
});

test("plain text without cues returns empty", () => {
  assert.equal(parseSubtitleText("just some text\nno timing"), "");
});

test("parseSubtitleFile reads utf8 bom", async () => {
  await withTempDir(async (temp) => {
    const filePath = path.join(temp, "sample.srt");
    await writeFile(filePath, SRT, "utf8");
    assert.ok((await parseSubtitleFile(filePath)).startsWith("[00:01] 你好"));
  });
});
