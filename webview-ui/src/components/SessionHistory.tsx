import { useEffect, useState } from 'react';

import type { SessionHistoryDetail, SessionHistoryItem } from '../../../core/src/officePresence.js';
import { elapsed } from '../attention.js';

async function read<T>(path: string): Promise<T> {
  const response = await fetch(path, { cache: 'no-store' });
  if (!response.ok) throw new Error();
  return (await response.json()) as T;
}

/** Loaded only when opened: reading a long transcript takes a moment. */
export function SessionActivity({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<SessionHistoryDetail | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let current = true;
    read<SessionHistoryDetail>(`/api/office/history/${encodeURIComponent(id)}`)
      .then((next) => {
        if (!current) return;
        setDetail(next);
        setFailed(false);
      })
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, [id, open]);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer">Ver qué ha hecho</summary>
      {failed ? (
        <p role="alert">No se ha podido leer esta sesión.</p>
      ) : !detail ? (
        <p>Leyendo…</p>
      ) : (
        <div className="text-sm">
          {detail.partial && <p>Es muy larga: se resume solo su última parte.</p>}
          {detail.startedAt && <p>Empezó {elapsed(detail.startedAt)}.</p>}
          <p>
            {detail.prompts} {detail.prompts === 1 ? 'mensaje tuyo' : 'mensajes tuyos'} ·{' '}
            {detail.tools.length
              ? detail.tools
                  .slice(0, 6)
                  .map((tool) => `${tool.name} ${tool.count}`)
                  .join(' · ')
              : 'sin herramientas'}
          </p>
          {detail.files.length > 0 && (
            <p>
              Archivos cambiados: {detail.files.slice(0, 12).join(', ')}
              {detail.files.length > 12 && ` y ${detail.files.length - 12} más`}
            </p>
          )}
          {detail.lastPrompt && (
            <p>
              <strong>Lo último que pediste:</strong> {detail.lastPrompt}
            </p>
          )}
          {detail.lastReply && (
            <p>
              <strong>Lo último que respondió:</strong> {detail.lastReply}
            </p>
          )}
        </div>
      )}
    </details>
  );
}

export function RecentSessions({ exclude }: { exclude: ReadonlySet<string> }) {
  const [sessions, setSessions] = useState<SessionHistoryItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    read<{ sessions: SessionHistoryItem[] }>('/api/office/history')
      .then((next) => current && setSessions(next.sessions))
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
  }, []);
  const shown = sessions?.filter((session) => !exclude.has(session.id));
  return (
    <section aria-label="Historial">
      <h3>Últimos siete días</h3>
      {failed ? (
        <p role="alert">No se ha podido leer el historial.</p>
      ) : !shown ? (
        <p>Leyendo…</p>
      ) : !shown.length ? (
        <p>No hay otras sesiones recientes de Claude Code.</p>
      ) : (
        <ul>
          {shown.map((session) => (
            <li key={session.id} className="my-8">
              <strong>{session.project}</strong>
              {session.title && ` · ${session.title}`} · {elapsed(session.updatedAt)}
              <SessionActivity id={session.id} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
