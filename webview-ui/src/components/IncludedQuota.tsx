import { useEffect, useState } from 'react';

import type { TeamSnapshot } from '../../../core/src/team.js';
import { officePost } from '../officeApi.js';
import { ProviderStatus } from './ProviderStatus.js';
import { Button } from './ui/Button.js';

/** The quota each official CLI reports. Checking it starts no work and spends nothing. */
export function IncludedQuota() {
  const [team, setTeam] = useState<TeamSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const read = async () => {
    const response = await fetch('/api/team', { cache: 'no-store' });
    if (!response.ok) throw new Error('No se ha podido leer la cuota.');
    setTeam((await response.json()) as TeamSnapshot);
  };
  useEffect(() => {
    void read().catch(() => setError('No se ha podido leer la cuota.'));
  }, []);
  const check = async () => {
    setBusy(true);
    setError('');
    try {
      await officePost('/api/team/check', {});
      await read();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'No se ha podido comprobar.');
    } finally {
      setBusy(false);
    }
  };
  const providers = (team?.providers ?? []).filter((provider) => provider.enabled);
  return (
    <section aria-label="Cuota">
      <h3>Cuota de tus suscripciones</h3>
      {providers.map((provider) => (
        <ProviderStatus key={provider.provider} provider={provider} />
      ))}
      {error && <p role="alert">{error}</p>}
      <Button disabled={busy} onClick={() => void check()}>
        {busy ? 'Comprobando…' : 'Comprobar cuota'}
      </Button>
    </section>
  );
}
