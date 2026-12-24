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
import { DistributorsService } from './distributors.service';
import { RegisterDistributorDto } from './dto/distributor.dto';
import { Public } from '../common/decorators/public.decorator';
import { RateLimit } from '../common/guards/rate-limit.guard';

const SAFE_CERT_MIME = /^(image\/(jpeg|jpg|png|webp)|application\/pdf)$/i;

@ApiTags('Distributors')
@Controller('distributors')
export class DistributorsController {
  constructor(private distributorsService: DistributorsService) {}

  @Public()
  @RateLimit(15, 900, 'distributor-register')
  @Post('register')
  @ApiOperation({ summary: 'Register a new distributor (with optional NAIDA certificate file)' })
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FileInterceptor('naidaCertificate', {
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
    @Body() body: RegisterDistributorDto,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.distributorsService.register(body, file);
  }
}

