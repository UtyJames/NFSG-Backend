/**
 * Generates a sequential-style registration ID.
 * Format: PREFIX/YEAR/XXXXXXXXXX (10-char alphanumeric, uppercase)
 * Much larger collision space than the old 6-digit numeric format.
 * The real uniqueness is enforced by the database @unique constraint,
 * and the service layer retries on collision (see farmers.service.ts).
 */
const ID_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars

export function generateId(prefix: string, year: number = new Date().getFullYear()): string {
  let rand = '';
  for (let i = 0; i < 10; i++) {
    rand += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  }
  return `${prefix}/${year}/${rand}`;
}

/**
 * Generates a short alphanumeric verification code (8 chars, uppercase).
 * Used for public status checks without exposing the full member ID.
 */
export function generateVerificationCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no ambiguous chars
  let code = '';
  for (let i = 0; i < 8; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

/**
 * Generates a supplier ID: NFSG-SUP/YEAR/XXXXXXXXXX
 */
export function generateSupplierId(year: number = new Date().getFullYear()): string {
  let rand = '';
  for (let i = 0; i < 10; i++) {
    rand += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  }
  return `NFSG-SUP/${year}/${rand}`;
}

/**
 * Generates a distributor ID: NFSG-DIST/YEAR/XXXXXXXXXX
 */
export function generateDistributorId(year: number = new Date().getFullYear()): string {
  let rand = '';
  for (let i = 0; i < 10; i++) {
    rand += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  }
  return `NFSG-DIST/${year}/${rand}`;
}

/**
 * Generates an LGA coordinator ID: NFSG-LGA/YEAR/XXXXXXXXXX
 */
export function generateLgaCoordinatorId(year: number = new Date().getFullYear()): string {
  let rand = '';
  for (let i = 0; i < 10; i++) {
    rand += ID_CHARS[Math.floor(Math.random() * ID_CHARS.length)];
  }
  return `NFSG-LGA/${year}/${rand}`;
}
