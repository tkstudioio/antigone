import "server-only";

import type { Prisma } from "@prisma/client";
import { db } from "@/db";

export const WEBHOOK_DELIVERIES_PAGE_SIZE = 20;

/** One webhook event of the merchant's payments, with its last attempt. Never the payload. */
export type WebhookDeliveryRow = {
  id: string;
  type: string;
  paymentId: string;
  /** `pending` | `delivered` | `failed` | `no_endpoint`. */
  status: string;
  attempts: number;
  createdAt: string;
  nextAttemptAt: string | null;
  lastAttemptAt: string | null;
  lastHttpStatus: number | null;
  lastError: string | null;
};

/** The merchant's webhook events, newest first, paginated (`GET /api/merchant/webhook-deliveries`). */
export async function listWebhookDeliveries(
  merchantPubkey: string,
  { page, pageSize = WEBHOOK_DELIVERIES_PAGE_SIZE }: { page: number; pageSize?: number }
): Promise<{ data: WebhookDeliveryRow[]; total: number; pageSize: number }> {
  const where = { payment: { merchantPubkey } } satisfies Prisma.WebhookEventWhereInput;
  const [rows, total] = await Promise.all([
    db.webhookEvent.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        type: true,
        paymentId: true,
        status: true,
        attempts: true,
        createdAt: true,
        nextAttemptAt: true,
        deliveries: {
          orderBy: { attempt: "desc" },
          take: 1,
          select: { createdAt: true, httpStatus: true, error: true },
        },
      },
    }),
    db.webhookEvent.count({ where }),
  ]);
  return {
    data: rows.map(({ deliveries, createdAt, nextAttemptAt, ...row }) => ({
      ...row,
      createdAt: createdAt.toISOString(),
      nextAttemptAt: nextAttemptAt?.toISOString() ?? null,
      lastAttemptAt: deliveries[0]?.createdAt.toISOString() ?? null,
      lastHttpStatus: deliveries[0]?.httpStatus ?? null,
      lastError: deliveries[0]?.error ?? null,
    })),
    total,
    pageSize,
  };
}
