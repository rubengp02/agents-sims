import * as path from 'node:path';

import { describe, expect, it } from 'vitest';

import { normalizeProjectPath } from '../../core/src/normalizeProjectPath.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import type { TeamCoordinator } from '../src/execution/teamCoordinator.js';
import { officePresence } from '../src/officePresence.js';
import type { AgentState } from '../src/types.js';

function fixture() {
  const store = new AgentStateStore();
  store.set(1, {
    id: 1,
    officeRole: 'developer',
    providerId: 'codex',
    projectDir: '/private/project',
    isWaiting: true,
    activeToolIds: new Set(),
  } as AgentState);
  store.set(2, {
    id: 2,
    providerId: 'codex',
    folderName: 'Jefe',
    projectDir: '/private/observed',
    isWaiting: true,
    activeToolIds: new Set(),
  } as AgentState);
  const snapshot = {
    tasks: [{ agentId: 1, status: 'completed' }],
    library: { projects: [{ path: '/private/project', name: 'Mi proyecto' }] },
  };
  const team = { snapshot: () => snapshot } as unknown as TeamCoordinator;
  return { store, team, snapshot };
}

describe('office employee presentation', () => {
  it('separates coordinated employees from observed sessions without promoting folder names', () => {
    const { store, team } = fixture();
    const result = officePresence(store, team);
    expect(result.employees).toMatchObject([
      {
        id: 1,
        name: 'Programador',
        project: 'Mi proyecto',
        provider: 'codex',
        status: 'Terminado',
      },
    ]);
    expect(result.sessions).toEqual([
      {
        id: 2,
        name: 'Sesión de Codex',
        project: 'Jefe',
        provider: 'codex',
        status: 'Disponible',
        signal: { label: 'Disponible', tone: 'neutral', active: false },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('/private');
    expect(store.size).toBe(2);
  });

  it('shows the observed workspace label instead of the encoded private transcript directory', () => {
    const { store, team } = fixture();
    const session = store.get(2)!;
    session.folderName = 'Proyecto visual';
    session.projectDir = '/private/.claude/projects/C--Users-Private-Proyecto-visual';
    const presence = officePresence(store, team);
    expect(presence.sessions[0].project).toBe('Proyecto visual');
    expect(JSON.stringify(presence)).not.toContain('C--Users-Private');
    expect(presence.sessions[0].name).toBe('Sesión de Codex');
  });

  it('reports work, pauses and available employees using actual task and runtime state', () => {
    const { store, team, snapshot } = fixture();
    snapshot.tasks[0].status = 'running';
    store.get(1)!.isWaiting = false;
    expect(officePresence(store, team).employees[0].status).toBe('Trabajando');
    snapshot.tasks[0].status = 'blocked';
    expect(officePresence(store, team).employees[0].status).toBe('En pausa');
    snapshot.tasks.length = 0;
    store.get(1)!.isWaiting = true;
    expect(officePresence(store, team).employees[0].status).toBe('Disponible');
  });

  it('reports hook-only tools as working without a JSONL tool entry', () => {
    const { store, team } = fixture();
    const session = store.get(2)!;
    session.isWaiting = false;
    session.currentHookToolId = 'hook-read';
    expect(session.activeToolIds.size).toBe(0);
    expect(officePresence(store, team).sessions[0].status).toBe('Trabajando');
    session.currentHookToolId = undefined;
    expect(officePresence(store, team).sessions[0].status).toBe('Disponible');
    session.currentHookToolId = 'hook-read';
    session.isWaiting = true;
    expect(officePresence(store, team).sessions[0].status).toBe('Disponible');
  });
  it('shows a server approval as a stopped signal instead of active work', () => {
    const { store, snapshot } = fixture();
    const task = { ...snapshot.tasks[0], id: 'task', role: 'developer', status: 'running' };
    const team = {
      snapshot: () => ({ ...snapshot, tasks: [task], toolApprovals: [{ taskId: 'task' }] }),
    } as unknown as TeamCoordinator;
    expect(officePresence(store, team).employees[0].signal).toMatchObject({
      label: 'Necesita aprobación',
      active: false,
      tone: 'paused',
    });
    expect(officePresence(store, team).sessions[0].signal?.label).toBe('Disponible');
  });

  it('reports a session as working only with recent evidence', () => {
    const { store, team } = fixture();
    const session = store.get(2)!;
    const signal = () => officePresence(store, team).sessions[0].signal;
    session.isWaiting = false;
    // Restored or adopted mid-file: not waiting, but nothing proves it is working.
    session.lastDataAt = 0;
    expect(signal()).toMatchObject({ label: 'Disponible', active: false });
    session.lastDataAt = Date.now();
    expect(signal()).toMatchObject({ label: 'Trabajando', active: true });
    session.isWaiting = true;
    expect(signal()).toMatchObject({ label: 'Disponible', active: false });
  });

  it('shows a pending session permission only while its tool is open', () => {
    const { store, team } = fixture();
    const session = store.get(2)!;
    session.isWaiting = false;
    session.lastDataAt = Date.now();
    session.permissionSent = true;
    session.currentHookToolId = 'hook-bash';
    expect(officePresence(store, team).sessions[0]).toMatchObject({
      status: 'En pausa',
      signal: { label: 'Necesita aprobación', tone: 'paused', active: false },
    });
    session.currentHookToolId = undefined;
    expect(officePresence(store, team).sessions[0].signal?.label).toBe('Trabajando');
  });

  it("names the office's own folder instead of its encoded transcript directory", () => {
    const { store, team } = fixture();
    const session = store.get(2)!;
    session.providerId = undefined;
    session.folderName = undefined;
    session.projectDir = path.join('/private', normalizeProjectPath(process.cwd()));
    expect(officePresence(store, team).sessions[0]).toMatchObject({
      name: 'Sesión de Claude',
      project: path.basename(process.cwd()),
    });
  });
});
