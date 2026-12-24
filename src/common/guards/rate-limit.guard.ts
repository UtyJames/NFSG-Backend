import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

export interface RateLimitRule {
  max: number;
  windowSeconds: number;
  keyPrefix?: string;
}

export const RATE_LIMIT_KEY = 'nfsgRateLimit';

export const RateLimit = (max: number, windowSeconds: number, keyPrefix?: string) =>
  SetMetadata(RATE_LIMIT_KEY, { max, windowSeconds, keyPrefix } satisfies RateLimitRule);

/**
 * Lightweight, memory-bounded sliding-window rate limiter for public auth,
 * OTP, registration, and status lookup routes.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private static readonly buckets = new Map<string, number[]>();

  constructor(private readonly reflector: Reflector) {}

  static resetAll() {
    RateLimitGuard.buckets.clear();
  }

  static checkBucket(key: string, max: number, windowMs: number, now = Date.now()): { allowed: boolean; retryAfter: number } {
    const existing = RateLimitGuard.buckets.get(key) || [];
    const active = existing.filter((ts) => now - ts < windowMs);
    if (active.length >= max) {
      const oldest = active[0] ?? now;
      const retryAfter = Math.max(1, Math.ceil((windowMs - (now - oldest)) / 1000));
      RateLimitGuard.buckets.set(key, active);
      return { allowed: false, retryAfter };
    }
    active.push(now);
    RateLimitGuard.buckets.set(key, active);
    if (RateLimitGuard.buckets.size > 50_000) {
      RateLimitGuard.buckets.clear();
    }
    return { allowed: true, retryAfter: 0 };
  }

  canActivate(context: ExecutionContext): boolean {
    const rule = this.reflector.getAllAndOverride<RateLimitRule>(RATE_LIMIT_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!rule) return true;

    const req = context.switchToHttp().getRequest();
    const xff = typeof req.headers?.['x-forwarded-for'] === 'string' ? req.headers['x-forwarded-for'] : '';
    const ip = xff.split(',')[0].trim() || req.ip || 'unknown';
    const prefix = rule.keyPrefix || `${req.method}:${req.route?.path || req.url}`;
    const key = `${prefix}:${ip}`;

    const result = RateLimitGuard.checkBucket(key, rule.max, rule.windowSeconds * 1000);
    if (!result.allowed) {
      throw new HttpException(
        {
          message: 'Too many requests. Please wait a few minutes and try again.',
          code: 'RATE_LIMITED',
          retryAfter: result.retryAfter,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}
