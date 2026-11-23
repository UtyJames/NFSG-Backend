import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'crypto';
import * as dns from 'node:dns';
import * as https from 'node:https';

export interface IceServerEntry {
  urls: string | string[];
  username?: string;
  credential?: string;
}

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

@Injectable()
export class IceServerService {
  private readonly logger = new Logger(IceServerService.name);
  private cachedTwilio: { expiresAt: number; servers: IceServerEntry[]; ttl: number } | null = null;

  constructor(private config: ConfigService) {}

  private defaultStunServers(): IceServerEntry[] {
    const custom = (this.config.get<string>('WEBRTC_STUN_URLS') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const urls = custom.length
      ? custom
      : ['stun:stun.l.google.com:19302', 'stun:global.stun.twilio.com:3478'];
    return [{ urls }];
  }

  private envTurnServers(): { servers: IceServerEntry[]; ttlSeconds: number } | null {
    const rawUrls = (this.config.get<string>('WEBRTC_TURN_URLS') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!rawUrls.length) return null;

    const sharedSecret = this.config.get<string>('WEBRTC_TURN_SHARED_SECRET')?.trim();
    if (sharedSecret) {
      const ttl = Number(this.config.get<string>('WEBRTC_TURN_TTL_SECONDS') || 3600);
      const unixExpiry = Math.floor(Date.now() / 1000) + ttl;
      const username = `${unixExpiry}:nfsg`;
      const credential = createHmac('sha1', sharedSecret).update(username).digest('base64');
      return { servers: [{ urls: rawUrls, username, credential }], ttlSeconds: ttl };
    }

    const username = this.config.get<string>('WEBRTC_TURN_USERNAME')?.trim();
    const credential = this.config.get<string>('WEBRTC_TURN_CREDENTIAL')?.trim();
    return {
      servers: [{ urls: rawUrls, ...(username ? { username } : {}), ...(credential ? { credential } : {}) }],
      ttlSeconds: 3600,
    };
  }

  private async fetchTwilioNtsTokens(): Promise<{ servers: IceServerEntry[]; ttl: number } | null> {
    const sid = this.config.get<string>('TWILIO_ACCOUNT_SID')?.trim();
    const authToken = this.config.get<string>('TWILIO_AUTH_TOKEN')?.trim();
    const keySid = this.config.get<string>('TWILIO_API_KEY_SID')?.trim();
    const keySecret = this.config.get<string>('TWILIO_API_KEY_SECRET')?.trim();
    if (!sid || (!authToken && !(keySid && keySecret))) return null;

    if (this.cachedTwilio && this.cachedTwilio.expiresAt > Date.now()) {
      return { servers: this.cachedTwilio.servers, ttl: this.cachedTwilio.ttl };
    }

    const authHeader = `Basic ${Buffer.from(authToken ? `${sid}:${authToken}` : `${keySid}:${keySecret}`).toString('base64')}`;
    const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Tokens.json`;
    const body = 'Ttl=3600';

    const parsePayload = (data: any) => {
      const list = Array.isArray(data?.ice_servers) ? data.ice_servers : [];
      const servers: IceServerEntry[] = list
        .filter((s: any) => s?.url || s?.urls)
        .map((s: any) => ({
          urls: s.urls || s.url,
          ...(s.username ? { username: s.username } : {}),
          ...(s.credential ? { credential: s.credential } : {}),
        }));
      const ttl = Number(data?.ttl) || 3600;
      if (servers.length) {
        this.cachedTwilio = {
          servers,
          ttl,
          expiresAt: Date.now() + Math.min(30 * 60_000, Math.floor(ttl * 500)),
        };
      }
      return servers.length ? { servers, ttl } : null;
    };

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) {
        this.logger.warn(`Twilio NTS returned HTTP ${res.status}`);
        return null;
      }
      return parsePayload(await res.json());
    } catch {
      try {
        const jsonData = await new Promise<any>((resolve, reject) => {
          const req = https.request(
            url,
            {
              method: 'POST',
              family: 4,
              lookup: ipv4LookupFallback as NonNullable<https.RequestOptions['lookup']>,
              headers: { Authorization: authHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
              timeout: 5000,
            },
            (res) => {
              let raw = '';
              res.on('data', (chunk) => (raw += chunk));
              res.on('end', () => {
                if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
                  return reject(new Error(`HTTP ${res.statusCode}`));
                }
                try {
                  resolve(raw ? JSON.parse(raw) : null);
                } catch {
                  resolve(null);
                }
              });
            },
          );
          req.on('error', reject);
          req.write(body);
          req.end();
        });
        return parsePayload(jsonData);
      } catch (err) {
        this.logger.warn(`Twilio NTS lookup skipped: ${(err as Error).message}`);
        return null;
      }
    }
  }

  async getIceServers() {
    const envTurn = this.envTurnServers();
    if (envTurn) {
      const iceServers = [...this.defaultStunServers(), ...envTurn.servers];
      return {
        iceServers,
        ttlSeconds: envTurn.ttlSeconds,
        hasTurn: true,
        provider: 'custom-turn',
      };
    }

    const twilio = await this.fetchTwilioNtsTokens();
    if (twilio) {
      const hasTurn = twilio.servers.some((s) =>
        (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) => /^turns?:/i.test(u)),
      );
      return {
        iceServers: twilio.servers,
        ttlSeconds: twilio.ttl,
        hasTurn,
        provider: 'twilio-nts',
      };
    }

    return {
      iceServers: this.defaultStunServers(),
      ttlSeconds: 3600,
      hasTurn: false,
      provider: 'stun-fallback',
    };
  }
}
