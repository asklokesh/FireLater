import { assertDirectorySession } from '../services/directory/session.js';
// Real-time WebSocket endpoint. Authenticated with the access JWT, scoped to the token's tenant.
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'crypto';
import type { JwtPayload } from '../types/index.js';
import { tokenRevocation } from '../services/token-revocation.js';
import { parseClientMessage, type ServerMessage } from '../lib/websocket/realtime-protocol.js';
import { SubscriptionHub } from '../lib/websocket/realtime-hub.js';
import { PresenceTracker } from '../lib/websocket/realtime-presence.js';
import { realtimeBridge } from '../lib/websocket/realtime-bridge.js';
import { findOwnedTicket, isPortalUser } from '../services/ticket-access.js';
import { logger } from '../utils/logger.js';

export const hub = new SubscriptionHub();
export const presence = new PresenceTracker();

const MAX_SUBSCRIPTIONS = 100;

/** A portal user follows their own issues and requests, and nothing else. */
async function mayFollow(user: JwtPayload, channel: string): Promise<boolean> {
  const [type, id] = channel.split(':');
  if (type !== 'issue' && type !== 'request') return false;
  // A type-wide channel is allowed: each of its events is checked on delivery.
  return !id || !!await findOwnedTicket(user.tenantSlug, type, id, user.userId);
}

/** Events about other people's records, and who else is viewing, never reach a portal user. */
function portalFilter(user: JwtPayload, send: (msg: ServerMessage) => void) {
  return (msg: ServerMessage) => {
    if (msg.type === 'presence') return;
    if (msg.type !== 'event') return send(msg);
    const { entityType, entityId } = msg.event;
    void mayFollow(user, `${entityType}:${entityId}`)
      .then((allowed) => { if (allowed) send(msg); })
      .catch((err) => logger.warn({ err, entityType, entityId }, 'Could not check a realtime event'));
  };
}

function broadcastPresence(tenantSlug: string, channel: string): void {
  hub.sendToChannel(tenantSlug, channel, {
    type: 'presence',
    channel,
    users: presence.list(tenantSlug, channel),
    collision: presence.hasCollision(tenantSlug, channel),
  });
}

export default async function wsRoutes(app: FastifyInstance) {
  realtimeBridge.attachHub(hub);

  app.get('/', { websocket: true }, (socket, request) => {
    let user: JwtPayload;
    const send = (msg: ServerMessage) => {
      const write = () => { if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg)); };
      if (!user?.directoryVersion) { write();return; }
      void assertDirectorySession(user).then(write,()=>socket.close(4401,'Directory session revoked'));
    };

    // Browsers cannot set headers on WebSocket, so accept ?token= as well as Authorization.
    const query = request.query as { token?: string };
    const header = request.headers.authorization;
    const token = query.token || (header?.startsWith('Bearer ') ? header.slice(7) : undefined);

    try {
      if (!token) throw new Error('missing token');
      user = app.jwt.verify<JwtPayload>(token);
      if (!user?.userId || !user?.tenantSlug) throw new Error('invalid token');
    } catch {
      send({ type: 'error', message: 'Unauthorized' });
      socket.close(4401, 'Unauthorized');
      return;
    }

    // The handler stays synchronous so no client message is missed; a revoked
    // session is detected a moment later and the socket is closed.
    void tokenRevocation.isAccessTokenRevoked(user).then((revoked) => {
      if (revoked) {
        send({ type: 'error', message: 'Unauthorized' });
        socket.close(4401, 'Unauthorized');
      }
    });

    const connectionId = randomUUID();
    const { tenantSlug, userId } = user;
    const channels = new Set<string>();
    const portal = isPortalUser(user);
    hub.add({ id: connectionId, tenantSlug, userId, send: portal ? portalFilter(user, send) : send });
    send({ type: 'connected', userId });

    const ensureSubscribed = (channel: string): boolean => {
      if (channels.has(channel)) return true;
      if (channels.size >= MAX_SUBSCRIPTIONS) {
        send({ type: 'error', message: 'subscription limit reached' });
        return false;
      }
      channels.add(channel);
      hub.subscribe(connectionId, channel);
      return true;
    };

    socket.on('message', async (raw: Buffer) => {
      if(user.directoryVersion) {try {await assertDirectorySession(user);} catch {socket.close(4401,'Directory session revoked');return;}}
      const parsed = parseClientMessage(raw.toString());
      if (!parsed.ok) {
        send({ type: 'error', message: parsed.error });
        return;
      }
      const msg = parsed.message;
      if (portal && (msg.type === 'subscribe' || msg.type === 'presence')) {
        const allowed = await mayFollow(user, msg.channel).catch(() => false);
        if (!allowed) {
          send({ type: 'error', message: 'Record not found' });
          return;
        }
        // Portal users are not announced as viewers.
        if (msg.type === 'presence') return;
      }
      switch (msg.type) {
        case 'ping':
          send({ type: 'pong' });
          break;
        case 'subscribe':
          if (ensureSubscribed(msg.channel)) send({ type: 'subscribed', channel: msg.channel });
          break;
        case 'unsubscribe':
          channels.delete(msg.channel);
          hub.unsubscribe(connectionId, msg.channel);
          presence.leave(tenantSlug, msg.channel, connectionId);
          send({ type: 'unsubscribed', channel: msg.channel });
          broadcastPresence(tenantSlug, msg.channel);
          break;
        case 'presence':
          if (!ensureSubscribed(msg.channel)) break;
          presence.set(tenantSlug, msg.channel, connectionId, userId, msg.state);
          broadcastPresence(tenantSlug, msg.channel);
          break;
      }
    });

    socket.on('close', () => {
      hub.remove(connectionId);
      for (const room of presence.removeConnection(connectionId)) {
        broadcastPresence(room.tenantSlug, room.channel);
      }
    });
  });
}
