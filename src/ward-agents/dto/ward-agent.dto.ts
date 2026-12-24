import { IsEmail, IsNotEmpty, IsOptional, IsString, Matches, MinLength } from 'class-validator';

export class RegisterWardAgentDto {
  @IsString()
  @IsNotEmpty()
  fullName: string;

  @IsString()
  @Matches(/^0\d{10}$/, { message: 'Phone must be 11-digit Nigerian number starting with 0' })
  phoneNumber: string;

  @IsEmail()
  email: string;

  @IsString()
  @Matches(/^\d{11}$/, { message: 'NIN must be 11 digits' })
  nin: string;

  @IsString()
  @IsNotEmpty()
  appointmentSlipRef: string;

  @IsString()
  @IsNotEmpty()
  state: string;

  @IsString()
  @IsNotEmpty()
  lgaJurisdiction: string;

  @IsOptional()
  @IsString()
  ward?: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(5, { message: 'Enter a valid Voter Identification Number.' })
  vin: string;

  @IsString()
  @IsNotEmpty({ message: 'Enter the name of the person or body that recommended you.' })
  recommendedBy: string;

  @IsOptional()
  @IsString()
  emailVerificationToken?: string;
}
