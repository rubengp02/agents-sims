import { randomUUID } from 'node:crypto';

import type { SessionApproval, SessionApprovalDecision } from '../../core/src/officePresence.js';
import { SESSION_APPROVAL_WAIT_MS } from './constants.js';

/** These need an answer, not a permission: Claude has to ask them itself. */
const NEVER_DECIDED_HERE = new Set(['AskUserQuestion', 'ExitPlanMode']);

/** Events that prove the session moved on, so any question it had is already settled. */
const SETTLES_SESSION = new Set(['Stop', 'SessionEnd', 'SessionStart', 'UserPromptSubmit']);
const SETTLES_TOOL = new Set(['PostToolUse', 'PostToolUseFailure']);

interface Pending extends SessionApproval {
  input: string;
  settle: (decision: SessionApprovalDecision | null) => void;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * Permission questions of observed Claude sessions, answered from the office.
 *
 * Only an explicit click produces a decision. Every other ending (disabled, no office page
 * open, timeout, answered in Claude, shutdown) yields null, and Claude asks as it always does.
 */
export class SessionApprovals {
  private readonly pending = new Map<string, Pending>();
  private viewers = 0;

  constructor(
    private readonly isEnabled: () => boolean,
    private readonly waitMs = SESSION_APPROVAL_WAIT_MS,
  ) {}

  viewerOpened(): void {
    this.viewers++;
  }

  viewerClosed(): void {
    this.viewers = Math.max(0, this.viewers - 1);
    // Nobody can answer any more: hand the questions back at once.
    if (this.viewers === 0) this.releaseAll();
  }

  /** `cancelled` settles the question when the hook process goes away. */
  request(
    event: Record<string, unknown>,
    cancelled?: (cancel: () => void) => void,
  ): Promise<SessionApprovalDecision | null> {
    const tool = text(event.tool_name);
    const sessionId = text(event.session_id);
    if (
      event.hook_event_name !== 'PermissionRequest' ||
      !this.isEnabled() ||
      this.viewers === 0 ||
      !tool ||
      !sessionId ||
      NEVER_DECIDED_HERE.has(tool)
    )
      return Promise.resolve(null);

    return new Promise((resolve) => {
      const id = randomUUID();
      const input = JSON.stringify(event.tool_input ?? {}, null, 2);
      const timer = setTimeout(() => settle(null), this.waitMs);
      const settle = (decision: SessionApprovalDecision | null) => {
        if (!this.pending.delete(id)) return;
        clearTimeout(timer);
        resolve(decision);
      };
      this.pending.set(id, {
        id,
        sessionId,
        input,
        project: text(event.cwd).split(/[\\/]/).filter(Boolean).pop() ?? 'Sin proyecto',
        tool,
        // Everything the tool will receive, never shortened: nobody can approve what is hidden.
        detail: input,
        since: Date.now(),
        expiresAt: Date.now() + this.waitMs,
        settle,
      });
      cancelled?.(() => settle(null));
    });
  }

  /** Settles questions the person already answered in Claude. */
  observe(event: Record<string, unknown>): void {
    const name = text(event.hook_event_name);
    const sessionId = text(event.session_id);
    if (!SETTLES_SESSION.has(name) && !SETTLES_TOOL.has(name)) return;
    for (const item of [...this.pending.values()]) {
      if (item.sessionId !== sessionId) continue;
      if (
        SETTLES_SESSION.has(name) ||
        (item.tool === event.tool_name &&
          item.input === JSON.stringify(event.tool_input ?? {}, null, 2))
      )
        item.settle(null);
    }
  }

  /** `null` returns the question to Claude. False when it is no longer waiting. */
  decide(id: string, decision: SessionApprovalDecision | null): boolean {
    const item = this.pending.get(id);
    item?.settle(decision);
    return !!item;
  }

  list(): SessionApproval[] {
    return [...this.pending.values()].map((item) => ({
      id: item.id,
      sessionId: item.sessionId,
      project: item.project,
      tool: item.tool,
      detail: item.detail,
      since: item.since,
      expiresAt: item.expiresAt,
    }));
  }

  releaseAll(): void {
    for (const item of [...this.pending.values()]) item.settle(null);
  }
}
