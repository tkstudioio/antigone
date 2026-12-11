"use client";

import { useMemo } from "react";
import { Controller } from "react-hook-form";
import { KeyRound, Loader2, Send, ShieldAlert, TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError } from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { useChatForm, useDisputeChat, useSendChatMessage, type ChatLine } from "@/hooks/chat";
import { useGatewayConfig } from "@/hooks/checkout";
import { samePubkey } from "@/lib/auth/verify-signed-action";
import type { ChatParties } from "@/lib/chat-chain";
import { cn, derivePubkey } from "@/lib/utils";
import { CHAT_MESSAGE_MAX_CHARS } from "@/validators/chat";

/**
 * The end-to-end encrypted dispute chat of one payment, for the merchant, the buyer or the arbiter
 * (docs/crypto/chat.md). `privateKey` is the key held in THIS browser (the receipt key, or the
 * unlocked account key); `merchant` and `buyer` are the keys the host page already trusts (the
 * verified contract), the arbiter is this browser's pinned one. A gateway that reports other
 * parties is refused, and a message is shown only after its signature and place in the chain
 * verified here.
 */
export function DisputeChatThread({
  paymentId,
  privateKey,
  merchant,
  buyer,
}: {
  paymentId: string;
  privateKey: string | null;
  merchant: string;
  buyer: string;
}) {
  const gateway = useGatewayConfig();
  const arbiter = gateway.data?.trusted ?? null;
  const expected = useMemo<ChatParties | null>(
    () => (arbiter ? { merchant, buyer, arbiter } : null),
    [merchant, buyer, arbiter]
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
      <CardContent className="space-y-4">
        {!privateKey ? (
          <Alert action="muted">
            <KeyRound />
            <AlertTitle>Unlock your key to read the chat</AlertTitle>
          </Alert>
        ) : gateway.isError || (gateway.data && !arbiter) ? (
          <Alert action="negative">
            <ShieldAlert />
            <AlertTitle>The chat is unavailable</AlertTitle>
            <AlertDescription>
              {gateway.isError
                ? "The gateway configuration could not be loaded."
                : "This browser trusts another arbiter key than the gateway reports: nothing is sent or shown."}
            </AlertDescription>
          </Alert>
        ) : chat.isError ? (
          <Alert action="negative">
            <ShieldAlert />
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
              <Alert action="negative">
                <TriangleAlert />
                <AlertTitle>Messages were removed or reordered by the server</AlertTitle>
                <AlertDescription>
                  The signed links between messages do not add up: treat this conversation with
                  care.
                </AlertDescription>
              </Alert>
            )}
            {chat.data.lines.length === 0 ? (
              <p className="text-sm text-muted-foreground">No messages yet.</p>
            ) : (
              <ul className="max-h-96 space-y-3 overflow-y-auto">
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
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-2">
                <Controller
                  control={form.control}
                  name="text"
                  render={({ field, fieldState }) => (
                    <Field data-invalid={fieldState.invalid}>
                      <Textarea
                        {...field}
                        rows={3}
                        maxLength={CHAT_MESSAGE_MAX_CHARS}
                        aria-label="Message"
                        aria-invalid={fieldState.invalid}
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
                <Button type="submit" disabled={send.isPending}>
                  {send.isPending ? <Loader2 className="animate-spin" /> : <Send />}
                  Send
                </Button>
              </form>
            ) : (
              <p className="text-sm text-muted-foreground">
                This chat is closed: the payment is settled. You can still read it.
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
        {role} · {new Date(line.sentAt).toLocaleString("en-US")}
      </span>
      {line.text !== null ? (
        <p
          className={cn(
            "max-w-[85%] rounded-lg border px-3 py-2 text-sm break-words whitespace-pre-wrap",
            mine && "bg-muted"
          )}
        >
          {line.text}
        </p>
      ) : (
        <p className="max-w-[85%] rounded-lg border border-destructive px-3 py-2 text-sm text-destructive">
          Unverified message, possibly tampered with by the server
          {line.problem ? ` (${line.problem})` : ""}.
        </p>
      )}
    </li>
  );
}
