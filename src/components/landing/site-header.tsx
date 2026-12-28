import Link from "next/link";
import { LogIn } from "lucide-react";

import { Button } from "@tkstudio/design-system";
import { SiteMenu } from "@/components/landing/site-menu";
import { SiteNav } from "@/components/landing/site-nav";
import { Logo } from "@/components/logo";

/** Top bar of the public site: the menu (a sheet below `lg`), sign in and create account. */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-8">
        <Link href="/" aria-label="Antigone Pay, home" className="shrink-0">
          <Logo className="h-6 sm:h-8" />
        </Link>

        <SiteNav />

        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="ghost"
            action="muted"
            size="md"
            className="hidden sm:inline-flex"
            asChild
          >
            <Link href="/login">
              <LogIn />
              Sign in
            </Link>
          </Button>
          <Button size="md" className="hidden sm:inline-flex" asChild>
            <Link href="/create">Create account</Link>
          </Button>
          <SiteMenu />
        </div>
      </div>
    </header>
  );
}
