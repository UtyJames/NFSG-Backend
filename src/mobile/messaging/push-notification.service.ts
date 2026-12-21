import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createSign } from 'crypto';
import * as dns from 'node:dns';
import * as https from 'node:https';
import { PrismaService } from '../../prisma/prisma.service';
import { RegisterPushTokenDto } from './messaging.dto';

const publicDnsResolver = new dns.Resolver();
publicDnsResolver.setServers(['1.1.1.1', '8.8.8.8']);

function ipv4LookupFallback(
  hostname: string,
  _opts: dns.LookupOptions,
  cb: (err: NodeJS.ErrnoException | null, address: string, family: number) => void,
) {
  dns.lookup(hostname, { family: 4 }, (err, address, family) => {
    if (!err && address) return cb(null, address, family || 4);
    publicDnsResolver.resolve4(hostname, (err2, addresses) => {
      if (err2 || !addresses?.length) return cb(err || err2, '', 4);
      cb(null, addresses[0], 4);
    });
  });
}

async function postJsonIpv4(
  url: string,
  payload: unknown,
  headers: Record<string, string>,
): Promise<{ ok: boolean; status: number; data: any }> {
  const body = JSON.stringify(payload);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
      signal: AbortSignal.timeout(6000),
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return new Promise((resolve, reject) => {
      const req = https.request(
        url,
        {
          method: 'POST',
          family: 4,
          lookup: ipv4LookupFallback as NonNullable<https.RequestOptions['lookup']>,
          headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(body)), ...headers },
          timeout: 6000,
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => {
            let data: any = null;
            try {
              data = raw ? JSON.parse(raw) : null;
            } catch {
              data = null;
            }
            const status = res.statusCode || 0;
            resolve({ ok: status >= 200 && status < 300, status, data });
          });
        },
      );
      req.on('error', reject);
      req.write(body);
      req.end();
    });
  }
}

@Injectable()
export class PushNotificationService {
  private readonly logger = new Logger(PushNotificationService.name);
  private fcmAccessToken: { token: string; expiresAt: number } | null = null;

  constructor(
    private prisma: PrismaService,
    private config: ConfigService,
  ) {}

  async registerToken(accountId: string, dto: RegisterPushTokenDto) {
    return this.prisma.mobileDeviceToken.upsert({
      where: { token: dto.token },
      update: {
        accountId,
        provider: dto.provider,
        platform: dto.platform,
        deviceName: dto.deviceName?.slice(0, 120) || null,
        lastSeenAt: new Date(),
      },
      create: {
        accountId,
        token: dto.token,
        provider: dto.provider,
        platform: dto.platform,
        deviceName: dto.deviceName?.slice(0, 120) || null,
      },
      select: { id: true, token: true, provider: true, platform: true, lastSeenAt: true },
    });
  }

  async unregisterToken(accountId: string, token: string) {
    await this.prisma.mobileDeviceToken.deleteMany({
      where: { accountId, token },
    });
    return { success: true };
  }

  private async getFcmBearerToken(): Promise<{ projectId: string; accessToken: string } | null> {
    const projectId = this.config.get<string>('FCM_PROJECT_ID')?.trim();
    const clientEmail = this.config.get<string>('FCM_CLIENT_EMAIL')?.trim();
    const rawKey = this.config.get<string>('FCM_PRIVATE_KEY')?.trim();
    if (!projectId || !clientEmail || !rawKey) return null;

    if (this.fcmAccessToken && this.fcmAccessToken.expiresAt > Date.now() + 60_000) {
      return { projectId, accessToken: this.fcmAccessToken.token };
    }

    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(
      JSON.stringify({
        iss: clientEmail,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3500,
      }),
    ).toString('base64url');

    const privateKey = rawKey.replace(/\\n/g, '\n');
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${claims}`);
    const signature = signer.sign(privateKey, 'base64url');
    const assertion = `${header}.${claims}.${signature}`;

    const form = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }).toString();

    try {
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { access_token?: string; expires_in?: number };
      if (!json.access_token) return null;
      this.fcmAccessToken = {
        token: json.access_token,
        expiresAt: Date.now() + (json.expires_in || 3600) * 1000,
      };
      return { projectId, accessToken: json.access_token };
    } catch {
      return null;
    }
  }

  async notifyAccount(
    accountId: string,
    payload: {
      title: string;
      body: string;
      channelId?: string;
      highPriority?: boolean;
      data: Record<string, string>;
    },
  ) {
    const tokens = await this.prisma.mobileDeviceToken.findMany({
      where: { accountId },
      select: { id: true, token: true, provider: true },
      take: 15,
    });
    if (!tokens.length) return;

    const expoTokens = tokens.filter((t) => t.provider === 'EXPO');
    const fcmTokens = tokens.filter((t) => t.provider === 'FCM');

    if (expoTokens.length) {
      try {
        const messages = expoTokens.map((t) => ({
          to: t.token,
          title: payload.title,
          body: payload.body,
          sound: 'default',
          priority: payload.highPriority ? 'high' : 'default',
          channelId: payload.channelId || 'nfsg_messages',
          data: payload.data,
        }));
        const res = await postJsonIpv4('https://exp.host/--/api/v2/push/send', messages, {
          Accept: 'application/json',
        });
        const tickets = Array.isArray(res.data?.data) ? res.data.data : [];
        const invalidTokens: string[] = [];
        tickets.forEach((ticket: any, idx: number) => {
          if (ticket?.status === 'error' && ticket?.details?.error === 'DeviceNotRegistered') {
            invalidTokens.push(expoTokens[idx].token);
          }
        });
        if (invalidTokens.length) {
          await this.prisma.mobileDeviceToken.deleteMany({ where: { token: { in: invalidTokens } } });
        }
      } catch (err) {
        this.logger.warn(`Expo push dispatch failed: ${(err as Error).message}`);
      }
    }

    if (fcmTokens.length) {
      const fcmAuth = await this.getFcmBearerToken();
      if (fcmAuth) {
        const invalidFcm: string[] = [];
        for (const t of fcmTokens) {
          try {
            const res = await postJsonIpv4(
              `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(fcmAuth.projectId)}/messages:send`,
              {
                message: {
                  token: t.token,
                  notification: { title: payload.title, body: payload.body },
                  data: payload.data,
                  android: {
                    priority: payload.highPriority ? 'HIGH' : 'NORMAL',
                    notification: {
                      channel_id: payload.channelId || 'nfsg_messages',
                      color: '#123C25',
                    },
                  },
                },
              },
              { Authorization: `Bearer ${fcmAuth.accessToken}` },
            );
            if (!res.ok && (res.status === 404 || JSON.stringify(res.data || {}).includes('UNREGISTERED'))) {
              invalidFcm.push(t.token);
            }
          } catch (err) {
            this.logger.warn(`FCM push dispatch failed: ${(err as Error).message}`);
          }
        }
        if (invalidFcm.length) {
          await this.prisma.mobileDeviceToken.deleteMany({ where: { token: { in: invalidFcm } } });
        }
      }
    }
  }
}
