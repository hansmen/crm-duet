import request from 'supertest';
import type { App } from 'supertest/types.js';
import type { AuthResult } from '../../src/auth/auth.schemas.js';
import { cookieValue, setCookies } from './app.js';

export const PW = 'correct horse battery';

export interface Credentials {
  userId: string;
  access: string;
  refresh: string;
}

function credentials(res: request.Response): Credentials {
  return {
    userId: (res.body as AuthResult).user.id,
    access: cookieValue(res, 'access_token')!,
    refresh: cookieValue(res, 'refresh_token')!,
  };
}

export async function register(server: App, email: string): Promise<Credentials> {
  return credentials(await request(server).post('/v1/auth/register').send({ email, password: PW }).expect(201));
}

export async function login(server: App, email: string): Promise<Credentials> {
  return credentials(await request(server).post('/v1/auth/login').send({ email, password: PW }).expect(200));
}

export const cookieHeader = (c: Partial<Pick<Credentials, 'access' | 'refresh'>>): string =>
  [c.access && `access_token=${c.access}`, c.refresh && `refresh_token=${c.refresh}`].filter(Boolean).join('; ');

export const refreshWith = (server: App, refresh: string | undefined) => {
  const req = request(server).post('/v1/auth/refresh');
  return refresh === undefined ? req : req.set('Cookie', `refresh_token=${refresh}`);
};

export const me = (server: App, access: string) =>
  request(server).get('/v1/auth/me').set('Cookie', `access_token=${access}`);

/** True if the response expires `name` (empty value, Expires in the past). */
export function isCleared(res: { headers: Record<string, unknown> }, name: string): boolean {
  const line = setCookies(res).find((c) => c.startsWith(`${name}=`));
  return !!line && line.startsWith(`${name}=;`) && /Expires=Thu, 01 Jan 1970/.test(line);
}
