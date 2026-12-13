import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import type { Env } from '../config/env.schema.js';
import { TokenService } from './token.service.js';

const ACCESS_SECRET = 'a'.repeat(40);
const REFRESH_SECRET = 'r'.repeat(40);
const USER = '0b6f4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f';
const SESSION = '7c1e4f2e-6d0b-4b8e-9d0a-1a2b3c4d5e6f';

function make(secret = ACCESS_SECRET) {
  const jwt = new JwtService({
    secret,
    signOptions: { algorithm: 'HS256', expiresIn: 900 },
    verifyOptions: { algorithms: ['HS256'] },
  });
  const config = new ConfigService<Env, true>({
    JWT_ACCESS_SECRET: secret,
    JWT_REFRESH_SECRET: REFRESH_SECRET,
  });
  return { jwt, tokens: new TokenService(jwt, config) };
}

describe('TokenService', () => {
  const { jwt, tokens } = make();

  it('signs an HS256 token with sub, sid, iat and exp only', async () => {
    const token = await tokens.signAccess({ userId: USER, sessionId: SESSION });
    const header = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString());
    expect(header.alg).toBe('HS256');
    const payload = jwt.decode<Record<string, unknown>>(token);
    expect(Object.keys(payload).sort()).toEqual(['exp', 'iat', 'sid', 'sub']);
    expect(payload['sub']).toBe(USER);
    expect(payload['sid']).toBe(SESSION);
    expect((payload['exp'] as number) - (payload['iat'] as number)).toBe(900);
  });

  it('verifies its own token', async () => {
    const token = await tokens.signAccess({ userId: USER, sessionId: SESSION });
    expect(await tokens.verifyAccess(token)).toEqual({ userId: USER, sessionId: SESSION });
  });

  it('AC3.3 rejects garbage, a tampered signature, an expired token and a foreign secret', async () => {
    const good = await tokens.signAccess({ userId: USER, sessionId: SESSION });
    const [h, p, s] = good.split('.') as [string, string, string];
    const expired = await jwt.signAsync({ sid: SESSION }, { subject: USER, expiresIn: -10 });
    const foreign = await make('z'.repeat(40)).tokens.signAccess({ userId: USER, sessionId: SESSION });
    for (const bad of ['', 'garbage', 'a.b.c', `${h}.${p}.${s}x`, `${h}.${p}`, expired, foreign]) {
      expect(await tokens.verifyAccess(bad)).toBeNull();
    }
  });

  it('AC3.3 rejects alg none and other algorithms', async () => {
    const none = [
      Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify({ sub: USER, sid: SESSION, exp: 4_102_444_800 })).toString('base64url'),
      '',
    ].join('.');
    expect(await tokens.verifyAccess(none)).toBeNull();
    const hs512 = await jwt.signAsync({ sid: SESSION }, { subject: USER, algorithm: 'HS512' });
    expect(await tokens.verifyAccess(hs512)).toBeNull();
  });

  it('security #3: rejects a validly signed token without exp (never expires) or without iat', async () => {
    const bare = new JwtService({ secret: ACCESS_SECRET }); // no default expiresIn
    const noExp = await bare.signAsync({ sid: SESSION }, { subject: USER });
    expect(bare.decode<Record<string, unknown>>(noExp)).not.toHaveProperty('exp');
    expect(await tokens.verifyAccess(noExp)).toBeNull();
    const noIat = await jwt.signAsync({ sid: SESSION }, { subject: USER, noTimestamp: true });
    expect(jwt.decode<Record<string, unknown>>(noIat)).not.toHaveProperty('iat');
    expect(await tokens.verifyAccess(noIat)).toBeNull();
  });

  it('rejects a validly signed token with the wrong payload shape', async () => {
    const noSid = await jwt.signAsync({}, { subject: USER });
    const noSub = await jwt.signAsync({ sid: SESSION });
    const badUuid = await jwt.signAsync({ sid: 'nope' }, { subject: USER });
    const numericSid = await jwt.signAsync({ sid: 5 }, { subject: USER });
    for (const bad of [noSid, noSub, badUuid, numericSid]) {
      expect(await tokens.verifyAccess(bad)).toBeNull();
    }
  });

  it('newRefreshToken returns 43 base64url chars and an HMAC-SHA256 hex hash (64 chars)', () => {
    const { token, hash } = tokens.newRefreshToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(createHmac('sha256', REFRESH_SECRET).update(token).digest('hex'));
    expect(tokens.hashRefreshToken(token)).toBe(hash);
  });

  it('refresh tokens are unique', () => {
    expect(tokens.newRefreshToken().token).not.toBe(tokens.newRefreshToken().token);
  });
});
