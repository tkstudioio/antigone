"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";

import {
  Button,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@tkstudio/design-system";
import { siteLinks } from "./site-links";

/** Site navigation below `lg`: the links of the top bar plus the account actions, in a sheet. */
export function SiteMenu() {
  const pathname = usePathname();
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          variant="outline"
          action="muted"
          size="icon"
          aria-label="Open menu"
          className="lg:hidden"
        >
          <Menu className="size-5" />
        </Button>
      </SheetTrigger>
      <SheetContent closeLabel="Close menu" className="lg:hidden">
        <SheetHeader>
          <SheetTitle className="font-mono text-xs font-medium tracking-widest text-muted-foreground uppercase">
            Menu
          </SheetTitle>
          <SheetDescription className="sr-only">Site navigation</SheetDescription>
        </SheetHeader>

        <nav aria-label="Menu">
          <ul className="border-t border-dashed">
            {siteLinks.map((link) => (
              <li key={link.href} className="border-b border-dashed">
                <SheetClose asChild>
                  <Link
                    href={link.href}
                    aria-current={pathname === link.href ? "page" : undefined}
                    className="block py-4 text-xl font-semibold text-heading transition-colors hover:text-primary-text aria-[current=page]:text-primary-text"
                  >
                    {link.label}
                  </Link>
                </SheetClose>
              </li>
            ))}
          </ul>
        </nav>

        <SheetFooter>
          <Button size="md" asChild>
            <Link href="/create">Create account</Link>
          </Button>
          <Button variant="outline" action="muted" size="md" asChild>
            <Link href="/login">Sign in</Link>
          </Button>
        </SheetFooter>
      </SheetContent>
    </Sheet>
  );
}
