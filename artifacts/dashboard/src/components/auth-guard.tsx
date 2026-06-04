import { useEffect } from "react";
import { useLocation } from "wouter";
import { useGetAuthStatus } from "@workspace/api-client-react";
import { Spinner } from "@/components/ui/spinner";

interface AuthGuardProps {
  children: React.ReactNode;
}

export function AuthGuard({ children }: AuthGuardProps) {
  const [location, setLocation] = useLocation();
  const { data: authStatus, isLoading } = useGetAuthStatus();

  useEffect(() => {
    if (!isLoading && authStatus && !authStatus.loggedIn) {
      if (location !== "/login") {
        setLocation("/login");
      }
    } else if (!isLoading && authStatus && authStatus.loggedIn) {
      if (location === "/login") {
        setLocation("/");
      }
    }
  }, [authStatus, isLoading, location, setLocation]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-screen w-screen bg-background">
        <Spinner size="lg" className="text-primary" data-testid="auth-loading-spinner" />
      </div>
    );
  }

  return <>{children}</>;
}
