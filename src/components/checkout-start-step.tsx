"use client";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useRegisterBuyer } from "@/hooks/checkout";
import type { OperatorInfo } from "@/lib/ark/operator";

type Props = { paymentId: string; operator: OperatorInfo };

/**
 * Step 1: nothing to enter. Continuing makes a receipt code in this browser, derives the buyer
 * key and its refund wallet from it, and registers the key (signed with it). Nothing is paid yet.
 */
export function CheckoutStartStep({ paymentId, operator }: Props) {
  const register = useRegisterBuyer(paymentId);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Pay with Bitcoin</CardTitle>
        <CardDescription>
          A receipt code for this payment is created in this browser. It is your only key: it also
          receives any refund, so you do not enter an address.
        </CardDescription>
      </CardHeader>
      <CardContent />
      <CardFooter>
        <Button disabled={register.isPending} onClick={() => register.mutate({ operator })}>
          {register.isPending ? "Preparing the contract…" : "Continue to payment"}
        </Button>
      </CardFooter>
    </Card>
  );
}
