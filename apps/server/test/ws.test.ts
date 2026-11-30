import { afterEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { attachWs, type WsHandlers } from '../src/ws';
import type { AgentAction } from '@autopolis/core';

// The client side uses Node's built-in WebSocket (Node 22+) — no dependency
// on the `ws` client, which vitest's transform pipeline handles poorly.
const servers: http.Server[] = [];
const clients: WebSocket[] = [];

afterEach(() => {
  for (const ws of clients) ws.close();
  clients.length = 0;
  for (const s of servers) s.close();
  servers.length = 0;
});

function startServer(handlers: WsHandlers): Promise<{ port: number }> {
  return new Promise((resolve) => {
    const server = http.createServer();
    attachWs(server, handlers);
    // Bind IPv4 loopback explicitly — listening on the default (::) leaves
    // 127.0.0.1 unreachable in some sandboxes.
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      servers.push(server);
      resolve({ port });
    });
  });
}

function connect(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.addEventListener(
      'open',
      () => {
        clients.push(ws);
        resolve(ws);
      },
      { once: true },
    );
    ws.addEventListener('error', () => reject(new Error('WebSocket connect failed')), {
      once: true,
    });
  });
}

/** Resolve with the next message the client receives (as parsed JSON). */
function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    ws.addEventListener(
      'message',
      (event) => resolve(JSON.parse(String(event.data)) as Record<string, unknown>),
      { once: true },
    );
  });
}

describe('WebSocket reset seed', () => {
  it('passes the client-supplied seed through to onReset', async () => {
    const resets: (number | undefined)[] = [];
    const { port } = await startServer({
      onConnect: () => ({ tick: 0 }),
      onResync: () => ({ tick: 0 }),
      onReset: (seed) => {
        resets.push(seed);
      },
      onGodAction: () => {},
      onCommand: () => {},
      onSetSpeed: () => {},
    });
    const ws = await connect(port);
    await nextMessage(ws); // consume the world:state sent on connect
    ws.send(JSON.stringify({ type: 'reset', seed: 4242 }));
    await new Promise((r) => setTimeout(r, 50));
    expect(resets).toEqual([4242]);
  });

  it('a bare reset reaches onReset with no seed', async () => {
    const resets: (number | undefined)[] = [];
    const { port } = await startServer({
      onConnect: () => ({ tick: 0 }),
      onResync: () => ({ tick: 0 }),
      onReset: (seed) => {
        resets.push(seed);
      },
      onGodAction: () => {},
      onCommand: () => {},
      onSetSpeed: () => {},
    });
    const ws = await connect(port);
    await nextMessage(ws); // consume the world:state sent on connect
    ws.send(JSON.stringify({ type: 'reset' }));
    await new Promise((r) => setTimeout(r, 50));
    expect(resets).toEqual([undefined]);
  });
});

describe('WebSocket god-action validation', () => {
  it('dispatches a valid god action to the handler', async () => {
    const received: AgentAction[] = [];
    const { port } = await startServer({
      onConnect: () => ({ tick: 0 }),
      onResync: () => ({ tick: 0 }),
      onReset: () => {},
      onGodAction: (a) => {
        received.push(a);
      },
      onCommand: () => {},
      onSetSpeed: () => {},
    });
    const ws = await connect(port);
    await nextMessage(ws); // consume the world:state sent on connect
    ws.send(
      JSON.stringify({
        type: 'god',
        action: {
          agent_id: 'god',
          action: 'ADJUST_TAX_RATE',
          coordinates: { from: [0, 0], to: [0, 0] },
          metadata: { tax_rate: 12 },
          reasoning: 'test',
        },
      }),
    );
    // Give the server a moment to dispatch, then assert.
    await new Promise((r) => setTimeout(r, 50));
    expect(received).toHaveLength(1);
    expect(received[0].action).toBe('ADJUST_TAX_RATE');
    expect(received[0].metadata.tax_rate).toBe(12);
  });

  it('rejects a malformed god action with an error reply and never dispatches it', async () => {
    const received: AgentAction[] = [];
    const { port } = await startServer({
      onConnect: () => ({ tick: 0 }),
      onResync: () => ({ tick: 0 }),
      onReset: () => {},
      onGodAction: (a) => {
        received.push(a);
      },
      onCommand: () => {},
      onSetSpeed: () => {},
    });
    const ws = await connect(port);
    await nextMessage(ws); // consume the world:state sent on connect
    // Missing agent_id, coordinates, and metadata — fails the Zod contract.
    ws.send(JSON.stringify({ type: 'god', action: { action: 'SET_ZONING' } }));
    const reply = await nextMessage(ws);
    expect(reply.type).toBe('error');
    expect(reply.error).toBe('invalid action');
    expect(typeof reply.details).toBe('string');
    expect(received).toHaveLength(0);
  });

  it('fills in a missing metadata instead of crashing', async () => {
    // The old code cast raw JSON to AgentAction and then read
    // action.metadata.tax_rate — an undefined metadata threw inside the
    // message handler. The Zod contract defaults metadata to {}, so the
    // action is valid and dispatchable; the server must not crash.
    const received: AgentAction[] = [];
    const { port } = await startServer({
      onConnect: () => ({ tick: 0 }),
      onResync: () => ({ tick: 0 }),
      onReset: () => {},
      onGodAction: (a) => {
        received.push(a);
      },
      onCommand: () => {},
      onSetSpeed: () => {},
    });
    const ws = await connect(port);
    await nextMessage(ws); // consume the world:state sent on connect
    ws.send(
      JSON.stringify({
        type: 'god',
        action: {
          agent_id: 'god',
          action: 'ADJUST_TAX_RATE',
          coordinates: { from: [0, 0], to: [0, 0] },
          // no metadata — the old crash vector
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(received).toHaveLength(1);
    expect(received[0].metadata).toEqual({});
    // The server is still alive: a second action dispatches too.
    ws.send(
      JSON.stringify({
        type: 'god',
        action: {
          agent_id: 'god',
          action: 'ADJUST_TAX_RATE',
          coordinates: { from: [0, 0], to: [0, 0] },
          metadata: { tax_rate: 12 },
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(received).toHaveLength(2);
  });

  it('drops a non-JSON frame without crashing the server', async () => {
    const received: AgentAction[] = [];
    const { port } = await startServer({
      onConnect: () => ({ tick: 0 }),
      onResync: () => ({ tick: 0 }),
      onReset: () => {},
      onGodAction: (a) => {
        received.push(a);
      },
      onCommand: () => {},
      onSetSpeed: () => {},
    });
    const ws = await connect(port);
    await nextMessage(ws); // consume the world:state sent on connect
    ws.send('this is not json {{{');
    // The server stays alive: a valid action afterwards still dispatches.
    ws.send(
      JSON.stringify({
        type: 'god',
        action: {
          agent_id: 'god',
          action: 'ADJUST_TAX_RATE',
          coordinates: { from: [0, 0], to: [0, 0] },
          metadata: { tax_rate: 12 },
        },
      }),
    );
    await new Promise((r) => setTimeout(r, 50));
    expect(received).toHaveLength(1);
  });
});

describe('WebSocket resync', () => {
  it('a resync request gets a fresh full state on just that socket', async () => {
    let tick = 0;
    const { port } = await startServer({
      onConnect: () => ({ tick: tick++ }),
      onResync: () => ({ tick: 99 }),
      onReset: () => {},
      onGodAction: () => {},
      onCommand: () => {},
      onSetSpeed: () => {},
    });
    const ws = await connect(port);
    const first = await nextMessage(ws);
    expect(first.type).toBe('world:state');
    expect(first.tick).toBe(0);
    ws.send(JSON.stringify({ type: 'resync' }));
    const second = await nextMessage(ws);
    expect(second.type).toBe('world:state');
    expect(second.tick).toBe(99);
  });
});

describe('WebSocket set_speed', () => {
  it('forwards a contract speed to the loop owner', async () => {
    const speeds: number[] = [];
    const { port } = await startServer({
      onConnect: () => ({ tick: 0, speed: 1 }),
      onResync: () => ({ tick: 0 }),
      onReset: () => {},
      onGodAction: () => {},
      onCommand: () => {},
      onSetSpeed: (speed) => speeds.push(speed),
    });
    const ws = await connect(port);
    await nextMessage(ws); // world:state — includes the current speed
    for (const speed of [5, 0, 2]) {
      ws.send(JSON.stringify({ type: 'set_speed', speed }));
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(speeds).toEqual([5, 0, 2]);
  });

  it('refuses anything outside the speed contract instead of clamping it', async () => {
    let called = 0;
    const { port } = await startServer({
      onConnect: () => ({ tick: 0 }),
      onResync: () => ({ tick: 0 }),
      onReset: () => {},
      onGodAction: () => {},
      onCommand: () => {},
      onSetSpeed: () => { called += 1; },
    });
    const ws = await connect(port);
    await nextMessage(ws);
    for (const speed of [1000, -1, 1.5, '5', null]) {
      ws.send(JSON.stringify({ type: 'set_speed', speed }));
      const reply = await nextMessage(ws);
      expect(reply.type).toBe('error');
      expect(reply.error).toBe('invalid speed');
      expect(String(reply.details)).toContain('0, 1, 2, 5');
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(called).toBe(0);
  });

  it('tells a joining client which speed the city is running at', async () => {
    const { port } = await startServer({
      onConnect: () => ({ tick: 0, speed: 5 }),
      onResync: () => ({ tick: 0 }),
      onReset: () => {},
      onGodAction: () => {},
      onCommand: () => {},
      onSetSpeed: () => {},
    });
    const ws = await connect(port);
    const state = await nextMessage(ws);
    expect(state.speed).toBe(5);
  });
});
