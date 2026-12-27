import { useState } from 'react';

import type { SessionApproval } from '../../../core/src/officePresence.js';
import { type AttentionItem, elapsed } from '../attention.js';
import type { useAttention } from '../hooks/useAttention.js';
import { officePost } from '../officeApi.js';
import { OfficeDialog } from './OfficeDialog.js';
import { Button } from './ui/Button.js';

const pre = 'bg-bg-dark border-2 border-border p-8 my-4 text-sm';
const wrap = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } as const;

/** A command is easier to read alone, but only when nothing else would stay hidden. */
function shownInput(approval: SessionApproval): string {
  const input = JSON.parse(approval.detail) as Record<string, unknown>;
  const { command, description, ...rest } = input;
  if (typeof command !== 'string' || Object.keys(rest).length) return approval.detail;
  return typeof description === 'string' ? `${command}\n\n# ${description}` : command;
}

function Approval({ approval }: { approval: SessionApproval }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const decide = async (decision: 'allow' | 'deny' | 'claude') => {
    setBusy(true);
    setError('');
    try {
      await officePost(`/api/office/approvals/${approval.id}`, { decision });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se ha podido responder.');
      setBusy(false);
    }
  };
  return (
    <>
      <p>
        Quiere usar <strong>{approval.tool}</strong>:
      </p>
      <pre className={pre} style={wrap}>
        {shownInput(approval)}
      </pre>
      <div className="flex flex-wrap gap-4">
        <Button disabled={busy} variant="accent" onClick={() => void decide('allow')}>
          Permitir una vez
        </Button>
        <Button disabled={busy} onClick={() => void decide('deny')}>
          Denegar
        </Button>
        <Button disabled={busy} variant="ghost" onClick={() => void decide('claude')}>
          Responder en Claude
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

export function AttentionPanel({
  attention,
  approvalsEnabled,
  onOpenConversations,
  onClose,
}: {
  attention: ReturnType<typeof useAttention>;
  approvalsEnabled: boolean;
  onOpenConversations: () => void;
  onClose: () => void;
}) {
  const [error, setError] = useState('');
  const { items, supported, notifying } = attention;
  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se ha podido completar la acción.');
    }
  };
  const action = (item: AttentionItem) => {
    if (item.approval) return <Approval approval={item.approval} />;
    if (item.conversationId)
      return (
        <Button
          onClick={() =>
            void run(async () => {
              await officePost('/api/team/conversations/select', { id: item.conversationId });
              onOpenConversations();
            })
          }
        >
          Abrir conversación
        </Button>
      );
    if (item.kind === 'finished' || item.kind === 'stalled')
      return <Button onClick={() => attention.dismiss(item.key)}>Visto</Button>;
    return <p className="text-text-muted">Respóndele en la ventana de esa sesión.</p>;
  };
  return (
    <OfficeDialog title="Te necesitan" onClose={onClose}>
      {!items.length && <p>Nadie te necesita ahora mismo.</p>}
      <ul>
        {items.map((item) => (
          <li key={item.key} className="my-8 border-b-2 border-border pb-8" data-kind={item.kind}>
            <strong>{item.project}</strong> · {item.who}
            <div>
              {item.label}
              {item.since !== null && ` · ${elapsed(item.since)}`}
            </div>
            {action(item)}
          </li>
        ))}
      </ul>
      <div className="my-8">
        <label className="flex gap-8 cursor-pointer">
          <input
            type="checkbox"
            checked={approvalsEnabled}
            onChange={() =>
              void run(() =>
                officePost('/api/office/approvals/settings', { enabled: !approvalsEnabled }),
              )
            }
          />
          Responder aquí a los permisos de Claude Code
        </label>
        <p className="text-sm text-text-muted">
          Solo cuenta lo que pulses. Si no respondes en dos minutos o cierras la oficina, Claude te
          lo pregunta como siempre. En una terminal, su pregunta puede tardar ese tiempo en salir.
        </p>
        {supported && (
          <label className="flex gap-8 cursor-pointer">
            <input
              type="checkbox"
              checked={notifying}
              onChange={() =>
                void run(async () => {
                  if (!(await attention.toggleNotify()))
                    throw new Error(
                      'El navegador tiene bloqueados los avisos. Permítelos en el icono junto a la dirección.',
                    );
                })
              }
            />
            Avisarme en Windows cuando esté en otra ventana
          </label>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
    </OfficeDialog>
  );
}
