import type { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.schema.js';
import type { StorageOptions } from './storage.driver.js';

export function storageOptionsFromConfig(config: ConfigService<Env, true>): StorageOptions {
  return {
    driver: config.get('STORAGE_DRIVER', { infer: true }),
    localDir: config.get('STORAGE_LOCAL_DIR', { infer: true }),
    s3: {
      bucket: config.get('S3_BUCKET', { infer: true }),
      region: config.get('S3_REGION', { infer: true }),
      endpoint: config.get('S3_ENDPOINT', { infer: true }),
      forcePathStyle: config.get('S3_FORCE_PATH_STYLE', { infer: true }),
    },
    maxBytes: config.get('ATTACHMENT_MAX_BYTES', { infer: true }),
  };
}
