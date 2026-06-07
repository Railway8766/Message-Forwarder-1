import { useLocation, Link } from "wouter";
import { 
  Sidebar, 
  SidebarProvider, 
  SidebarContent, 
  SidebarHeader,
  SidebarGroup, 
  SidebarGroupLabel,
  SidebarGroupContent,
  SidebarMenu, 
  SidebarMenuItem, 
  SidebarMenuButton,
  SidebarFooter
} from "@/components/ui/sidebar";
import { Activity, LayoutDashboard, Settings, LogOut, TerminalSquare, ShieldCheck, Zap } from "lucide-react";
import { useLogout, useGetAuthStatus } from "@workspace/api-client-react";
import { toast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";

export function AppLayout({ children }: { children: React.ReactNode }) {
  const [location, setLocation] = useLocation();
  const logout = useLogout();
  const { data: authStatus } = useGetAuthStatus();

  const handleLogout = () => {
    logout.mutate(undefined, {
      onSuccess: () => {
        toast({ title: "Logged out successfully" });
        setLocation("/login");
      },
      onError: (err) => {
        toast({ title: "Failed to logout", variant: "destructive" });
      }
    });
  };

  const navItems = [
    { name: "Dashboard", href: "/", icon: LayoutDashboard },
    { name: "Batches", href: "/batches", icon: Activity },
    { name: "Checker", href: "/checker", icon: ShieldCheck },
    { name: "Coupon Check", href: "/coupon-check", icon: Zap },
    { name: "Settings", href: "/settings", icon: Settings },
  ];

  return (
    <SidebarProvider>
      <div className="flex min-h-screen w-full bg-background text-foreground selection:bg-primary/30">
        <Sidebar className="border-r border-border/50 bg-sidebar">
          <SidebarHeader className="h-16 flex items-center px-4 border-b border-border/50">
            <div className="flex items-center gap-2 text-primary font-mono font-bold tracking-tight">
              <TerminalSquare className="w-5 h-5" />
              <span>PIPELINE_CTL</span>
            </div>
          </SidebarHeader>
          <SidebarContent>
            <SidebarGroup>
              <SidebarGroupLabel className="text-xs uppercase tracking-wider text-muted-foreground font-mono">Operations</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {navItems.map((item) => {
                    const isActive = location === item.href;
                    return (
                      <SidebarMenuItem key={item.name}>
                        <SidebarMenuButton 
                          asChild 
                          isActive={isActive} 
                          tooltip={item.name}
                        >
                          <Link href={item.href} className="flex items-center gap-3 w-full font-mono text-sm" data-testid={`nav-${item.name.toLowerCase()}`}>
                            <item.icon className="w-4 h-4" />
                            <span>{item.name}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          </SidebarContent>
          <SidebarFooter className="border-t border-border/50 p-4">
            {authStatus?.loggedIn && (
              <div className="flex flex-col gap-3">
                <div className="text-xs font-mono text-muted-foreground break-all">
                  <span className="text-foreground">{authStatus.username || authStatus.firstName || authStatus.phone}</span>
                </div>
                <Button 
                  variant="outline" 
                  size="sm" 
                  className="w-full justify-start gap-2 font-mono" 
                  onClick={handleLogout}
                  data-testid="button-logout"
                  disabled={logout.isPending}
                >
                  <LogOut className="w-4 h-4" />
                  <span>Terminate Session</span>
                </Button>
              </div>
            )}
          </SidebarFooter>
        </Sidebar>
        <main className="flex-1 overflow-auto">
          {children}
        </main>
      </div>
    </SidebarProvider>
  );
}
