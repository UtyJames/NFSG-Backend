# Mobile Authentication & Onboarding (FEATURE 01)

Existing NFSG users authenticate with a phone number or email, prove control of
that contact with a one-time code, and are then routed by the role and status
stored in the NFSG database. Users with no matching record are sent to the
account-not-found screen, which is the entry point to account creation
(FEATURE 02).

The mobile client never supplies or chooses a role.

---

## 1. Flow

```
Welcome (phone | email)
   │
   ├─ POST /mobile/auth/lookup          neutral challenge + lookup token
   │      (NO database lookup, NO existence hint)
   │
   ├─ POST /mobile/auth/otp/request     6-digit code by SMS or email
   │
   ├─ POST /mobile/auth/otp/verify      verify code -> resolve account -> tokens + session
   │      │
   │      ├─ existing record + complete onboarding  -> dashboard
   │      ├─ existing record + missing requirements -> role onboarding
   │      ├─ no matching record                     -> account-not-found -> Create Account
   │      ├─ pending approval                       -> pending-approval screen
   │      └─ suspended / declined                   -> status screen (no dashboard)
   │
   └─ GET  /mobile/me                   refresh session, onboarding state, live role/status
```

### 1.1 Neutral lookup

`POST /mobile/auth/lookup`

```json
{ "mode": "PHONE", "phoneNumber": "08031234567", "countryCode": "+234" }
{ "mode": "EMAIL", "email": "person@example.com" }
```

Response (identical for every valid contact):

```json
{
  "mode": "PHONE",
  "identifier": "+2348031234567",
  "lookupToken": "<15-minute signed token>",
  "delivery": {
    "channel": "EMAIL",
    "requiresEmail": true,
    "maskedPhone": "+23480****4567",
    "maskedEmail": null
  },
  "message": "Verify this contact to continue. For your security, NFSG does not reveal whether an account exists until verification is complete."
}
```

The endpoint deliberately performs **no database query**. There is no
`result`, `email.onRecord`, `canUseOtherEmail`, name, member ID, role, or
status in the response. This removes the account-enumeration leak in the
previous implementation.

`requiresEmail` is true only for phone mode when SMS is not configured; the
code is then sent to an email supplied by the caller (never to an email looked
up from the NFSG database).

### 1.2 OTP request

`POST /mobile/auth/otp/request`

```json
{ "lookupToken": "...", "email": "person@example.com" }
```

- `email` is required in phone mode when SMS delivery is disabled.
- In email mode the code always goes to the identifier that was just entered.
- With SMS enabled (`SMS_ENABLED=true`), phone mode sends the code by SMS to
  the phone itself.
- The response includes `challengeId`, `deliveryChannel`, masked destination,
  `expiresIn`, `resendIn`, and (non-production only) `devCode` when
  `MOBILE_OTP_DEV_ECHO` is enabled.

### 1.3 OTP verification

`POST /mobile/auth/otp/verify`

```json
{ "challengeId": "...", "code": "123456" }
```

Returns access/refresh tokens, the session payload, and `accountNotFound`.

`accountNotFound` is `true` only when verification succeeded and no existing
NFSG source record could be linked. It is revealed **after** OTP verification,
never by lookup, so it cannot be used for enumeration.

An SMS-verified phone may only claim a source record that belongs to that
phone. Email fallback proves the email, not the phone, so it may only unlock a
record whose registered email matches. A phone already present on an NFSG
record is never claimed for a different email-only caller.

### 1.4 Session and onboarding

`GET /mobile/me` returns the current session, and `GET /mobile/me/onboarding`
returns `{ role, status, onboardingCompletedAt, required, complete, completion, missing, checklist }`.
Role and status are re-derived from the linked source record on every guarded request.

```json
{
  "account": {
    "role": "WARD_AGENT",
    "status": "ACTIVE",
    "onboardingRequired": true,
    "hasLinkedRecord": true,
    "registrationRequired": false
  },
  "onboarding": {
    "required": true,
    "complete": false,
    "completion": 83,
    "missing": ["Voter ID (VIN)"],
    "checklist": [
      { "key": "fullName", "label": "Full name", "complete": true },
      { "key": "vin", "label": "Voter ID (VIN)", "complete": false }
    ]
  }
}
```

`POST /mobile/me/onboarding/complete` saves partial progress. The
`onboardingCompletedAt` flag is set **only** when every mandatory requirement
for the account's role is satisfied; otherwise it is cleared. Partial data is
still persisted so the user can continue later.

`MobileAuthGuard` enforces this server-side: any operational/dashboard route
without `@AllowIncompleteOnboarding()` returns `HTTP 403` with
`{ code: "ONBOARDING_INCOMPLETE", missing: [...] }` until `evaluateOnboarding`
passes completely.

For phone-only website farmer registrations (where no email was stored at web
registration), `POST /mobile/me/claim` accepts two-factor proof (`phoneNumber` +
matching `nin`/`vin`/`idNumber`/`memberId`) after email OTP verification.

---

## 2. Role derivation

Roles come exclusively from the linked NFSG record, in this precedence:

1. `AdminUser` → `SUPER_ADMIN` or `STAFF`
2. `LgaCoordinator` → `LGA_COORDINATOR`
3. `WardAgent` → `WARD_AGENT`
4. `Supplier` → `SUPPLIER`
5. `Distributor` → `DISTRIBUTOR`
6. `Farmer` → `FARMER`

`effectiveStatus` enforces approval rules:

| Role | Active when |
| --- | --- |
| Staff / Super Admin | linked `AdminUser` exists |
| Ward Agent | source record `APPROVED` **and** ward **and** LGA jurisdiction assigned |
| LGA Coordinator | source record `APPROVED` **and** LGA jurisdiction assigned |
| Supplier / Distributor | source record `APPROVED` |
| Farmer | not `DECLINED` |

A suspended `MobileAccount`, or a declined farmer, is restricted and is routed
to the pending/status screen. Pending accounts are blocked by the guard from
all operational mobile endpoints.

---

## 3. Role-specific onboarding checklists

Checklists are defined in `src/mobile/auth/onboarding.ts`. A requirement is
complete when the corresponding value already exists on the linked database
record or has been added through onboarding — existing registrations are never
asked to re-enter information they already supplied.

| Role | Mandatory requirements |
| --- | --- |
| Farmer | Existing farmer registration, profile photo, full name, gender, date of birth, state, LGA, ward, commodity, farm size, NIN or VIN, verified contact |
| Ward Agent | Existing registration, profile photo, full name, phone, email, NIN, VIN, appointment slip reference, state, LGA jurisdiction, ward assignment, recommended by, verified contact |
| LGA Coordinator | Existing registration, profile photo, full name, phone, email, NIN, VIN, appointment slip reference, state, LGA jurisdiction, recommended by, verified contact |
| Supplier | Existing registration, profile photo, representative name, phone, email, NIN, company name, RC number, regulatory body and registration number, tax number, inputs supplied, address, FISS certificate, verified contact |
| Distributor | Existing registration, profile photo, contact name, phone, email, company name, RC number, state, LGA covered, store address, NAIDA certificate, verified contact |
| Staff / Super Admin | Administrative account, profile photo, full name, official email, username, verified contact |

There is no universal checklist. An account with no linked record can never be
onboarding-complete.

---

## 4. Routing rules (mobile)

`resolveHomeRoute` in `src/store/authStore.ts` is the single source of truth:

| Session state | Destination |
| --- | --- |
| `status = PENDING_APPROVAL` or `SUSPENDED` | `/(onboarding)/pending-approval` |
| Farmer `CLAIM_REQUIRED` / `ASSISTANCE_REQUESTED` | `/(onboarding)/claim-record` |
| `registrationRequired` / no linked record | `/(onboarding)/account-not-found` |
| `onboardingRequired` | `/(onboarding)/role-onboarding` |
| Complete, role-specific | Farmer dashboard, agent/LGA/partner/admin dashboard |

`account-not-found` offers **Create Account** (→ FEATURE 02 farmer
registration) and **I Already Have an NFSG Record** (→ claim flow). The route
coordinator allows movement between these record-choice screens without
bouncing back.

---

## 5. Security controls

| Control | Implementation |
| --- | --- |
| No enumeration | `/lookup` performs no DB query and returns identical data for every valid contact |
| OTP storage | HMAC-SHA256 of `challengeId:code` with a server-side pepper; plaintext codes are never stored |
| OTP lifetime | 10 minutes |
| Resend cooldown | 60 seconds, maximum 5 sends per hour per challenge |
| Attempt limit | 5 wrong codes; challenge is consumed/locked |
| Rate limits | In-memory per-IP and per-identifier limiters on lookup, OTP request, and verification |
| Token separation | Mobile tokens use a key distinct from the admin JWT key; admin token only for verified staff |
| Refresh rotation | Hashed refresh tokens, 30-day lifetime, reuse revokes all sessions |
| Ownership proof | A phone is only claimed by SMS control; email fallback only links a record whose registered email matches |
| Role trust | Role/status re-derived from the database on every guarded request; never accepted from the client |
| Approval gate | Pending accounts blocked from operational endpoints; suspended accounts rejected with `403 ACCOUNT_SUSPENDED` at `verifyOtp` and guarded endpoints |
| Onboarding gate | `MobileAuthGuard` blocks dashboard routes with `403 ONBOARDING_INCOMPLETE` (`@AllowIncompleteOnboarding()` permits `/mobile/me`, registration, notifications, and uploads); `onboardingCompletedAt` only set when role checklist is complete |

### Environment

```dotenv
# Required (existing)
JWT_SECRET=...
RESEND_API_KEY=...
RESEND_FROM_EMAIL=...

# Cloudflare R2 (File Storage)
R2_ACCOUNT_ID=...
R2_ACCESS_KEY_ID=...
R2_SECRET_ACCESS_KEY=...
R2_BUCKET_NAME=nfsg-platform
R2_PUBLIC_URL=https://pub-xxxx.r2.dev

# Optional: real SMS delivery via Twilio (preferred when configured) or Termii.
# Set SMS_ENABLED=false only if you want to temporarily force email fallback.
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_FROM_NUMBER=+1...
TWILIO_MESSAGING_SERVICE_SID=

SMS_ENABLED=false
SMS_API_URL=https://api.ng.termii.com/api/sms/send
SMS_API_KEY=
SMS_SENDER_ID=NFSG
SMS_CHANNEL=dnd

# Optional: mobile-specific JWT key (derived from JWT_SECRET when absent)
MOBILE_JWT_SECRET=

# Development only: return the OTP in the response (never in production)
MOBILE_OTP_DEV_ECHO=false
```

If `SMS_ENABLED=true` and an unknown phone verifies by SMS without an email,
account creation is refused with a clear message asking for an email; an
unusable account row is never created.

---

## 6. Tests

```bash
cd NFSG-Backend
npm run test:mobile-auth                      # nest build + unit contract suite (no DB required)
node --test test/feature01-e2e.spec.mjs       # live API + local dev Postgres E2E acceptance suite (AC 1-10)
```

The suite uses Node's built-in test runner and needs no database or provider.
It covers:

1. Lookup never touches the database.
2. Lookup returns an identical shape and copy for arbitrary contacts.
3. Lookup exposes no `result` / `email.onRecord` / account fields.
4. Malformed contacts are rejected with HTTP 400.
5. Nigerian phone formats normalise to one E.164 identifier.
6. Role precedence is derived from linked records.
7. Suspended, unapproved, pending, and declined accounts never report an active dashboard status.
8. Farmer onboarding requires every mandatory field.
9. Ward agent / supplier / distributor checklists require VIN and certificates.
10. An account with no linked record can never be onboarding-complete.

Typecheck:

```bash
cd NFSG-Backend && .\node_modules\.bin\tsc.cmd --noEmit -p tsconfig.json
cd NFSG-Native && .\node_modules\.bin\tsc.cmd --noEmit
```

---

## 7. Acceptance criteria mapping

| # | Criterion | Where |
| --- | --- | --- |
| 1 | Phone and email sign-in with mode switching, Continue, Create Account | `(auth)/welcome.tsx`, `authService.ts` |
| 2 | Existing users found without duplicates | `findMatches`, unique `phoneNumber`/record FKs, `createAccount` P2002 recovery |
| 3 | Public lookup cannot reveal existence | `MobileAuthService.lookup`, `LookupResponse` |
| 4 | OTP expiry, resend, attempts, rate limits, hashed storage, clear errors | `mobile-auth.service.ts`, `mobile-token.service.ts`, `sms.service.ts` |
| 5 | Session/refresh tokens; no cross-account access | `mobile-token.service.ts`, ownership checks in `verifyOtp` |
| 6 | Role from database, never client | `authoritativeRole`, `MobileAuthGuard`, `buildSession` |
| 7 | Role-specific onboarding checklists | `mobile/auth/onboarding.ts`, `(onboarding)/role-onboarding.tsx` |
| 8 | Correct routing for complete / incomplete / not found / restricted | `resolveHomeRoute`, `_layout.tsx`, `account-not-found.tsx`, `pending-approval.tsx` |
| 9 | Loading, validation, resend countdown, retry, error states | `welcome.tsx`, `record-status.tsx`, `verify-otp.tsx`, `api.ts` |
| 10 | Existing styling/components reused | `components/ui`, matching theme tokens |
