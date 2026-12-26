import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

import { CODEX_QUOTA_RESERVE_PERCENT } from '../../../core/src/objectiveBudget.js';
import { type CliRuntime, compareVersions, stopProcess } from './cliProcess.js';
import { object, safeCliEnvironment } from './subscriptionPolicy.js';
import { ExecutionBlocked, type ModelCapability, type SubscriptionEvidence } from './types.js';

/** First version whose control protocol, quota report and tool isolation were checked. */
export const CLAUDE_MINIMUM_VERSION = '2.1.355';

/** Seats with included quota. Enterprise is excluded: it can be billed by consumption. */
const INCLUDED_PLANS = ['pro', 'max', 'ultra', 'team'] as const;
type IncludedPlan = (typeof INCLUDED_PLANS)[number];

const WINDOW_SECONDS = { five_hour: 5 * 3600, seven_day: 7 * 86_400 } as const;

export function claudeEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...safeCliEnvironment(env),
    // A long approval must stay attached to its call: `-p` loses backgrounded MCP results.
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1',
    // The verified version must not change underneath a running task.
    DISABLE_AUTOUPDATER: '1',
  };
}

function capture(
  executable: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env, windowsHide: true, stdio: 'pipe' });
    let output = '';
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on('data', (chunk) => {
      if (output.length < 64_000) output += chunk.toString();
      else child.kill();
    });
    child.stderr.on('data', () => {});
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, output });
    });
    child.stdin.on('error', () => {});
    child.stdin.end();
  });
}

/** Official native executable only: never a shell shim, never auth or keychain files. */
export async function discoverClaude(env: NodeJS.ProcessEnv = process.env): Promise<CliRuntime> {
  const safe = claudeEnvironment(env);
  const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const home = safe.USERPROFILE ?? safe.HOME;
  const pathKey = Object.keys(safe).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const candidates = new Set([
    ...(home ? [join(home, '.local', 'bin', name)] : []),
    ...(safe[pathKey] ?? '')
      .split(delimiter)
      .filter(isAbsolute)
      .map((dir) => join(dir, name)),
    ...(process.platform === 'win32' && safe.APPDATA
      ? [
          join(
            safe.APPDATA,
            'npm',
            'node_modules',
            '@anthropic-ai',
            'claude-code',
            'bin',
            'claude.exe',
          ),
        ]
      : []),
  ]);
  const found: CliRuntime[] = [];
  for (const executable of candidates) {
    if (!existsSync(executable)) continue;
    const result = await capture(executable, ['--version'], safe, 10_000).catch(() => undefined);
    const version = /^(\d+\.\d+\.\d+)\b/.exec(result?.output.trim() ?? '')?.[1];
    if (result?.code === 0 && version) found.push({ executable, version });
  }
  found.sort((a, b) => compareVersions(b.version, a.version));
  if (!found.length)
    throw new ExecutionBlocked(
      'claude_missing',
      'Claude Code no está instalado. Instálalo con el método oficial y ejecuta «claude auth login». No se ha instalado nada.',
    );
  if (compareVersions(found[0].version, CLAUDE_MINIMUM_VERSION) < 0)
    throw new ExecutionBlocked(
      'claude_version_unsupported',
      `Claude Code ${found[0].version} es anterior a ${CLAUDE_MINIMUM_VERSION}. Ejecuta «claude update».`,
    );
  return found[0];
}

/** Documented sign-in summary. Account identifiers are discarded by the caller. */
export async function claudeAuthStatus(
  runtime: CliRuntime,
  env: NodeJS.ProcessEnv,
): Promise<unknown> {
  try {
    // Exit code 1 only means "not signed in"; its JSON is still the answer.
    return JSON.parse((await capture(runtime.executable, ['auth', 'status'], env, 10_000)).output);
  } catch {
    throw new ExecutionBlocked(
      'claude_status_unknown',
      'Claude Code no ha comunicado un estado de sesión verificable.',
    );
  }
}

export function verifyClaudeLogin(raw: unknown): void {
  const status = object(raw);
  if (status.loggedIn !== true)
    throw new ExecutionBlocked(
      'claude_login_required',
      'Claude Code no tiene sesión iniciada. Ejecuta «claude auth login» con tu suscripción.',
    );
  if (status.authMethod !== 'claude.ai' || status.apiProvider !== 'firstParty')
    throw new ExecutionBlocked(
      'claude_subscription_unverified',
      'Claude Code no usa una suscripción de claude.ai. No se permite clave API, consola ni proveedores externos.',
    );
}

type Percent = { used: number; resetsAt: number };

/** `null` when the window is missing; throws when it is present but not verifiable. */
function quotaWindow(raw: unknown, seconds: number, now: number): Percent | null {
  if (raw === null || raw === undefined) return null;
  const window = object(raw);
  const used = window.utilization;
  const unknown = () =>
    new ExecutionBlocked('quota_unknown', 'La cuota de Claude está incompleta o caducada.');
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) throw unknown();
  // An unused window has not started: it would end one full period from now at the earliest.
  if (window.resets_at === null && used === 0)
    return { used, resetsAt: Math.floor(now / 1000) + seconds };
  const resets = typeof window.resets_at === 'string' ? Date.parse(window.resets_at) : NaN;
  if (!Number.isFinite(resets) || resets <= now) throw unknown();
  return { used, resetsAt: Math.floor(resets / 1000) };
}

function catalog(raw: unknown): Array<ModelCapability & { label: string }> {
  const models = new Map<string, ModelCapability & { label: string }>();
  for (const entry of Array.isArray(raw) ? raw : []) {
    const item = object(entry);
    const id = item.resolvedModel;
    if (typeof id !== 'string' || !/^claude-[a-z0-9-]{1,80}(\[1m\])?$/.test(id)) continue;
    const efforts = (
      Array.isArray(item.supportedEffortLevels) ? item.supportedEffortLevels : []
    ).filter((level): level is string => typeof level === 'string' && /^[a-z]{1,20}$/.test(level));
    if (!efforts.length || models.has(id)) continue;
    const label = item.value === 'default' ? id : item.displayName;
    models.set(id, {
      id,
      efforts,
      inputModalities: ['text', 'image'],
      label: typeof label === 'string' ? label.slice(0, 80) : id,
    });
  }
  return [...models.values()];
}

/**
 * The official CLI answers `get_usage` before any inference. It is documented as
 * experimental, so every field is validated and anything absent or new blocks.
 */
export function verifyClaudeUsage(
  initialize: unknown,
  rawUsage: unknown,
  cliVersion: string,
  now = Date.now(),
): SubscriptionEvidence {
  const init = object(initialize);
  const account = object(init.account);
  const usage = object(rawUsage);
  const plan = INCLUDED_PLANS.find((name) => name === usage.subscription_type);
  if (
    !plan ||
    account.apiProvider !== 'firstParty' ||
    (account.apiKeySource !== undefined && account.apiKeySource !== 'none')
  )
    throw new ExecutionBlocked(
      'claude_subscription_unverified',
      'No se ha verificado una suscripción de Claude admitida (Pro, Max, Ultra o Team). No se permite API.',
    );
  if (usage.rate_limits_available !== true || !usage.rate_limits)
    throw new ExecutionBlocked(
      'quota_unknown',
      'Claude no ha comunicado la cuota incluida. Inténtalo de nuevo en unos minutos.',
    );
  const limits = object(usage.rate_limits);
  const extra = limits.extra_usage === undefined ? undefined : object(limits.extra_usage);
  if (extra?.is_enabled === true)
    throw new ExecutionBlocked(
      'claude_additional_usage_enabled',
      'Tu cuenta permite consumo adicional de pago. Desactívalo en claude.ai → Ajustes → Uso para que la oficina utilice solo la cuota incluida.',
    );
  // Absence is unknown, never "off". No option in the office can override this.
  if (extra?.is_enabled !== false)
    throw new ExecutionBlocked(
      'claude_additional_usage_unverified',
      'Claude no ha comunicado si el consumo adicional está desactivado. La ejecución queda bloqueada.',
    );
  const quota: SubscriptionEvidence['quota'] = [];
  for (const key of ['five_hour', 'seven_day'] as const) {
    const window = quotaWindow(limits[key], WINDOW_SECONDS[key], now);
    if (!window)
      throw new ExecutionBlocked('quota_unknown', 'Falta una ventana de cuota de Claude.');
    if (window.used >= 100 - CODEX_QUOTA_RESERVE_PERCENT)
      throw new ExecutionBlocked(
        'quota_reserve',
        `Se conserva un margen del ${CODEX_QUOTA_RESERVE_PERCENT}% de la cuota de Claude. La tarea queda en pausa.`,
      );
    quota.push({ id: `claude:${key}`, usedPercent: window.used, resetsAt: window.resetsAt });
  }
  // A weekly limit of one family only removes that family from the catalog.
  const scoped: Array<[string, unknown]> = [
    ['opus', limits.seven_day_opus],
    ['sonnet', limits.seven_day_sonnet],
  ];
  if (Array.isArray(limits.model_scoped))
    for (const entry of limits.model_scoped)
      scoped.push([String(object(entry).display_name ?? '').toLowerCase(), entry]);
  const exhausted = new Set<string>();
  for (const [name, raw] of scoped) {
    const family = /\b(opus|sonnet|haiku|fable)\b/.exec(name)?.[1];
    if (!family) continue;
    let window: Percent | null;
    try {
      window = quotaWindow(raw, WINDOW_SECONDS.seven_day, now);
    } catch {
      exhausted.add(family);
      continue;
    }
    if (window && window.used >= 100 - CODEX_QUOTA_RESERVE_PERCENT) exhausted.add(family);
  }
  const all = catalog(init.models);
  if (!all.length)
    throw new ExecutionBlocked('catalog_unknown', 'Claude no ha comunicado modelos verificables.');
  const models = all.filter((model) => !exhausted.has(model.id.split('-')[1]));
  if (!models.length)
    throw new ExecutionBlocked('quota_reserve', 'Ningún modelo de Claude conserva cuota semanal.');
  return {
    checkedAt: now,
    plan: `claude-${plan satisfies IncludedPlan}`,
    quota,
    models: models.map(({ id, efforts, inputModalities }) => ({ id, efforts, inputModalities })),
    inspection: {
      checkedAt: now,
      cliVersion,
      models: models.map(({ id, label }) => ({ id, label })),
      includedUsage: { verified: true, creditsEnabled: false, windows: quota },
      checks: [
        {
          id: 'subscription',
          state: 'verified',
          message: `Suscripción Claude ${plan[0].toUpperCase()}${plan.slice(1)}, sin clave API.`,
        },
        { id: 'credits', state: 'verified', message: 'Consumo adicional de pago desactivado.' },
      ],
    },
  };
}

type ControlRequest = { subtype: 'initialize' } | { subtype: 'get_usage'; skip_behaviors: true };

/** Narrow stream-json client: two metadata requests plus the single user turn. */
export class ClaudeConnection {
  private sequence = 0;
  private closed = false;
  private readonly pending = new Map<
    string,
    { resolve(value: unknown): void; reject(error: Error): void; timer: NodeJS.Timeout }
  >();
  readonly exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;

  constructor(
    readonly child: ChildProcessWithoutNullStreams,
    onMessage: (message: Record<string, unknown>) => void = () => {},
    onInvalid: () => void = () => {},
  ) {
    this.exit = new Promise((resolve) => {
      child.once('error', () => {
        this.fail();
        resolve({ code: -1, signal: null });
      });
      child.once('close', (code, signal) => {
        this.fail();
        resolve({ code, signal });
      });
    });
    child.stdin.on('error', () => this.fail());
    child.stderr.on('data', () => {});
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (!line.trim()) return;
      let message: Record<string, unknown>;
      try {
        message = object(JSON.parse(line));
      } catch {
        onInvalid();
        return;
      }
      if (message.type !== 'control_response') {
        onMessage(message);
        return;
      }
      const response = object(message.response);
      const waiting = this.pending.get(String(response.request_id));
      if (!waiting) return;
      this.pending.delete(String(response.request_id));
      clearTimeout(waiting.timer);
      if (response.subtype === 'success') waiting.resolve(response.response);
      else waiting.reject(this.unavailable());
    });
  }

  private unavailable(): ExecutionBlocked {
    return new ExecutionBlocked(
      'claude_metadata_unavailable',
      'Claude Code no ha completado la comprobación de cuota.',
    );
  }

  private fail(): void {
    this.closed = true;
    for (const waiting of this.pending.values()) {
      clearTimeout(waiting.timer);
      waiting.reject(this.unavailable());
    }
    this.pending.clear();
  }

  request(request: ControlRequest, timeoutMs = 20_000): Promise<unknown> {
    if (this.closed) return Promise.reject(this.unavailable());
    const id = `office-${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(this.unavailable());
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ type: 'control_request', request_id: id, request });
    });
  }

  usage(): Promise<unknown> {
    return this.request({ subtype: 'get_usage', skip_behaviors: true });
  }

  prompt(content: unknown): void {
    this.write({
      type: 'user',
      message: { role: 'user', content },
      parent_tool_use_id: null,
      session_id: '',
    });
  }

  private write(value: unknown): void {
    this.child.stdin.write(JSON.stringify(value) + '\n');
  }

  /** Closing stdin ends the CLI; a stuck process is stopped with its children. */
  async close(
    stop: (child: ChildProcessWithoutNullStreams) => Promise<void> = stopProcess,
    graceMs = 10_000,
  ): Promise<void> {
    if (!this.closed) this.child.stdin.end();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<'late'>((resolve) => {
      timer = setTimeout(() => resolve('late'), graceMs);
    });
    if ((await Promise.race([this.exit, late])) === 'late') await stop(this.child);
    clearTimeout(timer);
  }
}
