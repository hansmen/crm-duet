import { z } from 'zod';
import { normalizeEmail } from './normalize-email.js';

// BR2: normalize first, then check the format (Zod 4 default email pattern, ASCII), max 254.
// `.max(320)` bounds the raw input before trimming (security review CRM-023 #1): the login email throttler keys
// on the same normalized value, so a padded string must not be able to hide an address from it.
// Shared by auth and contacts (CRM-036 BR2: the same validator, not a copy).
export const Email = z.string().max(320).transform(normalizeEmail).pipe(z.email().max(254));
