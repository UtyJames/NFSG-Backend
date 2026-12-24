import { Logger, OnModuleInit } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthedMobileAccount, authoritativeRole, effectiveStatus, mobileAccountInclude } from '../common/mobile-auth.guard';
import { MobileTokenService } from '../common/mobile-token.service';
import { MessagingPermissionService } from './messaging-permission.service';
import { MessagingService } from './messaging.service';

import { buildAllowedOrigins, isAllowedOrigin } from '../../main';

@WebSocketGateway({
  namespace: '/messaging',
  cors: {
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      callback(null, isAllowedOrigin(origin, buildAllowedOrigins()));
    },
    credentials: true,
  },
})
export class MessagingGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleInit {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(MessagingGateway.name);

  constructor(
    private tokens: MobileTokenService,
    private prisma: PrismaService,
    private messaging: MessagingService,
    private permissions: MessagingPermissionService,
  ) {}

  onModuleInit() {
    this.messaging.registerBroadcaster({
      emitToAccount: (accountId: string, event: string, payload: unknown) => {
        if (!this.server) return;
        this.server.to(`account:${accountId}`).emit(event, payload);
      },
    });
  }

  private extractToken(client: Socket): string | null {
    const authToken = client.handshake?.auth?.token;
    if (typeof authToken === 'string' && authToken.trim()) {
      return authToken.trim().replace(/^Bearer\s+/i, '');
    }
    const header = client.handshake?.headers?.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      return header.slice(7).trim();
    }
    const queryToken = client.handshake?.query?.token;
    if (typeof queryToken === 'string' && queryToken.trim()) {
      return queryToken.trim();
    }
    return null;
  }

  private async resolveAuthedAccount(client: Socket): Promise<AuthedMobileAccount | null> {
    const accountId = client.data?.accountId as string | undefined;
    if (!accountId) return null;
    const acc = await this.prisma.mobileAccount.findUnique({
      where: { id: accountId },
      include: mobileAccountInclude,
    });
    if (!acc || acc.status === 'SUSPENDED') return null;
    return acc;
  }

  async handleConnection(client: Socket) {
    try {
      const token = this.extractToken(client);
      if (!token) {
        client.emit('auth:error', { message: 'Authentication required' });
        client.disconnect(true);
        return;
      }

      const payload = this.tokens.verify<{ sub: string }>(token, 'mobile_access');
      let account = await this.prisma.mobileAccount.findUnique({
        where: { id: payload.sub },
        include: mobileAccountInclude,
      });
      if (!account || account.status === 'SUSPENDED') {
        client.emit('auth:error', { message: 'Account unavailable' });
        client.disconnect(true);
        return;
      }

      const role = authoritativeRole(account);
      const status = effectiveStatus({ ...account, role });
      if (status !== account.status || role !== account.role) {
        account = await this.prisma.mobileAccount.update({
          where: { id: account.id },
          data: { role, status },
          include: mobileAccountInclude,
        });
      }

      if (account.status === 'SUSPENDED' || account.status === 'DELETED') {
        client.emit('auth:error', { message: 'Account unavailable' });
        client.disconnect(true);
        return;
      }

      client.data.accountId = account.id;
      await client.join(`account:${account.id}`);
      const convIds = await this.messaging.markSocketConnected(account.id, client.id);
      for (const cid of convIds) {
        await client.join(`conversation:${cid}`);
      }
      client.emit('connection:ready', { accountId: account.id, connectedAt: new Date().toISOString() });
    } catch (err) {
      this.logger.warn(`Rejected WS connection: ${(err as Error).message}`);
      client.emit('auth:error', { message: 'Invalid or expired session token' });
      client.disconnect(true);
    }
  }

  async handleDisconnect(client: Socket) {
    const accountId = client.data?.accountId as string | undefined;
    if (accountId) {
      await this.messaging.markSocketDisconnected(accountId, client.id);
    }
  }

  @SubscribeMessage('conversation:join')
  async onJoin(@ConnectedSocket() client: Socket, @MessageBody() body: { conversationId: string }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.conversationId) return { ok: false, error: 'Unauthorized' };
    try {
      await this.permissions.assertParticipant(account.id, body.conversationId);
      await client.join(`conversation:${body.conversationId}`);
      await this.messaging.markDelivered(account, body.conversationId);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @SubscribeMessage('conversation:typing')
  async onTyping(@ConnectedSocket() client: Socket, @MessageBody() body: { conversationId: string; typing: boolean }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.conversationId) return;
    try {
      const part = await this.permissions.assertParticipant(account.id, body.conversationId);
      for (const p of part.conversation.participants) {
        if (p.accountId !== account.id) {
          this.server.to(`account:${p.accountId}`).emit('conversation:typing', {
            conversationId: body.conversationId,
            accountId: account.id,
            typing: !!body.typing,
          });
        }
      }
    } catch {
      // ignore unauthorized typing signals
    }
  }

  @SubscribeMessage('message:send')
  async onSendMessage(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    body: {
      conversationId: string;
      kind?: 'TEXT' | 'IMAGE' | 'DOCUMENT' | 'VOICE_NOTE' | 'CONTACT_CARD';
      body?: string;
      attachmentId?: string;
      clientId?: string;
      sharedContact?: {
        entityType: 'FARMER' | 'WARD_AGENT' | 'LGA_COORDINATOR' | 'SUPPLIER' | 'DISTRIBUTOR' | 'ADMIN';
        entityId: string;
      };
    },
  ) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.conversationId) return { ok: false, error: 'Unauthorized' };
    try {
      const res = await this.messaging.sendMessage(account, body.conversationId, body);
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @SubscribeMessage('message:delivered')
  async onDelivered(@ConnectedSocket() client: Socket, @MessageBody() body: { conversationId: string }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.conversationId) return { ok: false };
    try {
      return { ok: true, ...(await this.messaging.markDelivered(account, body.conversationId)) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @SubscribeMessage('conversation:read')
  async onRead(@ConnectedSocket() client: Socket, @MessageBody() body: { conversationId: string }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.conversationId) return { ok: false };
    try {
      return { ok: true, ...(await this.messaging.markRead(account, body.conversationId)) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @SubscribeMessage('sync:catchup')
  async onSyncCatchup(@ConnectedSocket() client: Socket, @MessageBody() body: { since: string }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account) return { ok: false, messages: [] };
    try {
      const res = await this.messaging.syncCatchup(account, body?.since || new Date(0).toISOString());
      return { ok: true, ...res };
    } catch {
      return { ok: false, messages: [] };
    }
  }

  @SubscribeMessage('call:offer')
  async onCallOffer(@ConnectedSocket() client: Socket, @MessageBody() body: { callId: string; sdp: any }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.callId) return { ok: false };
    try {
      const { peerAccountId } = await this.messaging.assertCallPeer(account.id, body.callId);
      this.server.to(`account:${peerAccountId}`).emit('call:offer', {
        callId: body.callId,
        fromAccountId: account.id,
        sdp: body.sdp,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @SubscribeMessage('call:answer')
  async onCallAnswer(@ConnectedSocket() client: Socket, @MessageBody() body: { callId: string; sdp: any }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.callId) return { ok: false };
    try {
      const { peerAccountId } = await this.messaging.assertCallPeer(account.id, body.callId);
      this.server.to(`account:${peerAccountId}`).emit('call:answer', {
        callId: body.callId,
        fromAccountId: account.id,
        sdp: body.sdp,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @SubscribeMessage('call:ice-candidate')
  async onIceCandidate(@ConnectedSocket() client: Socket, @MessageBody() body: { callId: string; candidate: any }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.callId) return { ok: false };
    try {
      const { peerAccountId } = await this.messaging.assertCallPeer(account.id, body.callId);
      this.server.to(`account:${peerAccountId}`).emit('call:ice-candidate', {
        callId: body.callId,
        fromAccountId: account.id,
        candidate: body.candidate,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @SubscribeMessage('call:accept')
  async onCallAccept(@ConnectedSocket() client: Socket, @MessageBody() body: { callId: string }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.callId) return { ok: false };
    try {
      return { ok: true, ...(await this.messaging.acceptCall(account, body.callId)) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @SubscribeMessage('call:reject')
  async onCallReject(@ConnectedSocket() client: Socket, @MessageBody() body: { callId: string }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.callId) return { ok: false };
    try {
      return { ok: true, ...(await this.messaging.rejectCall(account, body.callId)) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }

  @SubscribeMessage('call:end')
  async onCallEnd(@ConnectedSocket() client: Socket, @MessageBody() body: { callId: string; reason?: string }) {
    const account = await this.resolveAuthedAccount(client);
    if (!account || !body?.callId) return { ok: false };
    try {
      return { ok: true, ...(await this.messaging.endCall(account, body.callId, body.reason)) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }
}
