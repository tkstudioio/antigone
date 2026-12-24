"use client";

import { Suspense, useEffect, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { signOut, useSession } from "next-auth/react";
import { useTheme } from "next-themes";
import { ChevronsUpDown, Copy, LogOut, Menu, Monitor, Moon, Sun } from "lucide-react";
import {
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
  Sidebar,
  SidebarButton,
  SidebarContainer,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarProvider,
  SidebarSection,
  SidebarTrigger,
  toast,
  useSidebar,
} from "@tkstudio/design-system";

import { Identicon } from "@/components/identicon";
import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";
import useProfileStore from "@/stores/profile";

export type AppShellLink = {
  label: string;
  href: string;
  icon: React.ComponentType;
  /** Extra path prefixes that also mark this link active (e.g. `/payments` for the dashboard). */
  match?: string[];
  /** A small count next to the label (e.g. open disputes); hidden when 0 or undefined. */
  badge?: number;
  /** Open in a new tab (the public docs leave the signed-in shell). */
  newTab?: boolean;
};

/** A group of links; without a `label` the links sit under no heading. */
export type AppShellSection = { label?: string; links: AppShellLink[] };

const COOKIE_NAME = "sidebar_state";

function isActive(pathname: string, link: AppShellLink): boolean {
  return [link.href, ...(link.match ?? [])].some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );
}

/** Restores the collapsed state the DS persisted in its cookie (the DS only writes it). */
function RestoreSidebarState() {
  const { setOpen } = useSidebar();
  useEffect(() => {
    const stored = document.cookie
      .split("; ")
      .find((entry) => entry.startsWith(`${COOKIE_NAME}=`))
      ?.split("=")[1];
    if (stored === "false") setOpen(false);
    // Runs once on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

/** The sections as rows. `wrap` lets the mobile sheet close itself when a link is followed. */
function NavSections({
  sections,
  wrap = (row) => row,
}: {
  sections: AppShellSection[];
  wrap?: (row: React.ReactElement) => React.ReactElement;
}) {
  const pathname = usePathname();
  return sections.map((section) => (
    <SidebarSection key={section.label ?? section.links[0]?.href} label={section.label}>
      {section.links.map((link) => {
        const Icon = link.icon;
        return (
          <div key={link.href} className="contents">
            {wrap(
              <SidebarButton asChild icon={<Icon />} active={isActive(pathname, link)}>
                <Link
                  href={link.href}
                  {...(link.newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                >
                  {link.badge ? (
                    <span className="flex w-full items-center justify-between gap-2">
                      {link.label}
                      <Badge variant="soft" action="negative" className="tabular-nums">
                        {link.badge.toLocaleString("en-US")}
                      </Badge>
                    </span>
                  ) : (
                    link.label
                  )}
                </Link>
              </SidebarButton>
            )}
          </div>
        );
      })}
    </SidebarSection>
  ));
}

function shortKey(pubkey: string): string {
  return pubkey.length > 16 ? `${pubkey.slice(0, 8)}…${pubkey.slice(-6)}` : pubkey;
}

const THEMES = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
] as const;

/** Account menu: copy the key, choose the theme, sign out. `compact` shows only the identicon. */
function UserMenu({ compact = false }: { compact?: boolean }) {
  const { data: session } = useSession();
  const { theme, setTheme } = useTheme();
  const queryClient = useQueryClient();
  const clear = useProfileStore((s) => s.clear);
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false
  );

  const pubkey = session?.user.pubkey ?? "";
  const username = session?.user.username ?? "Account";

  async function logout() {
    clear();
    queryClient.clear();
    await signOut({ callbackUrl: "/login" });
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(pubkey);
      toast.success("Public key copied");
    } catch {
      toast.error("Could not copy the public key");
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="Account menu"
          title={compact ? username : undefined}
          className={cn(
            "flex min-w-0 items-center gap-2 rounded-md text-left outline-none transition-colors hover:bg-sidebar-accent focus-visible:ring-3 focus-visible:ring-sidebar-ring/50",
            compact ? "size-10 justify-center" : "w-full p-2"
          )}
        >
          {pubkey ? (
            <Identicon value={pubkey} size={28} />
          ) : (
            <span className="size-7 shrink-0 rounded-full bg-muted" />
          )}
          {!compact && (
            <>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">{username}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {shortKey(pubkey)}
                </span>
              </span>
              <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </>
          )}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" className="w-64">
        <DropdownMenuLabel className="flex flex-col">
          <span className="truncate text-foreground">{username}</span>
          <span className="truncate font-mono text-xs font-normal text-muted-foreground">
            {shortKey(pubkey)}
          </span>
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void copyKey()} disabled={!pubkey}>
          <Copy />
          Copy public key
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Theme</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={mounted ? (theme ?? "system") : "system"}
          onValueChange={setTheme}
        >
          {THEMES.map(({ value, label, icon: Icon }) => (
            <DropdownMenuRadioItem key={value} value={value}>
              <Icon />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem action="negative" onSelect={() => void logout()}>
          <LogOut />
          Sign out
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AppSidebar({
  areaLabel,
  sections,
  home,
}: {
  areaLabel: string;
  sections: AppShellSection[];
  home: string;
}) {
  const { open } = useSidebar();
  return (
    <Sidebar aria-label={areaLabel}>
      <SidebarHeader className="h-12 px-1">
        {open && (
          <Link href={home} aria-label="Antigone Pay home" className="flex items-center px-2">
            <Logo className="h-7" />
          </Link>
        )}
        <SidebarTrigger />
      </SidebarHeader>
      <SidebarContent>
        <Suspense fallback={null}>
          <NavSections sections={sections} />
        </Suspense>
      </SidebarContent>
      <SidebarFooter className="border-t border-sidebar-border pt-2">
        <UserMenu compact={!open} />
      </SidebarFooter>
    </Sidebar>
  );
}

function MobileNav({ areaLabel, sections }: { areaLabel: string; sections: AppShellSection[] }) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          action="muted"
          size="icon"
          aria-label="Open navigation"
          className="-ml-2"
        >
          <Menu className="size-5" />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" closeLabel="Close navigation" className="bg-sidebar">
        <SheetHeader>
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SheetDescription className="sr-only">{areaLabel} navigation</SheetDescription>
          <Logo className="h-7" />
        </SheetHeader>
        <nav aria-label={areaLabel} className="flex flex-col gap-6">
          <Suspense fallback={null}>
            <NavSections
              sections={sections}
              wrap={(row) => <SheetClose asChild>{row}</SheetClose>}
            />
          </Suspense>
        </nav>
        <div className="mt-auto border-t border-sidebar-border pt-4">
          <UserMenu />
        </div>
      </SheetContent>
    </Sheet>
  );
}

/**
 * The signed-in shell (merchant and admin): collapsible sidebar from `lg`, a top bar with the same
 * navigation in a sheet below it, and the page column. Pages render a `PageHeader` then their
 * content inside the column.
 */
export function AppShell({
  areaLabel,
  home,
  sections,
  children,
}: {
  areaLabel: string;
  /** The area's landing page, linked from the logo. */
  home: string;
  sections: AppShellSection[];
  children: React.ReactNode;
}) {
  return (
    <SidebarProvider cookieName={COOKIE_NAME}>
      <RestoreSidebarState />
      <div className="flex min-h-svh bg-background text-sm text-foreground">
        <SidebarContainer className="md:hidden lg:block">
          <AppSidebar areaLabel={areaLabel} sections={sections} home={home} />
        </SidebarContainer>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 border-b border-border bg-background/80 backdrop-blur lg:hidden">
            <div className="flex h-14 items-center gap-2 px-4 sm:px-6">
              <MobileNav areaLabel={areaLabel} sections={sections} />
              <Link href={home} aria-label="Antigone Pay home" className="flex items-center">
                <Logo className="h-7" />
              </Link>
            </div>
          </header>
          <main className="flex-1 p-4 sm:p-6 lg:p-8">
            <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">{children}</div>
          </main>
        </div>
      </div>
    </SidebarProvider>
  );
}
