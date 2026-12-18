import { Global, Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { LocalDriver } from './local.driver.js';
import { S3Driver } from './s3.driver.js';
import { STORAGE_DRIVER, STORAGE_OPTIONS, type StorageDriver, type StorageOptions } from './storage.driver.js';
import { storageOptionsFromConfig } from './storage.options.js';

/** Attachment storage (ADR 0012): the settings and the driver chosen by `STORAGE_DRIVER`. The S3 client exists only for `s3`. */
@Global()
@Module({
  providers: [
    { provide: STORAGE_OPTIONS, inject: [ConfigService], useFactory: storageOptionsFromConfig },
    {
      provide: STORAGE_DRIVER,
      inject: [STORAGE_OPTIONS],
      useFactory: async (options: StorageOptions): Promise<StorageDriver> => {
        if (options.driver === 's3') {
          // env.schema guarantees both; the check keeps a hand-built options object honest
          if (!options.s3.bucket || !options.s3.region) throw new Error('S3_BUCKET and S3_REGION are required for the s3 driver');
          return new S3Driver({ bucket: options.s3.bucket, region: options.s3.region, endpoint: options.s3.endpoint, forcePathStyle: options.s3.forcePathStyle });
        }
        const driver = await LocalDriver.create(options.localDir);
        new Logger('Storage').log('Attachment storage: local filesystem');
        return driver;
      },
    },
  ],
  exports: [STORAGE_OPTIONS, STORAGE_DRIVER],
})
export class StorageModule implements OnApplicationShutdown {
  constructor(@Inject(STORAGE_DRIVER) private readonly driver: StorageDriver) {}

  onApplicationShutdown(): void {
    if (this.driver instanceof S3Driver) this.driver.destroy();
  }
}
