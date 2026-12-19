import type { PrismaService } from '../prisma/prisma.service.js';

/**
 * The current time of the DATABASE (one clock for every instance). Used where two code paths must agree on a cutoff
 * (CRM-042: restore vs. purge of the attachment trash), so a skewed application clock cannot make restore accept a file
 * that the purge job already treats as expired.
 */
export async function databaseNow(prisma: PrismaService): Promise<Date> {
  const [row] = await prisma.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  return row!.now;
}
