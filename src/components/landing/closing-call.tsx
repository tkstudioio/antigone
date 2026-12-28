import Link from "next/link";

import { Button, H2 } from "@tkstudio/design-system";

/** The box that ends every page of the public site, with its one action: opening an account. */
export function ClosingCall({ title, description }: { title: string; description: string }) {
  return (
    <div className="mx-auto max-w-3xl rounded-xl border bg-card/60 p-8 text-center">
      <H2 className="text-balance">{title}</H2>
      <p className="mx-auto mt-3 max-w-[48ch] text-pretty text-muted-foreground">{description}</p>
      <Button size="lg" className="mt-6" asChild>
        <Link href="/create">Create a merchant account</Link>
      </Button>
    </div>
  );
}
