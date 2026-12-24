import { Check } from "lucide-react";
import { DialogDescription, DialogHeader, DialogTitle, Typography } from "@tkstudio/design-system";

import { Medallion } from "@/components/common/ticket";
import { formatPrice } from "@/lib/utils";

/** Money moved: a check, the amount and what happened. */
export function WalletSuccess({
  title,
  amount,
  children,
}: {
  title: string;
  amount: number;
  children?: React.ReactNode;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle className="sr-only">{title}</DialogTitle>
        <DialogDescription className="sr-only">{formatPrice(amount)}</DialogDescription>
      </DialogHeader>
      <div role="status" className="flex flex-col items-center gap-4 pt-6 pb-2 text-center">
        <Medallion className="size-14 bg-positive/10 text-positive-text [&_svg]:size-6">
          <Check />
        </Medallion>
        <div className="flex flex-col items-center gap-1">
          <p className="font-sans-medium text-sm text-positive-text">{title}</p>
          <Typography variant="figure" className="text-4xl">
            {formatPrice(amount)}
          </Typography>
          {children}
        </div>
      </div>
    </>
  );
}
