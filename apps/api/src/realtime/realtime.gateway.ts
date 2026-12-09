import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { ActivityAction } from '@prisma/client';
import { isUUID } from 'class-validator';
import type { Server as HttpServer } from 'node:http';
import { Client } from 'pg';
import { Server, Socket } from 'socket.io';
import { AuthService } from '../auth/auth.service';
import { verified } from '../organizations/organization-scope';
import { PrismaService } from '../prisma.service';

type Scope = { orgId: string; projectId?: string };
type SocketData = {
  userId: string;
  sessionId: string;
  expiresAt: number;
  scope?: Scope;
};
type SubscriptionReply = { ok: true } | { ok: false; code: 'FORBIDDEN' | 'INVALID' | 'UNAVAILABLE' };
type Incoming = {
  subscribe: (payload: unknown, reply?: (result: SubscriptionReply) => void) => void;
};
type Outgoing = {
  'project:changed': (event: ProjectSignal) => void;
  'notifications:changed': (event: { orgId: string }) => void;
  'access:revoked': (event: { orgId: string }) => void;
  'session:ended': (event: { reason: 'expired' | 'revoked' }) => void;
};
type RealtimeSocket = Socket<Incoming, Outgoing, Record<never, never>, SocketData>;
type ProjectSignal = {
  kind: 'project'; orgId: string; projectId: string; action: ActivityAction; resourceId: string;
};
type Signal = ProjectSignal
  | { kind: 'notification' | 'membership'; orgId: string; userId: string }
  | { kind: 'session'; sessionId: string };

const channel = 'taskflow_realtime';
const projectRoom = (orgId: string, projectId: string) => `project:${orgId}:${projectId}`;
const notificationRoom = (orgId: string, userId: string) => `notifications:${orgId}:${userId}`;
const sessionRoom = (sessionId: string) => `session:${sessionId}`;

function readScope(payload: unknown): Scope | undefined {
  if (!payload || typeof payload !== 'object') return;
  const { orgId, projectId } = payload as Record<string, unknown>;
  if (typeof orgId !== 'string' || !isUUID(orgId, '4')) return;
  if (projectId !== undefined && (typeof projectId !== 'string' || !isUUID(projectId, '4'))) return;
  return { orgId, projectId };
}

@Injectable()
export class RealtimeGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(RealtimeGateway.name);
  private io!: Server<Incoming, Outgoing, Record<never, never>, SocketData>;
  private listener?: Client;
  private retry?: NodeJS.Timeout;
  private ready = false;
  private stopping = false;

  constructor(
    private readonly http: HttpAdapterHost,
    private readonly config: ConfigService,
    private readonly auth: AuthService,
    private readonly db: PrismaService,
  ) {}

  async onApplicationBootstrap() {
    const origin = this.config.getOrThrow<string>('FRONTEND_ORIGIN');
    this.io = new Server(this.http.httpAdapter.getHttpServer() as HttpServer, {
      serveClient: false,
      transports: ['websocket'],
      allowRequest: (request, callback) => callback(null, !request.headers.origin || request.headers.origin === origin),
    });
    this.io.use(async (socket, next) => {
      if (!this.ready) return next(this.connectionError('UNAVAILABLE'));
      const token: unknown = socket.handshake.auth.token;
      if (typeof token !== 'string' || !token || token.length > 4096) {
        return next(this.connectionError('UNAUTHORIZED'));
      }
      try {
        const session = await this.auth.authenticateSession(token);
        socket.data = { userId: session.user.id, sessionId: session.sessionId, expiresAt: session.expiresAt };
        next(this.ready ? undefined : this.connectionError('UNAVAILABLE'));
      } catch (error) {
        next(this.connectionError(error instanceof UnauthorizedException ? 'UNAUTHORIZED' : 'UNAVAILABLE'));
      }
    });
    this.io.on('connection', (socket) => this.connected(socket));
    await this.listen();
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearTimeout(this.retry);
    this.io?.disconnectSockets(true);
    this.io?.engine.close();
    await this.listener?.end();
  }

  private connectionError(code: 'UNAVAILABLE' | 'UNAUTHORIZED') {
    return Object.assign(new Error(code === 'UNAUTHORIZED' ? 'Authentication required' : 'Realtime temporarily unavailable'), {
      data: { code },
    });
  }

  private connected(socket: RealtimeSocket) {
    void socket.join(sessionRoom(socket.data.sessionId));
    const expiry = setTimeout(() => this.endSession(socket, 'expired'), Math.max(0, socket.data.expiresAt - Date.now()));
    socket.on('disconnect', () => clearTimeout(expiry));
    let pending = false;
    socket.on('subscribe', (payload, reply) => {
      if (typeof reply !== 'function') return;
      const scope = readScope(payload);
      if (!scope) return reply({ ok: false, code: 'INVALID' });
      if (pending || !this.ready) return reply({ ok: false, code: 'UNAVAILABLE' });
      pending = true;
      void this.subscribe(socket, scope).then(reply).catch(() => {
        this.logger.warn('Could not authorize a realtime subscription');
        reply({ ok: false, code: 'UNAVAILABLE' });
      }).finally(() => { pending = false; });
    });
  }

  private async subscribe(socket: RealtimeSocket, scope: Scope): Promise<SubscriptionReply> {
    if (!await this.checkSession(socket)) return { ok: false, code: 'FORBIDDEN' };
    if (!await this.hasMembership(socket.data.userId, scope.orgId) ||
      (scope.projectId && !await this.projectExists(scope.orgId, scope.projectId))) {
      return { ok: false, code: 'FORBIDDEN' };
    }
    if (!socket.connected || !this.ready) return { ok: false, code: 'UNAVAILABLE' };
    await this.leaveScope(socket);
    socket.data.scope = scope;
    await socket.join(notificationRoom(scope.orgId, socket.data.userId));
    if (scope.projectId) await socket.join(projectRoom(scope.orgId, scope.projectId));
    // Check again so a revocation that committed during the room transition cannot leave a stale subscription.
    if (!await this.canReceive(socket, scope.orgId) ||
      (scope.projectId && !await this.projectExists(scope.orgId, scope.projectId))) {
      await this.leaveScope(socket);
      return { ok: false, code: 'FORBIDDEN' };
    }
    return { ok: true };
  }

  private async leaveScope(socket: RealtimeSocket) {
    const scope = socket.data.scope;
    if (!scope) return;
    socket.data.scope = undefined;
    await socket.leave(notificationRoom(scope.orgId, socket.data.userId));
    if (scope.projectId) await socket.leave(projectRoom(scope.orgId, scope.projectId));
  }

  private async listen() {
    if (this.stopping) return;
    const client = new Client({
      connectionString: this.config.get<string>('REALTIME_DATABASE_URL') || this.config.getOrThrow<string>('DATABASE_URL'),
      connectionTimeoutMillis: 5000,
      keepAlive: true,
    });
    this.listener = client;
    const lost = () => {
      if (this.stopping || this.listener !== client) return;
      this.listener = undefined;
      this.ready = false;
      this.io.disconnectSockets(true);
      this.logger.warn('Realtime database listener disconnected');
      void client.end().catch(() => undefined);
      this.retry = setTimeout(() => { void this.listen(); }, 2000);
    };
    client.on('error', lost);
    client.on('end', lost);
    client.on('notification', (message) => {
      if (!this.ready || this.listener !== client || message.channel !== channel || !message.payload) return;
      void this.receive(message.payload).catch(() =>
        this.logger.warn('Could not deliver a realtime change'));
    });
    try {
      await client.connect();
      await client.query('LISTEN taskflow_realtime');
      if (!this.stopping && this.listener === client) this.ready = true;
    } catch {
      lost();
    }
  }

  private async receive(payload: string) {
    await this.deliver(JSON.parse(payload) as Signal);
  }

  private roomMembers(room: string): RealtimeSocket[] {
    const sockets = this.io.sockets.sockets;
    return [...(this.io.sockets.adapter.rooms.get(room) ?? [])].flatMap((id) => {
      const socket = sockets.get(id);
      return socket ? [socket] : [];
    });
  }

  private async deliver(event: Signal) {
    if (event.kind === 'session') {
      for (const socket of this.roomMembers(sessionRoom(event.sessionId))) this.endSession(socket, 'revoked');
      return;
    }
    if (event.kind === 'membership') {
      await Promise.all(this.roomMembers(notificationRoom(event.orgId, event.userId)).map((socket) =>
        this.revokeScope(socket, event.orgId)));
      return;
    }
    if (event.kind === 'notification') {
      await Promise.all(this.roomMembers(notificationRoom(event.orgId, event.userId)).map(async (socket) => {
        if (await this.canReceive(socket, event.orgId)) socket.emit('notifications:changed', { orgId: event.orgId });
      }));
      return;
    }
    if (event.kind !== 'project') return;
    const deleted = event.action === ActivityAction.PROJECT_DELETED;
    if (!deleted && !await this.projectExists(event.orgId, event.projectId)) return;
    const room = projectRoom(event.orgId, event.projectId);
    await Promise.all(this.roomMembers(room).map(async (socket) => {
      if (!await this.canReceive(socket, event.orgId) || socket.data.scope?.projectId !== event.projectId) return;
      socket.emit('project:changed', event);
      if (deleted) await socket.leave(room);
    }));
  }

  private async canReceive(socket: RealtimeSocket, orgId: string) {
    if (socket.data.scope?.orgId !== orgId || !await this.checkSession(socket)) return false;
    if (!await this.hasMembership(socket.data.userId, orgId)) {
      await this.revokeScope(socket, orgId);
      return false;
    }
    return socket.connected && socket.data.scope?.orgId === orgId;
  }

  private async revokeScope(socket: RealtimeSocket, orgId: string) {
    if (socket.data.scope?.orgId !== orgId) return;
    await this.leaveScope(socket);
    socket.emit('access:revoked', { orgId });
  }

  private async checkSession(socket: RealtimeSocket) {
    if (socket.data.expiresAt <= Date.now()) {
      this.endSession(socket, 'expired');
      return false;
    }
    const session = await this.db.refreshSession.findFirst({
      where: { id: socket.data.sessionId, userId: socket.data.userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true },
    });
    if (!session) this.endSession(socket, 'revoked');
    return Boolean(session) && socket.connected;
  }

  private endSession(socket: RealtimeSocket, reason: 'expired' | 'revoked') {
    socket.emit('session:ended', { reason });
    socket.disconnect(true);
  }

  private hasMembership(userId: string, organizationId: string) {
    return this.db.organizationMember.findUnique({
      where: { organizationId_userId: { organizationId, userId }, user: verified },
      select: { userId: true },
    });
  }

  private projectExists(organizationId: string, projectId: string) {
    return this.db.project.findUnique({
      where: { organizationId_id: { organizationId, id: projectId } }, select: { id: true },
    });
  }
}
