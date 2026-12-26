import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  claudeEnvironment,
  verifyClaudeLogin,
  verifyClaudeUsage,
} from '../src/execution/claudeCli.js';
import { ClaudeExecutor } from '../src/execution/claudeExecutor.js';
import { buildClaudeArguments } from '../src/execution/officialCliArguments.js';
import type { ExecuteOptions, RunRecord } from '../src/execution/types.js';

type Json = Record<string, unknown>;
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const later = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

const initialize = (): Json => ({
  account: { apiProvider: 'firstParty', email: 'private@example.invalid' },
  models: [
    ['default', 'claude-opus-5-6', 'Default'],
    ['fable', 'claude-fable-5-2', 'Fable'],
    ['sonnet', 'claude-sonnet-5-6', 'Sonnet'],
  ].map(([value, resolvedModel, displayName]) => ({
    value,
    resolvedModel,
    displayName,
    supportedEffortLevels: EFFORTS,
  })),
});
const usage = (limits: Json = {}, top: Json = {}): Json => ({
  subscription_type: 'max',
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 20, resets_at: later(3) },
    seven_day: { utilization: 30, resets_at: later(90) },
    extra_usage: { is_enabled: false },
    ...limits,
  },
  ...top,
});
const login = { loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty' };

describe('Claude included-quota gate (no inference)', () => {
  const verify = (raw: unknown, init: unknown = initialize()) =>
    verifyClaudeUsage(init, raw, '2.1.355');

  it('accepts a subscription only with extra usage reported as off', () => {
    const evidence = verify(usage());
    expect(evidence.plan).toBe('claude-max');
    expect(evidence.quota.map((window) => window.id)).toEqual([
      'claude:five_hour',
      'claude:seven_day',
    ]);
    expect(evidence.models.map((model) => model.id)).toContain('claude-opus-5-6');
    expect(evidence.inspection?.includedUsage?.creditsEnabled).toBe(false);
    expect(JSON.stringify(evidence)).not.toContain('private@');
  });
  it.each([
    ['enabled', { extra_usage: { is_enabled: true } }, 'claude_additional_usage_enabled'],
    ['null', { extra_usage: null }, 'claude_additional_usage_unverified'],
    ['missing', { extra_usage: undefined }, 'claude_additional_usage_unverified'],
    ['non boolean', { extra_usage: { is_enabled: 0 } }, 'claude_additional_usage_unverified'],
    ['five hour reserve', { five_hour: { utilization: 90, resets_at: later(1) } }, 'quota_reserve'],
    ['weekly reserve', { seven_day: { utilization: 95, resets_at: later(1) } }, 'quota_reserve'],
    ['missing window', { seven_day: null }, 'quota_unknown'],
    ['unknown percent', { five_hour: { utilization: null, resets_at: later(1) } }, 'quota_unknown'],
    ['expired window', { five_hour: { utilization: 5, resets_at: later(-1) } }, 'quota_unknown'],
    ['undated use', { five_hour: { utilization: 5, resets_at: null } }, 'quota_unknown'],
  ])('blocks when quota evidence is %s', (_name, limits, code) => {
    expect(() => verify(usage(limits as Json))).toThrowError(expect.objectContaining({ code }));
  });
  it.each(['pro', 'max', 'ultra', 'team'])('accepts included quota of plan %s', (plan) => {
    expect(verify(usage({}, { subscription_type: plan })).plan).toBe(`claude-${plan}`);
  });
  it('blocks a Team seat as soon as its organization enables extra usage', () => {
    const team = { subscription_type: 'team' };
    expect(() => verify(usage({ extra_usage: { is_enabled: true } }, team))).toThrowError(
      expect.objectContaining({ code: 'claude_additional_usage_enabled' }),
    );
    expect(() => verify(usage({ extra_usage: null }, team))).toThrowError(
      expect.objectContaining({ code: 'claude_additional_usage_unverified' }),
    );
  });
  it.each([null, 'free', 'enterprise', 'future-plan'])(
    'does not treat %s as a plan with included quota',
    (subscription_type) => {
      expect(() => verify(usage({}, { subscription_type }))).toThrowError(
        expect.objectContaining({ code: 'claude_subscription_unverified' }),
      );
    },
  );
  it('blocks external providers, API keys and unavailable limits', () => {
    const blocked = (raw: unknown, account?: Json) =>
      expect(() => verify(raw, account ? { ...initialize(), account } : undefined)).toThrow();
    blocked(usage(), { apiProvider: 'bedrock' });
    blocked(usage(), { apiProvider: 'firstParty', apiKeySource: 'ANTHROPIC_API_KEY' });
    blocked(usage({}, { rate_limits_available: false }));
    blocked(usage({}, { rate_limits: null }));
    blocked({});
  });
  it('accepts a window that has not started and hides an exhausted family', () => {
    const evidence = verify(
      usage({
        five_hour: { utilization: 0, resets_at: null },
        seven_day_opus: { utilization: 93, resets_at: later(20) },
        model_scoped: [{ display_name: 'Fable', utilization: null, resets_at: null }],
      }),
    );
    expect(evidence.quota[0].resetsAt * 1000).toBeGreaterThan(Date.now());
    expect(evidence.models.map((model) => model.id)).toEqual(['claude-sonnet-5-6']);
  });
  it.each([
    [{ loggedIn: false }, 'claude_login_required'],
    [{ ...login, authMethod: 'api_key' }, 'claude_subscription_unverified'],
    [{ ...login, authMethod: 'oauth_token' }, 'claude_subscription_unverified'],
    [{ ...login, apiProvider: 'vertex' }, 'claude_subscription_unverified'],
  ])('rejects sign-in %j', (status, code) => {
    expect(() => verifyClaudeLogin(status)).toThrowError(expect.objectContaining({ code }));
  });
  it.each([
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_BASE_URL',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_USE_BEDROCK',
  ])('refuses to start with %s in the environment', (key) => {
    expect(() => claudeEnvironment({ PATH: 'x', [key]: '1' })).toThrowError(
      expect.objectContaining({ code: 'payment_environment' }),
    );
  });
  it('keeps the verified version and waits for long approvals', () => {
    expect(claudeEnvironment({ PATH: 'x', UNRELATED_SECRET: 's' })).toEqual({
      PATH: 'x',
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
      DISABLE_AUTOUPDATER: '1',
    });
  });
});

describe('Claude CLI arguments', () => {
  it('limits the office to its own MCP server', () => {
    const args = buildClaudeArguments({ allowWrites: true }, 'claude-opus-5-6', 'high', 'mcp.json');
    expect(args).toEqual(expect.arrayContaining(['--restricted', '--strict-mcp-config']));
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__oficina__*');
    expect(args[args.indexOf('--permission-mode') + 1]).toBe('dontAsk');
  });
  it('keeps the standalone executor read-only without explicit writes, and never gives a shell', () => {
    const tools = (args: string[]) => args[args.indexOf('--tools') + 1];
    const read = buildClaudeArguments({}, 'claude-opus-5-6', 'low');
    const write = buildClaudeArguments({ allowWrites: true }, 'claude-opus-5-6', 'low');
    expect(tools(read)).toBe('Read,Glob,Grep');
    expect(tools(write)).toBe('Read,Glob,Grep,Edit,Write');
    for (const args of [read, write]) {
      expect(args).not.toContain('--dangerously-skip-permissions');
      // Observed with the official CLI: safe mode silently drops the office tools.
      expect(args).not.toContain('--safe-mode');
    }
  });
});

interface Scenario {
  usages?: Json[];
  init?: Json;
  assistant?: Json[];
  result?: Json | null;
  exit?: number;
  hang?: boolean;
  events?: Json[];
  raw?: string;
}

let root: string;
let project: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-executor-'));
  project = mkdtempSync(join(tmpdir(), 'claude-project-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

/** Speaks the control protocol observed with the official CLI, without a model. */
function harness(scenario: Scenario = {}) {
  const seen = {
    args: [] as string[],
    cwd: '',
    config: undefined as Json | undefined,
    requests: [] as string[],
    prompts: [] as Json[],
  };
  const launch = vi.fn((args: string[], cwd: string) => {
    const file = args[args.indexOf('--mcp-config') + 1];
    const office = args.includes('--mcp-config');
    seen.args = args;
    seen.cwd = cwd;
    if (office) seen.config = JSON.parse(readFileSync(file, 'utf8'));
    const stdout = new Readable({ read() {} });
    const emit = (value: Json) => stdout.push(JSON.stringify(value) + '\n');
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr: new Readable({ read() {} }),
      pid: undefined,
    });
    let closed = false;
    const close = (code: number | null) => {
      if (closed) return;
      closed = true;
      stdout.push(null);
      setImmediate(() => child.emit('close', code, null));
    };
    let usageCalls = 0;
    const receive = (message: Json) => {
      if (message.type === 'control_request') {
        const { subtype } = message.request as { subtype: string };
        seen.requests.push(subtype);
        const list = scenario.usages ?? [usage()];
        const response =
          subtype === 'initialize' ? initialize() : list[Math.min(usageCalls++, list.length - 1)];
        emit({
          type: 'control_response',
          response: { subtype: 'success', request_id: message.request_id, response },
        });
        return;
      }
      seen.prompts.push(message);
      emit({
        type: 'system',
        subtype: 'init',
        session_id: 'session-fixture',
        model: args[args.indexOf('--model') + 1],
        apiKeySource: 'none',
        tools: office ? ['mcp__oficina__project_read'] : ['Read', 'Glob', 'Grep'],
        mcp_servers: office ? [{ name: 'oficina', status: 'connected' }] : [],
        ...scenario.init,
      });
      if (scenario.raw) stdout.push(scenario.raw + '\n');
      for (const event of scenario.events ?? []) emit(event);
      for (const assistant of scenario.assistant ?? []) emit({ type: 'assistant', ...assistant });
      if (scenario.hang || scenario.result === null) {
        if (scenario.result === null) close(scenario.exit ?? 1);
        return;
      }
      emit({
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Hecho',
        usage: {
          input_tokens: 5,
          cache_creation_input_tokens: 100,
          cache_read_input_tokens: 1000,
          output_tokens: 20,
        },
        ...scenario.result,
      });
    };
    const stdin = new Writable({
      write(chunk, _encoding, done) {
        for (const line of String(chunk).split('\n').filter(Boolean)) receive(JSON.parse(line));
        done();
      },
      final(done) {
        close(scenario.exit ?? 0);
        done();
      },
    });
    return Object.assign(child, { stdin, close }) as unknown as ChildProcessWithoutNullStreams;
  });
  const stop = vi.fn(async (child: ChildProcessWithoutNullStreams) => {
    (child as unknown as { close(code: number | null): void }).close(null);
  });
  const executor = new ClaudeExecutor(join(root, 'executions'), () => true, {
    discover: async () => ({ executable: 'claude-fixture', version: '2.1.355' }),
    authStatus: async () => login,
    launch,
    stop,
    pollMs: 15,
  });
  return { executor, launch, stop, seen };
}
const run = (executor: ClaudeExecutor, extra: Partial<ExecuteOptions> = {}): Promise<RunRecord> =>
  executor.execute({
    project,
    prompt: 'texto privado',
    model: 'claude-opus-5-6',
    effort: 'medium',
    ...extra,
  });
const server = { url: 'http://127.0.0.1:4173/mcp', token: 'bearer-secreto' };

describe('Claude executor (simulated CLI, no inference)', () => {
  it('does not touch the CLI while disabled', async () => {
    const discover = vi.fn();
    const executor = new ClaudeExecutor(root, () => false, { discover });
    await expect(executor.diagnose()).rejects.toMatchObject({ code: 'claude_disabled' });
    await expect(run(executor)).rejects.toMatchObject({ code: 'claude_disabled' });
    expect(discover).not.toHaveBeenCalled();
  });
  it('diagnoses without sending a prompt and leaves nothing behind', async () => {
    const h = harness();
    expect((await h.executor.diagnose()).plan).toBe('claude-max');
    expect(h.seen.requests).toEqual(['initialize', 'get_usage']);
    expect(h.seen.prompts).toEqual([]);
    expect(readdirSync(join(root, 'executions', 'claude-workspaces'))).toEqual([]);
  });
  it.each([
    [{ extra_usage: { is_enabled: true } }, 'claude_additional_usage_enabled'],
    [{ extra_usage: null }, 'claude_additional_usage_unverified'],
    [{ seven_day_opus: { utilization: 99, resets_at: later(9) } }, 'choice_unavailable'],
  ])('never sends the prompt when the same process reports %j', async (limits, code) => {
    const h = harness({ usages: [usage(limits)] });
    const states = vi.fn();
    await expect(run(h.executor, { onState: states })).rejects.toMatchObject({ code });
    expect(h.seen.prompts).toEqual([]);
    expect(states).not.toHaveBeenCalled();
    // The lease was released: a new attempt reaches the same check, not "busy".
    await expect(run(h.executor)).rejects.toMatchObject({ code });
  });
  it('works only through the office bridge and removes its token', async () => {
    const h = harness({
      assistant: [
        {
          message: {
            id: 'm1',
            content: [
              { type: 'tool_use', id: 't1', name: 'mcp__oficina__project_read', input: {} },
            ],
          },
        },
      ],
    });
    const output = vi.fn();
    const tools = vi.fn();
    const waitForTools = vi.fn(async () => {});
    const record = await run(h.executor, {
      toolServer: server,
      onOutput: output,
      onToolActivity: tools,
      waitForTools,
    });
    expect(record).toMatchObject({
      status: 'completed',
      engine: 'claude-cli',
      billing: 'subscription-only',
      confirmedModel: 'claude-opus-5-6',
      inputTokens: 1105,
      cachedInputTokens: 1000,
      outputTokens: 20,
      toolCalls: 1,
    });
    expect(output).toHaveBeenCalledWith('Hecho');
    expect(tools).toHaveBeenCalledWith('project_read');
    expect(waitForTools).toHaveBeenCalledOnce();
    expect(JSON.stringify(h.seen.config)).toContain('Bearer bearer-secreto');
    expect(h.seen.args.join(' ')).not.toMatch(/bearer-secreto|texto privado/);
    expect(h.seen.cwd).not.toBe(project);
    expect(existsSync(h.seen.cwd)).toBe(false);
    const receipt = readFileSync(join(root, 'executions', record.id + '.json'), 'utf8');
    expect(receipt).not.toMatch(/bearer-secreto|texto privado|Hecho/);
  });
  it('refuses a bridge outside this computer before starting', async () => {
    const h = harness();
    await expect(
      run(h.executor, { toolServer: { url: 'http://example.invalid/mcp', token: 'x' } }),
    ).rejects.toMatchObject({ code: 'claude_tools_invalid' });
    expect(h.launch).not.toHaveBeenCalled();
  });
  it.each<[string, Json, string]>([
    ['another model', { model: 'claude-haiku-5-5' }, 'claude_model_mismatch'],
    ['an API key', { apiKeySource: 'user' }, 'claude_subscription_unverified'],
    ['a native shell', { tools: ['Bash'] }, 'claude_tools_unverified'],
    [
      'a disconnected bridge',
      { mcp_servers: [{ name: 'oficina', status: 'failed' }] },
      'claude_tools_unverified',
    ],
  ])('stops when the session starts with %s', async (_name, init, reasonCode) => {
    const h = harness({ init, hang: true });
    expect(await run(h.executor, { toolServer: server })).toMatchObject({
      status: 'failed',
      reasonCode,
    });
    expect(h.stop).toHaveBeenCalled();
  });
  it('accepts the long-context suffix of the requested model', async () => {
    const h = harness({ init: { model: 'claude-opus-5-6[1m]' } });
    expect((await run(h.executor)).status).toBe('completed');
  });
  it('stops at once if paid usage starts or becomes available during a task', async () => {
    const overage = harness({
      hang: true,
      events: [{ type: 'rate_limit_event', rate_limit_info: { isUsingOverage: true } }],
    });
    expect(await run(overage.executor)).toMatchObject({
      status: 'paused',
      reasonCode: 'claude_additional_usage_enabled',
    });
    const enabled = harness({
      hang: true,
      usages: [usage(), usage({ extra_usage: { is_enabled: true } })],
    });
    expect(await run(enabled.executor)).toMatchObject({
      status: 'paused',
      reasonCode: 'claude_additional_usage_enabled',
    });
  });
  it('pauses at the reserve but tolerates one failed quota reading', async () => {
    const bad = usage({}, { rate_limits: null });
    const reserve = usage({ five_hour: { utilization: 91, resets_at: later(1) } });
    const h = harness({ hang: true, usages: [usage(), bad, usage(), reserve] });
    expect(await run(h.executor)).toMatchObject({ status: 'paused', reasonCode: 'quota_reserve' });
    const lost = harness({ hang: true, usages: [usage(), bad] });
    expect(await run(lost.executor)).toMatchObject({
      status: 'paused',
      reasonCode: 'quota_unknown',
    });
  });
  it('does not accept a success label that carries an error', async () => {
    const h = harness({
      result: { is_error: true, api_error: 'no_credential', result: 'Please run /login' },
      assistant: [{ error: 'authentication_failed', message: { id: 'x', content: [] } }],
      exit: 1,
    });
    const output = vi.fn();
    expect(await run(h.executor, { onOutput: output })).toMatchObject({
      status: 'blocked',
      reasonCode: 'claude_login_required',
      inputTokens: null,
    });
    expect(output).not.toHaveBeenCalled();
  });
  it.each<[string, Scenario, Json]>([
    ['no result', { result: null }, { status: 'failed', reasonCode: 'claude_result_missing' }],
    ['no usage', { result: { usage: {} } }, { status: 'paused', reasonCode: 'usage_unknown' }],
    ['broken output', { raw: '{broken', hang: true }, { reasonCode: 'claude_protocol_invalid' }],
    ['a bad exit', { exit: 3 }, { status: 'failed' }],
  ])('does not complete with %s', async (_name, scenario, expected) => {
    expect(await run(harness(scenario).executor)).toMatchObject(expected);
  });
  it('honours cancellation, deadline and token budget', async () => {
    const controller = new AbortController();
    const cancelled = harness({ hang: true });
    const pending = run(cancelled.executor, {
      signal: controller.signal,
      onActivity: () => controller.abort(),
    });
    expect(await pending).toMatchObject({ status: 'cancelled', reasonCode: 'user_cancelled' });
    expect(await run(harness({ hang: true }).executor, { timeoutMs: 20 })).toMatchObject({
      status: 'paused',
      reasonCode: 'time_limit',
    });
    const message = (output_tokens: number) => ({
      message: { id: 'same', content: [], usage: { input_tokens: 10, output_tokens } },
    });
    // Repeated events of one message are not added twice.
    const repeated = harness({ hang: true, assistant: [message(5), message(40), message(95)] });
    expect(await run(repeated.executor, { maxReportedTokens: 100 })).toMatchObject({
      reasonCode: 'token_budget',
      observedUsage: { inputTokens: 10, outputTokens: 95 },
    });
  });
  it('sends images as native blocks and rejects unsupported files', async () => {
    const image = join(project, 'a.png');
    writeFileSync(image, 'png');
    const h = harness();
    const verified = vi.fn();
    await run(h.executor, { imagePaths: [image], onCapabilityVerified: verified });
    const content = (h.seen.prompts[0].message as { content: Json[] }).content;
    expect(content[0]).toMatchObject({ type: 'image', source: { media_type: 'image/png' } });
    expect(verified).toHaveBeenCalledWith('images');
    const other = join(project, 'a.bmp');
    writeFileSync(other, 'x');
    await expect(run(h.executor, { imagePaths: [other] })).rejects.toMatchObject({
      code: 'claude_image_unsupported',
    });
  });
});
