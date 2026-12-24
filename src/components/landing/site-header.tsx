import Link from "next/link";
import { LogIn } from "lucide-react";

import { Button } from "@tkstudio/design-system";
import { SiteMenu, type SiteLink } from "@/components/landing/site-menu";
import { Logo } from "@/components/logo";

const links: SiteLink[] = [
  { label: "Point of sale", href: "#pos" },
  { label: "Lightning", href: "#lightning" },
  { label: "Online", href: "#integrate" },
  { label: "Protection", href: "#protection" },
  { label: "FAQ", href: "#faq" },
  { label: "Docs", href: "/docs" },
];

/** Top bar of the public landing page: the menu (a sheet below `lg`), sign in and create account. */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-8">
        <Link href="/" aria-label="Antigone Pay, home" className="shrink-0">
          <Logo className="h-6 sm:h-8" />
        </Link>

        <nav aria-label="Main" className="hidden lg:block">
          <ul className="flex items-center gap-1">
            {links.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="rounded-sm px-3 py-2 text-sm whitespace-nowrap font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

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
          <SiteMenu links={links} />
        </div>
      </div>
    </header>
  );
}
