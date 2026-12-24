import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { mkdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { resolveSafeUploadExt, UploadService } from '../../upload/upload.service';

/**
 * Evidence photo storage. Production uses the existing Cloudflare R2 UploadService.
 * Local development can set MOBILE_UPLOAD_DRIVER=local so test images never reach the production bucket.
 */
@Injectable()
export class MobileUploadService {
  constructor(
    private config: ConfigService,
    private r2: UploadService,
  ) {}

  static localDir() {
    return join(process.cwd(), '.mobile-uploads');
  }

  async save(file: Express.Multer.File, folder: string) {
    const safeExt = resolveSafeUploadExt(file?.mimetype);
    if (this.config.get('MOBILE_UPLOAD_DRIVER') === 'local' && process.env.NODE_ENV !== 'production') {
      const name = `${randomUUID()}.${safeExt}`;
      await mkdir(MobileUploadService.localDir(), { recursive: true });
      await writeFile(join(MobileUploadService.localDir(), name), file.buffer);
      const base = (this.config.get('PUBLIC_API_URL') || `http://localhost:${this.config.get('PORT') || 3001}`).replace(/\/$/, '');
      return { url: `${base}/mobile-files/${name}` };
    }
    return { url: await this.r2.uploadFile(file, folder) };
  }
}
