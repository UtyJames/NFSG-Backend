import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { MailService } from '../../mail/mail.service';
import { generateId } from '../../common/utils/id.util';
import { AuthedMobileAccount, ieq } from '../common/mobile-auth.guard';
import { mobileAccountInclude } from '../common/mobile-auth.guard';
import { buildSession } from '../auth/session.builder';

@Injectable()
export class PartnerService {
  constructor(
    private prisma: PrismaService,
    private mail: MailService,
  ) {}

  // ── SUPPLIER ────────────────────────────────────────────────────────────────

  async getSupplierProfile(account: AuthedMobileAccount) {
    if (!account.supplier) throw new ForbiddenException('Supplier profile not linked');
    const supplier = await this.prisma.supplier.findUniqueOrThrow({
      where: { id: account.supplier.id },
      include: { products: { orderBy: { createdAt: 'desc' } } },
    });
    return { supplier };
  }

  async updateSupplierProfile(account: AuthedMobileAccount, body: Record<string, any>) {
    if (!account.supplier) throw new ForbiddenException('Supplier profile not linked');
    const submit = body.submit === true;
    const current = account.supplier;

    const supplierType = (body.supplierType ?? current.supplierType ?? 'COMPANY').toString().trim();
    const companyName = (body.companyName ?? current.companyName ?? '').toString().trim();
    const repName = (body.repName ?? current.repName ?? '').toString().trim();
    const phoneNumber = (body.phoneNumber ?? current.phoneNumber ?? '').toString().trim();
    const email = (body.email ?? current.email ?? '').toString().trim().toLowerCase();
    const rcNumber = body.rcNumber !== undefined ? (body.rcNumber ? String(body.rcNumber).trim() : null) : current.rcNumber;
    const address = (body.address ?? current.address ?? '').toString().trim();
    const state = (body.state ?? current.state ?? '').toString().trim();
    const lga = (body.lga ?? current.lga ?? '').toString().trim();
    const description = body.description !== undefined ? String(body.description || '').trim() : current.description;
    const logoUrl = body.logoUrl !== undefined ? String(body.logoUrl || '').trim() || null : current.logoUrl;
    const regulatoryBody =
      body.regulatoryBody !== undefined ? String(body.regulatoryBody || '').trim() || null : current.regulatoryBody;
    const regulatoryBodyRegNumber =
      body.regulatoryBodyRegNumber !== undefined
        ? String(body.regulatoryBodyRegNumber || '').trim() || null
        : current.regulatoryBodyRegNumber;
    const taxNumber = body.taxNumber !== undefined ? String(body.taxNumber || '').trim() || null : current.taxNumber;
    const fissCertificateUrl =
      body.fissCertificateUrl !== undefined
        ? String(body.fissCertificateUrl || '').trim() || null
        : current.fissCertificateUrl;
    const inputAvailable = Array.isArray(body.inputAvailable)
      ? body.inputAvailable.map((s: unknown) => String(s).trim()).filter(Boolean)
      : current.inputAvailable;

    if (submit) {
      if (!companyName || !repName || !phoneNumber || !email || !address || !state || !lga) {
        throw new BadRequestException(
          'Business name, contact person, phone, email, address, state, and LGA are required to submit.',
        );
      }
      if ((supplierType === 'COMPANY' || supplierType === 'REGISTERED_BUSINESS') && !rcNumber) {
        throw new BadRequestException('CAC registration number (RC/BN) is required for registered businesses and companies.');
      }
    }

    const updated = await this.prisma.supplier.update({
      where: { id: current.id },
      data: {
        supplierType,
        companyName: companyName || current.companyName,
        repName: repName || current.repName,
        phoneNumber: phoneNumber || current.phoneNumber,
        email: email || current.email,
        rcNumber,
        address: address || null,
        state: state || null,
        lga: lga || null,
        description: description || null,
        logoUrl,
        regulatoryBody,
        regulatoryBodyRegNumber,
        taxNumber,
        fissCertificateUrl,
        inputAvailable,
        ...(submit
          ? {
              isDraft: false,
              submittedAt: current.submittedAt ?? new Date(),
              status: current.status === 'APPROVED' ? 'APPROVED' : 'PENDING',
              adminNote: current.status === 'APPROVED' ? current.adminNote : null,
            }
          : {}),
      },
      include: { products: { orderBy: { createdAt: 'desc' } } },
    });

    await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: {
        ...(body.logoUrl !== undefined && logoUrl ? { avatarUrl: logoUrl } : {}),
        ...(companyName ? { fullName: companyName } : {}),
        ...(state ? { state } : {}),
        ...(lga ? { lga } : {}),
      },
    });

    const refreshedAccount = await this.prisma.mobileAccount.findUniqueOrThrow({
      where: { id: account.id },
      include: mobileAccountInclude,
    });
    return { supplier: updated, session: await buildSession(this.prisma, refreshedAccount) };
  }

  async listSupplierProducts(account: AuthedMobileAccount) {
    if (!account.supplier) throw new ForbiddenException('Supplier profile not linked');
    const products = await this.prisma.supplierProduct.findMany({
      where: { supplierId: account.supplier.id },
      orderBy: { createdAt: 'desc' },
    });
    return { products };
  }

  async createSupplierProduct(account: AuthedMobileAccount, body: Record<string, any>) {
    if (!account.supplier) throw new ForbiddenException('Supplier profile not linked');
    const name = String(body.name || '').trim();
    const category = String(body.category || '').trim();
    if (!name || !category) {
      throw new BadRequestException('Product name and category are required.');
    }

    const isSeed = Boolean(body.isSeed) || category.toLowerCase().includes('seed');
    if (isSeed && (!body.cropType || !body.variety)) {
      throw new BadRequestException('Crop type and variety are required for seed products.');
    }

    const product = await this.prisma.supplierProduct.create({
      data: {
        supplierId: account.supplier.id,
        name,
        category,
        images: Array.isArray(body.images) ? body.images : [],
        description: body.description ? String(body.description).trim() : null,
        composition: body.composition ? String(body.composition).trim() : null,
        availableQuantity: body.availableQuantity !== undefined && body.availableQuantity !== '' ? Number(body.availableQuantity) : null,
        unit: body.unit ? String(body.unit).trim() : null,
        packaging: body.packaging ? String(body.packaging).trim() : null,
        priceNgn: body.priceNgn !== undefined && body.priceNgn !== '' ? Number(body.priceNgn) : null,
        nafdacNumber: body.nafdacNumber ? String(body.nafdacNumber).trim() : null,
        regulatoryDocs: Array.isArray(body.regulatoryDocs) ? body.regulatoryDocs : [],
        certifications: body.certifications ? String(body.certifications).trim() : null,
        isSeed,
        seedName: body.seedName ? String(body.seedName).trim() : isSeed ? name : null,
        cropType: body.cropType ? String(body.cropType).trim() : null,
        variety: body.variety ? String(body.variety).trim() : null,
        seedCategory: body.seedCategory ? String(body.seedCategory).trim() : null,
        seedSource: body.seedSource ? String(body.seedSource).trim() : null,
        nascCertDetails: body.nascCertDetails ? String(body.nascCertDetails).trim() : null,
        germinationRate: body.germinationRate !== undefined && body.germinationRate !== '' ? Number(body.germinationRate) : null,
        purityRate: body.purityRate !== undefined && body.purityRate !== '' ? Number(body.purityRate) : null,
        status: 'PENDING',
      },
    });
    return { product };
  }

  async updateSupplierProduct(account: AuthedMobileAccount, productId: string, body: Record<string, any>) {
    if (!account.supplier) throw new ForbiddenException('Supplier profile not linked');
    const existing = await this.prisma.supplierProduct.findUnique({ where: { id: productId } });
    if (!existing) throw new NotFoundException('Product not found');
    if (existing.supplierId !== account.supplier.id) throw new ForbiddenException('You can only edit your own products.');

    const updated = await this.prisma.supplierProduct.update({
      where: { id: productId },
      data: {
        ...(body.name !== undefined ? { name: String(body.name).trim() } : {}),
        ...(body.category !== undefined ? { category: String(body.category).trim() } : {}),
        ...(body.images !== undefined ? { images: body.images } : {}),
        ...(body.description !== undefined ? { description: body.description ? String(body.description).trim() : null } : {}),
        ...(body.composition !== undefined ? { composition: body.composition ? String(body.composition).trim() : null } : {}),
        ...(body.availableQuantity !== undefined
          ? { availableQuantity: body.availableQuantity === '' || body.availableQuantity === null ? null : Number(body.availableQuantity) }
          : {}),
        ...(body.unit !== undefined ? { unit: body.unit ? String(body.unit).trim() : null } : {}),
        ...(body.packaging !== undefined ? { packaging: body.packaging ? String(body.packaging).trim() : null } : {}),
        ...(body.priceNgn !== undefined
          ? { priceNgn: body.priceNgn === '' || body.priceNgn === null ? null : Number(body.priceNgn) }
          : {}),
        ...(body.nafdacNumber !== undefined ? { nafdacNumber: body.nafdacNumber ? String(body.nafdacNumber).trim() : null } : {}),
        ...(body.regulatoryDocs !== undefined ? { regulatoryDocs: body.regulatoryDocs } : {}),
        ...(body.certifications !== undefined ? { certifications: body.certifications ? String(body.certifications).trim() : null } : {}),
        ...(body.isSeed !== undefined ? { isSeed: Boolean(body.isSeed) } : {}),
        ...(body.seedName !== undefined ? { seedName: body.seedName ? String(body.seedName).trim() : null } : {}),
        ...(body.cropType !== undefined ? { cropType: body.cropType ? String(body.cropType).trim() : null } : {}),
        ...(body.variety !== undefined ? { variety: body.variety ? String(body.variety).trim() : null } : {}),
        ...(body.seedCategory !== undefined ? { seedCategory: body.seedCategory ? String(body.seedCategory).trim() : null } : {}),
        ...(body.seedSource !== undefined ? { seedSource: body.seedSource ? String(body.seedSource).trim() : null } : {}),
        ...(body.nascCertDetails !== undefined ? { nascCertDetails: body.nascCertDetails ? String(body.nascCertDetails).trim() : null } : {}),
        ...(body.germinationRate !== undefined
          ? { germinationRate: body.germinationRate === '' || body.germinationRate === null ? null : Number(body.germinationRate) }
          : {}),
        ...(body.purityRate !== undefined
          ? { purityRate: body.purityRate === '' || body.purityRate === null ? null : Number(body.purityRate) }
          : {}),
        status: 'PENDING',
        adminNote: null,
      },
    });
    return { product: updated };
  }

  async deleteSupplierProduct(account: AuthedMobileAccount, productId: string) {
    if (!account.supplier) throw new ForbiddenException('Supplier profile not linked');
    const existing = await this.prisma.supplierProduct.findUnique({ where: { id: productId } });
    if (!existing) throw new NotFoundException('Product not found');
    if (existing.supplierId !== account.supplier.id) throw new ForbiddenException('You can only delete your own products.');
    await this.prisma.supplierProduct.delete({ where: { id: productId } });
    return { success: true };
  }

  // ── AGRO-DEALER ─────────────────────────────────────────────────────────────

  async getAgroDealerProfile(account: AuthedMobileAccount) {
    if (!account.agroDealer) throw new ForbiddenException('Agro-Dealer profile not linked');
    const agroDealer = await this.prisma.agroDealer.findUniqueOrThrow({ where: { id: account.agroDealer.id } });
    return { agroDealer };
  }

  async updateAgroDealerProfile(account: AuthedMobileAccount, body: Record<string, any>) {
    if (!account.agroDealer) throw new ForbiddenException('Agro-Dealer profile not linked');
    const submit = body.submit === true;
    const current = account.agroDealer;

    const businessName = (body.businessName ?? current.businessName ?? '').toString().trim();
    const businessType = body.businessType !== undefined ? String(body.businessType || '').trim() || null : current.businessType;
    const ownerName = (body.ownerName ?? current.ownerName ?? '').toString().trim();
    const phoneNumber = (body.phoneNumber ?? current.phoneNumber ?? '').toString().trim();
    const email = (body.email ?? current.email ?? '').toString().trim().toLowerCase();
    const businessAddress =
      body.businessAddress !== undefined ? String(body.businessAddress || '').trim() || null : current.businessAddress;
    const state = (body.state ?? current.state ?? '').toString().trim();
    const lga = (body.lga ?? current.lga ?? '').toString().trim();
    const nin = body.nin !== undefined ? String(body.nin || '').trim() || null : current.nin;
    const cacNumber = body.cacNumber !== undefined ? String(body.cacNumber || '').trim() || null : current.cacNumber;
    const description = body.description !== undefined ? String(body.description || '').trim() || null : current.description;
    const logoUrl = body.logoUrl !== undefined ? String(body.logoUrl || '').trim() || null : current.logoUrl;
    const productCategories = Array.isArray(body.productCategories)
      ? body.productCategories.map((c: unknown) => String(c).trim()).filter(Boolean)
      : current.productCategories;
    const supportingDocs = body.supportingDocs !== undefined ? body.supportingDocs : current.supportingDocs;

    if (submit) {
      if (!businessName || !businessType || !ownerName || !phoneNumber || !email || !businessAddress || !state || !lga) {
        throw new BadRequestException(
          'Business name, business type, owner name, phone, email, address, state, and LGA are required.',
        );
      }
      if (!productCategories.length) {
        throw new BadRequestException('Select at least one product category.');
      }
      if ((businessType === 'COMPANY' || businessType === 'DISTRIBUTOR' || businessType === 'WHOLESALER') && !cacNumber) {
        throw new BadRequestException('CAC registration number is required for companies, wholesalers, and distributors.');
      }
    }

    const updated = await this.prisma.agroDealer.update({
      where: { id: current.id },
      data: {
        businessName: businessName || current.businessName,
        businessType,
        ownerName: ownerName || current.ownerName,
        phoneNumber: phoneNumber || current.phoneNumber,
        email: email || current.email,
        businessAddress,
        state: state || current.state,
        lga: lga || current.lga,
        nin,
        cacNumber,
        description,
        logoUrl,
        productCategories,
        supportingDocs: supportingDocs ?? Prisma.JsonNull,
        ...(submit
          ? {
              isDraft: false,
              submittedAt: current.submittedAt ?? new Date(),
              status: current.status === 'APPROVED' ? 'APPROVED' : 'PENDING',
              adminNote: current.status === 'APPROVED' ? current.adminNote : null,
            }
          : {}),
      },
    });

    await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: {
        ...(body.logoUrl !== undefined && logoUrl ? { avatarUrl: logoUrl } : {}),
        ...(businessName ? { fullName: businessName } : {}),
        ...(state ? { state } : {}),
        ...(lga ? { lga } : {}),
      },
    });

    const refreshedAccount = await this.prisma.mobileAccount.findUniqueOrThrow({
      where: { id: account.id },
      include: mobileAccountInclude,
    });
    return { agroDealer: updated, session: await buildSession(this.prisma, refreshedAccount) };
  }

  private readCatalog(raw: unknown): Array<{
    id: string;
    name: string;
    category: string;
    unit: string;
    priceNgn: number;
    stockQty: number;
    inStock: boolean;
    description: string | null;
    updatedAt: string;
  }> {
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is any => !!item && typeof item === 'object' && typeof item.id === 'string');
  }

  async listAgroDealerCatalog(account: AuthedMobileAccount) {
    if (!account.agroDealer) throw new ForbiddenException('Agro-Dealer profile not linked');
    const dealer = await this.prisma.agroDealer.findUniqueOrThrow({
      where: { id: account.agroDealer.id },
      select: { catalogItems: true },
    });
    return { items: this.readCatalog(dealer.catalogItems) };
  }

  async addAgroDealerCatalogItem(account: AuthedMobileAccount, body: Record<string, any>) {
    if (!account.agroDealer) throw new ForbiddenException('Agro-Dealer profile not linked');
    const name = String(body.name || '').trim();
    const category = String(body.category || 'Seeds').trim();
    const unit = String(body.unit || 'Bag').trim();
    const priceNgn = Number(body.priceNgn);
    const stockQty = body.stockQty != null && body.stockQty !== '' ? Math.max(0, Number(body.stockQty)) : 0;
    if (!name || !Number.isFinite(priceNgn) || priceNgn < 0) {
      throw new BadRequestException('Product name and valid price (NGN) are required.');
    }

    const dealer = await this.prisma.agroDealer.findUniqueOrThrow({
      where: { id: account.agroDealer.id },
      select: { catalogItems: true, productCategories: true },
    });
    const items = this.readCatalog(dealer.catalogItems);
    const created = {
      id: `cat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      category,
      unit,
      priceNgn: Math.round(priceNgn),
      stockQty: Number.isFinite(stockQty) ? stockQty : 0,
      inStock: body.inStock !== false,
      description: body.description ? String(body.description).trim() : null,
      updatedAt: new Date().toISOString(),
    };
    const nextItems = [created, ...items];
    const nextCategories = Array.from(new Set([...(dealer.productCategories || []), category]));

    await this.prisma.agroDealer.update({
      where: { id: account.agroDealer.id },
      data: {
        catalogItems: nextItems as unknown as Prisma.InputJsonValue,
        productCategories: nextCategories,
      },
    });
    return { item: created, items: nextItems };
  }

  async updateAgroDealerCatalogItem(
    account: AuthedMobileAccount,
    itemId: string,
    body: Record<string, any>,
  ) {
    if (!account.agroDealer) throw new ForbiddenException('Agro-Dealer profile not linked');
    const dealer = await this.prisma.agroDealer.findUniqueOrThrow({
      where: { id: account.agroDealer.id },
      select: { catalogItems: true },
    });
    const items = this.readCatalog(dealer.catalogItems);
    const idx = items.findIndex((i) => i.id === itemId);
    if (idx === -1) throw new NotFoundException('Catalog item not found');

    const prev = items[idx];
    const nextPrice = body.priceNgn !== undefined ? Number(body.priceNgn) : prev.priceNgn;
    const nextQty = body.stockQty !== undefined ? Number(body.stockQty) : prev.stockQty;
    const updated = {
      ...prev,
      name: body.name !== undefined ? String(body.name).trim() || prev.name : prev.name,
      category: body.category !== undefined ? String(body.category).trim() || prev.category : prev.category,
      unit: body.unit !== undefined ? String(body.unit).trim() || prev.unit : prev.unit,
      priceNgn: Number.isFinite(nextPrice) && nextPrice >= 0 ? Math.round(nextPrice) : prev.priceNgn,
      stockQty: Number.isFinite(nextQty) && nextQty >= 0 ? nextQty : prev.stockQty,
      inStock: body.inStock !== undefined ? Boolean(body.inStock) : prev.inStock,
      description:
        body.description !== undefined
          ? String(body.description || '').trim() || null
          : prev.description,
      updatedAt: new Date().toISOString(),
    };
    const nextItems = [...items];
    nextItems[idx] = updated;
    await this.prisma.agroDealer.update({
      where: { id: account.agroDealer.id },
      data: { catalogItems: nextItems as unknown as Prisma.InputJsonValue },
    });
    return { item: updated, items: nextItems };
  }

  async deleteAgroDealerCatalogItem(account: AuthedMobileAccount, itemId: string) {
    if (!account.agroDealer) throw new ForbiddenException('Agro-Dealer profile not linked');
    const dealer = await this.prisma.agroDealer.findUniqueOrThrow({
      where: { id: account.agroDealer.id },
      select: { catalogItems: true },
    });
    const items = this.readCatalog(dealer.catalogItems);
    const nextItems = items.filter((i) => i.id !== itemId);
    if (nextItems.length === items.length) throw new NotFoundException('Catalog item not found');
    await this.prisma.agroDealer.update({
      where: { id: account.agroDealer.id },
      data: { catalogItems: nextItems as unknown as Prisma.InputJsonValue },
    });
    return { success: true, items: nextItems };
  }

  async getAgroDealerDashboard(account: AuthedMobileAccount) {
    if (!account.agroDealer) throw new ForbiddenException('Agro-Dealer profile not linked');
    const a = await this.prisma.agroDealer.findUniqueOrThrow({
      where: { id: account.agroDealer.id },
    });
    const catalog = this.readCatalog(a.catalogItems);
    const [stateFarmers, lgaFarmers, announcements] = await Promise.all([
      a.state
        ? this.prisma.farmer.count({ where: { state: ieq(a.state), status: 'APPROVED' } })
        : Promise.resolve(0),
      a.state && a.lga
        ? this.prisma.farmer.count({ where: { state: ieq(a.state), lga: ieq(a.lga), status: 'APPROVED' } })
        : Promise.resolve(0),
      this.prisma.announcement.findMany({
        where: {
          isPublished: true,
          OR: [
            { targetRoles: { has: 'AGRO_DEALER' } },
            { targetRoles: { has: 'ALL' } },
          ],
        },
        orderBy: { publishedAt: 'desc' },
        take: 6,
        select: { id: true, title: true, summary: true, category: true, imageUrl: true, publishedAt: true },
      }),
    ]);

    return {
      profile: a,
      catalog,
      metrics: {
        categoriesCount: a.productCategories.length,
        catalogCount: catalog.length,
        inStockCount: catalog.filter((c) => c.inStock).length,
        lgaFarmers,
        stateFarmers,
      },
      announcements,
    };
  }

  // ── OFF-TAKER ───────────────────────────────────────────────────────────────

  async getOffTakerProfile(account: AuthedMobileAccount) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const offTaker = await this.prisma.offTaker.findUniqueOrThrow({
      where: { id: account.offTaker.id },
      include: {
        warehouses: { orderBy: { createdAt: 'asc' } },
        commodityRequirements: { orderBy: { createdAt: 'asc' } },
        procurementRequests: { orderBy: { createdAt: 'desc' }, take: 25 },
      },
    });
    return { offTaker };
  }

  async updateOffTakerProfile(account: AuthedMobileAccount, body: Record<string, any>) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const submit = body.submit === true;
    const current = account.offTaker;

    const companyName = (body.companyName ?? current.companyName ?? '').toString().trim();
    const companyType = body.companyType !== undefined ? String(body.companyType || '').trim() || null : current.companyType;
    const cacNumber = body.cacNumber !== undefined ? String(body.cacNumber || '').trim() || null : current.cacNumber;
    const contactName = (body.contactName ?? current.contactName ?? '').toString().trim();
    const contactRole = body.contactRole !== undefined ? String(body.contactRole || '').trim() || null : current.contactRole;
    const officialEmail = (body.officialEmail ?? current.officialEmail ?? '').toString().trim().toLowerCase();
    const phoneNumber = (body.phoneNumber ?? current.phoneNumber ?? '').toString().trim();
    const companyAddress =
      body.companyAddress !== undefined ? String(body.companyAddress || '').trim() || null : current.companyAddress;
    const state = (body.state ?? current.state ?? '').toString().trim();
    const lga = (body.lga ?? current.lga ?? '').toString().trim();
    const description = body.description !== undefined ? String(body.description || '').trim() || null : current.description;
    const logoUrl = body.logoUrl !== undefined ? String(body.logoUrl || '').trim() || null : current.logoUrl;
    const supportingDocs = body.supportingDocs !== undefined ? body.supportingDocs : current.supportingDocs;

    if (submit) {
      if (!companyName || !companyType || !contactName || !officialEmail || !phoneNumber || !companyAddress || !state || !lga) {
        throw new BadRequestException(
          'Company name, type, contact name, official email, phone, address, state, and LGA are required.',
        );
      }
      const [warehouseCount, reqCount] = await Promise.all([
        this.prisma.offTakerWarehouse.count({ where: { offTakerId: current.id } }),
        this.prisma.offTakerCommodityRequirement.count({ where: { offTakerId: current.id } }),
      ]);
      if (warehouseCount < 1) {
        throw new BadRequestException('Add at least one warehouse or delivery location before submitting.');
      }
      if (reqCount < 1) {
        throw new BadRequestException('Add at least one commodity requirement before submitting.');
      }
    }

    const updated = await this.prisma.offTaker.update({
      where: { id: current.id },
      data: {
        companyName: companyName || current.companyName,
        companyType,
        cacNumber,
        contactName: contactName || current.contactName,
        contactRole,
        officialEmail: officialEmail || current.officialEmail,
        phoneNumber: phoneNumber || current.phoneNumber,
        companyAddress,
        state: state || current.state,
        lga: lga || current.lga,
        description,
        logoUrl,
        supportingDocs: supportingDocs ?? Prisma.JsonNull,
        ...(submit
          ? {
              isDraft: false,
              submittedAt: current.submittedAt ?? new Date(),
              status: current.status === 'APPROVED' ? 'APPROVED' : 'PENDING',
              adminNote: current.status === 'APPROVED' ? current.adminNote : null,
            }
          : {}),
      },
      include: {
        warehouses: { orderBy: { createdAt: 'asc' } },
        commodityRequirements: { orderBy: { createdAt: 'asc' } },
      },
    });

    await this.prisma.mobileAccount.update({
      where: { id: account.id },
      data: {
        ...(body.logoUrl !== undefined && logoUrl ? { avatarUrl: logoUrl } : {}),
        ...(companyName ? { fullName: companyName } : {}),
        ...(state ? { state } : {}),
        ...(lga ? { lga } : {}),
      },
    });

    const refreshedAccount = await this.prisma.mobileAccount.findUniqueOrThrow({
      where: { id: account.id },
      include: mobileAccountInclude,
    });
    return { offTaker: updated, session: await buildSession(this.prisma, refreshedAccount) };
  }

  async addWarehouse(account: AuthedMobileAccount, body: Record<string, any>) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const name = String(body.name || '').trim();
    const address = String(body.address || '').trim();
    const state = String(body.state || '').trim();
    const lga = String(body.lga || '').trim();
    const contactName = String(body.contactName || '').trim();
    const contactPhone = String(body.contactPhone || '').trim();
    if (!name || !address || !state || !lga || !contactName || !contactPhone) {
      throw new BadRequestException('Warehouse name, address, state, LGA, contact name, and phone are required.');
    }
    const warehouse = await this.prisma.offTakerWarehouse.create({
      data: {
        offTakerId: account.offTaker.id,
        name,
        address,
        state,
        lga,
        contactName,
        contactPhone,
        deliveryInstructions: body.deliveryInstructions ? String(body.deliveryInstructions).trim() : null,
      },
    });
    return { warehouse };
  }

  async deleteWarehouse(account: AuthedMobileAccount, warehouseId: string) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const w = await this.prisma.offTakerWarehouse.findUnique({ where: { id: warehouseId } });
    if (!w) throw new NotFoundException('Warehouse not found');
    if (w.offTakerId !== account.offTaker.id) throw new ForbiddenException('Access denied');
    await this.prisma.offTakerWarehouse.delete({ where: { id: warehouseId } });
    return { success: true };
  }

  async addCommodityRequirement(account: AuthedMobileAccount, body: Record<string, any>) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const commodity = String(body.commodity || '').trim();
    const requiredQuantity = Number(body.requiredQuantity);
    const unit = String(body.unit || '').trim();
    if (!commodity || !Number.isFinite(requiredQuantity) || requiredQuantity <= 0 || !unit) {
      throw new BadRequestException('Commodity, positive quantity, and unit are required.');
    }
    const requirement = await this.prisma.offTakerCommodityRequirement.create({
      data: {
        offTakerId: account.offTaker.id,
        commodity,
        requiredQuantity,
        unit,
        requiredGrade: body.requiredGrade ? String(body.requiredGrade).trim() : null,
        variety: body.variety ? String(body.variety).trim() : null,
        rawMaterialSpecs: body.rawMaterialSpecs ? String(body.rawMaterialSpecs).trim() : null,
        moistureContent: body.moistureContent ? String(body.moistureContent).trim() : null,
        preferredWarehouseId: body.preferredWarehouseId ? String(body.preferredWarehouseId).trim() : null,
        deliveryPeriod: body.deliveryPeriod ? String(body.deliveryPeriod).trim() : null,
        notes: body.notes ? String(body.notes).trim() : null,
      },
    });
    return { requirement };
  }

  async deleteCommodityRequirement(account: AuthedMobileAccount, reqId: string) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const r = await this.prisma.offTakerCommodityRequirement.findUnique({ where: { id: reqId } });
    if (!r) throw new NotFoundException('Commodity requirement not found');
    if (r.offTakerId !== account.offTaker.id) throw new ForbiddenException('Access denied');
    await this.prisma.offTakerCommodityRequirement.delete({ where: { id: reqId } });
    return { success: true };
  }

  async listProcurementRequests(account: AuthedMobileAccount) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const requests = await this.prisma.procurementRequest.findMany({
      where: { offTakerId: account.offTaker.id },
      include: { warehouse: true },
      orderBy: { createdAt: 'desc' },
    });
    return { requests };
  }

  async createProcurementRequest(account: AuthedMobileAccount, body: Record<string, any>) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');

    const commodity = String(body.commodity || '').trim();
    const quantity = Number(body.quantity);
    const unit = String(body.unit || '').trim();
    if (!commodity || !Number.isFinite(quantity) || quantity <= 0 || !unit) {
      throw new BadRequestException('Commodity, positive quantity, and unit are required.');
    }

    let warehouseAddress: string | null = body.deliveryAddress ? String(body.deliveryAddress).trim() : null;
    const warehouseId = body.warehouseId ? String(body.warehouseId).trim() : null;
    if (warehouseId) {
      const wh = await this.prisma.offTakerWarehouse.findUnique({ where: { id: warehouseId } });
      if (!wh || wh.offTakerId !== account.offTaker.id) {
        throw new BadRequestException('Selected warehouse was not found on your profile.');
      }
      if (!warehouseAddress) {
        warehouseAddress = `${wh.name}, ${wh.address}, ${wh.lga}, ${wh.state}`;
      }
    }

    const requestCode = generateId('NFSG-PRQ');
    const created = await this.prisma.procurementRequest.create({
      data: {
        requestCode,
        offTakerId: account.offTaker.id,
        warehouseId,
        commodity,
        quantity,
        unit,
        qualityRequirements: body.qualityRequirements ? String(body.qualityRequirements).trim() : null,
        variety: body.variety ? String(body.variety).trim() : null,
        moistureContent: body.moistureContent ? String(body.moistureContent).trim() : null,
        deliveryAddress: warehouseAddress,
        deliveryPeriod: body.deliveryPeriod ? String(body.deliveryPeriod).trim() : null,
        notes: body.notes ? String(body.notes).trim() : null,
        status: 'SUBMITTED',
      },
      include: { warehouse: true },
    });

    const mailRes = await this.mail.sendProcurementRequestNotification({
      requestCode: created.requestCode,
      offTakerId: account.offTaker.offTakerId,
      companyName: account.offTaker.companyName,
      contactName: account.offTaker.contactName,
      officialEmail: account.offTaker.officialEmail,
      phoneNumber: account.offTaker.phoneNumber,
      commodity: created.commodity,
      quantity: created.quantity,
      unit: created.unit,
      qualityRequirements: created.qualityRequirements,
      variety: created.variety,
      moistureContent: created.moistureContent,
      deliveryAddress: created.deliveryAddress,
      deliveryPeriod: created.deliveryPeriod,
      notes: created.notes,
    });

    const updated = await this.prisma.procurementRequest.update({
      where: { id: created.id },
      data: mailRes.ok
        ? { emailSentAt: new Date(), emailError: null }
        : { emailError: mailRes.error || 'Email delivery failed' },
      include: { warehouse: true },
    });

    return {
      request: updated,
      emailDelivered: mailRes.ok,
      warning: mailRes.ok ? null : 'Request saved, but email notification is queued for retry.',
    };
  }

  async retryProcurementEmail(account: AuthedMobileAccount, requestId: string) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const existing = await this.prisma.procurementRequest.findUnique({ where: { id: requestId } });
    if (!existing) throw new NotFoundException('Procurement request not found');
    if (existing.offTakerId !== account.offTaker.id) throw new ForbiddenException('Access denied');

    const mailRes = await this.mail.sendProcurementRequestNotification({
      requestCode: existing.requestCode,
      offTakerId: account.offTaker.offTakerId,
      companyName: account.offTaker.companyName,
      contactName: account.offTaker.contactName,
      officialEmail: account.offTaker.officialEmail,
      phoneNumber: account.offTaker.phoneNumber,
      commodity: existing.commodity,
      quantity: existing.quantity,
      unit: existing.unit,
      qualityRequirements: existing.qualityRequirements,
      variety: existing.variety,
      moistureContent: existing.moistureContent,
      deliveryAddress: existing.deliveryAddress,
      deliveryPeriod: existing.deliveryPeriod,
      notes: existing.notes,
    });

    const updated = await this.prisma.procurementRequest.update({
      where: { id: existing.id },
      data: mailRes.ok
        ? { emailSentAt: new Date(), emailError: null }
        : { emailError: mailRes.error || 'Email delivery failed' },
      include: { warehouse: true },
    });
    return { request: updated, emailDelivered: mailRes.ok };
  }

  async cancelProcurementRequest(account: AuthedMobileAccount, requestId: string) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const existing = await this.prisma.procurementRequest.findUnique({ where: { id: requestId } });
    if (!existing) throw new NotFoundException('Procurement request not found');
    if (existing.offTakerId !== account.offTaker.id) throw new ForbiddenException('Access denied');
    if (existing.status === 'FULFILLED') {
      throw new BadRequestException('Fulfilled requests cannot be cancelled.');
    }
    const updated = await this.prisma.procurementRequest.update({
      where: { id: requestId },
      data: { status: 'CANCELLED' },
      include: { warehouse: true },
    });
    return { request: updated };
  }

  async getOffTakerDashboard(account: AuthedMobileAccount) {
    if (!account.offTaker) throw new ForbiddenException('Off-Taker profile not linked');
    const [offTaker, announcements] = await Promise.all([
      this.prisma.offTaker.findUniqueOrThrow({
        where: { id: account.offTaker.id },
        include: {
          warehouses: { orderBy: { createdAt: 'asc' } },
          commodityRequirements: { orderBy: { createdAt: 'asc' } },
          procurementRequests: { include: { warehouse: true }, orderBy: { createdAt: 'desc' } },
        },
      }),
      this.prisma.announcement.findMany({
        where: {
          isPublished: true,
          OR: [
            { targetRoles: { has: 'OFF_TAKER' } },
            { targetRoles: { has: 'ALL' } },
          ],
        },
        orderBy: { publishedAt: 'desc' },
        take: 6,
        select: { id: true, title: true, summary: true, category: true, imageUrl: true, publishedAt: true },
      }),
    ]);

    return {
      profile: offTaker,
      metrics: {
        warehouses: offTaker.warehouses.length,
        commodities: offTaker.commodityRequirements.length,
        requests: offTaker.procurementRequests.length,
        activeRequests: offTaker.procurementRequests.filter((r) => r.status !== 'FULFILLED' && r.status !== 'CANCELLED').length,
      },
      announcements,
    };
  }
}
