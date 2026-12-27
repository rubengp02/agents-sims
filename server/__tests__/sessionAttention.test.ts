import { beforeEach, expect, it } from 'vitest';

import { AgentStateStore } from '../src/agentStateStore.js';
import { STALLED_TOOL_AFTER_MS, STALLED_TOOL_FORGET_MS } from '../src/constants.js';
import { SessionAttention } from '../src/sessionAttention.js';
import type { AgentState } from '../src/types.js';

let store: AgentStateStore;
let attention: SessionAttention;
let agent: AgentState;
const kind = (now?: number) => attention.of(1, agent, now)?.kind;

beforeEach(() => {
  store = new AgentStateStore();
  attention = new SessionAttention(store);
  agent = {
    id: 1,
    isWaiting: false,
    permissionSent: false,
    activeToolIds: new Set(),
    activeToolNames: new Map(),
    backgroundAgentToolIds: new Set(),
    lastDataAt: Date.now(),
  } as unknown as AgentState;
  store.set(1, agent);
});

function openTool(name: string) {
  agent.activeToolIds.add('t');
  agent.activeToolNames.set('t', name);
}

it('asks for the person only when a turn really ended', () => {
  agent.isWaiting = true;
  // Idle since before the office started: nothing new to report.
  expect(kind()).toBeUndefined();
  store.broadcast({ type: 'agentStatus', id: 1, status: 'waiting', awaitingInput: false });
  const first = attention.of(1, agent);
  expect(first).toMatchObject({ kind: 'finished', label: 'Ha terminado' });
  store.broadcast({ type: 'agentStatus', id: 1, status: 'waiting', awaitingInput: true });
  expect(attention.of(1, agent)).toEqual(first);
  store.broadcast({ type: 'agentToolStart', id: 1, toolId: 'late' });
  expect(attention.of(1, agent)).toEqual(first);
  agent.isWaiting = false;
  store.broadcast({ type: 'agentStatus', id: 1, status: 'active' });
  expect(kind()).toBeUndefined();
});

it('tells a permission from a question', () => {
  openTool('Bash');
  agent.permissionSent = true;
  expect(kind()).toBe('permission');
  agent.activeToolNames.set('t', 'AskUserQuestion');
  expect(kind()).toBe('question');
  // The flag outlives an approved tool.
  agent.activeToolIds.clear();
  agent.activeToolNames.clear();
  expect(kind()).toBeUndefined();
});

it('reports a tool without news, but not background work or abandoned sessions', () => {
  openTool('Bash');
  const at = agent.lastDataAt;
  expect(kind(at + STALLED_TOOL_AFTER_MS - 1)).toBeUndefined();
  expect(kind(at + STALLED_TOOL_AFTER_MS + 1)).toBe('stalled');
  expect(kind(at + STALLED_TOOL_FORGET_MS + 1)).toBeUndefined();
  agent.backgroundAgentToolIds.add('t');
  expect(kind(at + STALLED_TOOL_AFTER_MS + 1)).toBeUndefined();
});

it('ignores teammates and office employees', () => {
  openTool('Bash');
  agent.permissionSent = true;
  agent.leadAgentId = 2;
  expect(kind()).toBeUndefined();
  agent.leadAgentId = undefined;
  agent.officeRole = 'developer';
  expect(kind()).toBeUndefined();
});
