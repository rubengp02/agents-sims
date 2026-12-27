import type { FastifyInstance, preHandlerAsyncHookHandler } from 'fastify';

import type { AgentStateStore } from './agentStateStore.js';
import { OFFICE_APPROVALS_SETTING } from './constants.js';
import type { TeamCoordinator } from './execution/teamCoordinator.js';
import { officePresence } from './officePresence.js';
import { claudeProvider } from './providers/hook/claude/claude.js';
import { claudeHistory, claudeHistoryDetail } from './providers/hook/claude/claudeHistory.js';
import type { SessionApprovals } from './sessionApprovals.js';
import { SessionAttention } from './sessionAttention.js';

/** Observed sessions: what they need, what they did and the permissions they are asking for. */
export function registerOfficeRoutes(
  app: FastifyInstance,
  options: {
    store: AgentStateStore;
    team: TeamCoordinator;
    approvals: SessionApprovals;
    localRequest: preHandlerAsyncHookHandler;
  },
): void {
  const { store, team, approvals } = options;
  const attention = new SessionAttention(store);
  const roots = () => claudeProvider.getAllSessionRoots?.() ?? [];
  const enabled = () => store.getAdapter()?.getSetting(OFFICE_APPROVALS_SETTING, false) ?? false;

  app.register(async (routes) => {
    routes.addHook('preHandler', options.localRequest);
    routes.addHook('onSend', async (_request, reply, payload) => {
      reply.header('Cache-Control', 'no-store');
      return payload;
    });
    routes.get('/api/office/presence', async () => ({
      ...officePresence(store, team, attention),
      approvals: { enabled: enabled(), pending: approvals.list() },
    }));
    routes.post<{ Body: { enabled?: unknown } }>(
      '/api/office/approvals/settings',
      async (request, reply) => {
        const next = request.body?.enabled;
        if (typeof next !== 'boolean')
          return reply
            .code(400)
            .send({ code: 'invalid_request', message: 'Solicitud incorrecta.' });
        store.getAdapter()?.setSetting(OFFICE_APPROVALS_SETTING, next);
        if (!next) approvals.releaseAll();
        return { enabled: enabled() };
      },
    );
    routes.post<{ Params: { id: string }; Body: { decision?: unknown } }>(
      '/api/office/approvals/:id',
      async (request, reply) => {
        const decision = request.body?.decision;
        if (decision !== 'allow' && decision !== 'deny' && decision !== 'claude')
          return reply
            .code(400)
            .send({ code: 'invalid_request', message: 'Solicitud incorrecta.' });
        if (!approvals.decide(request.params.id, decision === 'claude' ? null : decision))
          return reply.code(409).send({
            code: 'approval_expired',
            message: 'Esa petición ya no está pendiente aquí. Compruébala en Claude.',
          });
        return { decided: true };
      },
    );
    routes.get('/api/office/history', async () => ({ sessions: await claudeHistory(roots()) }));
    routes.get<{ Params: { id: string } }>(
      '/api/office/history/:id',
      async (request, reply) =>
        (await claudeHistoryDetail(roots(), request.params.id)) ??
        reply
          .code(404)
          .send({ code: 'session_not_found', message: 'No se encuentra esa sesión reciente.' }),
    );
  });
}
