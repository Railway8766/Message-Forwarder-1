import { useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useRequestAuthCode, useVerifyAuthCode, useImportSession } from "@workspace/api-client-react";
import { useLocation } from "wouter";
import { toast } from "@/hooks/use-toast";
import { TerminalSquare, KeyRound, Smartphone, FileKey } from "lucide-react";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";

const phoneSchema = z.object({
  phone: z.string().min(5, "Phone number is required (include country code, e.g. +1234567890)"),
});

const otpSchema = z.object({
  code: z.string().min(5, "OTP is required"),
  password: z.string().optional(),
});

const importSchema = z.object({
  sessionString: z.string().min(10, "Session string is required"),
});

type LoginMode = "phone" | "otp" | "import";

export default function Login() {
  const [, setLocation] = useLocation();
  const [mode, setMode] = useState<LoginMode>("phone");
  const [authData, setAuthData] = useState<{
    phone: string;
    phoneCodeHash: string;
    sessionId: string;
  } | null>(null);

  const requestAuthCode = useRequestAuthCode();
  const verifyAuthCode = useVerifyAuthCode();
  const importSessionMutation = useImportSession();

  const phoneForm = useForm<z.infer<typeof phoneSchema>>({
    resolver: zodResolver(phoneSchema),
    defaultValues: { phone: "" },
  });

  const otpForm = useForm<z.infer<typeof otpSchema>>({
    resolver: zodResolver(otpSchema),
    defaultValues: { code: "", password: "" },
  });

  const importForm = useForm<z.infer<typeof importSchema>>({
    resolver: zodResolver(importSchema),
    defaultValues: { sessionString: "" },
  });

  const onPhoneSubmit = (values: z.infer<typeof phoneSchema>) => {
    requestAuthCode.mutate(
      { data: { phone: values.phone } },
      {
        onSuccess: (data) => {
          setAuthData({
            phone: values.phone,
            phoneCodeHash: data.phoneCodeHash,
            sessionId: data.sessionId,
          });
          setMode("otp");
          toast({ title: "OTP Sent", description: "Check your Telegram app for the code." });
        },
        onError: (err: any) => {
          toast({
            title: "Failed to request code",
            description: err.message || "An error occurred",
            variant: "destructive",
          });
        },
      },
    );
  };

  const onOtpSubmit = (values: z.infer<typeof otpSchema>) => {
    if (!authData) return;
    verifyAuthCode.mutate(
      {
        data: {
          phone: authData.phone,
          phoneCodeHash: authData.phoneCodeHash,
          sessionId: authData.sessionId,
          code: values.code,
          password: values.password || undefined,
        },
      },
      {
        onSuccess: () => {
          toast({ title: "Authentication successful", description: "System access granted." });
          setLocation("/");
        },
        onError: (err: any) => {
          toast({
            title: "Verification failed",
            description: err.message || "Invalid code or password",
            variant: "destructive",
          });
        },
      },
    );
  };

  const onImportSubmit = (values: z.infer<typeof importSchema>) => {
    importSessionMutation.mutate(
      { data: { sessionString: values.sessionString.trim() } },
      {
        onSuccess: () => {
          toast({ title: "Session imported", description: "Live Telegram session connected." });
          setLocation("/");
        },
        onError: (err: any) => {
          toast({
            title: "Import failed",
            description: err.message || "Invalid or expired session string",
            variant: "destructive",
          });
        },
      },
    );
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center bg-background p-4 font-mono">
      <div className="absolute inset-0 z-0 bg-[radial-gradient(ellipse_at_top_right,_var(--tw-gradient-stops))] from-primary/10 via-background to-background pointer-events-none" />

      <Card className="w-full max-w-md relative z-10 border-border/50 bg-card/80 backdrop-blur shadow-2xl">
        <CardHeader className="space-y-4 pb-6">
          <div className="flex justify-center">
            <div className="w-16 h-16 bg-primary/10 rounded-2xl flex items-center justify-center border border-primary/20">
              <TerminalSquare className="w-8 h-8 text-primary" />
            </div>
          </div>
          <div className="text-center space-y-2">
            <CardTitle className="text-2xl font-bold tracking-tight uppercase">Pipeline_Auth</CardTitle>
            <CardDescription className="text-xs uppercase tracking-widest opacity-70">
              Establish secure connection
            </CardDescription>
          </div>

          {/* Mode switcher */}
          {mode !== "otp" && (
            <div className="flex border border-border/40 rounded-none overflow-hidden">
              <button
                type="button"
                onClick={() => setMode("phone")}
                className={`flex-1 text-xs py-2 uppercase tracking-wider transition-colors ${
                  mode === "phone"
                    ? "bg-primary text-primary-foreground"
                    : "bg-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                Phone / OTP
              </button>
              <button
                type="button"
                onClick={() => setMode("import")}
                className={`flex-1 text-xs py-2 uppercase tracking-wider transition-colors ${
                  mode === "import"
                    ? "bg-primary text-primary-foreground"
                    : "bg-transparent text-muted-foreground hover:text-foreground"
                }`}
              >
                Session String
              </button>
            </div>
          )}
        </CardHeader>

        <CardContent>
          {mode === "phone" && (
            <Form {...phoneForm}>
              <form onSubmit={phoneForm.handleSubmit(onPhoneSubmit)} className="space-y-6">
                <FormField
                  control={phoneForm.control}
                  name="phone"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs uppercase text-muted-foreground flex items-center gap-2">
                        <Smartphone className="w-3 h-3" /> Phone Number
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder="+1234567890"
                          className="font-mono bg-background/50 border-border/50 focus-visible:ring-primary/50 text-lg py-6"
                          data-testid="input-phone"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <Button
                  type="submit"
                  className="w-full font-mono font-bold uppercase tracking-wider py-6"
                  disabled={requestAuthCode.isPending}
                  data-testid="button-submit-phone"
                >
                  {requestAuthCode.isPending ? <Spinner className="mr-2" /> : "Request Authorization"}
                </Button>
              </form>
            </Form>
          )}

          {mode === "otp" && (
            <Form {...otpForm}>
              <form onSubmit={otpForm.handleSubmit(onOtpSubmit)} className="space-y-6">
                <FormField
                  control={otpForm.control}
                  name="code"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs uppercase text-muted-foreground flex items-center gap-2">
                        <KeyRound className="w-3 h-3" /> Verification Code
                      </FormLabel>
                      <FormControl>
                        <Input
                          placeholder="12345"
                          className="font-mono bg-background/50 border-border/50 focus-visible:ring-primary/50 text-lg py-6 tracking-widest text-center"
                          data-testid="input-code"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <FormField
                  control={otpForm.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs uppercase text-muted-foreground flex items-center gap-2">
                        2FA Password (if enabled)
                      </FormLabel>
                      <FormControl>
                        <Input
                          type="password"
                          className="font-mono bg-background/50 border-border/50 focus-visible:ring-primary/50 text-lg py-6"
                          data-testid="input-password"
                          {...field}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <div className="flex gap-4">
                  <Button
                    type="button"
                    variant="outline"
                    className="flex-1 font-mono uppercase text-xs"
                    onClick={() => setMode("phone")}
                    disabled={verifyAuthCode.isPending}
                  >
                    Back
                  </Button>
                  <Button
                    type="submit"
                    className="flex-[2] font-mono font-bold uppercase tracking-wider"
                    disabled={verifyAuthCode.isPending}
                    data-testid="button-verify-code"
                  >
                    {verifyAuthCode.isPending ? <Spinner className="mr-2" /> : "Verify"}
                  </Button>
                </div>
              </form>
            </Form>
          )}

          {mode === "import" && (
            <Form {...importForm}>
              <form onSubmit={importForm.handleSubmit(onImportSubmit)} className="space-y-6">
                <FormField
                  control={importForm.control}
                  name="sessionString"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs uppercase text-muted-foreground flex items-center gap-2">
                        <FileKey className="w-3 h-3" /> Session String
                      </FormLabel>
                      <FormControl>
                        <textarea
                          className="w-full min-h-[120px] font-mono text-xs bg-background/50 border border-border/50 p-3 resize-none focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
                          placeholder="Paste your GramJS session string here..."
                          data-testid="input-session-string"
                          {...field}
                        />
                      </FormControl>
                      <p className="text-xs text-muted-foreground">
                        Paste an existing GramJS session string to connect without going through phone/OTP. The string is stored encrypted.
                      </p>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                <Button
                  type="submit"
                  className="w-full font-mono font-bold uppercase tracking-wider py-6"
                  disabled={importSessionMutation.isPending}
                  data-testid="button-import-session"
                >
                  {importSessionMutation.isPending ? <Spinner className="mr-2" /> : "Import Session"}
                </Button>
              </form>
            </Form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
