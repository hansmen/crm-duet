import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerModule } from '@nestjs/throttler';
import type { Env } from '../config/env.schema.js';
import { AccessTokenGuard } from './access-token.guard.js';
import { AUTH_RATE_LIMITS, EMAIL_THROTTLER, IP_THROTTLER, emailTracker } from './auth-rate-limit.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { PasswordHasher } from './password-hasher.js';
import { PasswordResetProcessor } from './password-reset/password-reset.processor.js';
import { PasswordResetService } from './password-reset/password-reset.service.js';
import { ResetTokenCodec } from './password-reset/password-reset.tokens.js';
import { throttlerStorageFromConfig } from '../rate-limit/throttler-storage.factory.js';
import { WriteRateLimitGuard } from './write-rate-limit.guard.js';
import { SessionCleanupService } from './session-cleanup.service.js';
import { SessionService } from './session.service.js';
import { TokenService } from './token.service.js';

@Module({
  imports: [
    // Storage: in-memory per instance, or Redis shared by all instances (RATE_LIMIT_STORAGE, CRM-047); the same storage serves
    // WriteRateLimitGuard. Only methods marked with @AuthRateLimit() are limited (D6).
    // The values here are defaults; every route overrides them from AUTH_RATE_LIMITS.
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        errorMessage: 'Too many requests, try again later',
        throttlers: [
          { name: IP_THROTTLER, ...AUTH_RATE_LIMITS.login[IP_THROTTLER] },
          { name: EMAIL_THROTTLER, ...AUTH_RATE_LIMITS.login[EMAIL_THROTTLER], getTracker: emailTracker, setHeaders: false },
        ],
        storage: throttlerStorageFromConfig(config),
      }),
    }),
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        secret: config.get('JWT_ACCESS_SECRET', { infer: true }),
        signOptions: { algorithm: 'HS256', expiresIn: config.get('JWT_ACCESS_TTL', { infer: true }) },
        // Pin the algorithm: no `none`, no RS*.
        verifyOptions: { algorithms: ['HS256'] },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenService,
    SessionService,
    SessionCleanupService,
    PasswordResetService,
    PasswordResetProcessor,
    {
      provide: ResetTokenCodec,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => new ResetTokenCodec(
          config.get('PASSWORD_RESET_SECRET', { infer: true }) ?? config.get('JWT_REFRESH_SECRET', { infer: true }),
        ),
    },
    // Explicit factory: the constructor takes optional Argon2 options, which Nest cannot inject.
    { provide: PasswordHasher, useFactory: () => new PasswordHasher() },
    { provide: APP_GUARD, useClass: AccessTokenGuard },
    // Must stay AFTER AccessTokenGuard: it needs req.auth (CRM-035).
    { provide: APP_GUARD, useClass: WriteRateLimitGuard },
  ],
})
export class AuthModule {}
