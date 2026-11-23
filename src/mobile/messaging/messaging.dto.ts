import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class CreateConversationDto {
  @IsIn(['FARMER', 'WARD_AGENT', 'LGA_COORDINATOR', 'SUPPLIER', 'DISTRIBUTOR', 'ADMIN'])
  targetEntityType: 'FARMER' | 'WARD_AGENT' | 'LGA_COORDINATOR' | 'SUPPLIER' | 'DISTRIBUTOR' | 'ADMIN';

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  targetEntityId: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  farmId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  initialMessage?: string;
}

export class SendMessageDto {
  @IsOptional()
  @IsIn(['TEXT', 'IMAGE', 'DOCUMENT', 'VOICE_NOTE'])
  kind?: 'TEXT' | 'IMAGE' | 'DOCUMENT' | 'VOICE_NOTE';

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  body?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  attachmentId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  clientId?: string;
}

export class ListMessagesQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  cursor?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  after?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class InitiateCallDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  conversationId: string;
}

export class EndCallDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reason?: string;
}

export class RegisterPushTokenDto {
  @IsString()
  @MinLength(10)
  @MaxLength(512)
  token: string;

  @IsIn(['EXPO', 'FCM'])
  provider: 'EXPO' | 'FCM';

  @IsIn(['android', 'ios', 'web'])
  platform: 'android' | 'ios' | 'web';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  deviceName?: string;
}

export class UnregisterPushTokenDto {
  @IsString()
  @MinLength(10)
  @MaxLength(512)
  token: string;
}

export class UpdateMessagingPrefsDto {
  @IsOptional()
  @IsBoolean()
  messagingEnabled?: boolean;

  @IsOptional()
  @IsBoolean()
  showOnlineStatus?: boolean;
}
