import { Body, Controller, Get, HttpCode, Post, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ApiBadRequestResponse,
  ApiConflictResponse,
  ApiCookieAuth,
  ApiForbiddenResponse,
  ApiInternalServerErrorResponse,
  ApiPayloadTooLargeResponse,
  ApiOkResponse,
  ApiCreatedResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import type { Env } from '../config/env.schema.js';
import { setAuthCookies } from './auth-cookies.js';
import { AuthResult, LoginBody, RegisterBody } from './auth.schemas.js';
import { AuthService } from './auth.service.js';
import { CurrentAuth } from './current-auth.decorator.js';
import { Public } from './public.decorator.js';
import type { AuthContext } from './token.service.js';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Public()
  @Post('register')
  @ApiOperation({ summary: 'Create an account with a personal workspace and sign in (sets auth cookies)' })
  @ApiCreatedResponse({ description: 'Account created; access_token and refresh_token cookies are set', standardSchema: AuthResult })
  @ApiBadRequestResponse({ description: 'Invalid email or password' })
  @ApiForbiddenResponse({ description: 'Cross-origin request rejected (CSRF protection)' })
  @ApiConflictResponse({ description: 'Email is already registered' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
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
  @HttpCode(200)
  @ApiOperation({ summary: 'Sign in with email and password (sets auth cookies)' })
  @ApiOkResponse({ description: 'Signed in; access_token and refresh_token cookies are set', standardSchema: AuthResult })
  @ApiBadRequestResponse({ description: 'Malformed email or password' })
  @ApiUnauthorizedResponse({ description: 'Invalid credentials' })
  @ApiForbiddenResponse({ description: 'Cross-origin request rejected (CSRF protection)' })
  @ApiPayloadTooLargeResponse({ description: 'Request body is larger than 100 KB' })
  async login(
    @Body({ schema: LoginBody }) body: LoginBody,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthResult> {
    const { result, tokens } = await this.auth.login(body);
    setAuthCookies(res, tokens, this.config.get('NODE_ENV', { infer: true }));
    return result;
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
