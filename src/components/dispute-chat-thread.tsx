"use client";

import { useMemo } from "react";
import { Controller } from "react-hook-form";
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  FieldDescription,
  FieldError,
  Skeleton,
  Textarea,
} from "@tkstudio/design-system";
import { KeyRound, Send, ShieldAlert, TriangleAlert } from "lucide-react";

import { formatDateTime } from "@/components/common/format";
import { useChatForm, useDisputeChat, useSendChatMessage, type ChatLine } from "@/hooks/chat";
import { useGatewayConfig } from "@/hooks/checkout";
import { samePubkey } from "@/lib/auth/verify-signed-action";
import type { ChatParties } from "@/lib/chat-chain";
import { cn, derivePubkey } from "@/lib/utils";
import { CHAT_MESSAGE_MAX_CHARS } from "@/validators/chat";

/**
 * The end-to-end encrypted dispute chat of one payment, for the merchant, the buyer or the arbiter
 * (docs/crypto/chat.md). `privateKey` is the key held in THIS browser (the receipt key, or the
 * unlocked account key). The three party keys come from the host page, which already trusts them (the
 * verified contract), never from the chat API; `arbiter` must also be the key pinned in this
 * browser, or nothing is sent or shown. A message is shown only after its signature, its recipients
 * and its place in the chain verified here.
 */
export function DisputeChatThread({
  paymentId,
  privateKey,
  merchant,
  buyer,
  arbiter,
}: {
  paymentId: string;
  privateKey: string | null;
  merchant: string;
  buyer: string;
  arbiter: string;
}) {
  const gateway = useGatewayConfig();
  const pinned = samePubkey(gateway.data?.trusted, arbiter);
  const expected = useMemo<ChatParties | null>(
    () => (pinned ? { merchant, buyer, arbiter } : null),
    [pinned, merchant, buyer, arbiter]
  );
  const chat = useDisputeChat({ paymentId, privateKey, expected });
  const send = useSendChatMessage(paymentId);
  const form = useChatForm();
  const own = privateKey ? derivePubkey(privateKey) : null;

  async function onSubmit({ text }: { text: string }) {
    if (!privateKey || !expected) return;
    const ok = await send
      .mutateAsync({ privateKey, expected, text })
      .then(() => true)
      .catch(() => false);
    if (ok) form.reset();
  }

  const roleOf = (pubkey: string) =>
    own && samePubkey(pubkey, own)
      ? "You"
      : samePubkey(pubkey, merchant)
        ? "Merchant"
        : samePubkey(pubkey, buyer)
          ? "Buyer"
          : "Arbiter";

  return (
    <Card>
      <CardHeader>
        <CardTitle>Dispute chat</CardTitle>
        <CardDescription>
          Between the buyer, the merchant and the arbiter. Messages are encrypted in your browser:
          the gateway sees who writes and when, never what.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {!privateKey ? (
          <Alert action="warning" icon={<KeyRound />}>
            <AlertTitle>Unlock your key to read the chat</AlertTitle>
          </Alert>
        ) : gateway.isError || (gateway.data && !pinned) ? (
          <Alert action="negative" icon={<ShieldAlert />}>
            <AlertTitle>The chat is unavailable</AlertTitle>
            <AlertDescription>
              {gateway.isError
                ? "The gateway configuration could not be loaded."
                : "The arbiter of this payment is not the one this browser trusts: nothing is sent or shown."}
            </AlertDescription>
          </Alert>
        ) : chat.isError ? (
          <Alert action="negative" icon={<ShieldAlert />}>
            <AlertTitle>Could not load the chat</AlertTitle>
            <AlertDescription>
              {chat.error instanceof Error ? chat.error.message : "Try again later."}
            </AlertDescription>
          </Alert>
        ) : !chat.data ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <>
            {chat.data.hasGap && (
              <Alert action="negative" icon={<TriangleAlert />}>
                <AlertTitle>Messages may have been removed or reordered</AlertTitle>
                <AlertDescription>
                  The signed links between messages do not add up: treat this conversation with
                  care.
                </AlertDescription>
              </Alert>
            )}
            {chat.data.rolledBack && (
              <Alert action="negative" icon={<TriangleAlert />}>
                <AlertTitle>Messages you had received are missing</AlertTitle>
                <AlertDescription>
                  This browser saw a message in this chat that the gateway no longer returns.
                </AlertDescription>
              </Alert>
            )}
            {chat.data.lines.length === 0 ? (
              <p className="text-sm text-muted-foreground">No messages yet.</p>
            ) : (
              <ul className="flex max-h-96 flex-col gap-3 overflow-y-auto">
                {chat.data.lines.map((line) => (
                  <Message
                    key={line.id}
                    line={line}
                    role={roleOf(line.sender)}
                    mine={roleOf(line.sender) === "You"}
                  />
                ))}
              </ul>
            )}
            {chat.data.writable ? (
              <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-3">
                <Controller
                  control={form.control}
                  name="text"
                  render={({ field, fieldState }) => (
                    <Field invalid={fieldState.invalid}>
                      <Textarea
                        {...field}
                        rows={3}
                        maxLength={CHAT_MESSAGE_MAX_CHARS}
                        aria-label="Message"
                        placeholder="Write a message"
                      />
                      <FieldDescription>
                        Up to {CHAT_MESSAGE_MAX_CHARS.toLocaleString("en-US")} characters, text
                        only.
                      </FieldDescription>
                      {fieldState.invalid && <FieldError errors={[fieldState.error]} />}
                    </Field>
                  )}
                />
                <Button type="submit" loading={send.isPending} className="self-end">
                  {!send.isPending && <Send />}
                  Send
                </Button>
              </form>
            ) : (
              <p className="text-sm text-muted-foreground">
                The gateway is not accepting new messages here. You can still read the chat.
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Message({ line, role, mine }: { line: ChatLine; role: string; mine: boolean }) {
  return (
    <li className={cn("flex flex-col gap-1", mine && "items-end")}>
      <span className="text-xs text-muted-foreground">
        {role} · {line.signedAt ? formatDateTime(line.signedAt) : "time unknown"}
      </span>
      {line.backdated && (
        <span className="text-xs text-negative-text">
          The time does not fit: it is earlier than the messages before it.
        </span>
      )}
      {line.text !== null ? (
        <p
          className={cn(
            "max-w-[85%] rounded-lg border px-3 py-2 text-sm break-words whitespace-pre-wrap",
            mine && "border-transparent bg-primary/10"
          )}
        >
          {line.text}
        </p>
      ) : (
        <p className="max-w-[85%] rounded-lg border border-negative bg-negative/10 px-3 py-2 text-sm text-negative-text">
          {line.blame === "sender"
            ? "This message was not sent properly and cannot be shown"
            : "Unverified message, possibly tampered with by the server"}
          {line.problem ? ` (${line.problem})` : ""}.
        </p>
      )}
    </li>
  );
}
