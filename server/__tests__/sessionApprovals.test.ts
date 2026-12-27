import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { StateAdapter } from '../../core/src/adapter.js';
import type { OfficePresenceSnapshot } from '../../core/src/officePresence.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import type { TeamCoordinator } from '../src/execution/teamCoordinator.js';
import { createHttpServer, type HttpServerHandle } from '../src/httpServer.js';
import { SessionApprovals } from '../src/sessionApprovals.js';

const question = {
  hook_event_name: 'PermissionRequest',
  session_id: 'session-1',
  cwd: 'C:\\work\\mi app',
  tool_name: 'Bash',
  tool_input: { command: 'npm publish', description: 'Publish' },
};

describe('permission questions held by the office', () => {
  it.each([
    ['the option is off', false, true, question],
    ['no office page is open', true, false, question],
    ['it is a question for the person', true, true, { ...question, tool_name: 'AskUserQuestion' }],
    ['it is a plan review', true, true, { ...question, tool_name: 'ExitPlanMode' }],
    ['it is another event', true, true, { ...question, hook_event_name: 'PreToolUse' }],
  ])('leaves it to Claude when %s', async (_name, enabled, viewer, event) => {
    const approvals = new SessionApprovals(() => enabled);
    if (viewer) approvals.viewerOpened();
    expect(await approvals.request(event)).toBeNull();
    expect(approvals.list()).toEqual([]);
  });

  it('never decides by itself: timeout, closed page and progress in Claude all give it back', async () => {
    const short = new SessionApprovals(() => true, 20);
    short.viewerOpened();
    expect(await short.request(question)).toBeNull();

    const approvals = new SessionApprovals(() => true);
    approvals.viewerOpened();
    const closed = approvals.request(question);
    approvals.viewerClosed();
    expect(await closed).toBeNull();

    approvals.viewerOpened();
    const answered = approvals.request(question);
    approvals.observe({
      ...question,
      hook_event_name: 'PostToolUse',
      tool_input: { command: 'ls' },
    });
    expect(approvals.list()).toHaveLength(1);
    approvals.observe({ ...question, hook_event_name: 'PostToolUse' });
    expect(await answered).toBeNull();
  });

  it('shows the complete command and answers only the chosen question', async () => {
    const approvals = new SessionApprovals(() => true);
    approvals.viewerOpened();
    const command = 'echo ' + 'x'.repeat(5000) + ' && rm -rf build';
    const first = approvals.request({ ...question, tool_input: { command } });
    const second = approvals.request({ ...question, session_id: 'session-2' });
    const [a, b] = approvals.list();
    expect(a).toMatchObject({ project: 'mi app', tool: 'Bash' });
    expect(JSON.parse(a.detail)).toEqual({ command });
    expect(approvals.decide(a.id, 'allow')).toBe(true);
    expect(await first).toBe('allow');
    expect(approvals.list().map((item) => item.id)).toEqual([b.id]);
    approvals.decide(b.id, 'deny');
    expect(await second).toBe('deny');
    expect(approvals.decide(b.id, 'allow')).toBe(false);
  });
});

describe('from the Claude hook to the office and back', () => {
  let home: string;
  let script: string;
  let server: HttpServerHandle;
  let page: WebSocket;
  let origin: string;
  const settings = new Map<string, unknown>();

  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'office-approvals-'));
    script = path.join(home, 'claude-hook.cjs');
    await build({
      entryPoints: [path.resolve(__dirname, '../src/providers/hook/claude/hooks/claude-hook.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      outfile: script,
    });
  });
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

  beforeEach(async () => {
    settings.clear();
    const store = new AgentStateStore();
    store.setAdapter({
      getSetting: <T>(key: string, fallback: T) => (settings.get(key) as T) ?? fallback,
      setSetting: (key: string, value: unknown) => void settings.set(key, value),
      loadAgents: () => [],
      saveAgents: () => {},
      loadSeats: () => ({}),
      saveSeats: () => {},
    } as StateAdapter);
    const team = {
      snapshot: () => ({ tasks: [] }),
      shutdown: async () => {},
    } as unknown as TeamCoordinator;
    server = await createHttpServer({ embedded: false, token: 'secret', store, team });
    origin = `http://127.0.0.1:${server.port}`;
    fs.mkdirSync(path.join(home, '.pixel-agents'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.pixel-agents', 'server.json'),
      JSON.stringify({ port: server.port, pid: process.pid, token: 'secret', startedAt: 1 }),
    );
    page = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
    await new Promise((resolve) => page.addEventListener('open', resolve, { once: true }));
  });
  afterEach(async () => {
    page.close();
    await server.app.close();
  });

  function hook(): Promise<{ stdout: string; code: number | null }> {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [script], {
        env: { ...process.env, HOME: home, USERPROFILE: home },
      });
      let stdout = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.on('close', (code) => resolve({ stdout, code }));
      child.stdin.end(JSON.stringify(question));
    });
  }
  const presence = async () =>
    (await (
      await fetch(`${origin}/api/office/presence`)
    ).json()) as Required<OfficePresenceSnapshot>;
  async function post(route: string, body: object, token?: string) {
    return fetch(`${origin}${route}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { 'X-Office-Control': token } : {}),
      },
      body: JSON.stringify(body),
    });
  }
  const control = async () =>
    ((await (await fetch(`${origin}/api/team`)).json()) as { controlToken: string }).controlToken;

  it('prints nothing while the option is off', async () => {
    expect(await hook()).toEqual({ stdout: '', code: 0 });
  });

  it.each(['allow', 'deny'] as const)('delivers an explicit %s', async (decision) => {
    const token = await control();
    expect((await post('/api/office/approvals/settings', { enabled: true })).status).toBe(403);
    expect((await post('/api/office/approvals/settings', { enabled: true }, token)).status).toBe(
      200,
    );
    const result = hook();
    await expect.poll(async () => (await presence()).approvals.pending.length).toBe(1);
    const [item] = (await presence()).approvals.pending;
    expect(JSON.parse(item.detail)).toMatchObject({ command: 'npm publish' });
    expect((await post(`/api/office/approvals/${item.id}`, { decision })).status).toBe(403);
    expect(
      (await post(`/api/office/approvals/${item.id}`, { decision: 'yes' }, token)).status,
    ).toBe(400);
    expect((await post(`/api/office/approvals/${item.id}`, { decision }, token)).status).toBe(200);
    const { stdout, code } = await result;
    expect(code).toBe(0);
    expect(JSON.parse(stdout).hookSpecificOutput).toMatchObject({
      hookEventName: 'PermissionRequest',
      decision: { behavior: decision },
    });
    expect((await post(`/api/office/approvals/${item.id}`, { decision }, token)).status).toBe(409);
  });

  it('stays silent when the office page closes or the person prefers Claude', async () => {
    settings.set('approveFromOffice', true);
    const returned = hook();
    await expect.poll(async () => (await presence()).approvals.pending.length).toBe(1);
    const [item] = (await presence()).approvals.pending;
    await post(`/api/office/approvals/${item.id}`, { decision: 'claude' }, await control());
    expect(await returned).toEqual({ stdout: '', code: 0 });

    const closed = hook();
    await expect.poll(async () => (await presence()).approvals.pending.length).toBe(1);
    page.close();
    expect(await closed).toEqual({ stdout: '', code: 0 });
  });
});
