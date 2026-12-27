import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import * as crypto from 'crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import Fastify from 'fastify';

import type { AgentRuntime } from './agentRuntime.js';
import type { AgentStateStore } from './agentStateStore.js';
import type {
  AssetCache,
  ReloadAssetsSideEffect,
  SetHooksEnabledSideEffect,
} from './clientMessageHandler.js';
import { handleClientMessage } from './clientMessageHandler.js';
import { HOOK_API_PREFIX, MAX_HOOK_BODY_SIZE, OFFICE_APPROVALS_SETTING } from './constants.js';
import type { TeamCoordinator } from './execution/teamCoordinator.js';
import { registerTeamRoutes } from './execution/teamRoutes.js';
import { registerOfficeRoutes } from './officeRoutes.js';
import { SessionApprovals } from './sessionApprovals.js';
import type { AgentState } from './types.js';

/** Options for creating the HTTP + WebSocket server. */
export interface HttpServerOptions {
  team?: TeamCoordinator;
  /** true = VS Code embedded mode (ephemeral port, no static, quiet logging) */
  embedded: boolean;
  /** Host to bind to. Default: '127.0.0.1' */
  host?: string;
  /** Port to listen on. Default: 0 (auto-assign) */
  port?: number;
  /** Bearer auth token for hook and WebSocket endpoints */
  token: string;
  /** AgentStateStore for WebSocket broadcast piping */
  store: AgentStateStore;
  /** Shared agent lifecycle core (for toggle side effects + standalone restore). Optional in embedded mode. */
  runtime?: AgentRuntime;
  /** Path to SPA dist directory for static serving (standalone only) */
  staticDir?: string;
  /** Cached assets loaded at startup (standalone only) */
  assetCache?: AssetCache;
  /** Callback when a hook event is received */
  onHookEvent?: (providerId: string, event: Record<string, unknown>) => void;
  /** Invoked when setHooksEnabled is toggled via WebSocket. Standalone installs/uninstalls hooks here. */
  onSetHooksEnabled?: SetHooksEnabledSideEffect;
  /** Invoked when an external asset directory is added/removed. Standalone reloads + re-broadcasts assets here. */
  onReloadAssets?: ReloadAssetsSideEffect;
}

/** Result of createHttpServer(). */
export interface HttpServerHandle {
  app: FastifyInstance;
  port: number;
}

const startTime = Date.now();

/**
 * Create a Fastify server with hook endpoint, health check, and WebSocket support.
 *
 * All Fastify-specific code lives in this file. The rest of the server layer is
 * framework-agnostic. If Fastify is ever replaced, only this file changes.
 */
export async function createHttpServer(options: HttpServerOptions): Promise<HttpServerHandle> {
  const app = Fastify({
    // Routine polling would fill the log: keep only warnings and errors.
    logger: options.embedded ? false : { level: 'warn' },
    bodyLimit: MAX_HOOK_BODY_SIZE,
  });

  // No CORS headers: the office is only read by its own page. Other websites must not see it.
  if (!options.embedded && isLoopback(options.host ?? '127.0.0.1'))
    app.addHook('onRequest', async (request, reply) => {
      if (isLocalPage(request)) return;
      // A refused upgrade keeps its socket open unless we end it.
      if (request.headers.upgrade) reply.raw.once('finish', () => request.raw.socket.destroySoon());
      return reply.code(403).send({
        code: 'local_origin_required',
        message: 'Abre el panel desde la oficina local.',
      });
    });
  await app.register(fastifyWebsocket);

  // Static SPA serving (standalone mode only)
  if (!options.embedded && options.staticDir) {
    await app.register(fastifyStatic, {
      root: options.staticDir,
      prefix: '/',
    });
    // HTML5 history fallback: serve index.html for unmatched routes
    app.setNotFoundHandler((request, reply) => {
      if (request.url.split('?')[0].startsWith('/api/')) {
        return reply.code(404).send({
          code: 'api_not_found',
          message:
            'Esta función no está disponible en el servidor. Cierra y vuelve a abrir la oficina para actualizarlo.',
        });
      }
      reply.sendFile('index.html');
    });
  }

  // ── Routes ──────────────────────────────────────────────────

  const approvals =
    !options.embedded && options.team
      ? new SessionApprovals(
          () => options.store.getAdapter()?.getSetting(OFFICE_APPROVALS_SETTING, false) ?? false,
        )
      : undefined;
  registerHealthRoute(app);
  registerHookRoute(app, options, approvals);
  if (process.env.PIXEL_OFFICE_PREVIEW === '1' && process.env.PIXEL_OFFICE_PREVIEW_NONCE)
    app.get('/api/office/preview', async () => ({ nonce: process.env.PIXEL_OFFICE_PREVIEW_NONCE }));
  registerWebSocketRoute(app, options, approvals);
  if (approvals && options.team) {
    const localRequest = registerTeamRoutes(app, options.team);
    registerOfficeRoutes(app, {
      store: options.store,
      team: options.team,
      approvals,
      localRequest,
    });
    registerDecisionRoute(app, options.token, approvals);
    app.addHook('preClose', async () => approvals.releaseAll());
  }

  // ── Listen ──────────────────────────────────────────────────

  await app.listen({ host: options.host ?? '127.0.0.1', port: options.port ?? 0 });
  const address = app.server.address();
  const port = typeof address === 'object' ? (address?.port ?? 0) : 0;

  return { app, port };
}

// ── Local access ───────────────────────────────────────────────

const LOCAL_NAMES = ['127.0.0.1', 'localhost', '[::1]'];

function isLoopback(host: string): boolean {
  return LOCAL_NAMES.includes(host) || host === '::1';
}

/** Checks Host as well as Origin: a hostile domain can be pointed at 127.0.0.1 (DNS rebinding). */
function isLocalPage(request: FastifyRequest): boolean {
  const host = request.headers.host ?? '';
  const { origin } = request.headers;
  return (
    LOCAL_NAMES.includes(host.replace(/:\d+$/, '')) &&
    (!origin || origin === `http://${host}`) &&
    // Following a link to the office from another site is fine; reading its data is not.
    (request.headers['sec-fetch-site'] !== 'cross-site' || !/^\/(api|ws)\b/.test(request.url))
  );
}

// ── Health ──────────────────────────────────────────────────────

function registerHealthRoute(app: FastifyInstance): void {
  app.get('/api/health', async () => ({
    status: 'ok',
    uptime: Math.floor((Date.now() - startTime) / 1000),
    pid: process.pid,
  }));
}

// ── Hook Events ────────────────────────────────────────────────

function registerHookRoute(
  app: FastifyInstance,
  options: HttpServerOptions,
  approvals?: SessionApprovals,
): void {
  app.post<{
    Params: { providerId: string };
    Body: Record<string, unknown>;
  }>(
    `${HOOK_API_PREFIX}/:providerId`,
    {
      preHandler: bearerAuth(options.token),
      schema: {
        params: {
          type: 'object',
          properties: {
            providerId: { type: 'string', pattern: '^[a-z0-9-]+$' },
          },
          required: ['providerId'],
        },
      },
    },
    async (request, reply) => {
      const { providerId } = request.params;
      const event = request.body;

      if (event.session_id && event.hook_event_name) {
        if (providerId === 'claude') approvals?.observe(event);
        options.onHookEvent?.(providerId, event);
      }

      reply.send('ok');
    },
  );
}

/** Holds a permission question open until the person answers it here or Claude moves on. */
function registerDecisionRoute(
  app: FastifyInstance,
  token: string,
  approvals: SessionApprovals,
): void {
  app.post<{ Body: Record<string, unknown> }>(
    `${HOOK_API_PREFIX}/claude/decision`,
    { preHandler: bearerAuth(token) },
    async (request, reply) => {
      const decision = await approvals.request(request.body ?? {}, (cancel) =>
        reply.raw.once('close', cancel),
      );
      return decision ? { decision } : reply.code(204).send();
    },
  );
}

// ── WebSocket ──────────────────────────────────────────────────

function registerWebSocketRoute(
  app: FastifyInstance,
  options: HttpServerOptions,
  approvals?: SessionApprovals,
): void {
  app.get('/ws', { websocket: true }, (socket, request) => {
    // Loopback alone does not prevent another website from opening this socket.
    if (
      !options.embedded &&
      request.headers.origin &&
      request.headers.origin !== `http://${request.headers.host}`
    ) {
      socket.close(4003, 'origin_not_allowed');
      return;
    }
    // Embedded VS Code clients additionally require their bearer token.
    if (options.embedded) {
      const auth = request.headers.authorization ?? '';
      const expected = `Bearer ${options.token}`;
      const authBuf = Buffer.from(auth);
      const expectedBuf = Buffer.from(expected);
      if (authBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(authBuf, expectedBuf)) {
        socket.close(4001, 'unauthorized');
        return;
      }
    }

    const { store } = options;
    const send = (message: Record<string, unknown>) => safeSend(socket, message);

    // Pipe store events to WebSocket client
    const onAgentAdded = (id: number, agent: AgentState) => {
      send({
        type: 'agentCreated',
        id,
        folderName: agent.folderName,
        isExternal: agent.isExternal || undefined,
        isTeammate: agent.leadAgentId !== undefined || undefined,
        teammateName: agent.agentName,
        parentAgentId: agent.leadAgentId,
        teamName: agent.teamName,
        hooksOnly: agent.hooksOnly || undefined,
        palette: agent.palette,
        hueShift: agent.hueShift,
      });
    };

    const onAgentRemoved = (id: number) => {
      send({ type: 'agentClosed', id });
    };

    const onBroadcast = (message: Record<string, unknown>) => {
      send(message);
    };

    store.on('agentAdded', onAgentAdded);
    store.on('agentRemoved', onAgentRemoved);
    store.on('broadcast', onBroadcast);

    approvals?.viewerOpened();

    // Handle incoming client messages
    socket.on('message', (data: Buffer | string) => {
      try {
        const msg = JSON.parse(data.toString()) as Record<string, unknown>;
        if (!options.embedded && msg.type) {
          console.log('[Pixel Agents] WS client message:', msg.type);
        }
        handleClientMessage(msg, send, {
          store,
          runtime: options.runtime,
          cache: options.assetCache ?? null,
          onSetHooksEnabled: options.onSetHooksEnabled,
          onReloadAssets: options.onReloadAssets,
        });
      } catch {
        // Malformed JSON, ignore
      }
    });

    socket.on('close', () => {
      approvals?.viewerClosed();
      store.off('agentAdded', onAgentAdded);
      store.off('agentRemoved', onAgentRemoved);
      store.off('broadcast', onBroadcast);
    });
  });
}

// ── Auth Helper ────────────────────────────────────────────────

function bearerAuth(expectedToken: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const auth = request.headers.authorization ?? '';
    const expected = `Bearer ${expectedToken}`;
    const authBuf = Buffer.from(auth);
    const expectedBuf = Buffer.from(expected);
    if (authBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(authBuf, expectedBuf)) {
      reply.code(401).send('unauthorized');
    }
  };
}

// ── Utilities ──────────────────────────────────────────────────

function safeSend(
  socket: { send: (data: string) => void; readyState: number },
  message: Record<string, unknown>,
): void {
  // WebSocket.OPEN = 1
  if (socket.readyState === 1) {
    socket.send(JSON.stringify(message));
  }
}
