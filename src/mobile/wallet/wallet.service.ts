import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { WalletTxType } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../prisma/prisma.service';
import { AuthedMobileAccount } from '../common/mobile-auth.guard';

@Injectable()
export class MobileWalletService {
  constructor(private prisma: PrismaService) {}

  private generateWalletNumber(): string {
    const year = new Date().getFullYear();
    const num = crypto.randomInt(100000, 999999);
    return `NFSG-WLT-${year}-${num}`;
  }

  private generateTxReference(prefix: string): string {
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `${prefix}-${Date.now().toString(36).toUpperCase()}-${rand}`;
  }

  async ensureWallet(accountId: string) {
    const existing = await this.prisma.mobileWallet.findUnique({ where: { accountId } });
    if (existing) return existing;

    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.prisma.mobileWallet.create({
          data: {
            accountId,
            walletNumber: this.generateWalletNumber(),
            currency: 'NGN',
            balanceNgn: 0,
            voucherBalanceNgn: 0,
            status: 'ACTIVE',
          },
        });
      } catch (err: any) {
        if (err?.code === 'P2002') {
          const raced = await this.prisma.mobileWallet.findUnique({ where: { accountId } });
          if (raced) return raced;
          continue;
        }
        throw err;
      }
    }

    throw new BadRequestException('Could not initialize wallet right now. Please try again.');
  }

  async getSummary(account: AuthedMobileAccount) {
    const wallet = await this.ensureWallet(account.id);

    const [txCount, creditAgg, debitAgg, voucherCount, recentTransactions] = await Promise.all([
      this.prisma.walletTransaction.count({ where: { walletId: wallet.id } }),
      this.prisma.walletTransaction.aggregate({
        where: {
          walletId: wallet.id,
          status: 'COMPLETED',
          type: { in: ['CREDIT', 'GRANT_DISBURSEMENT', 'SETTLEMENT'] },
        },
        _sum: { amountNgn: true },
      }),
      this.prisma.walletTransaction.aggregate({
        where: {
          walletId: wallet.id,
          status: 'COMPLETED',
          type: { in: ['DEBIT', 'WITHDRAWAL'] },
        },
        _sum: { amountNgn: true },
      }),
      this.prisma.walletTransaction.count({
        where: {
          walletId: wallet.id,
          status: 'COMPLETED',
          type: 'INPUT_VOUCHER',
        },
      }),
      this.prisma.walletTransaction.findMany({
        where: { walletId: wallet.id },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
    ]);

    return {
      wallet: {
        id: wallet.id,
        walletNumber: wallet.walletNumber,
        currency: wallet.currency,
        balanceNgn: wallet.balanceNgn,
        voucherBalanceNgn: wallet.voucherBalanceNgn,
        totalValueNgn: wallet.balanceNgn + wallet.voucherBalanceNgn,
        status: wallet.status,
        bankDetails: wallet.bankName || wallet.accountNumber
          ? {
              bankName: wallet.bankName,
              accountNumber: wallet.accountNumber,
              accountName: wallet.accountName,
            }
          : null,
        createdAt: wallet.createdAt,
        updatedAt: wallet.updatedAt,
      },
      stats: {
        transactionCount: txCount,
        totalCreditedNgn: creditAgg._sum.amountNgn ?? 0,
        totalDebitedNgn: debitAgg._sum.amountNgn ?? 0,
        voucherCount,
      },
      recentTransactions,
    };
  }

  async listTransactions(account: AuthedMobileAccount, type?: string, page = 1, limit = 25) {
    const wallet = await this.ensureWallet(account.id);
    const normalized = (type || 'ALL').toUpperCase();

    let typeFilter: WalletTxType[] | undefined;
    if (normalized === 'CREDIT') {
      typeFilter = ['CREDIT', 'GRANT_DISBURSEMENT', 'SETTLEMENT'];
    } else if (normalized === 'DEBIT') {
      typeFilter = ['DEBIT', 'WITHDRAWAL'];
    } else if (normalized === 'INPUT_VOUCHER') {
      typeFilter = ['INPUT_VOUCHER'];
    }

    const where = {
      walletId: wallet.id,
      ...(typeFilter ? { type: { in: typeFilter } } : {}),
    };

    const safePage = Math.max(1, page);
    const safeLimit = Math.min(50, Math.max(1, limit));

    const [total, items] = await Promise.all([
      this.prisma.walletTransaction.count({ where }),
      this.prisma.walletTransaction.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (safePage - 1) * safeLimit,
        take: safeLimit,
      }),
    ]);

    return {
      items,
      total,
      page: safePage,
      limit: safeLimit,
      hasMore: safePage * safeLimit < total,
    };
  }

  async updateBankDetails(
    account: AuthedMobileAccount,
    dto: { bankName?: string; accountNumber?: string; accountName?: string },
  ) {
    const bankName = (dto.bankName || '').trim();
    const accountNumber = (dto.accountNumber || '').replace(/\D/g, '');
    const accountName = (dto.accountName || '').trim();

    if (!bankName || bankName.length < 2) {
      throw new BadRequestException('Please select or enter a valid bank name.');
    }
    if (!/^\d{10}$/.test(accountNumber)) {
      throw new BadRequestException('Please enter a valid 10-digit Nigerian bank account number (NUBAN).');
    }
    if (!accountName || accountName.length < 3) {
      throw new BadRequestException('Please enter the full account holder name.');
    }

    const wallet = await this.ensureWallet(account.id);
    const updated = await this.prisma.mobileWallet.update({
      where: { id: wallet.id },
      data: { bankName, accountNumber, accountName },
    });

    return {
      success: true,
      bankDetails: {
        bankName: updated.bankName,
        accountNumber: updated.accountNumber,
        accountName: updated.accountName,
      },
    };
  }

  async adminCreditAccount(
    actor: AuthedMobileAccount,
    dto: {
      accountId: string;
      amountNgn: number;
      type?: WalletTxType;
      title: string;
      description?: string;
    },
  ) {
    const target = await this.prisma.mobileAccount.findUnique({ where: { id: dto.accountId } });
    if (!target) throw new NotFoundException('Target mobile account not found.');

    const amount = Number(dto.amountNgn);
    if (!isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Amount must be greater than zero.');
    }
    const title = (dto.title || '').trim();
    if (!title) throw new BadRequestException('Transaction title is required.');

    const txType: WalletTxType = dto.type || 'INPUT_VOUCHER';
    const isVoucher = txType === 'INPUT_VOUCHER';
    const isDebit = txType === 'DEBIT' || txType === 'WITHDRAWAL';

    const wallet = await this.ensureWallet(target.id);
    if (isDebit && wallet.balanceNgn < amount) {
      throw new BadRequestException('Insufficient wallet balance for debit.');
    }

    const nextBalance = isVoucher
      ? wallet.balanceNgn
      : isDebit
        ? wallet.balanceNgn - amount
        : wallet.balanceNgn + amount;
    const nextVoucher = isVoucher ? wallet.voucherBalanceNgn + amount : wallet.voucherBalanceNgn;

    const result = await this.prisma.$transaction(async (tx) => {
      const updatedWallet = await tx.mobileWallet.update({
        where: { id: wallet.id },
        data: {
          balanceNgn: nextBalance,
          voucherBalanceNgn: nextVoucher,
        },
      });

      const entry = await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          reference: this.generateTxReference(isVoucher ? 'VCH' : isDebit ? 'DBT' : 'CRD'),
          type: txType,
          status: 'COMPLETED',
          amountNgn: amount,
          balanceAfterNgn: isVoucher ? nextVoucher : nextBalance,
          title,
          description: dto.description?.trim() || null,
          metadata: { issuedByAccountId: actor.id },
        },
      });

      await tx.mobileNotification.create({
        data: {
          accountId: target.id,
          type: 'WALLET_UPDATE',
          title: isVoucher ? 'Input Voucher Credited' : isDebit ? 'Wallet Debited' : 'Wallet Credited',
          body: `${title} — ₦${amount.toLocaleString('en-NG')}`,
          data: { walletId: wallet.id, transactionId: entry.id, reference: entry.reference },
        },
      });

      return { wallet: updatedWallet, transaction: entry };
    });

    return result;
  }
}
