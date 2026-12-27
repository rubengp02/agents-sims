/** Changes need the token that only the office's own page can read. */
export async function officePost(path: string, body: object): Promise<void> {
  const state = await fetch('/api/team', { cache: 'no-store' });
  if (!state.ok) throw new Error('No se puede conectar con la oficina.');
  const { controlToken } = await state.json();
  if (typeof controlToken !== 'string') throw new Error('Vuelve a abrir la oficina.');
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Office-Control': controlToken },
    body: JSON.stringify(body),
  });
  if (response.ok) return;
  const result = await response.json().catch(() => null);
  throw new Error(result?.message ?? 'No se ha podido completar la acción.');
}
