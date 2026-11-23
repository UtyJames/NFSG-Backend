import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MessageAttachment, MessageKind } from '@prisma/client';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { createReadStream } from 'fs';
import { mkdir, stat, writeFile } from 'fs/promises';
import { basename, join } from 'path';
import { UploadService } from '../../upload/upload.service';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_DOC_AUDIO_BYTES = 10 * 1024 * 1024;
const DOWNLOAD_TOKEN_TTL_SEC = 10 * 60;

export interface AttachmentTokenPayload {
  aid: string;
  cid: string;
  uid: string;
  exp: number;
}

@Injectable()
export class AttachmentStorageService {
  private readonly downloadSecret: string;

  constructor(
    private config: ConfigService,
    private uploadService: UploadService,
  ) {
    const base = config.getOrThrow<string>('JWT_SECRET');
    this.downloadSecret = createHmac('sha256', base).update('nfsg-chat-attachment-v1').digest('hex');
  }

  static localDir() {
    return join(process.cwd(), '.mobile-private-uploads');
  }

  private get useLocalDriver(): boolean {
    return this.config.get<string>('MOBILE_UPLOAD_DRIVER') === 'local' && process.env.NODE_ENV !== 'production';
  }

  resolveKindAndValidate(
    file: Express.Multer.File,
    kindHint?: string,
  ): { kind: MessageKind; safeName: string; ext: string; mimeType: string } {
    if (!file || !file.buffer?.byteLength) {
      throw new BadRequestException('No attachment file was uploaded');
    }

    const mime = (file.mimetype || '').toLowerCase().split(';')[0].trim();
    const rawName = basename(file.originalname || 'attachment');
    const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || 'attachment';
    const rawExt = (safeName.split('.').pop() || '').replace(/[^a-z0-9]/gi, '').toLowerCase();

    if (/^image\/(jpeg|jpg|png|webp|heic|heif)$/.test(mime)) {
      if (file.size > MAX_IMAGE_BYTES) {
        throw new BadRequestException('Image attachments must be 8 MB or smaller');
      }
      return { kind: 'IMAGE', safeName, ext: rawExt || 'jpg', mimeType: mime === 'image/jpg' ? 'image/jpeg' : mime };
    }

    if (
      /^(application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|text\/plain)$/.test(
        mime,
      )
    ) {
      if (file.size > MAX_DOC_AUDIO_BYTES) {
        throw new BadRequestException('Document attachments must be 10 MB or smaller');
      }
      const fallbackExt = mime === 'application/pdf' ? 'pdf' : mime === 'text/plain' ? 'txt' : 'docx';
      return { kind: 'DOCUMENT', safeName, ext: rawExt || fallbackExt, mimeType: mime };
    }

    const isAudioMime = /^audio\/(m4a|mp4|x-m4a|aac|mpeg|mp3|ogg|webm|wav|x-wav|3gpp|3gpp2|caf|x-caf)$/.test(mime);
    const isAudioFallback =
      kindHint === 'VOICE_NOTE' &&
      (mime === 'application/octet-stream' || mime === 'video/mp4') &&
      /^(m4a|mp4|aac|mp3|ogg|webm|wav|3gp|caf)$/.test(rawExt);

    if (isAudioMime || isAudioFallback) {
      if (file.size > MAX_DOC_AUDIO_BYTES) {
        throw new BadRequestException('Voice notes must be 10 MB or smaller');
      }
      return {
        kind: 'VOICE_NOTE',
        safeName,
        ext: rawExt || 'm4a',
        mimeType: isAudioMime ? mime : 'audio/mp4',
      };
    }

    throw new BadRequestException('Unsupported file type. Upload an image, PDF/Word/text document, or audio voice note.');
  }

  async storePrivateAttachment(
    conversationId: string,
    file: Express.Multer.File,
    ext: string,
    mimeType: string,
  ): Promise<{ storageDriver: 'local' | 'r2'; storageKey: string }> {
    const cleanConvId = conversationId.replace(/[^a-zA-Z0-9_-]/g, '');
    const objectName = `${randomBytes(16).toString('hex')}.${ext}`;

    if (this.useLocalDriver) {
      const dir = join(AttachmentStorageService.localDir(), cleanConvId);
      await mkdir(dir, { recursive: true });
      const relKey = `${cleanConvId}/${objectName}`;
      await writeFile(join(AttachmentStorageService.localDir(), relKey), file.buffer);
      return { storageDriver: 'local', storageKey: relKey };
    }

    const storageKey = `mobile-private/chat/${cleanConvId}/${objectName}`;
    await this.uploadService.putPrivateObject(storageKey, file.buffer, mimeType);
    return { storageDriver: 'r2', storageKey };
  }

  signDownloadToken(attachmentId: string, conversationId: string, accountId: string): string {
    const payload: AttachmentTokenPayload = {
      aid: attachmentId,
      cid: conversationId,
      uid: accountId,
      exp: Math.floor(Date.now() / 1000) + DOWNLOAD_TOKEN_TTL_SEC,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.downloadSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifyDownloadToken(token: string): AttachmentTokenPayload | null {
    const parts = (token || '').split('.');
    if (parts.length !== 2) return null;
    const [encoded, providedSig] = parts;
    const expectedSig = createHmac('sha256', this.downloadSecret).update(encoded).digest('base64url');
    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as AttachmentTokenPayload;
      if (!payload?.aid || !payload?.cid || !payload?.uid || !payload?.exp) return null;
      if (payload.exp < Math.floor(Date.now() / 1000)) return null;
      return payload;
    } catch {
      return null;
    }
  }

  async openDownloadStream(
    attachment: Pick<MessageAttachment, 'storageDriver' | 'storageKey' | 'mimeType' | 'fileName'>,
    rangeHeader?: string,
  ): Promise<{
    stream: NodeJS.ReadableStream;
    statusCode: 200 | 206;
    contentType: string;
    contentLength?: number;
    contentRange?: string;
    acceptRanges: string;
    fileName: string;
  }> {
    if (attachment.storageDriver === 'local') {
      const fullPath = join(AttachmentStorageService.localDir(), attachment.storageKey);
      let fileStat: { size: number };
      try {
        fileStat = await stat(fullPath);
      } catch {
        throw new NotFoundException('Attachment file not found');
      }
      const total = fileStat.size;
      if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader.trim())) {
        const [, rawStart, rawEnd] = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i)!;
        const start = rawStart ? Math.min(Number(rawStart), Math.max(0, total - 1)) : 0;
        const end = rawEnd ? Math.min(Number(rawEnd), Math.max(0, total - 1)) : Math.max(0, total - 1);
        const chunkLen = Math.max(0, end - start + 1);
        return {
          stream: createReadStream(fullPath, { start, end }),
          statusCode: 206,
          contentType: attachment.mimeType,
          contentLength: chunkLen,
          contentRange: `bytes ${start}-${end}/${total}`,
          acceptRanges: 'bytes',
          fileName: attachment.fileName,
        };
      }
      return {
        stream: createReadStream(fullPath),
        statusCode: 200,
        contentType: attachment.mimeType,
        contentLength: total,
        acceptRanges: 'bytes',
        fileName: attachment.fileName,
      };
    }

    try {
      const obj = await this.uploadService.getPrivateObject(attachment.storageKey, rangeHeader);
      if (!obj.body) throw new NotFoundException('Attachment object missing');
      return {
        stream: obj.body,
        statusCode: obj.contentRange ? 206 : 200,
        contentType: obj.contentType || attachment.mimeType,
        contentLength: obj.contentLength,
        contentRange: obj.contentRange,
        acceptRanges: obj.acceptRanges || 'bytes',
        fileName: attachment.fileName,
      };
    } catch {
      throw new NotFoundException('Attachment could not be loaded');
    }
  }
}
