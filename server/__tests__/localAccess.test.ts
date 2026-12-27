import * as http from 'node:http';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { AgentStateStore } from '../src/agentStateStore.js';
import type { TeamCoordinator } from '../src/execution/teamCoordinator.js';
import { createHttpServer, type HttpServerHandle } from '../src/httpServer.js';

let server: HttpServerHandle;
beforeEach(async () => {
  const team = {
    snapshot: () => ({ tasks: [] }),
    shutdown: async () => {},
  } as unknown as TeamCoordinator;
  server = await createHttpServer({
    embedded: false,
    token: 'secret',
    store: new AgentStateStore(),
    team,
  });
});
afterEach(() => server.app.close());

function get(path: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port: server.port, path, headers }, (response) => {
        response.resume();
        resolve({ status: response.statusCode!, headers: response.headers });
      })
      .on('error', reject);
  });
}

it('serves the office page itself', async () => {
  const origin = `http://127.0.0.1:${server.port}`;
  expect((await get('/api/office/presence', { Origin: origin })).status).toBe(200);
  expect((await get('/api/health')).status).toBe(200);
});

it('never shows sessions to another website', async () => {
  const foreign = await get('/api/office/presence', { Origin: 'https://example.com' });
  expect(foreign.status).toBe(403);
  expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
  expect((await get('/api/office/presence', { 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
});

it('rejects a foreign domain pointed at this machine, including the live channel', async () => {
  const host = `example.com:${server.port}`;
  expect((await get('/api/office/presence', { Host: host })).status).toBe(403);
  const upgrade = {
    Host: host,
    Origin: `http://${host}`,
    Connection: 'Upgrade',
    Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13',
    'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
  };
  expect((await get('/ws', upgrade)).status).toBe(403);
});
