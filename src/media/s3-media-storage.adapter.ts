import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, createHmac } from 'node:crypto';
import {
  MediaStoragePort,
  ObjectVerificationResult,
  PresignedUploadUrlResult,
} from '../integration/media/media-storage.port';
import { ReviewException } from '../common/filters/http-exception.filter';

const CONTENT_TYPE_TO_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const EMPTY_PAYLOAD_HASH = createHash('sha256').update('').digest('hex');

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate, dateStamp: amzDate.slice(0, 8) };
}

/** AWS SigV4 S3/MinIO adapter implemented with Node built-in crypto/fetch.
 *  Fails explicitly with 503 REVIEW_DEPENDENCY_UNAVAILABLE when S3 is disabled/unconfigured. */
@Injectable()
export class S3MediaStorageAdapter implements MediaStoragePort {
  constructor(private readonly config: ConfigService) {}

  async generateUploadUrl(
    reviewId: string,
    mediaId: string,
    contentType: string,
    ttlSeconds: number,
  ): Promise<PresignedUploadUrlResult> {
    const cfg = this.getRequiredConfig();
    const ext = CONTENT_TYPE_TO_EXT[contentType.toLowerCase()];
    if (!ext) {
      throw new ReviewException('REVIEW_MEDIA_INVALID', `Unsupported content_type: ${contentType}`);
    }

    const objectKey = `reviews/${reviewId}/media-${mediaId}.${ext}`;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);
    const { amzDate, dateStamp } = formatAmzDate(now);

    const endpointUrl = new URL(cfg.endpoint);
    const canonicalUri = this.buildCanonicalUri(cfg.bucket, objectKey, cfg.forcePathStyle);
    const host = this.buildHost(endpointUrl, cfg.bucket, cfg.forcePathStyle);
    const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;

    const queryParams: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${cfg.accessKey}/${credentialScope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(ttlSeconds)],
      ['X-Amz-SignedHeaders', 'host'],
    ];

    const canonicalQueryString = queryParams
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');

    const canonicalRequest = [
      'PUT',
      canonicalUri,
      canonicalQueryString,
      `host:${host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const signingKey = this.deriveSigningKey(cfg.secretKey, dateStamp, cfg.region);
    const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

    const uploadUrl = `${endpointUrl.protocol}//${host}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;

    return {
      media_id: mediaId,
      object_key: objectKey,
      upload_url: uploadUrl,
      expires_at: expiresAt,
    };
  }

  async verifyObject(objectKey: string): Promise<ObjectVerificationResult> {
    const cfg = this.getRequiredConfig();
    const { url, headers } = this.signRequest('HEAD', objectKey, cfg);

    let response: Response;
    try {
      response = await fetch(url, { method: 'HEAD', headers });
    } catch (error) {
      throw new ReviewException(
        'REVIEW_DEPENDENCY_UNAVAILABLE',
        `Object storage verification failed: ${error instanceof Error ? error.message : 'network error'}`,
      );
    }

    if (response.status === 404) {
      return { exists: false };
    }

    if (!response.ok) {
      throw new ReviewException(
        'REVIEW_DEPENDENCY_UNAVAILABLE',
        `Object storage returned unexpected status ${response.status}.`,
      );
    }

    const contentLengthHeader = response.headers.get('content-length');
    const sizeBytes = contentLengthHeader !== null ? Number(contentLengthHeader) : undefined;
    const contentType = response.headers.get('content-type') ?? undefined;
    const etag = response.headers.get('etag')?.replace(/"/g, '') ?? undefined;

    return {
      exists: true,
      size_bytes: sizeBytes !== undefined && Number.isFinite(sizeBytes) ? sizeBytes : undefined,
      content_type: contentType,
      etag,
    };
  }

  getPublicUrl(objectKey: string): string {
    const cdnBase = (
      this.config.get<string>('CDN_BASE_URL') ??
      process.env['CDN_BASE_URL'] ??
      'https://cdn.taca.vn/r'
    ).replace(/\/+$/, '');
    const normalizedKey = objectKey.replace(/^\/+/, '');
    return `${cdnBase}/${normalizedKey}`;
  }

  async deleteObject(objectKey: string): Promise<void> {
    const cfg = this.getRequiredConfig();
    const { url, headers } = this.signRequest('DELETE', objectKey, cfg);

    let response: Response;
    try {
      response = await fetch(url, { method: 'DELETE', headers });
    } catch (error) {
      throw new ReviewException(
        'REVIEW_DEPENDENCY_UNAVAILABLE',
        `Object storage delete failed: ${error instanceof Error ? error.message : 'network error'}`,
      );
    }

    if (!response.ok && response.status !== 404) {
      throw new ReviewException(
        'REVIEW_DEPENDENCY_UNAVAILABLE',
        `Object storage delete returned unexpected status ${response.status}.`,
      );
    }
  }

  private getRequiredConfig(): {
    endpoint: string;
    region: string;
    bucket: string;
    accessKey: string;
    secretKey: string;
    forcePathStyle: boolean;
  } {
    const enabledRaw = this.config.get<boolean | string>('S3_ENABLED');
    const isEnabled = enabledRaw === true || enabledRaw === 'true';

    if (!isEnabled) {
      throw new ReviewException(
        'REVIEW_DEPENDENCY_UNAVAILABLE',
        'Object storage (S3/MinIO) is not enabled.',
      );
    }

    const endpoint = this.config.get<string>('S3_ENDPOINT')?.trim();
    const bucket = this.config.get<string>('S3_BUCKET')?.trim();
    const accessKey = this.config.get<string>('S3_ACCESS_KEY')?.trim();
    const secretKey = this.config.get<string>('S3_SECRET_KEY')?.trim();
    const region = this.config.get<string>('S3_REGION')?.trim() || 'us-east-1';
    const forcePathStyleRaw = this.config.get<boolean | string>('S3_FORCE_PATH_STYLE');
    const forcePathStyle =
      forcePathStyleRaw === undefined
        ? true
        : forcePathStyleRaw === true || forcePathStyleRaw === 'true';

    if (!endpoint || !bucket || !accessKey || !secretKey) {
      throw new ReviewException(
        'REVIEW_DEPENDENCY_UNAVAILABLE',
        'Object storage (S3/MinIO) configuration is incomplete.',
      );
    }

    return { endpoint, region, bucket, accessKey, secretKey, forcePathStyle };
  }

  private signRequest(
    method: 'HEAD' | 'DELETE',
    objectKey: string,
    cfg: {
      endpoint: string;
      region: string;
      bucket: string;
      accessKey: string;
      secretKey: string;
      forcePathStyle: boolean;
    },
  ): { url: string; headers: Record<string, string> } {
    const now = new Date();
    const { amzDate, dateStamp } = formatAmzDate(now);
    const endpointUrl = new URL(cfg.endpoint);
    const canonicalUri = this.buildCanonicalUri(cfg.bucket, objectKey, cfg.forcePathStyle);
    const host = this.buildHost(endpointUrl, cfg.bucket, cfg.forcePathStyle);
    const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;

    const canonicalHeaders =
      `host:${host}\n` +
      `x-amz-content-sha256:${EMPTY_PAYLOAD_HASH}\n` +
      `x-amz-date:${amzDate}\n`;
    const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

    const canonicalRequest = [
      method,
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      EMPTY_PAYLOAD_HASH,
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');

    const signingKey = this.deriveSigningKey(cfg.secretKey, dateStamp, cfg.region);
    const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

    return {
      url: `${endpointUrl.protocol}//${host}${canonicalUri}`,
      headers: {
        Host: host,
        'x-amz-date': amzDate,
        'x-amz-content-sha256': EMPTY_PAYLOAD_HASH,
        Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
    };
  }

  private buildCanonicalUri(bucket: string, objectKey: string, forcePathStyle: boolean): string {
    const encodedKey = objectKey
      .replace(/^\/+/, '')
      .split('/')
      .map(encodeRfc3986)
      .join('/');
    return forcePathStyle ? `/${encodeRfc3986(bucket)}/${encodedKey}` : `/${encodedKey}`;
  }

  private buildHost(endpointUrl: URL, bucket: string, forcePathStyle: boolean): string {
    return forcePathStyle ? endpointUrl.host : `${bucket}.${endpointUrl.host}`;
  }

  private deriveSigningKey(secretKey: string, dateStamp: string, region: string): Buffer {
    const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, region);
    const kService = hmacSha256(kRegion, 's3');
    return hmacSha256(kService, 'aws4_request');
  }
}
