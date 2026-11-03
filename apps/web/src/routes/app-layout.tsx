import { Link, Outlet, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import {
  ChartLineIcon,
  DownloadIcon,
  FileTextIcon,
  LinkIcon,
  LogOutIcon,
  SettingsIcon,
  TrendingUpIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { authClient, type SessionData } from "@/lib/auth-client";

const NAV = [
  { to: "/posts", label: "Posts", icon: FileTextIcon },
  { to: "/trends", label: "Trends", icon: TrendingUpIcon },
  { to: "/exports", label: "Exports", icon: DownloadIcon },
  { to: "/connect", label: "Buffer connection", icon: LinkIcon },
  { to: "/settings", label: "Settings", icon: SettingsIcon },
] as const;

export function AppLayout({ session }: { session: SessionData }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  const router = useRouter();

  async function signOut() {
    await authClient.signOut();
    await router.invalidate();
    await navigate({ to: "/login" });
  }

  return (
    <SidebarProvider>
      <Sidebar>
        <SidebarHeader>
          <div className="flex items-center gap-2 px-2 py-1.5 font-semibold">
            <ChartLineIcon aria-hidden className="size-4" />
            Pulse
          </div>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupContent>
              <SidebarMenu>
                {NAV.map((item) => (
                  <SidebarMenuItem key={item.to}>
                    <SidebarMenuButton
                      isActive={pathname.startsWith(item.to)}
                      render={<Link to={item.to} />}
                    >
                      <item.icon aria-hidden />
                      <span>{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <div className="flex items-center justify-between gap-2 px-2">
            <div className="min-w-0">
              <p className="truncate font-medium text-sm">{session.user.name}</p>
              <p className="truncate text-muted-foreground text-xs">{session.user.email}</p>
            </div>
            <Button
              aria-label="Sign out"
              onClick={signOut}
              size="icon"
              type="button"
              variant="ghost"
            >
              <LogOutIcon />
            </Button>
          </div>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset>
        <header className="flex h-12 items-center gap-2 border-b px-4 md:hidden">
          <SidebarTrigger />
          <span className="font-semibold">Pulse</span>
        </header>
        <div className="mx-auto w-full max-w-5xl p-6">
          <Outlet />
        </div>
      </SidebarInset>
    </SidebarProvider>
  );
}
