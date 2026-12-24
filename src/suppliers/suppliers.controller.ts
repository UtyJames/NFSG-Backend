import {
  BadRequestException,
  Body,
  Controller,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { SuppliersService } from './suppliers.service';
import { RegisterSupplierDto } from './dto/supplier.dto';
import { Public } from '../common/decorators/public.decorator';
import { RateLimit } from '../common/guards/rate-limit.guard';

const SAFE_CERT_MIME = /^(image\/(jpeg|jpg|png|webp)|application\/pdf)$/i;

@ApiTags('Suppliers')
@Controller('suppliers')
export class SuppliersController {
  constructor(private suppliersService: SuppliersService) {}

  @Public()
  @RateLimit(15, 900, 'supplier-register')
  @Post('register')
  @ApiOperation({ summary: 'Register a new supplier (with optional FISS certificate file)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('fissCertificatePhoto', {
      storage: memoryStorage(),
      limits: { fileSize: 10 * 1024 * 1024 },
      fileFilter: (_req, file, cb) => {
        if (!SAFE_CERT_MIME.test(file.mimetype)) {
          return cb(new BadRequestException('Certificate must be a JPG, PNG, WebP, or PDF file.'), false);
        }
        cb(null, true);
      },
    }),
  )
  register(
    @Body() body: RegisterSupplierDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.suppliersService.register(body, file);
  }
}

