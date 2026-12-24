import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsIn, IsNumber, IsObject, IsOptional, IsString, Length, Matches, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';

// ── Auth ─────────────────────────────────────────────────────────────────────

export class LookupDto {
  @IsOptional()
  @IsIn(['PHONE', 'EMAIL'])
  mode?: 'PHONE' | 'EMAIL';

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\+?\d{1,4}$/)
  countryCode?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  email?: string;

  @IsOptional()
  @IsIn(['FARMER', 'WARD_AGENT', 'LGA_COORDINATOR', 'SUPPLIER', 'DISTRIBUTOR', 'AGRO_DEALER', 'OFF_TAKER'])
  role?: 'FARMER' | 'WARD_AGENT' | 'LGA_COORDINATOR' | 'SUPPLIER' | 'DISTRIBUTOR' | 'AGRO_DEALER' | 'OFF_TAKER';
}

export class OtpRequestDto {
  @IsString()
  lookupToken: string;

  /** Only used when no email exists on the matched record (or the user can no longer access it). */
  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  email?: string;

  @IsOptional()
  @IsIn(['EMAIL', 'SMS'])
  channel?: 'EMAIL' | 'SMS';
}

export class OtpVerifyDto {
  @IsString()
  challengeId: string;

  @IsString()
  @Matches(/^\d{6}$/, { message: 'Enter the 6-digit code' })
  code: string;
}

export const PUBLIC_REGISTRATION_ROLES = [
  'FARMER',
  'WARD_AGENT',
  'LGA_COORDINATOR',
  'SUPPLIER',
  'DISTRIBUTOR',
  'AGRO_DEALER',
  'OFF_TAKER',
] as const;

export type PublicRegistrationRole = (typeof PUBLIC_REGISTRATION_ROLES)[number];

export class RegisterStartDto {
  @IsIn(PUBLIC_REGISTRATION_ROLES)
  role: PublicRegistrationRole;

  @IsString()
  @Length(2, 120)
  fullName: string;

  @IsEmail()
  @MaxLength(160)
  email: string;

  @IsString()
  @MaxLength(20)
  phoneNumber: string;

  @IsOptional()
  @IsString()
  @Matches(/^\+?\d{1,4}$/)
  countryCode?: string;

  @IsString()
  @Length(2, 60)
  state: string;

  @IsString()
  @Length(2, 80)
  lga: string;

  @IsOptional()
  @IsIn(['EMAIL', 'PHONE'])
  otpChannel?: 'EMAIL' | 'PHONE';
}

export class PinSetupDto {
  @IsString()
  @Matches(/^\d{4,6}$/, { message: 'PIN must be 4 to 6 digits' })
  pin: string;

  @IsOptional()
  @IsString()
  @Matches(/^\d{4,6}$/, { message: 'Current PIN must be 4 to 6 digits' })
  currentPin?: string;
}

export class PinLoginDto {
  @IsIn(['PHONE', 'EMAIL'])
  mode: 'PHONE' | 'EMAIL';

  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;

  @IsOptional()
  @IsString()
  @Matches(/^\+?\d{1,4}$/)
  countryCode?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(160)
  email?: string;

  @IsString()
  @Matches(/^\d{4,6}$/, { message: 'Enter your 4 to 6 digit PIN' })
  pin: string;
}

export class BiometricSettingDto {
  @IsBoolean()
  enabled: boolean;
}

export class RefreshDto {
  @IsString()
  refreshToken: string;
}

export class ClaimDto {
  @IsString()
  @Matches(/^[A-Za-z0-9/\-]{6,40}$/, { message: 'Enter a valid NIN, VIN, or NFSG Member ID' })
  idNumber: string;

  /** Required when linking a record registered under a different phone/email via Member ID. */
  @IsOptional()
  @Matches(/^\d{11}$/, { message: 'NIN must be 11 digits' })
  nin?: string;

  /** Used alongside an ID when signing in via email fallback on a phone-only farmer record. */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  phoneNumber?: string;
}

export class AssistDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class PreferencesDto {
  @IsObject()
  dashboardPrefs: Record<string, boolean | number>;
}

export class UpdateAvatarDto {
  @IsString()
  @Length(5, 1000)
  avatarUrl: string;
}

export class AssignWardAgentDto {
  @IsString()
  @Length(1, 120)
  wardAgentId: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

// ── Farmer ───────────────────────────────────────────────────────────────────

export class FarmerRegisterDto {
  @IsString() @Length(3, 120) fullName: string;
  @IsOptional() @Matches(/^0\d{10}$/, { message: 'Phone must be 11-digit Nigerian number starting with 0' }) phoneNumber?: string;
  @IsOptional() @IsIn(['MALE', 'FEMALE', 'OTHER']) gender?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) dateOfBirth?: string;
  @IsOptional() @Matches(/^\d{11}$/, { message: 'NIN must be 11 digits' }) nin?: string;
  @IsString() @Length(2, 60) state: string;
  @IsString() @Length(2, 80) lga: string;
  @IsString() @Length(2, 80) ward: string;
  @IsString() @Length(2, 60) commodity: string;
  @IsString() @Length(1, 40) farmSize: string;
  @IsOptional() @IsString() @MaxLength(120) farmersAssociation?: string;
  @IsOptional() @IsString() @MaxLength(120) groupLeaderName?: string;
  @IsOptional() @IsString() @MaxLength(20) leaderPhoneNumber?: string;
}

export class FarmerProfileUpdateDto {
  @IsOptional() @IsIn(['MALE', 'FEMALE', 'OTHER']) gender?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) dateOfBirth?: string;
  @IsOptional() @IsString() @Length(2, 60) state?: string;
  @IsOptional() @IsString() @Length(2, 80) lga?: string;
  @IsOptional() @IsString() @Length(2, 80) ward?: string;
  @IsOptional() @IsString() @Length(2, 60) commodity?: string;
  @IsOptional() @IsString() @Length(1, 40) farmSize?: string;
  @IsOptional() @IsString() @MaxLength(120) farmersAssociation?: string;
  @IsOptional() @IsString() @MaxLength(120) groupLeaderName?: string;
  @IsOptional() @IsString() @MaxLength(20) leaderPhoneNumber?: string;
}

export class NinDto {
  @Matches(/^\d{11}$/, { message: 'NIN must be 11 digits' })
  nin: string;
}

export class BvnDto {
  @Matches(/^\d{11}$/, { message: 'BVN must be 11 digits' })
  bvn: string;
}

// ── Farms & measurement ──────────────────────────────────────────────────────

export class CreateFarmDto {
  @IsString() @Length(2, 80) name: string;
  @IsString() @Length(2, 60) commodity: string;
  @IsOptional() @IsString() @MaxLength(60) state?: string;
  @IsOptional() @IsString() @MaxLength(80) lga?: string;
  @IsOptional() @IsString() @MaxLength(80) ward?: string;
  @IsOptional() @IsString() @MaxLength(240) address?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0.001) @Max(100000) declaredAreaHa?: number;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

export class UpdateFarmDto {
  @IsOptional() @IsString() @Length(2, 80) name?: string;
  @IsOptional() @IsString() @Length(2, 60) commodity?: string;
  @IsOptional() @IsString() @MaxLength(240) address?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0.001) @Max(100000) declaredAreaHa?: number;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

export class MeasurementDto {
  /** Filtered boundary, [[lng, lat], ...] */
  @IsArray() @ArrayMaxSize(5000) polygon: number[][];
  /** Original unfiltered GPS fixes: { lat, lng, accuracy, timestamp } */
  @IsOptional() @IsArray() @ArrayMaxSize(20000) rawTrack?: any[];
  @IsOptional() @IsIn(['GPS_WALK', 'MAP_DRAW']) method?: string;
  @IsOptional() @Type(() => Number) @IsNumber() avgAccuracyM?: number;
  @IsOptional() @IsString() startedAt?: string;
  @IsOptional() @IsString() completedAt?: string;
  @IsOptional() @IsString() @MaxLength(64) clientId?: string;
}

// ── Ward agent ───────────────────────────────────────────────────────────────

export class FieldVisitDto {
  @IsString() farmId: string;
  @IsOptional() @Type(() => Number) @IsNumber() latitude?: number;
  @IsOptional() @Type(() => Number) @IsNumber() longitude?: number;
  @IsOptional() @Type(() => Number) @IsNumber() accuracyM?: number;
  @IsOptional() @IsIn(['EXCELLENT', 'GOOD', 'FAIR', 'POOR', 'NOT_PLANTED']) cropCondition?: string;
  @IsOptional() @IsString() @MaxLength(2000) observations?: string;
  @IsOptional() @IsIn(['VERIFY', 'REJECT', 'FOLLOW_UP']) recommendation?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) photos?: string[];
  @IsOptional() @IsObject() measurement?: MeasurementDto;
  @IsOptional() @IsString() visitedAt?: string;
  @IsOptional() @IsString() @MaxLength(64) clientId?: string;
}

export class AppendVisitPhotosDto {
  @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) photos: string[];
}

export class CreateVisitBookingDto {
  @IsString() farmerId: string;
  @IsOptional() @IsString() farmId?: string;
  @IsString() scheduledDate: string;
  @IsOptional() @IsString() @MaxLength(60) timeSlot?: string;
  @IsOptional() @IsString() @MaxLength(140) purpose?: string;
  @IsOptional() @IsString() @MaxLength(1000) agentNote?: string;
  @IsOptional() @IsString() @MaxLength(64) clientId?: string;
}

export class AgentUpdateBookingDto {
  @IsIn([
    'ACCEPT',
    'ACCEPT_COUNTER',
    'RESCHEDULE',
    'DECLINE',
    'CANCEL',
    'COMPLETE',
    'SUBMIT_FOR_REVIEW',
    'TOGGLE_OBJECTIVE',
    'ADD_PHOTOS',
  ])
  action:
    | 'ACCEPT'
    | 'ACCEPT_COUNTER'
    | 'RESCHEDULE'
    | 'DECLINE'
    | 'CANCEL'
    | 'COMPLETE'
    | 'SUBMIT_FOR_REVIEW'
    | 'TOGGLE_OBJECTIVE'
    | 'ADD_PHOTOS';
  @IsOptional() @IsString() scheduledDate?: string;
  @IsOptional() @IsString() @MaxLength(60) timeSlot?: string;
  @IsOptional() @IsString() @MaxLength(1000) agentNote?: string;
  @IsOptional() @IsString() visitId?: string;
  @IsOptional() @IsString() objectiveId?: string;
  @IsOptional() @IsBoolean() completed?: boolean;
  @IsOptional() @IsString() @MaxLength(1000) objectiveNote?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) photos?: string[];
}

export class CoordinatorActivityNoteDto {
  @IsString()
  @Length(1, 1000)
  note: string;
}

export class ReviewGeoMappingDto {
  @IsIn(['APPROVED', 'REJECTED'])
  decision: 'APPROVED' | 'REJECTED';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @IsOptional() @IsString() measurementId?: string;
}

export class ApproveCloseActivityDto {
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class CreateActivityAssignmentDto {
  @IsString() @Length(2, 160) activityName: string;
  @IsString() wardAgentId: string;
  @IsString() farmerId: string;
  @IsOptional() @IsString() farmId?: string;
  @IsString() scheduledDate: string;
  @IsOptional() @IsString() @MaxLength(60) timeSlot?: string;
  @IsOptional() @IsString() @MaxLength(140) purpose?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) objectives?: string[];
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class ReviewRescheduleDto {
  @IsIn(['APPROVE', 'DECLINE'])
  decision: 'APPROVE' | 'DECLINE';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
  @IsOptional() @IsBoolean() cancelActivity?: boolean;
}

export class FarmerRespondBookingDto {
  @IsIn(['ACCEPT', 'REJECT', 'RESCHEDULE'])
  decision: 'ACCEPT' | 'REJECT' | 'RESCHEDULE';
  @IsOptional() @IsString() counterDate?: string;
  @IsOptional() @IsString() @MaxLength(60) counterTimeSlot?: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class PageQueryDto {
  @IsOptional() @IsString() @MaxLength(80) search?: string;
  @IsOptional() @IsString() @MaxLength(80) ward?: string;
  @IsOptional() @IsIn(['ward', 'lga']) scope?: 'ward' | 'lga';
  @IsOptional() @IsString() status?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) page?: number = 1;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(100) limit?: number = 20;
}

// ── Admin ────────────────────────────────────────────────────────────────────

export class FarmReviewDto {
  @IsIn(['VERIFIED', 'REJECTED', 'UNDER_REVIEW']) decision: 'VERIFIED' | 'REJECTED' | 'UNDER_REVIEW';
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) verifiedAreaHa?: number;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class VisitReviewDto {
  @IsIn(['APPROVED', 'REJECTED']) decision: 'APPROVED' | 'REJECTED';
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class AnnouncementDto {
  @IsString() @Length(2, 200) title: string;
  @IsOptional() @IsString() @MaxLength(500) summary?: string;
  @IsOptional() @IsString() @MaxLength(40000) body?: string;
  @IsOptional() @IsString() @MaxLength(40) category?: string;
  @IsOptional() @IsString() @MaxLength(1000) imageUrl?: string;
  @IsOptional() @IsString() @MaxLength(120) sourceName?: string;
  @IsOptional() @IsString() @MaxLength(1000) sourceLogoUrl?: string;
  @IsOptional() @IsArray() contentBlocks?: any[];
  @IsOptional() @IsArray() media?: any[];
  @IsOptional() @IsArray() links?: any[];
  @IsOptional() @IsBoolean() isPublished?: boolean;
  @IsOptional() @IsArray() @IsString({ each: true }) targetRoles?: string[];
  @IsOptional() @IsBoolean() notifyFarmers?: boolean;
  @IsOptional() @IsBoolean() notifyNow?: boolean;
  @IsOptional() @IsIn(['NONE', 'DAILY', 'EVERY_3_DAYS', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'CUSTOM']) reminderFrequency?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(2160) reminderIntervalHours?: number;
  @IsOptional() @IsString() @MaxLength(400) reminderMessage?: string;
}

export class OpportunityDto {
  @IsString() @Length(2, 200) title: string;
  @IsOptional() @IsString() @MaxLength(140) provider?: string;
  @IsOptional() @IsString() @MaxLength(1000) providerLogoUrl?: string;
  @IsOptional() @IsString() @MaxLength(1000) coverImageUrl?: string;
  @IsOptional() @IsIn(['LOAN', 'GRANT', 'PROGRAMME', 'INPUT_SUPPORT', 'TRAINING', 'OTHER']) type?: string;
  @IsOptional() @IsString() @MaxLength(500) summary?: string;
  @IsOptional() @IsString() @MaxLength(40000) description?: string;
  @IsOptional() @IsArray() contentBlocks?: any[];
  @IsOptional() @IsArray() media?: any[];
  @IsOptional() @IsArray() links?: any[];
  @IsOptional() @IsObject() eligibility?: Record<string, any>;
  @IsOptional() @IsString() @MaxLength(1000) applyUrl?: string;
  @IsOptional() @IsString() deadline?: string;
  @IsOptional() @IsIn(['DRAFT', 'PUBLISHED', 'ARCHIVED']) status?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsArray() @IsString({ each: true }) targetRoles?: string[];
  @IsOptional() @IsBoolean() notifyFarmers?: boolean;
  @IsOptional() @IsBoolean() notifyNow?: boolean;
  @IsOptional() @IsIn(['NONE', 'DAILY', 'EVERY_3_DAYS', 'WEEKLY', 'BIWEEKLY', 'MONTHLY', 'CUSTOM']) reminderFrequency?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(2160) reminderIntervalHours?: number;
  @IsOptional() @IsString() @MaxLength(400) reminderMessage?: string;
}

export class CommodityPriceDto {
  @IsString() @Length(2, 60) commodity: string;
  @IsString() @Length(2, 120) market: string;
  @IsOptional() @IsString() @MaxLength(60) state?: string;
  @IsString() @Length(1, 40) unit: string;
  @Type(() => Number) @IsNumber() @Min(0) priceNgn: number;
  @IsString() @Length(2, 120) source: string;
  @IsString() observedAt: string;
}

export class ClaimDecisionDto {
  @IsIn(['APPROVE', 'REJECT']) decision: 'APPROVE' | 'REJECT';
  @IsOptional() @IsString() farmerId?: string;
  @IsOptional() @IsString() @MaxLength(500) note?: string;
}

export class IdentityDecisionDto {
  @IsIn(['nin', 'bvn']) field: 'nin' | 'bvn';
  @IsIn(['VERIFIED', 'FAILED', 'PENDING']) status: 'VERIFIED' | 'FAILED' | 'PENDING';
}

// ── Role-based onboarding completion (never changes role/permissions) ────────

export class CompleteOnboardingDto {
  @IsOptional() @IsString() @MaxLength(500) avatarUrl?: string;
  @IsOptional() @IsString() @Length(2, 120) fullName?: string;
  @IsOptional() @IsString() @MaxLength(25) phoneNumber?: string;
  @IsOptional() @IsString() @MaxLength(160) companyName?: string;
  @IsOptional() @IsString() @MaxLength(120) contactName?: string;
  @IsOptional() @IsString() @MaxLength(80) rcNumber?: string;
  @IsOptional() @IsString() @MaxLength(120) lgaCovered?: string;
  @IsOptional() @IsIn(['MALE', 'FEMALE', 'OTHER']) gender?: string;
  @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) dateOfBirth?: string;
  @IsOptional() @Matches(/^\d{11}$/, { message: 'NIN must be 11 digits' }) nin?: string;
  @IsOptional() @IsString() @Length(5, 40) vin?: string;
  @IsOptional() @IsString() @MaxLength(120) appointmentSlipRef?: string;
  @IsOptional() @IsString() @MaxLength(160) recommendedBy?: string;
  @IsOptional() @IsString() @Length(2, 60) state?: string;
  @IsOptional() @IsString() @Length(2, 80) lga?: string;
  @IsOptional() @IsString() @Length(2, 80) ward?: string;
  @IsOptional() @IsString() @Length(2, 60) commodity?: string;
  @IsOptional() @IsString() @Length(1, 40) farmSize?: string;
  @IsOptional() @IsString() @MaxLength(120) farmersAssociation?: string;
  @IsOptional() @IsString() @MaxLength(120) groupLeaderName?: string;
  @IsOptional() @IsString() @MaxLength(20) leaderPhoneNumber?: string;
  @IsOptional() @IsString() @MaxLength(240) address?: string;
  @IsOptional() @IsString() @MaxLength(240) storeAddress?: string;
  @IsOptional() @IsString() @MaxLength(500) fissCertificateUrl?: string;
  @IsOptional() @IsString() @MaxLength(500) naidaCertificateUrl?: string;
  @IsOptional() @IsString() @MaxLength(120) regulatoryBody?: string;
  @IsOptional() @IsString() @MaxLength(120) regulatoryBodyRegNumber?: string;
  @IsOptional() @IsString() @MaxLength(80) taxNumber?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(40) @IsString({ each: true }) inputAvailable?: string[];
}
