"use client";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
} from "@tkstudio/design-system";

import { useCancelPayment } from "@/hooks/payments";

/**
 * Invalidate a payment link nobody opened. Only for status `created`: the caller checks. It is a
 * quiet text action: cancelling is rare and never the thing to do next.
 */
export function CancelPaymentLinkButton({
  id,
  onCancelled,
}: {
  id: string;
  onCancelled?: () => void;
}) {
  const cancel = useCancelPayment(id);
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button variant="ghost" action="negative" size="sm" loading={cancel.isPending}>
          Cancel link
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancel this payment link?</AlertDialogTitle>
          <AlertDialogDescription>
            Nobody will be able to pay it. If the customer has already started paying it cannot be
            cancelled and simply expires.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-col-reverse sm:flex-row">
          <AlertDialogCancel asChild>
            <Button variant="outline" action="muted">
              Keep it
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              action="negative"
              onClick={() => cancel.mutate(undefined, { onSuccess: () => onCancelled?.() })}
            >
              Cancel link
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
