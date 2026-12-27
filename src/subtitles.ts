import { readFile } from "node:fs/promises";

const TAG_RE = /<[^>]+>/g;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  hellip: "\u2026",
  mdash: "\u2014",
  ndash: "\u2013",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  middot: "\u00b7",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
};

export function decodeHtmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g,
    (match, body: string) => {
      if (body.startsWith("#x") || body.startsWith("#X")) {
        const codePoint = Number.parseInt(body.slice(2), 16);
        if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
          return String.fromCodePoint(codePoint);
        }
        return "\ufffd";
      }
      if (body.startsWith("#")) {
        const codePoint = Number.parseInt(body.slice(1), 10);
        if (Number.isFinite(codePoint) && codePoint > 0 && codePoint <= 0x10ffff) {
          return String.fromCodePoint(codePoint);
        }
        return "\ufffd";
      }
      return NAMED_ENTITIES[body] ?? match;
    },
  );
}

export function parseTimestamp(value: string): number | null {
  const token = (value.trim().split(/\s+/)[0] ?? "").replace(",", ".");
  const parts = token.split(":");
  let hours: number;
  let minutes: number;
  let seconds: number;
  if (parts.length === 3) {
    hours = Number(parts[0]);
    minutes = Number(parts[1]);
    seconds = Number(parts[2]);
  } else if (parts.length === 2) {
    hours = 0;
    minutes = Number(parts[0]);
    seconds = Number(parts[1]);
  } else {
    return null;
  }
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    !Number.isFinite(seconds)
  ) {
    return null;
  }
  return hours * 3600 + minutes * 60 + seconds;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatTimestamp(seconds: number): string {
  const total = Math.max(0, Math.trunc(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours) {
    return `${pad2(hours)}:${pad2(minutes)}:${pad2(secs)}`;
  }
  return `${pad2(minutes)}:${pad2(secs)}`;
}

function cleanCaptionLine(line: string): string {
  const cleaned = decodeHtmlEntities(line.replace(TAG_RE, "")).replace(/\u00a0/g, " ");
  return cleaned.split(/\s+/).filter(Boolean).join(" ");
}

export function parseSubtitleText(text: string): string {
  const normalized = text.replace(/^\ufeff/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const segments: Array<[number, string]> = [];
  let currentStart: number | null = null;
  let currentLines: string[] = [];
  let hasTiming = false;

  const flush = (): void => {
    if (hasTiming && currentStart !== null && currentLines.length > 0) {
      const caption = currentLines.join(" ").trim();
      if (caption && (segments.length === 0 || segments[segments.length - 1]![1] !== caption)) {
        segments.push([currentStart, caption]);
      }
    }
    currentStart = null;
    currentLines = [];
    hasTiming = false;
  };

  for (const rawLine of normalized.split("\n")) {
    const stripped = rawLine.trim();
    if (stripped.includes("-->")) {
      flush();
      const left = stripped.split("-->", 1)[0]!.trim();
      currentStart = parseTimestamp(left);
      currentLines = [];
      hasTiming = currentStart !== null;
      continue;
    }
    if (!hasTiming) {
      continue;
    }
    if (!stripped) {
      flush();
      continue;
    }
    const cleaned = cleanCaptionLine(stripped);
    if (cleaned) {
      currentLines.push(cleaned);
    }
  }
  flush();

  if (segments.length === 0) {
    return "";
  }
  return segments.map(([start, caption]) => `[${formatTimestamp(start)}] ${caption}`).join("\n");
}

export async function parseSubtitleFile(filePath: string): Promise<string> {
  const text = await readFile(filePath, "utf8");
  return parseSubtitleText(text);
}
