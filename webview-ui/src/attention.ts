import type {
  OfficeAttention,
  OfficePresenceSnapshot,
  SessionApproval,
} from '../../core/src/officePresence.js';

export interface AttentionItem {
  /** Changes with every new event, so a dismissed one never hides the next. */
  key: string;
  kind: OfficeAttention['kind'];
  project: string;
  who: string;
  label: string;
  since: number | null;
  approval?: SessionApproval;
  conversationId?: string;
}

const ORDER: Record<AttentionItem['kind'], number> = {
  permission: 0,
  question: 1,
  stalled: 2,
  finished: 3,
};

/** Everything that needs the person, most urgent first. */
export function attentionItems(
  presence: OfficePresenceSnapshot | null,
  seen: ReadonlySet<string>,
): AttentionItem[] {
  if (!presence) return [];
  const pending = presence.approvals?.pending ?? [];
  const items: AttentionItem[] = pending.map((approval) => ({
    key: `a:${approval.id}`,
    kind: 'permission',
    project: approval.project,
    who: 'Sesión de Claude',
    label: 'Espera tu permiso',
    since: approval.since,
    approval,
  }));
  for (const session of presence.sessions) {
    const need = session.attention;
    if (!need) continue;
    // The question itself is already listed, with its buttons.
    if (
      need.kind === 'permission' &&
      pending.some((approval) => approval.sessionId === session.historyId)
    )
      continue;
    items.push({
      key: `s:${session.id}:${need.kind}:${need.since}`,
      kind: need.kind,
      project: session.project,
      who: session.name,
      label: need.label,
      since: need.since,
    });
  }
  for (const employee of presence.employees)
    if (employee.signal?.label === 'Necesita aprobación')
      items.push({
        key: `e:${employee.id}:${employee.signal.conversationId ?? ''}`,
        kind: 'permission',
        project: employee.project,
        who: employee.name,
        label: 'Espera tu permiso en la conversación',
        since: null,
        conversationId: employee.signal.conversationId,
      });
  return items
    .filter((item) => !seen.has(item.key))
    .sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || (a.since ?? 0) - (b.since ?? 0));
}

export function elapsed(since: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));
  if (minutes < 1) return 'ahora mismo';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `hace ${hours} h` : `hace ${Math.floor(hours / 24)} d`;
}
