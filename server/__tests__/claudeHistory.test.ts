import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { claudeHistory, claudeHistoryDetail } from '../src/providers/hook/claude/claudeHistory.js';

const ID = '11111111-1111-4111-8111-111111111111';
let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-history-'));
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function write(folder: string, id: string, records: object[], ageMs = 0) {
  fs.mkdirSync(path.join(root, folder), { recursive: true });
  const file = path.join(root, folder, `${id}.jsonl`);
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n{"cut');
  const time = new Date(Date.now() - ageMs);
  fs.utimesSync(file, time, time);
}
const assistant = (...content: object[]) => ({ type: 'assistant', message: { content } });

it('summarises what a session did without counting tool results or injected text', async () => {
  write('-work-app', ID, [
    {
      type: 'user',
      cwd: '/work/app',
      timestamp: '2026-01-01T10:00:00Z',
      message: { content: 'Arregla el login' },
    },
    { type: 'user', isMeta: true, message: { content: 'interno' } },
    { type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } },
    { type: 'user', message: { content: '<command-name>/clear</command-name>' } },
    assistant({
      type: 'tool_use',
      id: 'a',
      name: 'Edit',
      input: { file_path: 'C:\\work\\app\\login.ts' },
    }),
    // The CLI repeats a message while it streams.
    assistant({
      type: 'tool_use',
      id: 'a',
      name: 'Edit',
      input: { file_path: 'C:\\work\\app\\login.ts' },
    }),
    assistant({ type: 'tool_use', id: 'b', name: 'Bash', input: { command: 'npm test' } }),
    assistant({ type: 'text', text: 'Listo.' }),
    { type: 'ai-title', aiTitle: 'Arreglo del login' },
  ]);
  expect(await claudeHistory([root])).toMatchObject([
    { id: ID, project: 'app', title: 'Arreglo del login' },
  ]);
  expect(await claudeHistoryDetail([root], ID)).toMatchObject({
    startedAt: Date.parse('2026-01-01T10:00:00Z'),
    partial: false,
    prompts: 1,
    lastPrompt: 'Arregla el login',
    lastReply: 'Listo.',
    tools: [
      { name: 'Edit', count: 1 },
      { name: 'Bash', count: 1 },
    ],
    files: ['login.ts'],
  });
});

it('lists a moved session once, skips old ones and never treats an id as a path', async () => {
  write('-old', ID, [{ cwd: '/old' }], 60_000);
  write('-new', ID, [{ cwd: '/new' }]);
  write('-old', ID.replaceAll('1', '2'), [{ cwd: '/old' }], 8 * 24 * 60 * 60 * 1000);
  expect((await claudeHistory([root])).map((item) => item.project)).toEqual(['new']);
  expect(await claudeHistoryDetail([root], '../-new/' + ID)).toBeNull();
  expect(await claudeHistory([path.join(root, 'missing')])).toEqual([]);
});
