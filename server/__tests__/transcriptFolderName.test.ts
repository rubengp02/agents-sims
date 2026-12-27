import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { folderNameFromTranscript } from '../src/fileWatcher.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transcript-folder-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function transcript(...records: object[]): string {
  const file = path.join(dir, 'session.jsonl');
  fs.writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n'));
  return file;
}

it('keeps the whole folder name, including hyphens and spaces, from either platform', () => {
  const windows = { type: 'user', cwd: 'C:\\Users\\me\\mi app-web' };
  expect(folderNameFromTranscript(transcript({ type: 'mode' }, windows))).toBe('mi app-web');
  expect(folderNameFromTranscript(transcript({ cwd: '/home/me/my-app/' }))).toBe('my-app');
});

it('falls back when the transcript has no usable folder', () => {
  expect(folderNameFromTranscript(transcript({ type: 'mode' }))).toBeUndefined();
  expect(folderNameFromTranscript(path.join(dir, 'missing.jsonl'))).toBeUndefined();
});
