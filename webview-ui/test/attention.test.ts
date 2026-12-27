import { expect, it } from 'vitest';

import type { OfficePresenceSnapshot, SessionApproval } from '../../core/src/officePresence.js';
import { attentionItems, elapsed } from '../src/attention.js';

const approval: SessionApproval = {
  id: 'q1',
  sessionId: 'abc',
  project: 'web',
  tool: 'Bash',
  detail: '{"command":"npm publish"}',
  since: 50,
  expiresAt: 100,
};
const session = (id: number, kind: 'permission' | 'finished' | 'stalled', since: number) => ({
  id,
  name: 'Sesión de Claude',
  project: `p${id}`,
  provider: 'claude',
  status: 'Disponible' as const,
  historyId: id === 1 ? 'abc' : `other-${id}`,
  attention: { kind, label: kind, since },
});
const snapshot = (over: Partial<OfficePresenceSnapshot>): OfficePresenceSnapshot => ({
  employees: [],
  sessions: [],
  ...over,
});

it('puts permissions first and lists a question once when it can be answered here', () => {
  const items = attentionItems(
    snapshot({
      sessions: [
        session(3, 'finished', 10),
        session(1, 'permission', 50),
        session(2, 'stalled', 5),
      ],
      approvals: { enabled: true, pending: [approval] },
    }),
    new Set(),
  );
  expect(items.map((item) => item.key)).toEqual(['a:q1', 's:2:stalled:5', 's:3:finished:10']);
});

it('keeps a permission visible when the office cannot answer it', () => {
  const [item] = attentionItems(snapshot({ sessions: [session(1, 'permission', 50)] }), new Set());
  expect(item).toMatchObject({ kind: 'permission', project: 'p1' });
  expect(item.approval).toBeUndefined();
});

it('hides what was dismissed but not the next time the same session finishes', () => {
  const seen = new Set(['s:3:finished:10']);
  expect(attentionItems(snapshot({ sessions: [session(3, 'finished', 10)] }), seen)).toEqual([]);
  expect(attentionItems(snapshot({ sessions: [session(3, 'finished', 20)] }), seen)).toHaveLength(
    1,
  );
});

it('describes elapsed time', () => {
  const minute = 60_000;
  expect([0, 5, 130, 60 * 50].map((value) => elapsed(0, value * minute))).toEqual([
    'ahora mismo',
    'hace 5 min',
    'hace 2 h',
    'hace 2 d',
  ]);
});
