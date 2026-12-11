"use client";

import { useQueryClient } from "@tanstack/react-query";
import { signOut, useSession } from "next-auth/react";
import { KeyRound, LayoutDashboard, Settings, Wallet, Webhook } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Logo } from "@/components/ui/logo";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { useIsMobile } from "@/hooks/use-mobile";
import useProfileStore from "@/stores/profile";

const links = [
  { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
  { label: "Wallet", href: "/wallet", icon: Wallet },
  { label: "Settings", href: "/settings", icon: Settings },
  { label: "Webhooks", href: "/webhooks", icon: Webhook },
  { label: "API keys", href: "/api-keys", icon: KeyRound },
];

export function MerchantSidebar() {
  const pathname = usePathname();
  const { data: session } = useSession();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();
  const clear = useProfileStore((s) => s.clear);

  async function logout() {
    clear();
    queryClient.clear();
    await signOut({ callbackUrl: "/login" });
  }

  return (
    <Sidebar collapsible={isMobile ? "offcanvas" : "none"} className="md:sticky md:top-0 md:h-svh">
      <SidebarHeader>
        <Logo className="h-5" />
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>Merchant</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {links.map(({ label, href, icon: Icon }) => (
                <SidebarMenuItem key={href}>
                  <SidebarMenuButton asChild isActive={pathname.startsWith(href)} tooltip={label}>
                    <Link href={href}>
                      <Icon />
                      <span>{label}</span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter>
        {session?.user.username && (
          <p className="truncate px-2 text-xs text-muted-foreground">{session.user.username}</p>
        )}
        <Button size="sm" action="negative" onClick={logout}>
          Sign out
        </Button>
      </SidebarFooter>
    </Sidebar>
  );
}
