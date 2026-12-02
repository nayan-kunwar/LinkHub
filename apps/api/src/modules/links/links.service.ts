import type { Plan, Prisma } from "@prisma/client";
import {
  isLinkType,
  normalizeUrl,
  parseLinkConfig,
  type LinkType,
} from "@linkhub/shared";
import { prisma } from "../../lib/db";
import { linkDto } from "../../lib/dto";
import { assertWithinLimit } from "../../lib/entitlements";
import { fail } from "../../lib/errors";
import { scoped } from "../../lib/tenant";
import { mergeConfigInput, normaliseConfig } from "./links.config";
import { maybeFetchLinkMetadata } from "./link-metadata.service";
import { revalidateLinkOwnerInBackground } from "./links.revalidate";
import type {
  CreateLinkInput,
  ListLinksQuery,
  UpdateLinkInput,
} from "./links.schema";

export async function listLinks(userId: string, query: ListLinksQuery) {
  const where: Prisma.LinkWhereInput = {};
  if (query.search) {
    where.OR = [
      { title: { contains: query.search, mode: "insensitive" } },
      { url: { contains: query.search, mode: "insensitive" } },
      { description: { contains: query.search, mode: "insensitive" } },
    ];
  }
  if (query.categoryId) where.categoryId = query.categoryId;
  if (query.status === "active") where.isActive = true;
  if (query.status === "inactive") where.isActive = false;

  const links = await scoped(userId).links.list(where);
  return links.map(linkDto);
}

export async function getLink(userId: string, id: string) {
  const link = await scoped(userId).links.get(id);
  if (!link) throw fail.notFound();
  return linkDto(link);
}

export async function createLink(
  userId: string,
  plan: Plan,
  input: CreateLinkInput,
) {
  const link = await prisma.$transaction(async (tx) => {
    await assertWithinLimit(tx, userId, "links", plan);

    if (input.categoryId) {
      const category = await tx.category.findFirst({
        where: { id: input.categoryId, userId, deletedAt: null },
        select: { id: true },
      });
      if (!category) throw fail.notFound();
    }

    const max = await tx.link.aggregate({
      where: { userId, deletedAt: null },
      _max: { sortOrder: true },
    });

    return tx.link.create({
      data: {
        userId,
        title: input.title,
        url: input.url,
        type: input.type,
        config: normaliseConfig(input.type, input.url, input.config),
        description: input.description,
        categoryId: input.categoryId,
        icon: input.icon,
        isActive: input.isActive,
        sortOrder: (max._max.sortOrder ?? -1) + 1,
      },
    });
  });

  const withPreview = await maybeFetchLinkMetadata(userId, link);
  revalidateLinkOwnerInBackground(userId);
  return linkDto(withPreview);
}

export async function updateLink(
  userId: string,
  id: string,
  input: UpdateLinkInput,
) {
  const current = await scoped(userId).links.get(id);
  if (!current) throw fail.notFound();

  if (input.categoryId !== undefined && input.categoryId !== null) {
    const category = await prisma.category.findFirst({
      where: { id: input.categoryId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!category) throw fail.notFound();
  }

  const type: LinkType = isLinkType(current.type) ? current.type : "link";
  if (type === "link" && input.url === "") {
    const message = "Add a destination URL.";
    throw fail.validation(message, [{ path: "url", message }]);
  }

  const urlChanged =
    input.url !== undefined &&
    (type === "link" || type === "youtube") &&
    normalizeUrl(input.url) !== normalizeUrl(current.url);

  const data: Prisma.LinkUncheckedUpdateManyInput = {};
  if (input.title !== undefined) data.title = input.title;
  if (input.url !== undefined) {
    data.url = type === "link" || type === "youtube" ? input.url : "";
  }
  if (input.description !== undefined) data.description = input.description;
  if (input.categoryId !== undefined) data.categoryId = input.categoryId;
  if (input.icon !== undefined) data.icon = input.icon;
  if (input.isActive !== undefined) data.isActive = input.isActive;
  if (urlChanged) {
    // A preview belongs to one destination URL. Never carry it over.
    data.metadata = {};
  }
  if (input.config !== undefined || input.url !== undefined) {
    const nextUrl =
      typeof data.url === "string" ? data.url : current.url;
    // Partial config updates must not wipe fields the client did not send.
    const mergedConfig = mergeConfigInput(
      parseLinkConfig(type, current.config),
      input.config,
    );
    data.config = normaliseConfig(type, nextUrl, mergedConfig);
  }

  const result = await scoped(userId).links.update(id, data);
  if (result.count === 0) throw fail.notFound();

  const updated = await scoped(userId).links.get(id);
  if (!updated) throw fail.notFound();

  const withPreview = await maybeFetchLinkMetadata(userId, updated);
  revalidateLinkOwnerInBackground(userId);
  return linkDto(withPreview);
}

export async function deleteLink(userId: string, id: string): Promise<void> {
  const result = await scoped(userId).links.update(id, { deletedAt: new Date() });
  if (result.count === 0) throw fail.notFound();
  revalidateLinkOwnerInBackground(userId);
}

export async function setLinkStatus(
  userId: string,
  id: string,
  isActive: boolean,
) {
  const result = await scoped(userId).links.update(id, { isActive });
  if (result.count === 0) throw fail.notFound();
  const updated = await scoped(userId).links.get(id);
  if (!updated) throw fail.notFound();
  revalidateLinkOwnerInBackground(userId);
  return linkDto(updated);
}

export async function reorderLinks(
  userId: string,
  ids: string[],
  categoryId: string | null | undefined,
): Promise<void> {
  if (new Set(ids).size !== ids.length) {
    throw fail.validation("Each link can appear only once in a reorder.");
  }

  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM links WHERE user_id = ${userId}::uuid AND deleted_at IS NULL FOR UPDATE`;

    const scopeWhere: Prisma.LinkWhereInput =
      categoryId === undefined ? {} : { categoryId };
    const links = await tx.link.findMany({
      where: { ...scopeWhere, userId, deletedAt: null },
      select: { id: true },
    });

    const scope = new Set(links.map((link) => link.id));
    const outsideScope = ids.some((id) => !scope.has(id));
    if (outsideScope) throw fail.notFound();
    if (ids.length !== links.length) {
      throw fail.validation("Reorder must include every link in this scope.");
    }

    for (let index = 0; index < ids.length; index += 1) {
      await tx.link.updateMany({
        where: { id: ids[index], userId, deletedAt: null },
        data: { sortOrder: index },
      });
    }
  });

  revalidateLinkOwnerInBackground(userId);
}
