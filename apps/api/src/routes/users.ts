import { randomUUID } from 'node:crypto';
import { FastifyInstance } from 'fastify';
import type { PrismaClient } from '../generated/prisma/index.js';
import { z } from 'zod';
import { prisma } from '../db/client.js';
import { NotFoundError, ForbiddenError } from '../errors.js';
import { SessionManager } from '../auth/session.js';
import { requireRole } from '../middleware/require-role.js';

const UpdateUserRoleSchema = z.object({
  role: z.enum(['viewer', 'reviewer', 'admin']),
});

const sessionManager = new SessionManager(prisma);

export async function userRoutes(app: FastifyInstance) {
  // GET /api/v1/users — list users in tenant (admin only)
  app.get('/users', { preHandler: [requireRole('admin')] }, async (request, reply) => {
    const db = request.tenantPrisma! as unknown as PrismaClient;
    const query = request.query as { limit?: string; offset?: string };

    const take = Math.min(Math.max(parseInt(query.limit ?? '50', 10) || 50, 1), 100);
    const skip = Math.max(parseInt(query.offset ?? '0', 10) || 0, 0);

    const [users, total] = await Promise.all([
      db.user.findMany({
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          person_id: true,
          last_login_at: true,
          created_at: true,
        },
        orderBy: { created_at: 'asc' },
        take,
        skip,
      }),
      db.user.count(),
    ]);

    return reply.send({
      data: users.map(u => ({
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        person_id: u.person_id,
        last_login_at: u.last_login_at?.toISOString() ?? null,
        created_at: u.created_at.toISOString(),
      })),
      pagination: { total, limit: take, offset: skip },
    });
  });

  // Backfill only explicit, tenant-local attestations. No name/email guessing.
  app.patch('/users/:id/identity', { preHandler: [requireRole('admin')] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const verifier = request.userId;
    if (!verifier || verifier === id) throw new ForbiddenError('A different workspace admin must attest this identity');
    const { same_person_as } = z.object({ same_person_as: z.string().min(1).optional() }).strict().parse(request.body);
    const db = request.tenantPrisma! as unknown as PrismaClient;
    const result = await db.$transaction(async tx => {
      const admin = await tx.user.findFirst({ where: { id: verifier, role: 'admin' } });
      if (!admin) throw new ForbiddenError();
      const other = same_person_as ? await tx.user.findFirst({ where: { id: same_person_as } }) : null;
      if (same_person_as && !other?.person_id) throw new ForbiddenError('Select a verified workspace identity');
      const person_id = other?.person_id ?? randomUUID();
      const linked = await tx.user.updateMany({
        where: { id, person_id: null },
        data: { person_id, identity_verified_at: new Date(), identity_verified_by: verifier },
      });
      if (!linked.count) throw new ForbiddenError('Member unavailable or identity already attested');
      await tx.reviewEvidence.create({ data: {
        tenant_id: admin.tenant_id, subject_id: id, actor_id: verifier,
        event: other ? 'identity_linked' : 'identity_attested',
      } });
      return { id, person_id };
    }, { isolationLevel: 'Serializable' });
    return reply.send({ data: result });
  });

  // PATCH /api/v1/users/:id — update role (admin only)
  app.patch('/users/:id', { preHandler: [requireRole('admin')] }, async (request, reply) => {
    const db = request.tenantPrisma! as unknown as PrismaClient;
    const { id } = request.params as { id: string };
    const body = UpdateUserRoleSchema.parse(request.body);

    if (!request.userId) throw new ForbiddenError('Role changes require a signed-in administrator');
    // Cannot change your own role
    if (id === request.userId) {
      throw new ForbiddenError('Cannot change your own role');
    }

    const user = await db.user.findFirst({
      where: { id },
    });

    if (!user) throw new NotFoundError('User', id);

    // Prevent removing the last admin
    if (user.role === 'admin' && body.role !== 'admin') {
      const adminCount = await db.user.count({ where: { role: 'admin' } });
      if (adminCount <= 1) {
        throw new ForbiddenError('Cannot demote the last admin — at least one admin must remain');
      }
    }

    // Use updateMany to work with tenant-scoped prisma (update requires unique where)
    await db.user.updateMany({
      where: { id },
      data: { role: body.role },
    });

    const updated = await db.user.findFirst({
      where: { id },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        last_login_at: true,
        created_at: true,
      },
    });

    return reply.send({
      data: {
        id: updated!.id,
        email: updated!.email,
        name: updated!.name,
        role: updated!.role,
        last_login_at: updated!.last_login_at?.toISOString() ?? null,
        created_at: updated!.created_at.toISOString(),
      },
    });
  });

  // DELETE /api/v1/users/:id — remove user from tenant (admin only)
  app.delete('/users/:id', { preHandler: [requireRole('admin')] }, async (request, reply) => {
    const db = request.tenantPrisma! as unknown as PrismaClient;
    const { id } = request.params as { id: string };

    // Cannot delete yourself
    if (id === request.userId) {
      throw new ForbiddenError('Cannot delete yourself');
    }

    const user = await db.user.findFirst({
      where: { id },
    });

    if (!user) throw new NotFoundError('User', id);

    // Prevent deleting the last admin
    if (user.role === 'admin') {
      const adminCount = await db.user.count({ where: { role: 'admin' } });
      if (adminCount <= 1) {
        throw new ForbiddenError('Cannot delete the last admin — at least one admin must remain');
      }
    }

    // Invalidate all sessions for this user immediately
    await sessionManager.destroyAllForUser(id);

    // Use deleteMany to work with tenant-scoped prisma (delete requires unique where)
    await db.user.deleteMany({ where: { id } });

    return reply.status(204).send();
  });
}
