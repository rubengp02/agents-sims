import type { OfficeAttention } from '../../core/src/officePresence.js';
import type { AgentStateStore } from './agentStateStore.js';
import { STALLED_TOOL_AFTER_MS, STALLED_TOOL_FORGET_MS } from './constants.js';
import type { AgentState } from './types.js';

/** Tools that finish only when the person answers. */
const ANSWER_TOOLS: Record<string, string> = {
  AskUserQuestion: 'Te ha hecho una pregunta',
  ExitPlanMode: 'Espera que revises su plan',
};

/** Remembers when each observed session started needing the person. */
export class SessionAttention {
  private readonly turns = new Map<number, { since: number; asking: boolean }>();
  private readonly permissions = new Map<number, number>();

  constructor(store: AgentStateStore) {
    store.on('broadcast', (message) => {
      const id = message.id;
      if (typeof id !== 'number') return;
      if (message.type === 'agentStatus' && message.status === 'waiting') {
        const asking = message.awaitingInput === true;
        // "Still waiting" arrives a while after "finished": it is the same event for the person.
        if (!this.turns.has(id)) this.turns.set(id, { since: Date.now(), asking });
      } else if (message.type === 'agentStatus' || message.type === 'agentToolStart') {
        // The transcript is read a moment after the hook: a late line is not a new turn.
        if (message.type === 'agentToolStart' && store.get(id)?.isWaiting) return;
        this.turns.delete(id);
        this.permissions.delete(id);
      } else if (message.type === 'agentToolPermission') {
        if (!this.permissions.has(id)) this.permissions.set(id, Date.now());
      } else if (message.type === 'agentToolPermissionClear' || message.type === 'agentToolDone') {
        this.permissions.delete(id);
      }
    });
    store.on('agentRemoved', (id) => {
      this.turns.delete(id);
      this.permissions.delete(id);
    });
  }

  of(id: number, agent: AgentState, now = Date.now()): OfficeAttention | undefined {
    // Teammates and employees answer to their lead, not to the person.
    if (agent.officeRole || agent.leadAgentId !== undefined) return undefined;
    const toolOpen = agent.activeToolIds.size > 0 || !!agent.currentHookToolId;
    if (toolOpen) {
      const names = [...(agent.activeToolNames?.values() ?? [])];
      if (agent.currentHookToolId && agent.currentHookToolName)
        names.push(agent.currentHookToolName);
      const answer = names.find((name) => ANSWER_TOOLS[name]);
      if (answer)
        return {
          kind: 'question',
          label: ANSWER_TOOLS[answer],
          since: this.permissions.get(id) ?? agent.lastDataAt,
        };
      if (agent.permissionSent)
        return {
          kind: 'permission',
          label: 'Espera tu permiso',
          since: this.permissions.get(id) ?? agent.lastDataAt,
        };
      const quiet = now - agent.lastDataAt;
      if (
        !agent.isWaiting &&
        !agent.hooksOnly &&
        agent.backgroundAgentToolIds.size === 0 &&
        quiet > STALLED_TOOL_AFTER_MS &&
        quiet < STALLED_TOOL_FORGET_MS
      )
        return {
          kind: 'stalled',
          label: 'Lleva un rato sin novedades; puede ser una tarea larga',
          since: agent.lastDataAt,
        };
    }
    const turn = this.turns.get(id);
    if (!turn || !agent.isWaiting) return undefined;
    return {
      kind: 'finished',
      label: turn.asking ? 'Espera tu respuesta' : 'Ha terminado',
      since: turn.since,
    };
  }
}
