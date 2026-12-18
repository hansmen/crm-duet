import { Body, Controller, Get, HttpCode, Post, Req, Res, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiNoContentResponse,
  ApiTooManyRequestsResponse,
  ApiPayloadTooLargeResponse,
  ApiAcceptedResponse,
  ApiOkResponse,
  ApiServiceUnavailableResponse,
  ApiCreatedResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Request, Response } from 'express';
import type { Env } from '../config/env.schema.js';
import { AuthRateLimit } from './auth-rate-limit.js';
import { ACCESS_COOKIE, REFRESH_COOKIE, clearAuthCookies, setAuthCookies } from './auth-cookies.js';
import { AuthResult, LoginBody, RegisterBody } from './auth.schemas.js';
import { AuthService } from './auth.service.js';
import { CurrentAuth } from './current-auth.decorator.js';
import { PasswordResetService } from './password-reset/password-reset.service.js';
import {
  PASSWORD_RESET_ACCEPTED_MESSAGE,
  PasswordResetAccepted,
  PasswordResetConfirmBody,
  PasswordResetRequestBody,
} from './password-reset/password-reset.schemas.js';
import { Public } from './public.decorator.js';
import type { AuthContext } from './token.service.js';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService<Env, true>,
    private readonly passwordReset: PasswordResetService,
  ) {}

  @Public()
  @Post('register')
  @AuthRateLimit('register')
  @ApiOperation({ summary: 'Create an account with a personal workspace and sign in (sets auth cookies)' })
  @ApiCreatedResponse({ description: 'Account created; access_token and refresh_token cookies are set', standardSchema: AuthResult })
  @ApiBadRequestResponse({ description: 'Invalid email or password' })
  @ApiForbiddenResponse({ description: 'Cross-origin request rejected (CSRF protection)' })
  @ApiConflictResponse({ description: 'Email is already registered' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests, try again later' })
  @ApiInternalServerErrorResponse({ description: 'Unexpected error; nothing was created' })
  async register(
    @Body({ schema: RegisterBody }) body: RegisterBody,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResult> {
    const { result, tokens } = await this.auth.register(body);
    setAuthCookies(res, tokens, this.config.get('NODE_ENV', { infer: true }));
    return result;
  }

  @Public()
  @Post('login')
  @AuthRateLimit('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email and password (sets auth cookies)' })
  @ApiOkResponse({ description: 'Signed in; access_token and refresh_token cookies are set', standardSchema: AuthResult })
  @ApiBadRequestResponse({ description: 'Malformed email or password' })
  @ApiUnauthorizedResponse({ description: 'Invalid credentials' })
  @ApiForbiddenResponse({ description: 'Cross-origin request rejected (CSRF protection)' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests, try again later' })
  async login(
    @Body({ schema: LoginBody }) body: LoginBody,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResult> {
    const { result, tokens } = await this.auth.login(body);
    setAuthCookies(res, tokens, this.config.get('NODE_ENV', { infer: true }));
    return result;
  }

  @Public()
  @Post('refresh')
  @AuthRateLimit('refresh')
  @HttpCode(204)
  @ApiCookieAuth('refresh_token')
  @ApiOperation({ summary: 'Rotate the refresh token and issue a new access token (sets auth cookies, no body)' })
  @ApiNoContentResponse({ description: 'Rotated; new access_token and refresh_token cookies are set' })
  @ApiUnauthorizedResponse({
    description: 'Missing, malformed, unknown, expired, revoked or reused refresh token (cookies are cleared)',
  })
  @ApiForbiddenResponse({ description: 'Cross-origin request rejected (CSRF protection)' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests, try again later' })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const nodeEnv = this.config.get('NODE_ENV', { infer: true });
    try {
      setAuthCookies(res, await this.auth.refresh(req.cookies?.[REFRESH_COOKIE]), nodeEnv);
    } catch (err) {
      if (err instanceof UnauthorizedException) clearAuthCookies(res, nodeEnv);
      throw err;
    }
  }

  @Public()
  @Post('logout')
  @AuthRateLimit('logout')
  @HttpCode(204)
  @ApiCookieAuth('refresh_token')
  @ApiCookieAuth('access_token')
  @ApiOperation({ summary: 'Revoke the current session and clear both cookies (idempotent)' })
  @ApiNoContentResponse({ description: 'Session revoked (if there was one); cookies are cleared' })
  @ApiForbiddenResponse({ description: 'Cross-origin request rejected (CSRF protection)' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests, try again later' })
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    await this.auth.logout(req.cookies?.[REFRESH_COOKIE], req.cookies?.[ACCESS_COOKIE]);
    clearAuthCookies(res, this.config.get('NODE_ENV', { infer: true }));
  }

  @Public()
  @Post('password-reset/request')
  @AuthRateLimit('passwordResetRequest')
  @HttpCode(202)
  @ApiOperation({
    summary: 'Ask for a password reset link by email (the same answer for every address; the email is sent in the background)',
  })
  @ApiAcceptedResponse({ description: 'Accepted; if an account exists, a link is emailed', standardSchema: PasswordResetAccepted })
  @ApiBadRequestResponse({ description: 'Malformed email' })
  @ApiForbiddenResponse({ description: 'Cross-origin request rejected (CSRF protection)' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests for this IP or this email, try again later' })
  @ApiServiceUnavailableResponse({ description: 'The job queue is unavailable, try again later (for every email alike)' })
  async requestPasswordReset(@Body({ schema: PasswordResetRequestBody }) body: PasswordResetRequestBody): Promise<PasswordResetAccepted> {
    await this.passwordReset.request(body.email);
    return { message: PASSWORD_RESET_ACCEPTED_MESSAGE };
  }

  @Public()
  @Post('password-reset/confirm')
  @AuthRateLimit('passwordResetConfirm')
  @HttpCode(204)
  @ApiOperation({ summary: 'Set a new password with a reset token; revokes every session of the user (clears auth cookies)' })
  @ApiNoContentResponse({ description: 'Password changed, all sessions revoked; auth cookies are cleared. Sign in again' })
  @ApiBadRequestResponse({ description: 'Malformed body, or the token is unknown, expired, used or superseded by a newer request' })
  @ApiForbiddenResponse({ description: 'Cross-origin request rejected (CSRF protection)' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  @ApiTooManyRequestsResponse({ description: 'Too many requests, try again later' })
  async confirmPasswordReset(
    @Body({ schema: PasswordResetConfirmBody }) body: PasswordResetConfirmBody,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    await this.passwordReset.confirm(body.token, body.password);
    clearAuthCookies(res, this.config.get('NODE_ENV', { infer: true }));
  }

  @Get('me')
  @ApiCookieAuth('access_token')
  @ApiOperation({ summary: 'The signed-in user and their workspaces' })
  @ApiOkResponse({ standardSchema: AuthResult })
  @ApiUnauthorizedResponse({ description: 'Authentication required' })
  me(@CurrentAuth() auth: AuthContext): Promise<AuthResult> {
    return this.auth.me(auth.userId);
  }
}
