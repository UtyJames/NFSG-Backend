import { AuthedMobileAccount } from '../common/mobile-auth.guard';

/**
 * Role-specific onboarding requirements.
 *
 * The checklist is derived from the authoritative NFSG registration records
 * (website registration forms + admin approval rules), never from client input.
 * A field that is already present on the existing record is treated as complete;
 * only genuinely missing mandatory information blocks dashboard access.
 */
export interface OnboardingChecklistItem {
  key: string;
  label: string;
  complete: boolean;
}

export interface OnboardingState {
  required: boolean;
  complete: boolean;
  completion: number;
  missing: string[];
  checklist: OnboardingChecklistItem[];
}

const filled = (value: unknown): boolean => {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return value !== null && value !== undefined;
};

const item = (key: string, label: string, value: unknown): OnboardingChecklistItem => ({
  key,
  label,
  complete: filled(value),
});

const finish = (checklist: OnboardingChecklistItem[]): OnboardingState => {
  const done = checklist.filter((c) => c.complete).length;
  const missing = checklist.filter((c) => !c.complete).map((c) => c.label);
  const complete = missing.length === 0;
  return {
    required: !complete,
    complete,
    completion: checklist.length ? Math.round((done / checklist.length) * 100) : 100,
    missing,
    checklist,
  };
};

const profilePicture = (account: AuthedMobileAccount) =>
  item('profilePicture', 'Profile picture', account.avatarUrl);

const contact = (account: AuthedMobileAccount, fallbackPhone?: string | null) =>
  item(
    'contact',
    'Verified contact information',
    filled(account.email) && (filled(account.phoneNumber) || filled(fallbackPhone)),
  );

export function evaluateOnboarding(account: AuthedMobileAccount): OnboardingState {
  const role = account.role;

  if (role === 'FARMER') {
    const f = account.farmer;
    if (!f) {
      return finish([
        item('record', 'Existing farmer registration', null),
        profilePicture(account),
      ]);
    }
    return finish([
      item('fullName', 'Full name', f.fullName),
      item('gender', 'Gender', f.gender),
      item('dateOfBirth', 'Date of birth', f.dateOfBirth),
      item('state', 'State', f.state),
      item('lga', 'Local government area', f.lga),
      item('ward', 'Ward', f.ward),
      item('commodity', 'Main crop / commodity', f.commodity),
      item('farmSize', 'Farm size', f.farmSize),
      item('identity', 'NIN or Voter ID (VIN)', f.nin || f.vin),
      contact(account, f.phoneNumber),
      profilePicture(account),
    ]);
  }

  if (role === 'WARD_AGENT') {
    const a = account.wardAgent;
    if (!a) return finish([item('record', 'Existing ward agent registration', null), profilePicture(account)]);
    return finish([
      item('fullName', 'Full name', a.fullName),
      item('phoneNumber', 'Phone number', a.phoneNumber),
      item('email', 'Email address', a.email),
      item('nin', 'National Identification Number (NIN)', a.nin),
      item('vin', 'Voter ID (VIN)', a.vin),
      item('appointmentSlipRef', 'Appointment slip reference', a.appointmentSlipRef),
      item('state', 'State', a.state),
      item('lgaJurisdiction', 'LGA jurisdiction', a.lgaJurisdiction),
      item('ward', 'Ward assignment', a.ward),
      item('recommendedBy', 'Recommended by', a.recommendedBy),
      contact(account, a.phoneNumber),
      profilePicture(account),
    ]);
  }

  if (role === 'LGA_COORDINATOR') {
    const c = account.lgaCoordinator;
    if (!c) return finish([item('record', 'Existing LGA coordinator registration', null), profilePicture(account)]);
    return finish([
      item('fullName', 'Full name', c.fullName),
      item('phoneNumber', 'Phone number', c.phoneNumber),
      item('email', 'Email address', c.email),
      item('nin', 'National Identification Number (NIN)', c.nin),
      item('vin', 'Voter ID (VIN)', c.vin),
      item('appointmentSlipRef', 'Appointment slip reference', c.appointmentSlipRef),
      item('state', 'State', c.state),
      item('lgaJurisdiction', 'LGA jurisdiction', c.lgaJurisdiction),
      item('recommendedBy', 'Recommended by', c.recommendedBy),
      contact(account, c.phoneNumber),
      profilePicture(account),
    ]);
  }

  if (role === 'SUPPLIER') {
    const s = account.supplier;
    if (!s) return finish([item('record', 'Existing supplier registration', null), profilePicture(account)]);
    return finish([
      item('repName', 'Representative name', s.repName),
      item('phoneNumber', 'Phone number', s.phoneNumber),
      item('email', 'Email address', s.email),
      item('nin', 'National Identification Number (NIN)', s.nin),
      item('companyName', 'Company name', s.companyName),
      item('rcNumber', 'CAC RC number', s.rcNumber),
      item('regulatoryBody', 'Regulatory body', s.regulatoryBody),
      item('regulatoryBodyRegNumber', 'Regulatory body registration number', s.regulatoryBodyRegNumber),
      item('taxNumber', 'Tax identification number', s.taxNumber),
      item('inputAvailable', 'Inputs supplied', s.inputAvailable),
      item('address', 'Business address', s.address),
      item('fissCertificateUrl', 'FISS certificate', s.fissCertificateUrl),
      contact(account, s.phoneNumber),
      profilePicture(account),
    ]);
  }

  if (role === 'DISTRIBUTOR') {
    const d = account.distributor;
    if (!d) return finish([item('record', 'Existing distributor registration', null), profilePicture(account)]);
    return finish([
      item('name', 'Contact name', d.name),
      item('phoneNumber', 'Phone number', d.phoneNumber),
      item('email', 'Email address', d.email),
      item('companyName', 'Company name', d.companyName),
      item('rcNumber', 'CAC RC number', d.rcNumber),
      item('state', 'State', d.state),
      item('lgaCovered', 'LGA covered', d.lgaCovered),
      item('storeAddress', 'Store address', d.storeAddress),
      item('naidaCertificateUrl', 'NAIDA certificate', d.naidaCertificateUrl),
      contact(account, d.phoneNumber),
      profilePicture(account),
    ]);
  }

  // STAFF / SUPER_ADMIN
  const u = account.adminUser;
  if (!u) return finish([item('record', 'Administrative account', null), profilePicture(account)]);
  return finish([
    item('fullName', 'Full name', u.fullName),
    item('email', 'Official email address', u.email),
    item('username', 'Username', u.username),
    item('contact', 'Verified contact information', filled(account.email) || filled(u.email)),
    profilePicture(account),
  ]);
}
