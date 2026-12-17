import type { PrismaService } from '../prisma/prisma.service.js';
import { scoped } from './soft-delete.js';

/** The contacts, companies and deals referenced by a page of rows, by id (tasks, activities). */
export interface TargetRefs {
  contactById: Map<string, { id: string; firstName: string; lastName: string | null }>;
  companyById: Map<string, { id: string; name: string }>;
  dealById: Map<string, { id: string; title: string }>;
}

/**
 * Loads the ACTIVE contacts, companies and deals of the workspace with the given ids: one `scoped(ws)` query per kind,
 * none for an empty id list. A deleted, foreign or unknown target is simply absent from the maps (the view shows `null`
 * and keeps the id), so it never leaks a name (ADR 0006 point 7, ADR 0007 point 3).
 */
export async function loadTargetRefs(
  prisma: PrismaService,
  ws: string,
  ids: { contactIds: string[]; companyIds: string[]; dealIds: string[] },
): Promise<TargetRefs> {
  const [contacts, companies, deals] = await Promise.all([
    ids.contactIds.length
      ? prisma.contact.findMany({ where: { ...scoped(ws), id: { in: ids.contactIds } }, select: { id: true, firstName: true, lastName: true } })
      : [],
    ids.companyIds.length ? prisma.company.findMany({ where: { ...scoped(ws), id: { in: ids.companyIds } }, select: { id: true, name: true } }) : [],
    ids.dealIds.length ? prisma.deal.findMany({ where: { ...scoped(ws), id: { in: ids.dealIds } }, select: { id: true, title: true } }) : [],
  ]);
  return {
    contactById: new Map(contacts.map((c) => [c.id, c])),
    companyById: new Map(companies.map((c) => [c.id, c])),
    dealById: new Map(deals.map((d) => [d.id, d])),
  };
}
