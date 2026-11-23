import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { randomUUID } from 'crypto';

@Injectable()
export class UploadService {
  private readonly s3: S3Client | null = null;
  private readonly bucket: string = '';
  private readonly publicUrl: string = '';

  constructor(private config: ConfigService) {
    const driver = config.get<string>('MOBILE_UPLOAD_DRIVER')?.trim();
    const bucket = config.get<string>('R2_BUCKET_NAME')?.trim() || '';
    const publicUrl = (config.get<string>('R2_PUBLIC_URL') || '').trim().replace(/\/$/, '');
    const rawAccountId = config.get<string>('R2_ACCOUNT_ID') || '';
    const accessKeyId = config.get<string>('R2_ACCESS_KEY_ID')?.trim() || '';
    const secretAccessKey = config.get<string>('R2_SECRET_ACCESS_KEY')?.trim() || '';

    if (bucket && rawAccountId && accessKeyId && secretAccessKey) {
      this.bucket = bucket;
      this.publicUrl = publicUrl;
      const accountId = rawAccountId
        .trim()
        .replace(/^["'\\]+|["'\\]+$/g, '')
        .trim()
        .replace(/^https?:\/\//, '')
        .replace(/\.r2\.cloudflarestorage\.com.*$/, '')
        .trim();

      this.s3 = new S3Client({
        region: 'auto',
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
      });
    } else if (driver !== 'local') {
      config.getOrThrow<string>('R2_BUCKET_NAME');
      config.getOrThrow<string>('R2_PUBLIC_URL');
      config.getOrThrow<string>('R2_ACCOUNT_ID');
      config.getOrThrow<string>('R2_ACCESS_KEY_ID');
      config.getOrThrow<string>('R2_SECRET_ACCESS_KEY');
    }
  }

  private client(): S3Client {
    if (!this.s3 || !this.bucket) {
      throw new Error('R2 storage is not configured');
    }
    return this.s3;
  }

  async uploadFile(
    file: Express.Multer.File,
    folder: string = 'certificates',
  ): Promise<string> {
    const ext = file.originalname.split('.').pop();
    const key = `${folder}/${randomUUID()}.${ext}`;

    await this.client().send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
        ContentLength: file.size,
      }),
    );

    return `${this.publicUrl}/${key}`;
  }

  async putPrivateObject(key: string, buffer: Buffer, contentType: string): Promise<void> {
    await this.client().send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: buffer,
        ContentType: contentType,
        ContentLength: buffer.byteLength,
      }),
    );
  }

  async getPrivateObject(key: string, range?: string) {
    const res = await this.client().send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ...(range ? { Range: range } : {}),
      }),
    );
    return {
      body: res.Body as NodeJS.ReadableStream | undefined,
      contentType: res.ContentType,
      contentLength: res.ContentLength,
      contentRange: res.ContentRange,
      acceptRanges: res.AcceptRanges || 'bytes',
    };
  }
}
