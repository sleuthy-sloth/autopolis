/**
 * ws.ts — WebSocket bridge between the engine and the viewport.
 *
 * Out:  `world:state` (full sync on connect, reset, load, and resync),
 *       `world:delta` (only the tiles and resource cells that changed
 *       since the last message — the client patches its grid from `baseTick`),
 *       `tick` heartbeats at 1 Hz.
 * In:   { type: 'reset', seed? }      — reseed the world (seed optional;
 *                                      the viewport sends the seed it picked,
 *                                      otherwise the next seed in sequence)
 *       { type: 'god', action }      — a human-issued AgentAction (same contract
 *                                      the LLM agents use; agent_id 'god')
 *       { type: 'command', command, amount } — god-mode commands ('grant')
 *       { type: 'resync' }           — the client lost sync (its baseTick no
 *                                      longer matches); reply with a full state
 *       { type: 'set_speed', speed } — 0 pauses the clock, 1/2/5 speed it up
 *
 * Inbound actions are validated against the same Zod contract the LLM
 * pipeline uses — a malformed god action gets a structured error reply and
 * is never applied, so a bad client frame cannot crash the server or mutate
 * the world. Frames larger than MAX_PAYLOAD are rejected by the socket.
 */
import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'node:http';
import { AgentActionSchema, SIM_SPEEDS, isSimSpeed, type AgentAction, type SimSpeed } from '@autopolis/core';
import { checkSeed } from './saveSafety';

export interface WsHandlers {
  onConnect: () => unknown;
  onResync: () => unknown;
  onReset: (seed?: number) => void;
  onGodAction: (action: AgentAction) => void;
  onCommand: (command: string, amount?: number, value?: string) => void;
  onSetSpeed: (speed: SimSpeed) => void;
}

/** Largest inbound frame accepted (god actions and commands are tiny JSON). */
export const MAX_PAYLOAD = 1024 * 1024; // 1 MB

export function attachWs(server: Server, handlers: WsHandlers): (msg: unknown) => void {
  const wss = new WebSocketServer({ server, maxPayload: MAX_PAYLOAD });
  const clients = new Set<WebSocket>();

  wss.on('connection', (socket) => {
    let malformed = 0;
    // Send the full sync BEFORE joining the broadcast set, so this socket
    // can never receive a delta before it has the base state to patch.
    socket.send(JSON.stringify({ type: 'world:state', ...(handlers.onConnect() as object) }));
    clients.add(socket);
    socket.on('message', (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        malformed += 1;
        const preview = String(raw).slice(0, 80).replace(/\s+/g, ' ');
        console.warn(
          `[autopolis:ws] dropped malformed frame #${malformed} (non-JSON): "${preview}"`,
        );
        return;
      }
      if (msg.type === 'resync') {
        // The client detected a baseTick gap — re-send the full state to
        // just this socket so it can re-establish its base.
        socket.send(JSON.stringify({ type: 'world:state', ...(handlers.onResync() as object) }));
      } else if (msg.type === 'reset') {
        // The viewport sends the seed it generated, so client and server
        // reseed to the same world. Only integer seeds are honoured: anything
        // else gets a structured error back instead of being coerced into a
        // save path, and a bare reset falls through to the world's
        // deterministic next-seed rule.
        if (msg.seed === undefined) {
          handlers.onReset(undefined);
        } else {
          const check = checkSeed(msg.seed);
          if (!check.ok) {
            malformed += 1;
            console.warn(`[autopolis:ws] dropped reset with unusable seed #${malformed}: ${check.reason}`);
            socket.send(
              JSON.stringify({ type: 'error', error: 'invalid seed', details: check.reason }),
            );
            return;
          }
          handlers.onReset(check.seed);
        }
      } else if (msg.type === 'god') {
        // Validate against the agent action contract before dispatch — the
        // god path must not bypass the Zod check the LLM path goes through.
        const parsed = AgentActionSchema.safeParse(msg.action);
        if (!parsed.success) {
          malformed += 1;
          const details = parsed.error.issues
            .map((i) => `${i.path.join('.')}: ${i.message}`)
            .join('; ');
          console.warn(`[autopolis:ws] dropped invalid god action #${malformed}: ${details}`);
          socket.send(
            JSON.stringify({ type: 'error', error: 'invalid action', details }),
          );
          return;
        }
        handlers.onGodAction(parsed.data);
      } else if (msg.type === 'command') {
        handlers.onCommand(String(msg.command ?? ''), Number(msg.amount ?? 0), msg.value !== undefined ? String(msg.value) : undefined);
      } else if (msg.type === 'set_speed') {
        // Speed is a closed set: 0 (pause), 1, 2, 5. Anything else is refused
        // with the list it must pick from — quietly clamping it would hide a
        // broken client, and honouring a big number would hammer the LLM.
        if (!isSimSpeed(msg.speed)) {
          malformed += 1;
          const details = `speed must be one of ${SIM_SPEEDS.join(', ')} (got ${JSON.stringify(msg.speed ?? null)})`;
          console.warn(`[autopolis:ws] dropped set_speed #${malformed}: ${details}`);
          socket.send(JSON.stringify({ type: 'error', error: 'invalid speed', details }));
          return;
        }
        handlers.onSetSpeed(msg.speed);
      }
    });
    socket.on('close', () => clients.delete(socket));
  });

  return (msg: unknown) => {
    const data = JSON.stringify(msg);
    for (const client of clients) {
      if (client.readyState === WebSocket.OPEN) client.send(data);
    }
  };
}
