import * as fs from 'node:fs';
import * as path from 'node:path';
import * as readline from 'node:readline';

import type {
  SessionHistoryDetail,
  SessionHistoryItem,
} from '../../../../../core/src/officePresence.js';
import {
  HISTORY_MAX_AGE_MS,
  HISTORY_MAX_ITEMS,
  HISTORY_MAX_TRANSCRIPT_BYTES,
  SESSION_UUID_PATTERN,
  TRANSCRIPT_CWD_HEAD_BYTES,
} from '../../../constants.js';
import { folderNameFromTranscript } from '../../../fileWatcher.js';

const EDITING_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const TEXT_LIMIT = 600;

interface Transcript {
  id: string;
  file: string;
  time: number;
  size: number;
}

/** Newest transcript of each recent session. A moved project leaves an older copy behind. */
async function recentTranscripts(roots: string[], now: number): Promise<Transcript[]> {
  const newest = new Map<string, Transcript>();
  for (const root of roots) {
    const directories = await fs.promises
      .readdir(root, { withFileTypes: true })
      .catch(() => [] as fs.Dirent[]);
    for (const directory of directories) {
      if (!directory.isDirectory()) continue;
      const folder = path.join(root, directory.name);
      for (const name of await fs.promises.readdir(folder).catch(() => [] as string[])) {
        const id = path.basename(name, '.jsonl');
        if (!name.endsWith('.jsonl') || !SESSION_UUID_PATTERN.test(id)) continue;
        const file = path.join(folder, name);
        const stat = await fs.promises.stat(file).catch(() => null);
        if (!stat || now - stat.mtimeMs > HISTORY_MAX_AGE_MS) continue;
        if (stat.mtimeMs > (newest.get(id)?.time ?? 0))
          newest.set(id, { id, file, time: stat.mtimeMs, size: stat.size });
      }
    }
  }
  return [...newest.values()].sort((a, b) => b.time - a.time).slice(0, HISTORY_MAX_ITEMS);
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function titleOf(record: Record<string, unknown>): string | undefined {
  const title =
    record.type === 'custom-title'
      ? record.customTitle
      : record.type === 'ai-title'
        ? record.aiTitle
        : undefined;
  return typeof title === 'string' && title.trim() ? title.trim() : undefined;
}

/** What the person wrote, or undefined for tool results and text injected by the CLI. */
function promptOf(record: Record<string, unknown>): string | undefined {
  if (record.type !== 'user' || record.isSidechain || record.isMeta) return undefined;
  const content = (record.message as { content?: unknown } | undefined)?.content;
  const parts =
    typeof content === 'string'
      ? [content]
      : Array.isArray(content)
        ? content.filter((part) => part?.type === 'text').map((part) => String(part.text))
        : [];
  const text = parts
    .join('\n')
    .replace(/<([a-z-]+)>[\s\S]*?<\/\1>/g, '')
    .trim();
  return text || undefined;
}

function shorten(text: string): string {
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text;
}

async function tailTitle(item: Transcript): Promise<string | undefined> {
  const handle = await fs.promises.open(item.file, 'r');
  try {
    const length = Math.min(item.size, TRANSCRIPT_CWD_HEAD_BYTES);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, item.size - length);
    const lines = buffer.toString('utf8').split('\n').reverse();
    for (const line of lines) {
      if (!line.includes('-title"')) continue;
      const title = titleOf(parse(line) ?? {});
      if (title) return title;
    }
    return undefined;
  } finally {
    await handle.close();
  }
}

export async function claudeHistory(
  roots: string[],
  now = Date.now(),
): Promise<SessionHistoryItem[]> {
  return Promise.all(
    (await recentTranscripts(roots, now)).map(async (item) => ({
      id: item.id,
      project: folderNameFromTranscript(item.file) ?? 'Proyecto sin identificar',
      title: (await tailTitle(item).catch(() => undefined)) ?? null,
      updatedAt: item.time,
    })),
  );
}

/** Reads one whole transcript on request. Ids are looked up, never used as a path. */
export async function claudeHistoryDetail(
  roots: string[],
  id: string,
  now = Date.now(),
): Promise<SessionHistoryDetail | null> {
  const item = (await recentTranscripts(roots, now)).find((entry) => entry.id === id);
  if (!item) return null;
  const start = Math.max(0, item.size - HISTORY_MAX_TRANSCRIPT_BYTES);
  const lines = readline.createInterface({
    input: fs.createReadStream(item.file, { start, encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  let startedAt: number | null = null;
  let prompts = 0;
  let lastPrompt: string | null = null;
  let lastReply: string | null = null;
  const tools = new Map<string, number>();
  const files = new Set<string>();
  const counted = new Set<string>();
  for await (const line of lines) {
    const record = parse(line);
    if (!record) continue;
    const time = Date.parse(String(record.timestamp));
    if (startedAt === null && Number.isFinite(time)) startedAt = time;
    const prompt = promptOf(record);
    if (prompt) {
      prompts++;
      lastPrompt = prompt;
    }
    if (record.type !== 'assistant') continue;
    const content = (record.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part?.type === 'text' && !record.isSidechain && String(part.text).trim())
        lastReply = String(part.text).trim();
      if (part?.type !== 'tool_use' || counted.has(part.id)) continue;
      counted.add(part.id);
      tools.set(part.name, (tools.get(part.name) ?? 0) + 1);
      const target = part.input?.file_path ?? part.input?.notebook_path;
      if (EDITING_TOOLS.has(part.name) && typeof target === 'string')
        files.add(target.split(/[\\/]/).pop()!);
    }
  }
  return {
    id,
    startedAt,
    updatedAt: item.time,
    partial: start > 0,
    prompts,
    lastPrompt: lastPrompt && shorten(lastPrompt),
    lastReply: lastReply && shorten(lastReply),
    tools: [...tools].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
    files: [...files],
  };
}
