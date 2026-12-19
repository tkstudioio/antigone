import Link from "next/link";
import { RotateCcw, UserPlus } from "lucide-react";
import { Button } from "@tkstudio/design-system";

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
