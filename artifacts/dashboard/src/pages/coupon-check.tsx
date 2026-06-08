import { useState, useEffect, useCallback } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/hooks/use-toast";
import { Loader2, Send, RefreshCw, Trash2, SkipForward, LogOut, Upload, ChevronRight, X, CheckCircle2, Clock, AlertCircle, Zap } from "lucide-react";

const BASE = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";
const apiUrl = (path: string) => `${BASE}/api${path}`;

async function parseJson(rp: Promise<Response> | Response) {
  const r = await rp;
  if (!r.ok) {
    let errMsg = `HTTP ${r.status}`;
    try { const j = await r.json(); errMsg = j.error ?? JSON.stringify(j); } catch {}
    throw new Error(errMsg);
  }
  return r.json();
}

function fmt(ms: number | null) {
  if (!ms || ms <= 0) return "—";
  const s = Math.ceil(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60), r = s % 60;
  return r > 0 ? `${m}m ${r}s` : `${m}m`;
}

// ── Status badge ──────────────────────────────────────────────────────────────
function StatusBadge({ status }: { status: string }) {
  if (status === "sent") return <Badge className="bg-green-500/15 text-green-400 border-green-500/30 font-mono text-xs">sent</Badge>;
  if (status === "sending") return <Badge className="bg-blue-500/15 text-blue-400 border-blue-500/30 font-mono text-xs animate-pulse">sending</Badge>;
  if (status === "failed") return <Badge className="bg-red-500/15 text-red-400 border-red-500/30 font-mono text-xs">failed</Badge>;
  if (status === "cancelled") return <Badge className="bg-zinc-500/15 text-zinc-400 border-zinc-500/30 font-mono text-xs">cancelled</Badge>;
  return <Badge className="bg-yellow-500/15 text-yellow-400 border-yellow-500/30 font-mono text-xs">pending</Badge>;
}

export default function CouponCheck() {
  const qc = useQueryClient();

  // ── Auth state ──────────────────────────────────────────────────────────────
  const { data: authStatus, refetch: refetchAuth } = useQuery({
    queryKey: ["cc-auth"],
    queryFn: () => fetch(apiUrl("/coupon-check/auth/status")).then((r) => r.json()),
    refetchInterval: 8000,
  });

  const [phone, setPhone] = useState("");
  const [otp, setOtp] = useState("");
  const [password, setPassword] = useState("");
  const [sessionId, setSessionId] = useState("");
  const [phoneCodeHash, setPhoneCodeHash] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [importStr, setImportStr] = useState("");
  const [showImport, setShowImport] = useState(false);

  const requestOtp = useMutation({
    mutationFn: () => parseJson(fetch(apiUrl("/coupon-check/auth/request"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone }),
    })),
    onSuccess: (data) => {
      setSessionId(data.sessionId); setPhoneCodeHash(data.phoneCodeHash); setOtpSent(true);
      toast({ title: "OTP sent to " + phone });
    },
    onError: (err: Error) => toast({ title: "Failed", description: err.message, variant: "destructive" }),
  });

  const verifyOtp = useMutation({
    mutationFn: () => parseJson(fetch(apiUrl("/coupon-check/auth/verify"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, phoneCodeHash, code: otp, sessionId, password: password || null }),
    })),
    onSuccess: () => {
      toast({ title: "Account added" });
      setOtpSent(false); setPhone(""); setOtp(""); setPassword("");
      refetchAuth(); qc.invalidateQueries({ queryKey: ["cc-auth"] });
    },
    onError: (err: Error) => toast({ title: "Verify failed", description: err.message, variant: "destructive" }),
  });

  const importSession = useMutation({
    mutationFn: () => parseJson(fetch(apiUrl("/coupon-check/auth/import"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sessionString: importStr }),
    })),
    onSuccess: () => {
      toast({ title: "Session imported" }); setImportStr(""); setShowImport(false); refetchAuth();
    },
    onError: (err: Error) => toast({ title: "Import failed", description: err.message, variant: "destructive" }),
  });

  const logoutCC = useMutation({
    mutationFn: async () => {
      await fetch(apiUrl("/coupon-check/auth/logout"), { method: "POST" });
    },
    onSuccess: () => { toast({ title: "Account removed" }); refetchAuth(); },
  });

  // ── Config state ────────────────────────────────────────────────────────────
  const { data: ccConfig, refetch: refetchConfig } = useQuery({
    queryKey: ["cc-config"],
    queryFn: () => fetch(apiUrl("/coupon-check/config")).then((r) => r.json()),
  });

  const [botUsername, setBotUsername] = useState("");
  const [couponsPerSec, setCouponsPerSec] = useState(0.75);
  const [cooldownSec, setCooldownSec] = useState(60);

  useEffect(() => {
    if (ccConfig) {
      setBotUsername(ccConfig.couponCheckBot ?? "");
      setCouponsPerSec(ccConfig.couponsPerSec ?? 0.75);
      setCooldownSec(ccConfig.cooldownSec ?? 60);
    }
  }, [ccConfig]);

  const saveConfig = useMutation({
    mutationFn: () => parseJson(fetch(apiUrl("/coupon-check/config"), {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ couponCheckBot: botUsername, couponsPerSec, cooldownSec }),
    })),
    onSuccess: () => { toast({ title: "Config saved" }); refetchConfig(); },
    onError: (err: Error) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  // ── Action sequence builder ──────────────────────────────────────────────────
  type ActionStep =
    | { type: "send_text"; text: string }
    | { type: "send_file" }
    | { type: "click_button"; index: number; label: string };

  const [sequence, setSequence] = useState<ActionStep[]>([]);
  const [scanningAt, setScanningAt] = useState<number | null>(null);
  const [stepButtons, setStepButtons] = useState<Record<number, Array<{ text: string; index: number }>>>({});

  useEffect(() => {
    if (ccConfig?.actionSequence) {
      try { setSequence(JSON.parse(ccConfig.actionSequence)); } catch {}
    }
  }, [ccConfig]);

  const addStep = useCallback((type: ActionStep["type"]) => {
    setSequence((prev) => {
      if (type === "send_text") return [...prev, { type: "send_text", text: "" }];
      if (type === "send_file") return [...prev, { type: "send_file" }];
      return [...prev, { type: "click_button", index: -1, label: "" }];
    });
  }, []);

  const removeStep = useCallback((i: number) => {
    setSequence((prev) => prev.filter((_, idx) => idx !== i));
    setStepButtons((prev) => { const n = { ...prev }; delete n[i]; return n; });
  }, []);

  const updateStep = useCallback((i: number, update: Partial<ActionStep>) => {
    setSequence((prev) => prev.map((s, idx) => idx === i ? { ...s, ...update } as ActionStep : s));
  }, []);

  const moveStep = useCallback((i: number, dir: -1 | 1) => {
    setSequence((prev) => {
      const next = [...prev];
      const j = i + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[i], next[j]] = [next[j]!, next[i]!];
      return next;
    });
  }, []);

  const scanAt = useCallback(async (stepIdx: number) => {
    setScanningAt(stepIdx);
    try {
      const stepsToRun = sequence.slice(0, stepIdx);
      const data = await parseJson(fetch(apiUrl("/coupon-check/scan-step"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ steps: stepsToRun }),
      }));
      setStepButtons((prev) => ({ ...prev, [stepIdx]: data.buttons }));
    } catch (err: any) {
      toast({ title: "Scan failed", description: err.message, variant: "destructive" });
    } finally {
      setScanningAt(null);
    }
  }, [sequence]);

  const saveSequence = useMutation({
    mutationFn: () => parseJson(fetch(apiUrl("/coupon-check/config"), {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actionSequence: JSON.stringify(sequence) }),
    })),
    onSuccess: () => { toast({ title: "Sequence saved" }); refetchConfig(); },
    onError: (err: Error) => toast({ title: "Save failed", description: err.message, variant: "destructive" }),
  });

  const clearSequence = useMutation({
    mutationFn: () => parseJson(fetch(apiUrl("/coupon-check/config"), {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ actionSequence: "[]" }),
    })),
    onSuccess: () => { toast({ title: "Sequence cleared" }); setSequence([]); setStepButtons({}); refetchConfig(); },
    onError: (err: Error) => toast({ title: "Clear failed", description: err.message, variant: "destructive" }),
  });

  // ── Queue state ─────────────────────────────────────────────────────────────
  const { data: queueStatus } = useQuery({
    queryKey: ["cc-queue"],
    queryFn: () => fetch(apiUrl("/coupon-check/queue")).then((r) => r.json()),
    refetchInterval: 5000,
  });

  const enqueueAll = useMutation({
    mutationFn: () => parseJson(fetch(apiUrl("/coupon-check/queue/enqueue-all"), { method: "POST" })),
    onSuccess: (data) => {
      toast({ title: `Enqueued ${data.count} batch(es)` });
      qc.invalidateQueries({ queryKey: ["cc-queue"] });
    },
    onError: (err: Error) => toast({ title: "Enqueue failed", description: err.message, variant: "destructive" }),
  });

  const skipTimer = useMutation({
    mutationFn: () => fetch(apiUrl("/coupon-check/queue/skip-timer"), { method: "POST" }),
    onSuccess: () => { toast({ title: "Timer skipped" }); qc.invalidateQueries({ queryKey: ["cc-queue"] }); },
  });

  const clearQueue = useMutation({
    mutationFn: () => fetch(apiUrl("/coupon-check/queue/clear"), { method: "POST" }),
    onSuccess: () => { toast({ title: "Queue cleared" }); qc.invalidateQueries({ queryKey: ["cc-queue"] }); },
  });

  const sendManual = useMutation({
    mutationFn: (batchId: number) => parseJson(fetch(apiUrl("/coupon-check/send-file"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batchId }),
    })),
    onSuccess: () => { toast({ title: "File sent" }); qc.invalidateQueries({ queryKey: ["cc-queue"] }); },
    onError: (err: Error) => toast({ title: "Send failed", description: err.message, variant: "destructive" }),
  });

  const enqueueSingle = useMutation({
    mutationFn: (batchId: number) => parseJson(fetch(apiUrl("/coupon-check/queue/enqueue-batch"), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batchId }),
    })),
    onSuccess: () => { toast({ title: "Batch queued" }); qc.invalidateQueries({ queryKey: ["cc-queue"] }); },
    onError: (err: Error) => toast({ title: "Queue failed", description: err.message, variant: "destructive" }),
  });

  const items: any[] = queueStatus?.items ?? [];
  const remainingMs: number | null = queueStatus?.remainingMs ?? null;

  return (
    <div className="min-h-screen bg-background text-foreground font-mono">
      <div className="border-b border-border/50 px-6 py-4 flex items-center gap-3">
        <Zap className="w-5 h-5 text-primary" />
        <div>
          <h1 className="text-lg font-bold tracking-tight uppercase">COUPON CHECK BOT</h1>
          <p className="text-xs text-muted-foreground">Send batch files to a fast checker bot via a second Telegram account</p>
        </div>
      </div>

      <div className="p-6 space-y-6 max-w-4xl">

        {/* ── Account Setup ── */}
        <section className="border border-border/30 bg-card/30">
          <div className="px-4 py-3 border-b border-border/30 flex items-center justify-between">
            <p className="text-xs uppercase tracking-wider font-semibold text-muted-foreground">Second Telegram Account</p>
            {authStatus?.loggedIn && (
              <Button variant="ghost" size="sm" className="h-7 text-xs gap-1 text-destructive hover:text-destructive" onClick={() => logoutCC.mutate()}>
                <LogOut className="w-3 h-3" /> Remove
              </Button>
            )}
          </div>
          <div className="p-4">
            {authStatus?.loggedIn ? (
              <div className="flex items-center gap-3">
                <CheckCircle2 className="w-4 h-4 text-green-400" />
                <div>
                  <p className="text-sm font-semibold">{authStatus.firstName || authStatus.username || authStatus.phone}</p>
                  <p className="text-xs text-muted-foreground">{authStatus.phone} {authStatus.username ? `· @${authStatus.username}` : ""}</p>
                </div>
              </div>
            ) : (
              <div className="space-y-4">
                <p className="text-xs text-muted-foreground">Add the Telegram account registered with the coupon check bot.</p>
                {!otpSent ? (
                  <div className="space-y-3">
                    <div className="flex gap-2">
                      <Input
                        placeholder="+1234567890" value={phone} onChange={(e) => setPhone(e.target.value)}
                        className="font-mono text-sm max-w-[220px]"
                      />
                      <Button size="sm" onClick={() => requestOtp.mutate()} disabled={requestOtp.isPending || !phone}>
                        {requestOtp.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Send OTP"}
                      </Button>
                    </div>
                    <div className="border-t border-border/30 pt-3">
                      <button className="text-xs text-muted-foreground underline underline-offset-2" onClick={() => setShowImport(!showImport)}>
                        Import session string instead
                      </button>
                      {showImport && (
                        <div className="flex gap-2 mt-2">
                          <Input
                            placeholder="GramJS session string…" value={importStr}
                            onChange={(e) => setImportStr(e.target.value)} className="font-mono text-xs"
                          />
                          <Button size="sm" onClick={() => importSession.mutate()} disabled={importSession.isPending || !importStr.trim()}>
                            {importSession.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Import"}
                          </Button>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-xs text-green-400">OTP sent to {phone}. Enter the code below.</p>
                    <div className="flex gap-2 items-center">
                      <Input placeholder="OTP code" value={otp} onChange={(e) => setOtp(e.target.value)} className="w-32 font-mono text-sm" />
                      <Input placeholder="2FA password (if any)" value={password} onChange={(e) => setPassword(e.target.value)} className="w-44 font-mono text-sm" type="password" />
                      <Button size="sm" onClick={() => verifyOtp.mutate()} disabled={verifyOtp.isPending || !otp}>
                        {verifyOtp.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Verify"}
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setOtpSent(false)}>Back</Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        {/* ── Bot Config ── */}
        <section className="border border-border/30 bg-card/30">
          <div className="px-4 py-3 border-b border-border/30">
            <p className="text-xs uppercase tracking-wider font-semibold text-muted-foreground">Bot Configuration</p>
          </div>
          <div className="p-4 space-y-4">
            <div className="flex gap-3 items-end">
              <div className="space-y-1">
                <label className="text-xs uppercase tracking-wider text-muted-foreground">Coupon Check Bot Username</label>
                <Input
                  placeholder="@CouponCheckBot" value={botUsername}
                  onChange={(e) => setBotUsername(e.target.value)}
                  className="font-mono text-sm w-56"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs uppercase tracking-wider text-muted-foreground">Speed (coupons/sec)</label>
                <Input
                  type="number" step="0.1" min="0.1" max="10" value={couponsPerSec}
                  onChange={(e) => setCouponsPerSec(parseFloat(e.target.value) || 0.75)}
                  className="font-mono text-sm w-28"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs uppercase tracking-wider text-muted-foreground">Cooldown (sec)</label>
                <Input
                  type="number" min="0" max="600" value={cooldownSec}
                  onChange={(e) => setCooldownSec(parseInt(e.target.value) || 60)}
                  className="font-mono text-sm w-24"
                />
              </div>
              <Button size="sm" onClick={() => saveConfig.mutate()} disabled={saveConfig.isPending}>
                {saveConfig.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Save"}
              </Button>
            </div>

            {/* ── Action Sequence Builder ── */}
            <div className="border border-border/30 bg-muted/5 p-3 space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs uppercase tracking-wider text-muted-foreground">Action Sequence</p>
                <Button
                  size="sm" variant="ghost"
                  className="h-7 text-xs gap-1 text-destructive hover:text-destructive"
                  onClick={() => clearSequence.mutate()}
                  disabled={clearSequence.isPending || sequence.length === 0}
                >
                  <Trash2 className="w-3 h-3" /> Reset Configuration
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Define the exact steps the bot needs — in order. Works for any bot: add <strong>Send Text</strong> for commands like <code>/start</code>, <strong>Click Button</strong> to pick from a menu, and <strong>Send File</strong> to upload the batch.
              </p>

              {/* Step list */}
              <div className="space-y-2">
                {sequence.length === 0 && (
                  <p className="text-xs text-muted-foreground italic">No steps yet. Add steps below to configure the bot interaction.</p>
                )}
                {sequence.map((step, i) => (
                  <div key={i} className="border border-border/30 bg-background/40 p-2 space-y-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-muted-foreground font-mono w-6">#{i + 1}</span>
                      <span className={`text-xs px-2 py-0.5 font-mono border ${
                        step.type === "send_text" ? "bg-blue-500/10 text-blue-400 border-blue-500/20" :
                        step.type === "send_file" ? "bg-green-500/10 text-green-400 border-green-500/20" :
                        "bg-purple-500/10 text-purple-400 border-purple-500/20"
                      }`}>
                        {step.type === "send_text" ? "Send Text" : step.type === "send_file" ? "Send File" : "Click Button"}
                      </span>
                      <div className="flex-1" />
                      <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-muted-foreground" onClick={() => moveStep(i, -1)} disabled={i === 0}>↑</Button>
                      <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-muted-foreground" onClick={() => moveStep(i, 1)} disabled={i === sequence.length - 1}>↓</Button>
                      <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-destructive hover:text-destructive" onClick={() => removeStep(i)}>
                        <X className="w-3 h-3" />
                      </Button>
                    </div>

                    {step.type === "send_text" && (
                      <div className="pl-8">
                        <Input
                          placeholder="e.g. /start"
                          value={step.text}
                          onChange={(e) => updateStep(i, { type: "send_text", text: e.target.value })}
                          className="h-7 text-xs font-mono w-48"
                        />
                      </div>
                    )}
                    {step.type === "send_file" && (
                      <p className="pl-8 text-xs text-muted-foreground">Uploads the batch .txt file to the bot.</p>
                    )}
                    {step.type === "click_button" && (
                      <div className="pl-8 space-y-1.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <Button
                            size="sm" variant="outline" className="h-7 text-xs gap-1"
                            onClick={() => scanAt(i)}
                            disabled={scanningAt !== null || !authStatus?.loggedIn}
                          >
                            {scanningAt === i ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                            {scanningAt === i ? "Scanning…" : "Scan Buttons"}
                          </Button>
                          {step.label ? (
                            <span className="text-xs bg-purple-500/10 text-purple-400 border border-purple-500/20 px-2 py-0.5 font-mono">
                              [{step.index}] {step.label}
                            </span>
                          ) : (
                            <span className="text-xs text-muted-foreground italic">No button selected — click Scan to discover options</span>
                          )}
                        </div>
                        {stepButtons[i] && stepButtons[i]!.length > 0 && (
                          <div className="flex flex-wrap gap-1 items-center">
                            <span className="text-xs text-muted-foreground">Select:</span>
                            {stepButtons[i]!.map((btn) => (
                              <Button
                                key={btn.index} size="sm"
                                variant={step.index === btn.index ? "default" : "outline"}
                                className="h-6 text-xs font-mono"
                                onClick={() => {
                                  updateStep(i, { type: "click_button", index: btn.index, label: btn.text });
                                  setStepButtons((prev) => { const n = { ...prev }; delete n[i]; return n; });
                                }}
                              >
                                {btn.text}
                              </Button>
                            ))}
                          </div>
                        )}
                        {stepButtons[i] && stepButtons[i]!.length === 0 && (
                          <p className="text-xs text-muted-foreground">No buttons detected — check that preceding steps produce a menu.</p>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {/* Add step */}
              <div className="flex flex-wrap gap-2 items-center">
                <span className="text-xs text-muted-foreground">Add step:</span>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => addStep("send_text")}>+ Send Text</Button>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => addStep("click_button")}>+ Click Button</Button>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => addStep("send_file")}>+ Send File</Button>
              </div>

              {/* Save */}
              {sequence.length > 0 && (
                <div className="pt-1 border-t border-border/20">
                  <Button size="sm" className="h-7 text-xs gap-1" onClick={() => saveSequence.mutate()} disabled={saveSequence.isPending}>
                    {saveSequence.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <CheckCircle2 className="w-3 h-3" />}
                    Save Sequence ({sequence.length} step{sequence.length !== 1 ? "s" : ""})
                  </Button>
                </div>
              )}

            </div>
          </div>
        </section>

        {/* ── Queue ── */}
        <section className="border border-border/30 bg-card/30">
          <div className="px-4 py-3 border-b border-border/30 flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-3">
              <p className="text-xs uppercase tracking-wider font-semibold text-muted-foreground">File Queue</p>
              <div className="flex gap-2 text-xs">
                {queueStatus && (
                  <>
                    <span className="text-yellow-400">{queueStatus.pending} pending</span>
                    <span className="text-blue-400">{queueStatus.sending} sending</span>
                    <span className="text-green-400">{queueStatus.sent} sent</span>
                    {queueStatus.failed > 0 && <span className="text-red-400">{queueStatus.failed} failed</span>}
                  </>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {remainingMs !== null && remainingMs > 0 && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground border border-border/30 px-2 py-1">
                  <Clock className="w-3 h-3" />
                  Next send in {fmt(remainingMs)}
                </div>
              )}
              <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() => skipTimer.mutate()} disabled={skipTimer.isPending}>
                <SkipForward className="w-3 h-3" /> Skip Timer
              </Button>
              <Button size="sm" variant="outline" className="h-7 text-xs gap-1" onClick={() => clearQueue.mutate()} disabled={clearQueue.isPending}>
                <Trash2 className="w-3 h-3" /> Clear Pending
              </Button>
              <Button size="sm" className="h-7 text-xs gap-1" onClick={() => enqueueAll.mutate()} disabled={enqueueAll.isPending}>
                {enqueueAll.isPending ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
                Enqueue All Batches
              </Button>
            </div>
          </div>

          {items.length === 0 ? (
            <div className="p-6 text-center text-xs text-muted-foreground">
              No batches in queue. Click "Enqueue All Batches" to add all completed batches, or use the manual send below.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border/30">
                    <th className="text-left px-4 py-2 text-muted-foreground font-normal uppercase tracking-wider">Batch</th>
                    <th className="text-left px-4 py-2 text-muted-foreground font-normal uppercase tracking-wider">Status</th>
                    <th className="text-left px-4 py-2 text-muted-foreground font-normal uppercase tracking-wider">Queued</th>
                    <th className="text-left px-4 py-2 text-muted-foreground font-normal uppercase tracking-wider">Sent</th>
                    <th className="text-left px-4 py-2 text-muted-foreground font-normal uppercase tracking-wider">Error</th>
                    <th className="px-4 py-2"></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item: any) => (
                    <tr key={item.id} className="border-b border-border/20 hover:bg-muted/5">
                      <td className="px-4 py-2 font-mono">#{item.batchId}</td>
                      <td className="px-4 py-2"><StatusBadge status={item.status} /></td>
                      <td className="px-4 py-2 text-muted-foreground">
                        {item.queuedAt ? new Date(item.queuedAt).toLocaleString() : "—"}
                      </td>
                      <td className="px-4 py-2 text-muted-foreground">
                        {item.sentAt ? new Date(item.sentAt).toLocaleString() : "—"}
                      </td>
                      <td className="px-4 py-2 text-red-400 max-w-[200px] truncate" title={item.errorMsg ?? ""}>
                        {item.errorMsg ? item.errorMsg.slice(0, 60) : "—"}
                      </td>
                      <td className="px-4 py-2">
                        {item.status === "pending" || item.status === "failed" ? (
                          <Button
                            size="sm" variant="outline" className="h-6 text-xs px-2 gap-1"
                            onClick={() => sendManual.mutate(item.batchId)}
                            disabled={sendManual.isPending}
                          >
                            <Send className="w-3 h-3" /> Send Now
                          </Button>
                        ) : item.status !== "sent" ? (
                          <Button
                            size="sm" variant="ghost" className="h-6 text-xs px-2 gap-1"
                            onClick={() => enqueueSingle.mutate(item.batchId)}
                            disabled={enqueueSingle.isPending}
                          >
                            Re-queue
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ── Timer info ── */}
        <section className="border border-border/30 bg-card/30 p-4">
          <p className="text-xs uppercase tracking-wider font-semibold text-muted-foreground mb-3">How the Timer Works</p>
          <p className="text-xs text-muted-foreground leading-relaxed">
            After each file is sent, the system waits for the bot to finish processing before sending the next one.
            Wait time = (lines in batch ÷ {couponsPerSec} coupons/sec) + {cooldownSec}s cooldown.
            {items.filter((i: any) => i.status === "pending").length > 0 && queueStatus?.queueDepth > 0 ? (
              <> Next batch sends automatically after the timer. Use <strong>Skip Timer</strong> to send immediately.</>
            ) : null}
          </p>
          {queueStatus?.items?.some((i: any) => i.status === "pending") && (
            <div className="mt-2 text-xs text-primary">
              Example: 500 lines ÷ {couponsPerSec}/s = {Math.round(500 / couponsPerSec)}s processing + {cooldownSec}s cooldown = {Math.round(500 / couponsPerSec + cooldownSec)}s between sends
            </div>
          )}
        </section>

      </div>
    </div>
  );
}
