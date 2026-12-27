import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import { sendHookEvent, sessionEndExit, sessionStartStartup } from '../../helpers/hooks';
import { expectOverlayCount } from '../../helpers/office';
import { setSettings } from '../../helpers/webview';

test.describe('Standalone / hooks', () => {
  test('observes hook-driven lifecycle without promoting external sessions to employees @area:standalone', async ({
    page,
    standalone,
  }) => {
    await setSettings(page, { alwaysShowLabels: true, watchAllSessions: true });
    await standalone.drainMessages();
    const sessionId = 'standalone-hooks-test-session';
    const event = (hook_event_name: string, extra = {}) =>
      sendHookEvent(standalone.hookServerConfig, {
        session_id: sessionId,
        hook_event_name,
        ...extra,
      });
    const presence = async () =>
      (await (await page.request.get(`${standalone.hostUrl}/api/office/presence`)).json()).sessions;

    await sendHookEvent(
      standalone.hookServerConfig,
      sessionStartStartup(sessionId, standalone.workspaceDir),
    );
    expect(await presence()).toHaveLength(0);
    await event('PreToolUse', {
      tool_name: 'Read',
      tool_input: { file_path: path.join(standalone.workspaceDir, 'demo.ts') },
    });
    await expect.poll(async () => (await presence())[0]?.status).toBe('Trabajando');
    await page.getByRole('button', { name: 'Otras sesiones', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'Otras sesiones', exact: true });
    await expect(panel.getByText('Trabajando', { exact: true })).toBeVisible();
    await expect(panel.getByText(/Sesión de Claude/)).toBeVisible();
    await expectOverlayCount(page, 1);
    const label = page.getByTestId('agent-overlay').locator('.employee-signal[data-observed]');
    await expect(label).toHaveAttribute('title', /^Sesión de Claude · /);
    await expect(label).toContainText('Trabajando');
    await expect(label.getByRole('button')).toHaveCount(0);

    await event('PermissionRequest');
    await expect(label).toContainText('Necesita aprobación');
    await event('PostToolUse');
    await event('Notification', { notification_type: 'idle_prompt' });
    await expect.poll(async () => (await presence())[0]?.status).toBe('Disponible');
    await expect(panel.getByText('Disponible', { exact: true })).toBeVisible();
    await expect(label).toHaveAttribute('title', /: Disponible$/);

    await sendHookEvent(standalone.hookServerConfig, sessionEndExit(sessionId));
    await expect.poll(async () => (await presence()).length).toBe(0);
    await expect(panel.getByText('No hay otras sesiones detectadas.')).toBeVisible();
    await expectOverlayCount(page, 0);
  });

  test('a permission question is answered from the tray and a finished turn can be dismissed @area:standalone', async ({
    page,
    standalone,
  }) => {
    await setSettings(page, { watchAllSessions: true });
    const sessionId = 'standalone-attention-session';
    // What the hook script does while Claude waits.
    const ask = () =>
      page.request.post(
        `http://127.0.0.1:${standalone.hookServerConfig.port}/api/hooks/claude/decision`,
        {
          headers: { Authorization: `Bearer ${standalone.hookServerConfig.token}` },
          data: {
            session_id: sessionId,
            hook_event_name: 'PermissionRequest',
            cwd: standalone.workspaceDir,
            tool_name: 'Bash',
            tool_input: { command: 'npm publish' },
          },
        },
      );
    expect((await ask()).status()).toBe(204);

    await page.getByRole('button', { name: 'Te necesitan', exact: true }).click();
    const tray = page.getByRole('dialog', { name: 'Te necesitan', exact: true });
    await expect(tray.getByText('Nadie te necesita ahora mismo.')).toBeVisible();
    const option = tray.getByLabel('Responder aquí a los permisos de Claude Code');
    await expect(option).not.toBeChecked();
    await option.click();
    await expect(option).toBeChecked();

    const allowed = ask();
    await expect(tray.getByText('npm publish', { exact: true })).toBeVisible();
    await tray.getByRole('button', { name: 'Permitir una vez', exact: true }).click();
    expect(await (await allowed).json()).toEqual({ decision: 'allow' });
    await expect(tray.getByText('Nadie te necesita ahora mismo.')).toBeVisible();

    const denied = ask();
    await tray.getByRole('button', { name: 'Denegar', exact: true }).click();
    expect(await (await denied).json()).toEqual({ decision: 'deny' });

    const send = (hook_event_name: string, extra = {}) =>
      sendHookEvent(standalone.hookServerConfig, {
        session_id: sessionId,
        hook_event_name,
        ...extra,
      });
    await sendHookEvent(
      standalone.hookServerConfig,
      sessionStartStartup(sessionId, standalone.workspaceDir),
    );
    await send('PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'demo.ts' } });
    await send('PostToolUse', { tool_name: 'Read', tool_input: { file_path: 'demo.ts' } });
    await send('Stop');
    await expect(tray.getByText(/Ha terminado/)).toBeVisible();
    await tray.getByRole('button', { name: 'Visto', exact: true }).click();
    await expect(tray.getByText(/Ha terminado/)).toHaveCount(0);
  });
});
