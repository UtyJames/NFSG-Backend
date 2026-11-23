/**
 * Phone helpers for matching mobile users against legacy farmer records.
 * Legacy records store numbers in several formats (080..., +23480..., 23480..., 80...),
 * so lookups query every equivalent representation (all hit the phoneNumber index).
 */
export interface NormalizedPhone {
  e164: string;
  national: string;
  candidates: string[];
}

export function normalizePhone(input: string, countryCode = '+234'): NormalizedPhone | null {
  const cc = (countryCode || '+234').replace(/[^\d]/g, '');
  let digits = (input || '').replace(/[^\d]/g, '');
  if (!digits) return null;

  if (cc === '234') {
    if (digits.startsWith('234')) digits = digits.slice(3);
    if (digits.startsWith('0')) digits = digits.slice(1);
    if (!/^[789][01]\d{8}$/.test(digits)) return null;
    return {
      e164: `+234${digits}`,
      national: digits,
      candidates: [`0${digits}`, `+234${digits}`, `234${digits}`, digits, `+2340${digits}`, `2340${digits}`],
    };
  }

  if (digits.startsWith(cc)) digits = digits.slice(cc.length);
  digits = digits.replace(/^0+/, '');
  if (digits.length < 6 || digits.length > 13) return null;
  return {
    e164: `+${cc}${digits}`,
    national: digits,
    candidates: [`+${cc}${digits}`, `${cc}${digits}`, `0${digits}`, digits],
  };
}

export function maskEmail(email?: string | null): string | null {
  if (!email || !email.includes('@')) return null;
  const [user, domain] = email.split('@');
  const [host, ...tld] = domain.split('.');
  const u = user.length <= 2 ? `${user[0]}*` : `${user.slice(0, 2)}${'*'.repeat(Math.min(6, user.length - 2))}`;
  const h = host.length <= 1 ? '*' : `${host[0]}${'*'.repeat(Math.min(5, host.length - 1))}`;
  return `${u}@${h}${tld.length ? '.' + tld.join('.') : ''}`;
}

export function maskPhone(phone?: string | null): string | null {
  if (!phone) return null;
  const d = phone.replace(/[^\d]/g, '');
  if (d.length < 6) return '***';
  return `${d.slice(0, 4)}****${d.slice(-3)}`;
}

/** Best-effort parse of legacy free-text farm sizes ("2", "2.5 ha", "3 hectares", "1-5") into hectares. */
export function parseFarmSizeHa(value?: string | null): number | null {
  if (!value) return null;
  const m = value.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  if (!isFinite(n) || n <= 0) return null;
  if (/acre/i.test(value)) return +(n * 0.404686).toFixed(3);
  return n;
}
