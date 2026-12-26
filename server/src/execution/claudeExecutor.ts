import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { extname, join } from 'node:path';

import {
  claudeAuthStatus,
  ClaudeConnection,
  claudeEnvironment,
  discoverClaude,
  verifyClaudeLogin,
  verifyClaudeUsage,
} from './claudeCli.js';
import { type CliRuntime, stopProcess } from './cliProcess.js';
import { acquireCodexLease } from './executionLease.js';
import { buildClaudeArguments, CLAUDE_OFFICE_SERVER } from './officialCliArguments.js';
import { object, verifyChoice } from './subscriptionPolicy.js';
import {
  type ExecuteOptions,
  ExecutionBlocked,
  type OfficialExecutor,
  type RunRecord,
  type RunStatus,
  type SubscriptionEvidence,
} from './types.js';

export interface ClaudeDependencies {
  discover?: () => Promise<CliRuntime>;
  authStatus?: () => Promise<unknown>;
  /** A simulated launcher is reported as such in every execution receipt. */
  launch?: (args: string[], cwd: string) => ChildProcessWithoutNullStreams;
  stop?: (child: ChildProcessWithoutNullStreams) => Promise<void>;
  env?: NodeJS.ProcessEnv;
  pollMs?: number;
}

const TOOL_PREFIX = `mcp__${CLAUDE_OFFICE_SERVER}__`;
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
/** Reading the quota can fail briefly; two consecutive failures pause the task. */
const TRANSIENT_QUOTA = new Set(['quota_unknown', 'claude_metadata_unavailable']);

const count = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : NaN;

/** Input includes cached tokens, matching the other official executors. */
function usageTotals(raw: unknown): { input: number; output: number; cached: number } | null {
  const usage = object(raw);
  const cached = count(usage.cache_read_input_tokens ?? 0);
  const input = count(usage.input_tokens) + count(usage.cache_creation_input_tokens ?? 0) + cached;
  const output = count(usage.output_tokens);
  return Number.isNaN(input) || Number.isNaN(output) ? null : { input, output, cached };
}

const baseModel = (id: unknown) => String(id).replace(/\[1m\]$/, '');

function imageBlock(path: string) {
  const type = IMAGE_TYPES[extname(path).toLowerCase()];
  if (!type || statSync(path).size > MAX_IMAGE_BYTES)
    throw new ExecutionBlocked(
      'claude_image_unsupported',
      'Claude admite imágenes PNG, JPEG, WebP o GIF de hasta 5 MB.',
    );
  return {
    type: 'image',
    source: { type: 'base64', media_type: type, data: readFileSync(path).toString('base64') },
  };
}

function providerFailure(category: string): { status: RunStatus; reason: string } {
  switch (category) {
    case 'rate_limit':
    case 'billing_error':
      return { status: 'paused', reason: 'provider_limit' };
    case 'overloaded':
      return { status: 'paused', reason: 'claude_overloaded' };
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'account_on_hold':
      return { status: 'blocked', reason: 'claude_login_required' };
    default:
      return {
        status: 'failed',
        reason: /^[a-z_]{1,40}$/.test(category) ? `claude_${category}` : 'claude_result_error',
      };
  }
}

/**
 * Official Claude Code CLI with a personal subscription. One process verifies the
 * included quota and that paid extra usage is off, and only then receives the task.
 */
export class ClaudeExecutor implements OfficialExecutor {
  readonly provider = 'claude' as const;
  readonly engine = 'claude-cli' as const;
  readonly supportsSteering = false;
  readonly supportsOfficeRedirect = true;
  readonly maxConcurrentReadOnly = 2 as const;
  readonly executionEvidence: 'official-cli' | 'simulated';

  constructor(
    private readonly stateDir: string,
    private readonly enabled: () => boolean = () => false,
    private readonly dependencies: ClaudeDependencies = {},
  ) {
    if (dependencies.launch && !dependencies.stop)
      throw new Error('A simulated launcher needs a simulated stopper.');
    this.executionEvidence = dependencies.launch ? 'simulated' : 'official-cli';
  }

  private async open(): Promise<CliRuntime> {
    if (!this.enabled()) throw new ExecutionBlocked('claude_disabled', 'Claude está desactivado.');
    return this.dependencies.discover?.() ?? discoverClaude(this.dependencies.env);
  }

  private launch(runtime: CliRuntime, args: string[], cwd: string) {
    return (
      this.dependencies.launch?.(args, cwd) ??
      spawn(runtime.executable, args, {
        cwd,
        env: {
          ...claudeEnvironment(this.dependencies.env),
          // Every permitted office tool is listed up front; there is no search tool.
          ENABLE_TOOL_SEARCH: 'false',
        },
        windowsHide: true,
        stdio: 'pipe',
      })
    );
  }

  private privateDirectory(id: string): string {
    const directory = join(this.stateDir, 'claude-workspaces', id);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    return realpathSync(directory);
  }

  private async verify(
    connection: ClaudeConnection,
    runtime: CliRuntime,
  ): Promise<{ initialize: unknown; evidence: SubscriptionEvidence }> {
    const initialize = await connection.request({ subtype: 'initialize' });
    const evidence = verifyClaudeUsage(initialize, await connection.usage(), runtime.version);
    return { initialize, evidence };
  }

  /** Metadata only: no prompt is sent, so no included usage is consumed. */
  async diagnose(): Promise<SubscriptionEvidence> {
    const runtime = await this.open();
    verifyClaudeLogin(
      await (this.dependencies.authStatus?.() ??
        claudeAuthStatus(runtime, claudeEnvironment(this.dependencies.env))),
    );
    const cwd = this.privateDirectory(randomUUID());
    let connection: ClaudeConnection | undefined;
    try {
      connection = new ClaudeConnection(
        this.launch(runtime, buildClaudeArguments({}, 'sonnet', 'low'), cwd),
      );
      return (await this.verify(connection, runtime)).evidence;
    } finally {
      await connection?.close(this.dependencies.stop ?? stopProcess, 3000);
      rmSync(cwd, { recursive: true, force: true, maxRetries: 3 });
    }
  }

  private officeConfig(directory: string, server: { url: string; token: string }): string {
    const endpoint = new URL(server.url);
    if (
      endpoint.protocol !== 'http:' ||
      endpoint.hostname !== '127.0.0.1' ||
      endpoint.username ||
      endpoint.password ||
      !server.token
    )
      throw new ExecutionBlocked(
        'claude_tools_invalid',
        'El puente debe pertenecer a la oficina local.',
      );
    const file = join(directory, 'mcp.json');
    writeFileSync(
      file,
      JSON.stringify({
        mcpServers: {
          [CLAUDE_OFFICE_SERVER]: {
            type: 'http',
            url: server.url,
            headers: { Authorization: 'Bearer ' + server.token },
            // Human approvals can take hours; the default idle limit is five minutes.
            timeout: 86_400_000,
            alwaysLoad: true,
          },
        },
      }),
      { mode: 0o600 },
    );
    return file;
  }

  async execute(options: ExecuteOptions): Promise<RunRecord> {
    const cancelled = () =>
      new ExecutionBlocked('user_cancelled', 'La petición ya está cancelada.');
    if (options.signal?.aborted) throw cancelled();
    if (options.ownedWorkspace)
      throw new ExecutionBlocked(
        'claude_isolation_unsupported',
        'Claude no admite escritores experimentales en paralelo.',
      );
    if (
      (options.timeoutMs !== undefined &&
        options.timeoutMs !== null &&
        !(Number.isFinite(options.timeoutMs) && options.timeoutMs >= 1)) ||
      (options.maxReportedTokens !== undefined &&
        !(Number.isSafeInteger(options.maxReportedTokens) && options.maxReportedTokens >= 1))
    )
      throw new ExecutionBlocked('invalid_budget', 'El presupuesto de ejecución no es válido.');
    const runtime = await this.open();
    const project = realpathSync(options.project);
    const model = options.model ?? 'claude-opus-5-6';
    const effort = options.effort ?? 'medium';
    if (!/^claude-[a-z0-9-]{1,80}(\[1m\])?$/.test(model) || !/^[a-z]{1,20}$/.test(effort))
      throw new ExecutionBlocked(
        'choice_unavailable',
        'El modelo o razonamiento no pertenece al catálogo de Claude.',
      );
    const images = (options.imagePaths ?? []).map(imageBlock);

    const id = randomUUID();
    const release = acquireCodexLease(this.stateDir, id, options.parallelReadOnly === true);
    const stopChild = this.dependencies.stop ?? stopProcess;
    const office = options.toolServer !== undefined;
    const record: RunRecord = {
      version: 1,
      id,
      provider: 'claude',
      engine: this.engine,
      billing: 'subscription-only',
      status: 'running',
      project,
      executionProject: project,
      officeRole: options.officeRole,
      requestedModel: model,
      requestedEffort: effort,
      confirmedModel: null,
      sessionId: null,
      sessionMode: 'new',
      startedAt: Date.now(),
      updatedAt: Date.now(),
      reasonCode: null,
      inputTokens: null,
      outputTokens: null,
      cachedInputTokens: null,
      cliVersion: runtime.version,
      contextFingerprint: options.contextFingerprint,
      toolCalls: 0,
      workStarted: false,
    };
    const save = () => {
      record.updatedAt = Date.now();
      const file = join(this.stateDir, id + '.json');
      writeFileSync(file + '.tmp', JSON.stringify(record), { mode: 0o600 });
      renameSync(file + '.tmp', file);
      options.onState?.({ ...record });
    };

    let directory: string | undefined;
    let connection: ClaudeConnection | undefined;
    let timeout: NodeJS.Timeout | undefined;
    let poll: NodeJS.Timeout | undefined;
    let stopping: Promise<void> | undefined;
    let final: Record<string, unknown> | undefined;
    let settle: () => void = () => {};
    const finished = new Promise<void>((resolve) => (settle = resolve));
    const local = new AbortController();
    const stop = (reason: string, status: RunStatus) => {
      if (local.signal.aborted) return;
      record.status = status;
      record.reasonCode = reason;
      local.abort();
      if (connection) stopping = stopChild(connection.child);
      settle();
    };
    const cancel = () => stop(options.interruptionReason?.() ?? 'user_cancelled', 'cancelled');
    const observed = new Map<string, { input: number; output: number; cached: number }>();
    const toolNames = new Map<string, string>();
    let initialized = false;
    let started = false;
    let failure: string | undefined;

    const onInit = (event: Record<string, unknown>) => {
      const tools = Array.isArray(event.tools) ? event.tools : [null];
      const servers = Array.isArray(event.mcp_servers) ? event.mcp_servers.map(object) : [];
      if (event.apiKeySource !== 'none') return stop('claude_subscription_unverified', 'failed');
      if (baseModel(event.model) !== baseModel(model))
        return stop('claude_model_mismatch', 'failed');
      const native = options.allowWrites
        ? ['Read', 'Glob', 'Grep', 'Edit', 'Write']
        : ['Read', 'Glob', 'Grep'];
      // EndConversation has no local effect and the CLI may keep it in any tool list.
      const allowed = (tool: unknown) =>
        tool === 'EndConversation' ||
        (typeof tool === 'string' &&
          (office ? tool.startsWith(TOOL_PREFIX) : native.includes(tool)));
      const connected =
        !office ||
        (servers.length === 1 &&
          servers[0].name === CLAUDE_OFFICE_SERVER &&
          servers[0].status === 'connected');
      if (!tools.every(allowed) || !connected || (!office && servers.length))
        return stop('claude_tools_unverified', 'failed');
      initialized = true;
      record.sessionId = typeof event.session_id === 'string' ? event.session_id : null;
      record.confirmedModel = String(event.model);
      save();
      options.onActivity?.('thinking');
    };

    const onAssistant = (event: Record<string, unknown>) => {
      const message = object(event.message);
      if (typeof event.error === 'string') {
        failure = event.error;
        return;
      }
      record.workStarted = true;
      const totals = usageTotals(message.usage);
      if (totals && typeof message.id === 'string') {
        // One message arrives as several events that repeat its cumulative usage.
        observed.set(message.id, totals);
        const sum = [...observed.values()].reduce((a, b) => ({
          input: a.input + b.input,
          output: a.output + b.output,
          cached: a.cached + b.cached,
        }));
        record.observedUsage = {
          inputTokens: sum.input,
          outputTokens: sum.output,
          cachedInputTokens: sum.cached,
        };
        if (
          options.maxReportedTokens !== undefined &&
          sum.input + sum.output >= options.maxReportedTokens
        )
          return stop('token_budget', 'paused');
      }
      for (const raw of Array.isArray(message.content) ? message.content : []) {
        const block = object(raw);
        if (block.type !== 'tool_use' || typeof block.id !== 'string') continue;
        // Names only: arguments may contain file contents.
        const name = String(block.name).replace(TOOL_PREFIX, '').slice(0, 100);
        record.toolCalls = (record.toolCalls ?? 0) + 1;
        options.onProgress?.({
          id: block.id,
          title: 'Usando una herramienta: ' + name,
          completed: false,
        });
        toolNames.set(block.id, name);
        options.onToolActivity?.(name);
        options.onActivity?.(/read|list|glob|grep/i.test(name) ? 'reading' : 'working');
      }
    };
    const onToolResult = (event: Record<string, unknown>) => {
      const content = object(event.message).content;
      for (const raw of Array.isArray(content) ? content : []) {
        const block = object(raw);
        const name = toolNames.get(String(block.tool_use_id));
        if (block.type !== 'tool_result' || !name) continue;
        toolNames.delete(String(block.tool_use_id));
        options.onProgress?.({
          id: String(block.tool_use_id),
          title: 'Usando una herramienta: ' + name,
          completed: true,
        });
      }
    };

    const onMessage = (event: Record<string, unknown>) => {
      if (local.signal.aborted) return;
      if (event.type === 'system' && event.subtype === 'init') onInit(event);
      else if (event.type === 'rate_limit_event') {
        const info = object(event.rate_limit_info);
        // Never continue on paid usage, even if it was enabled after the check.
        if (info.isUsingOverage === true || info.overageInUse === true)
          stop('claude_additional_usage_enabled', 'paused');
      } else if (event.type === 'assistant' || event.type === 'user' || event.type === 'result') {
        if (!started || !initialized) stop('claude_protocol_invalid', 'failed');
        else if (event.type === 'assistant') onAssistant(event);
        else if (event.type === 'user') onToolResult(event);
        else {
          final = event;
          settle();
        }
      }
    };

    try {
      directory = this.privateDirectory(id);
      const args = buildClaudeArguments(
        options,
        model,
        effort,
        options.toolServer ? this.officeConfig(directory, options.toolServer) : undefined,
      );
      options.signal?.addEventListener('abort', cancel, { once: true });
      connection = new ClaudeConnection(
        this.launch(runtime, args, office ? directory : project),
        onMessage,
        () => stop('claude_protocol_invalid', 'failed'),
      );
      void connection.exit.then(settle);
      const { initialize, evidence } = await this.verify(connection, runtime);
      verifyChoice(evidence, model, effort);
      if (local.signal.aborted) throw cancelled();
      record.subscriptionCheckedAt = evidence.checkedAt;
      // Last point without consumption: failures above leave no execution receipt.
      started = true;
      save();
      const guide = office
        ? `\n\nUsa exclusivamente las herramientas de la oficina (${TOOL_PREFIX}…). La carpeta de arranque es privada y no es el proyecto: project_list y project_read consultan el proyecto real; project_write y project_delete lo modifican solo como Programador autorizado. Cita los archivos con las rutas relativas que devuelven. Las acciones externas se aprueban en la oficina. project_check_run devuelve passed y exitCode: no repitas una comprobación aprobada sin un cambio.`
        : '';
      connection.prompt([...images, { type: 'text', text: options.prompt + guide }]);
      if (options.timeoutMs !== undefined && options.timeoutMs !== null)
        timeout = setTimeout(() => stop('time_limit', 'paused'), options.timeoutMs);
      let polling = false;
      let misses = 0;
      poll = setInterval(() => {
        if (polling || local.signal.aborted || final) return;
        polling = true;
        void connection!
          .usage()
          .then((usage) => {
            const current = verifyClaudeUsage(initialize, usage, runtime.version);
            verifyChoice(current, model, effort);
            record.subscriptionCheckedAt = current.checkedAt;
            misses = 0;
          })
          .catch((error: unknown) => {
            if (final) return;
            const code = error instanceof ExecutionBlocked ? error.code : 'quota_unknown';
            if (TRANSIENT_QUOTA.has(code) && ++misses < 2) return;
            stop(code === 'choice_unavailable' ? 'quota_reserve' : code, 'paused');
          })
          .finally(() => (polling = false));
      }, this.dependencies.pollMs ?? 60_000);

      await finished;
      clearInterval(poll);
      if (!local.signal.aborted && final) await options.waitForTools?.(local.signal);
      await connection.close(stopChild);
      await stopping;
      const exit = await connection.exit;

      // Interrupted attempts still consumed quota: keep any communicated final total.
      const totals = final && !final.api_error ? usageTotals(final.usage) : null;
      if (totals) {
        record.inputTokens = totals.input;
        record.outputTokens = totals.output;
        record.cachedInputTokens = totals.cached;
      }
      if (!local.signal.aborted) {
        if (!final) {
          record.status = 'failed';
          record.reasonCode = 'claude_result_missing';
        } else if (final.is_error !== false || final.subtype !== 'success' || exit.code !== 0) {
          const outcome = providerFailure(failure ?? String(final.subtype));
          record.status = outcome.status;
          record.reasonCode = outcome.reason;
        } else if (!totals) {
          record.status = 'paused';
          record.reasonCode = 'usage_unknown';
        } else if (
          options.maxReportedTokens !== undefined &&
          totals.input + totals.output >= options.maxReportedTokens
        ) {
          record.status = 'paused';
          record.reasonCode = 'token_budget';
        } else {
          record.status = 'completed';
          if (images.length) options.onCapabilityVerified?.('images');
        }
        if (final && final.is_error === false && typeof final.result === 'string')
          options.onOutput?.(final.result);
      }
      save();
      return record;
    } catch (error) {
      if (!started) throw local.signal.aborted ? cancelled() : error;
      stop(error instanceof ExecutionBlocked ? error.code : 'claude_execution_failed', 'failed');
      await stopping;
      save();
      return record;
    } finally {
      clearTimeout(timeout);
      clearInterval(poll);
      options.signal?.removeEventListener('abort', cancel);
      try {
        await connection?.close(stopChild, 0);
        // The bearer token of the office bridge lives only in this directory.
        if (directory) rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
      } finally {
        release();
      }
    }
  }
}
