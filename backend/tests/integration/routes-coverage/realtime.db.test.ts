/**
 * The WebSocket endpoint with real tokens and a real database: who may connect,
 * what a portal user may follow, and presence.
 */
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance } from 'fastify';
import jwt from '@fastify/jwt';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { servicesAvailable, startStack, type Stack } from '../../helpers/stack.js';
import { createFactories, type Actor } from '../../helpers/factories.js';

vi.unmock('../../../src/config/redis.js');

type Message = Record<string, any>;

describe.skipIf(!servicesAvailable)('realtime endpoint', () => {
  let stack: Stack;
  let make: ReturnType<typeof createFactories>;
  let server: FastifyInstance;
  let address: string;
  let admin: Actor, agent: Actor, requester: Actor;
  let mine: string, theirs: string;
  let hub: (typeof import('../../../src/routes/ws.js'))['hub'];

  beforeAll(async () => {
    stack = await startStack('realtime');
    make = createFactories(stack);
    ({ admin } = await make.tenant('acme'));
    agent = await make.user(admin, 'agent');
    requester = await make.user(admin, 'requester');
    mine = (await make.issue(requester)).id;
    theirs = (await make.issue(agent)).id;

    const routes = await import('../../../src/routes/ws.js');
    hub = routes.hub;
    server = Fastify();
    await server.register(jwt, { secret: process.env.JWT_SECRET! });
    await server.register(websocket);
    await server.register(routes.default, { prefix: '/v1/ws' });
    address = (await server.listen({ port: 0, host: '127.0.0.1' })).replace('http', 'ws');
  }, 180_000);

  afterAll(async () => {
    await server?.close();
    await stack?.close();
  }, 60_000);

  async function connect(token: string | undefined, viaHeader = false) {
    const received: Message[] = [];
    let closeCode: number | undefined;
    const url = token && !viaHeader ? `${address}/v1/ws?token=${token}` : `${address}/v1/ws`;
    // Node's WebSocket accepts request headers, which the DOM type does not describe.
    const socket = new (WebSocket as unknown as new (url: string, init?: object) => WebSocket)(
      url,
      viaHeader ? { headers: { authorization: `Bearer ${token}` } } : undefined
    );
    socket.addEventListener('message', (event) => received.push(JSON.parse(String(event.data))));
    socket.addEventListener('close', (event) => (closeCode = event.code));
    await vi.waitFor(() => expect(socket.readyState).not.toBe(WebSocket.CONNECTING));
    let read = 0;
    const next = async () => {
      await vi.waitFor(() => expect(received.length).toBeGreaterThan(read));
      return received[read++];
    };
    const send = (message: unknown) => socket.send(typeof message === 'string' ? message : JSON.stringify(message));
    return { socket, received, next, send, closeCode: () => closeCode };
  }

  it('closes a connection that has no valid token', async () => {
    for (const token of [undefined, 'not-a-token', server.jwt.sign({ nothing: true } as never)]) {
      const client = await connect(token);
      await vi.waitFor(() => expect(client.closeCode()).toBe(4401));
    }
  });

  it('lets staff subscribe, see presence and receive events until they leave', async () => {
    const channel = `issue:${theirs}`;
    const first = await connect(agent.token);
    expect(await first.next()).toEqual({ type: 'connected', userId: agent.id });
    first.send({ type: 'ping' });
    expect(await first.next()).toEqual({ type: 'pong' });
    first.send('not json');
    expect(await first.next()).toMatchObject({ type: 'error', message: 'invalid JSON' });
    first.send({ type: 'subscribe', channel: 'secrets:1' });
    expect(await first.next()).toMatchObject({ type: 'error', message: 'invalid channel' });

    first.send({ type: 'subscribe', channel });
    expect(await first.next()).toEqual({ type: 'subscribed', channel });
    first.send({ type: 'presence', channel, state: 'editing' });
    expect(await first.next()).toMatchObject({ type: 'presence', channel, collision: false });

    const second = await connect(admin.token, true);
    await second.next();
    second.send({ type: 'presence', channel, state: 'editing' });
    expect(await first.next()).toMatchObject({ type: 'presence', collision: true });

    second.socket.close();
    expect(await first.next()).toMatchObject({ type: 'presence', collision: false });

    first.send({ type: 'unsubscribe', channel });
    expect(await first.next()).toEqual({ type: 'unsubscribed', channel });
    first.socket.close();
  });

  it('limits how much one connection may follow', async () => {
    const client = await connect(agent.token);
    await client.next();
    for (let n = 0; n <= 100; n++) {
      client.send({ type: 'subscribe', channel: `issue:00000000-0000-4000-8000-${String(n).padStart(12, '0')}` });
    }
    await vi.waitFor(() =>
      expect(client.received).toContainEqual({ type: 'error', message: 'subscription limit reached' })
    );
    client.socket.close();
  });

  it('keeps a portal user to their own records', async () => {
    const client = await connect(requester.token);
    await client.next();
    client.send({ type: 'subscribe', channel: `issue:${theirs}` });
    expect(await client.next()).toEqual({ type: 'error', message: 'Record not found' });
    client.send({ type: 'presence', channel: `issue:${theirs}`, state: 'viewing' });
    expect(await client.next()).toEqual({ type: 'error', message: 'Record not found' });
    // Who else is looking at a record is not shared with the portal.
    client.send({ type: 'presence', channel: `issue:${mine}`, state: 'viewing' });
    client.send({ type: 'subscribe', channel: `issue:${mine}` });
    expect(await client.next()).toEqual({ type: 'subscribed', channel: `issue:${mine}` });

    const event = (entityId: string) =>
      ({ type: 'event', event: { entityType: 'issue', entityId, action: 'updated' } }) as never;
    hub.sendToChannel('acme', `issue:${mine}`, { type: 'presence', channel: `issue:${mine}`, users: [] } as never);
    hub.sendToChannel('acme', `issue:${mine}`, event(theirs));
    hub.sendToChannel('acme', `issue:${mine}`, event(mine));
    expect(await client.next()).toMatchObject({ type: 'event', event: { entityId: mine } });
    expect(client.received.filter((message) => message.type === 'event')).toHaveLength(1);
    client.socket.close();
  });

  it('closes a session that has been signed out', async () => {
    const session = await make.login('acme', agent.email);
    await make.ok(session, 'POST', '/auth/logout', {});
    const client = await connect(session.token);
    await vi.waitFor(() => expect(client.closeCode()).toBe(4401));
  });
});
