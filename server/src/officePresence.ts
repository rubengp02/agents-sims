import { basename } from 'node:path';

import { normalizeProjectPath } from '../../core/src/normalizeProjectPath.js';
import type {
  OfficePresence,
  OfficePresenceSnapshot,
  OfficeWorkSignal,
} from '../../core/src/officePresence.js';
import { TEAM_ROLES } from '../../core/src/team.js';
import type { AgentStateStore } from './agentStateStore.js';
import { EXTERNAL_ACTIVE_THRESHOLD_MS } from './constants.js';
import { officeWorkSignal } from './execution/officeWorkSignal.js';
import type { TeamCoordinator } from './execution/teamCoordinator.js';
import type { AgentState } from './types.js';

const PROVIDER_NAMES: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  hermes: 'Hermes',
  antigravity: 'Antigravity',
};

/** A session adopted mid-file has isWaiting false even when idle, so require recent evidence. */
function sessionSignal(agent: AgentState): OfficeWorkSignal {
  // The flag outlives an approved tool, so it only counts while a tool is still open.
  const toolOpen = agent.activeToolIds.size > 0 || !!agent.currentHookToolId;
  if (agent.permissionSent && toolOpen)
    return { label: 'Necesita aprobación', tone: 'paused', active: false };
  const working =
    !agent.isWaiting && (toolOpen || Date.now() - agent.lastDataAt < EXTERNAL_ACTIVE_THRESHOLD_MS);
  return working
    ? { label: 'Trabajando', tone: 'active', active: true }
    : { label: 'Disponible', tone: 'neutral', active: false };
}

/** Transcript folders encode the private path; never show the one of the office's own folder. */
function sessionProject(agent: AgentState): string {
  if (agent.folderName) return agent.folderName;
  if (!agent.projectDir) return 'Sin proyecto';
  const folder = basename(agent.projectDir);
  const cwd = process.cwd();
  return folder === normalizeProjectPath(cwd) ? basename(cwd) : folder;
}

/** Observation never grants employee identity. Only the coordinator sets officeRole. */
export function officePresence(
  store: AgentStateStore,
  team: TeamCoordinator,
): OfficePresenceSnapshot {
  const snapshot = team.snapshot();
  const employees: OfficePresence[] = [],
    sessions: OfficePresence[] = [];
  for (const agent of store.values()) {
    const task = [...snapshot.tasks].reverse().find((task) => task.agentId === agent.id);
    const project = snapshot.library?.projects.find((project) => project.path === agent.projectDir);
    const signal = agent.officeRole ? officeWorkSignal(task, snapshot.tasks) : sessionSignal(agent);
    if (
      agent.officeRole &&
      signal?.active &&
      snapshot.toolApprovals?.some((approval) => approval.taskId === task?.id)
    ) {
      signal.label = 'Necesita aprobación';
      signal.tone = 'paused';
      signal.active = false;
    }
    const status: OfficePresence['status'] = agent.officeRole
      ? task && ['paused', 'blocked', 'failed'].includes(task.status)
        ? 'En pausa'
        : task && ['completed', 'cancelled'].includes(task.status)
          ? 'Terminado'
          : !agent.isWaiting
            ? 'Trabajando'
            : 'Disponible'
      : signal?.tone === 'paused'
        ? 'En pausa'
        : signal?.active
          ? 'Trabajando'
          : 'Disponible';
    const presence: OfficePresence = {
      id: agent.id,
      name: agent.officeRole
        ? TEAM_ROLES[agent.officeRole]
        : `Sesión de ${PROVIDER_NAMES[agent.providerId ?? 'claude'] ?? agent.providerId}`,
      project:
        project?.name ??
        (agent.officeRole && agent.projectDir ? basename(agent.projectDir) : sessionProject(agent)),
      provider: agent.providerId ?? 'claude',
      status,
      ...(signal ? { signal } : {}),
    };
    (agent.officeRole ? employees : sessions).push(presence);
  }
  return { employees, sessions };
}
