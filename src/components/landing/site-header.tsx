import Link from "next/link";
import { BookOpen, LogIn } from "lucide-react";

import { Button } from "@tkstudio/design-system";
import { Logo } from "@/components/logo";

const sections = [
  { label: "Point of sale", href: "#pos" },
  { label: "Lightning", href: "#lightning" },
  { label: "Online", href: "#integrate" },
  { label: "Protection", href: "#protection" },
  { label: "FAQ", href: "#faq" },
];

/** Top bar of the public landing page: in-page links, the docs, sign in and create account. */
export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center gap-6 px-4 sm:px-8">
        <Link href="/" aria-label="Antigone Pay, home" className="shrink-0">
          <Logo className="h-6 sm:h-8" />
        </Link>

        <nav aria-label="On this page" className="hidden lg:block">
          <ul className="flex items-center gap-1">
            {sections.map((section) => (
              <li key={section.href}>
                <a
                  href={section.href}
                  className="rounded-sm px-3 py-2 text-sm whitespace-nowrap font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  {section.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="ml-auto flex items-center gap-1 sm:gap-2">
          <Button variant="outline" action="primary" size="md" asChild>
            <Link href="/docs">
              <BookOpen />
              Docs
            </Link>
          </Button>
          <Button variant="ghost" action="muted" size="md" asChild>
            <Link href="/login">
              <LogIn />
              <span className="sr-only sm:not-sr-only">Sign in</span>
            </Link>
          </Button>
          <Button size="md" className="hidden sm:inline-flex" asChild>
            <Link href="/create">Create account</Link>
          </Button>
        </div>
      </div>
    </header>
  );
}
