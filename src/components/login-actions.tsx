import Link from "next/link";
import { RotateCcw, UserPlus } from "lucide-react";
import { Button } from "@tkstudio/design-system";

/** The two ways in when nothing is saved on this device: create (primary) or restore. */
export function LoginActions() {
  return (
    <div className="flex flex-col gap-3">
      <Button size="lg" className="w-full" asChild>
        <Link href="/create">
          <UserPlus />
          Create account
        </Link>
      </Button>
      <Button size="lg" variant="outline" action="muted" className="w-full" asChild>
        <Link href="/restore">
          <RotateCcw />
          Restore from seed phrase
        </Link>
      </Button>
    </div>
  );
}

/** Quiet secondary links for when an account is already on this device. */
export function LoginLinks() {
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-1 text-sm text-muted-foreground">
      <Button variant="link" action="muted" size="sm" asChild>
        <Link href="/create">Create account</Link>
      </Button>
      <span aria-hidden>·</span>
      <Button variant="link" action="muted" size="sm" asChild>
        <Link href="/restore">Restore from seed phrase</Link>
      </Button>
    </p>
  );
}
