import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StateAdapter } from '../../core/src/adapter.js';
import { normalizeProjectPath } from '../../core/src/normalizeProjectPath.js';
import { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { folderNameFromTranscript } from '../src/fileWatcher.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import type { PersistedAgent } from '../src/types.js';

const SESSION = '969c6ac4-1fcb-4152-b682-edcf6502caae';
const OLD = '/home/me/old-place';
const NEW = '/home/me/Projects/new-place';
const HOUR = 60 * 60 * 1000;

let root: string;
let runtime: AgentRuntime | undefined;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'moved-project-'));
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  runtime?.dispose();
  runtime = undefined;
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

function transcript(cwd: string, ageMs: number, session = SESSION, head = OLD): string {
  const dir = path.join(root, normalizeProjectPath(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${session}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ cwd: head }) + '\n' + JSON.stringify({ cwd }) + '\n');
  const time = new Date(Date.now() - ageMs);
  fs.utimesSync(file, time, time);
  return file;
}

function saved(id: number, jsonlFile: string, folderName?: string): PersistedAgent {
  return {
    id,
    sessionId: path.basename(jsonlFile, '.jsonl'),
    terminalName: '',
    isExternal: true,
    jsonlFile,
    projectDir: path.dirname(jsonlFile),
    folderName,
  };
}

function start(agents: PersistedAgent[]) {
  const store = new AgentStateStore();
  store.setAdapter({
    loadAgents: () => agents,
    saveAgents: () => {},
    loadSeats: () => ({}),
    saveSeats: () => {},
    getSetting: <T>(_key: string, fallback: T): T => fallback,
    setSetting: () => {},
  } as StateAdapter);
  runtime = new AgentRuntime(store, [claudeProvider]);
  runtime.watchAllSessions.current = true;
  runtime.restoreExternalAgents();
  return store;
}

describe('a session whose project folder was moved', () => {
  it('takes its name from the folder that holds the transcript, not from the old one', () => {
    expect(folderNameFromTranscript(transcript(NEW, 0))).toBe('new-place');
  });

  it('is restored once, from the newest transcript, with the current name', () => {
    const before = transcript(OLD, 2 * HOUR);
    const after = transcript(NEW, 0);
    const store = start([saved(1, before, 'old-place'), saved(2, after, 'fragment')]);
    expect(
      [...store.values()].map((agent) => [agent.id, agent.jsonlFile, agent.folderName]),
    ).toEqual([[2, after, 'new-place']]);
  });

  it('keeps its character and follows the new transcript when a hook reports it', () => {
    const store = start([saved(1, transcript(OLD, HOUR), 'old-place')]);
    const after = transcript(NEW, 0);
    runtime!.handleHookEvent('claude', {
      hook_event_name: 'PreToolUse',
      session_id: SESSION,
      transcript_path: after,
      tool_name: 'Read',
      tool_input: {},
    });
    expect(store.size).toBe(1);
    expect(store.get(1)).toMatchObject({ jsonlFile: after, folderName: 'new-place' });
  });

  it('does not go back to the abandoned copy', () => {
    const after = transcript(NEW, 0);
    const store = start([saved(1, after, 'new-place')]);
    runtime!.handleHookEvent('claude', {
      hook_event_name: 'Stop',
      session_id: SESSION,
      transcript_path: transcript(OLD, HOUR),
    });
    expect(store.get(1)!.jsonlFile).toBe(after);
  });
});

it('does not bring back sessions nobody has used for a day', () => {
  const idle = transcript(OLD, 25 * HOUR, '11111111-1111-4111-8111-111111111111');
  const recent = transcript(OLD, 23 * HOUR, '22222222-2222-4222-8222-222222222222');
  const store = start([saved(1, idle, 'a'), saved(2, recent, 'b')]);
  expect([...store.keys()]).toEqual([2]);
});
