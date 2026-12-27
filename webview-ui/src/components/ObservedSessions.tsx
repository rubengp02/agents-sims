import type { OfficePresenceSnapshot } from '../../../core/src/officePresence.js';
import { IncludedQuota } from './IncludedQuota.js';
import { OfficeDialog } from './OfficeDialog.js';
import { RecentSessions, SessionActivity } from './SessionHistory.js';

export function ObservedSessions({
  presence,
  error,
  onClose,
}: {
  presence: OfficePresenceSnapshot | null;
  error: string;
  onClose: () => void;
}) {
  return (
    <OfficeDialog title="Otras sesiones" onClose={onClose}>
      <p>
        Son sesiones que has abierto fuera de la oficina. Aparecen como personajes con la etiqueta
        de borde discontinuo, pero no son empleados del Jefe.
      </p>
      {error && <p role="alert">{error}</p>}
      {!presence ? (
        <p>Cargando sesiones…</p>
      ) : !presence.sessions.length ? (
        <p>No hay otras sesiones detectadas.</p>
      ) : (
        <ul>
          {presence.sessions.map((session) => (
            <li key={session.id} className="my-8">
              <strong>
                {session.name} · {session.project}
              </strong>
              <div>{session.signal?.label ?? session.status}</div>
              {session.context && (
                <div className="text-sm text-text-muted">
                  Contexto ocupado:{' '}
                  {Math.min(100, Math.round((100 * session.context.used) / session.context.max))}%
                </div>
              )}
              {session.historyId && <SessionActivity id={session.historyId} />}
            </li>
          ))}
        </ul>
      )}
      {presence && (
        <RecentSessions
          exclude={new Set(presence.sessions.flatMap((session) => session.historyId ?? []))}
        />
      )}
      <IncludedQuota />
    </OfficeDialog>
  );
}
