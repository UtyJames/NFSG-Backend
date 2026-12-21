import { Body, Controller, Get, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { WalletTxType } from '@prisma/client';
import { Public } from '../../common/decorators/public.decorator';
import {
  AllowIncompleteOnboarding,
  AllowPendingAccount,
  AuthedMobileAccount,
  CurrentMobileAccount,
  MobileAuthGuard,
  MobileRoles,
} from '../common/mobile-auth.guard';
import { MobileWalletService } from './wallet.service';

@ApiTags('Mobile Wallet')
@ApiBearerAuth('JWT-auth')
@Public()
@UseGuards(MobileAuthGuard)
@Controller('mobile/wallet')
export class MobileWalletController {
  constructor(private wallet: MobileWalletService) {}

  @Get()
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  summary(@CurrentMobileAccount() account: AuthedMobileAccount) {
    return this.wallet.getSummary(account);
  }

  @Get('transactions')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  transactions(
    @CurrentMobileAccount() account: AuthedMobileAccount,
    @Query('type') type?: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.wallet.listTransactions(
      account,
      type,
      Math.max(1, parseInt(page || '1', 10) || 1),
      Math.max(1, parseInt(limit || '25', 10) || 25),
    );
  }

  @Patch('bank-details')
  @AllowPendingAccount()
  @AllowIncompleteOnboarding()
  updateBankDetails(
    @CurrentMobileAccount() account: AuthedMobileAccount,
    @Body() body: { bankName?: string; accountNumber?: string; accountName?: string },
  ) {
    return this.wallet.updateBankDetails(account, body);
  }

  @Post('admin/credit')
  @MobileRoles('STAFF', 'SUPER_ADMIN')
  adminCredit(
    @CurrentMobileAccount() actor: AuthedMobileAccount,
    @Body()
    body: {
      accountId: string;
      amountNgn: number;
      type?: WalletTxType;
      title: string;
      description?: string;
    },
  ) {
    return this.wallet.adminCreditAccount(actor, body);
  }
}
