import { useState, useEffect, useCallback } from "react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/hooks/use-toast";
import { Spinner } from "@/components/ui/spinner";
import {
  Globe, Square, RefreshCw, Play, WifiOff,
  CheckCircle, Clock, List, Send, Trash2,
  RotateCcw, Upload, ShieldCheck, AlertTriangle,
  ChevronDown, ChevronUp, Settings2,
} from "lucide-react";
import { format } from "date-fns";

const BASE = import.meta.env.BASE_URL?.replace(/\/$/, "") ?? "";
const api = (p: string) => `${BASE}/api${p}`;

// ── Types ─────────────────────────────────────────────────────────────────

interface SlotState {
  slotId: number; name: string;
  status: "idle" | "running" | "error" | "stopping";
  proxyServer: string | null; proxyUsername: string | null; proxyLabel: string | null;
  currentBatchId: number | null; currentSessionId: number | null;
  lives: number; dies: number; unknown: number;
  checked: number; total: number;
  error: string | null; startedAt: number | null;
}

interface CheckerStatus { slots: SlotState[]; queueLength: number; }

interface Session {
  id: number; slotId: number; batchId: number | null;
  status: string; livesCount: number; diesCount: number; unknownCount: number;
  totalCount: number; checkedCount: number; livesData: string;
  errorMessage: string | null; startedAt: string | null; completedAt: string | null; createdAt: string;
}

interface ProxyEntry {
  id: number; label: string; server: string; username: string | null; password: string | null;
  active: string; failCount: number; createdAt: string;
}

// ── Helpers ───────────────────────────────────────────────────────────────

function statusDot(s: SlotState["status"]) {
  return s === "running" ? "bg-green-500 animate-pulse" : s === "error" ? "bg-red-500" : s === "stopping" ? "bg-yellow-500 animate-pulse" : "bg-muted";
}
function statusLabel(s: SlotState["status"]) {
  return s === "running" ? "RUNNING" : s === "error" ? "ERROR" : s === "stopping" ? "STOPPING" : "IDLE";
}
function statusBadgeClass(s: SlotState["status"]) {
  return s === "running" ? "text-green-400" : s === "error" ? "text-red-400" : s === "stopping" ? "text-yellow-400" : "text-muted-foreground";
}

// ── Proxy Config Panel ────────────────────────────────────────────────────

function SlotProxyPanel({ slot, onSave }: { slot: SlotState; onSave: () => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(slot.name);
  const [server, setServer] = useState(slot.proxyServer ?? "");
  const [user, setUser] = useState(slot.proxyUsername ?? "");
  const [pass, setPass] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const r = await fetch(api(`/checker/slots/${slot.slotId}/proxy`), {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim() || slot.name, proxyServer: server.trim() || null, proxyUsername: user.trim() || null, proxyPassword: pass.trim() || null }),
      });
      if (r.ok) { toast({ title: "Slot config saved" }); setOpen(false); onSave(); }
      else toast({ title: "Save failed", variant: "destructive" });
    } finally { setSaving(false); }
  };

  return (
    <div>
      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs text-muted-foreground" onClick={() => setOpen(o => !o)}>
        <Settings2 className="w-3 h-3 mr-1" /> Pin Proxy {open ? <ChevronUp className="w-3 h-3 ml-1" /> : <ChevronDown className="w-3 h-3 ml-1" />}
      </Button>
      {open && (
        <div className="mt-2 p-3 bg-background/60 border border-border/40 rounded-sm space-y-2 text-xs">
          <p className="text-muted-foreground">Pin a specific proxy to this slot (overrides pool). Leave blank to use pool rotation.</p>
          <div className="grid grid-cols-2 gap-2">
            <div><p className="text-muted-foreground mb-1">Name</p>
              <Input className="h-7 text-xs font-mono rounded-none" value={name} onChange={e => setName(e.target.value)} /></div>
            <div><p className="text-muted-foreground mb-1">Proxy (any format)</p>
              <Input className="h-7 text-xs font-mono rounded-none" placeholder="host:port:user:pass" value={server} onChange={e => setServer(e.target.value)} /></div>
            <div><p className="text-muted-foreground mb-1">Username</p>
              <Input className="h-7 text-xs font-mono rounded-none" value={user} onChange={e => setUser(e.target.value)} /></div>
            <div><p className="text-muted-foreground mb-1">Password</p>
              <Input className="h-7 text-xs font-mono rounded-none" type="password" value={pass} onChange={e => setPass(e.target.value)} placeholder="leave blank to keep" /></div>
          </div>
          <div className="flex gap-2 pt-1">
            <Button size="sm" className="rounded-none text-xs h-7" onClick={save} disabled={saving}>{saving ? <Spinner className="mr-1" /> : null} Save</Button>
            <Button size="sm" variant="ghost" className="rounded-none text-xs h-7" onClick={() => setOpen(false)}>Cancel</Button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Slot Card ─────────────────────────────────────────────────────────────

function SlotCard({ slot, onRefresh }: { slot: SlotState; onRefresh: () => void }) {
  const [stopping, setStopping] = useState(false);
  const pct = slot.total > 0 ? Math.round((slot.checked / slot.total) * 100) : 0;

  const stop = async () => {
    setStopping(true);
    try { await fetch(api(`/checker/slots/${slot.slotId}/stop`), { method: "POST" }); onRefresh(); }
    finally { setStopping(false); }
  };

  return (
    <Card className={`border ${slot.status === "running" ? "border-green-500/40 bg-green-950/5" : slot.status === "error" ? "border-red-500/40 bg-red-950/5" : "border-border/50 bg-card/50"}`}>
      <CardHeader className="pb-2 border-b border-border/20">
        <CardTitle className="text-xs font-mono uppercase tracking-wider flex items-center gap-2">
          <div className={`w-2 h-2 rounded-full shrink-0 ${statusDot(slot.status)}`} />
          <span>{slot.name}</span>
          <Badge variant="outline" className={`ml-auto text-xs ${statusBadgeClass(slot.status)}`}>{statusLabel(slot.status)}</Badge>
          {slot.status === "running" && (
            <Button size="sm" variant="ghost" className="h-6 px-2 text-xs hover:text-destructive" onClick={stop} disabled={stopping}>
              {stopping ? <Spinner /> : <Square className="w-3 h-3" />}
            </Button>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="pt-3 space-y-3">
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="bg-green-950/20 border border-green-500/20 rounded-sm p-2">
            <p className="text-xs text-muted-foreground uppercase tracking-wider">Lives</p>
            <p className="text-xl font-bold font-mono text-green-400">{slot.lives}</p>
          </div>
          <div className="bg-red-950/20 border border-red-500/20 rounded-sm p-2">
            <p className="text-xs text-muted-foreground uppercase tracking-wider">Dies</p>
            <p className="text-xl font-bold font-mono text-red-400">{slot.dies}</p>
          </div>
          <div className="bg-muted/10 border border-border/30 rounded-sm p-2">
            <p className="text-xs text-muted-foreground uppercase tracking-wider">Unknown</p>
            <p className="text-xl font-bold font-mono text-muted-foreground">{slot.unknown}</p>
          </div>
        </div>

        {slot.status === "running" && (
          <div className="space-y-1">
            <div className="flex justify-between text-xs text-muted-foreground font-mono">
              <span>{slot.checked} / {slot.total}</span><span>{pct}%</span>
            </div>
            <Progress value={pct} className="h-1.5 rounded-none bg-muted/30" />
          </div>
        )}

        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          {slot.proxyLabel || slot.proxyServer ? (
            <><Globe className="w-3 h-3 text-cyan-400 shrink-0" />
              <span className="font-mono truncate">{slot.proxyLabel ?? slot.proxyServer}</span></>
          ) : (
            <><WifiOff className="w-3 h-3 shrink-0" /><span>Pool auto-assign</span></>
          )}
        </div>

        {slot.error && slot.status === "error" && (
          <p className="text-xs text-red-400 bg-red-950/20 p-2 rounded-sm break-all font-mono">{slot.error}</p>
        )}

        <SlotProxyPanel slot={slot} onSave={onRefresh} />
      </CardContent>
    </Card>
  );
}

// ── Proxy Pool Panel ──────────────────────────────────────────────────────

function ProxyPoolPanel({ onImported }: { onImported: () => void }) {
  const [proxies, setProxies] = useState<ProxyEntry[]>([]);
  const [raw, setRaw] = useState("");
  const [importing, setImporting] = useState(false);
  const [deleting, setDeleting] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(api("/checker/proxies"));
      if (r.ok) setProxies(await r.json());
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { load(); }, [load]);

  const importProxies = async () => {
    if (!raw.trim()) return;
    setImporting(true);
    try {
      const r = await fetch(api("/checker/proxies/import"), {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ raw }),
      });
      const d = await r.json();
      if (r.ok) {
        toast({ title: `Imported ${d.added} proxies (${d.skipped} skipped)` });
        setRaw(""); load(); onImported();
      } else toast({ title: "Import failed", description: d.error, variant: "destructive" });
    } finally { setImporting(false); }
  };

  const doDelete = async (id: number) => {
    setDeleting(id);
    try {
      await fetch(api(`/checker/proxies/${id}`), { method: "DELETE" });
      setProxies(p => p.filter(x => x.id !== id));
    } finally { setDeleting(null); }
  };

  const resetFails = async (id: number) => {
    await fetch(api(`/checker/proxies/${id}/reset-fails`), { method: "POST" });
    setProxies(p => p.map(x => x.id === id ? { ...x, failCount: 0 } : x));
  };

  const lineCount = raw.split("\n").filter(l => l.trim()).length;

  return (
    <Card className="border-border/50 bg-card/50">
      <CardHeader className="pb-2 border-b border-border/20">
        <CardTitle className="text-sm uppercase tracking-wider font-mono flex items-center gap-2">
          <Globe className="w-4 h-4 text-cyan-400" /> Proxy Pool
          <Badge variant="outline" className="ml-auto text-xs font-mono">{proxies.length} proxies</Badge>
        </CardTitle>
        <CardDescription className="text-xs text-muted-foreground">
          Auto-assigned to slots. Failed proxies rotate to the next available backup. Supports any format.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-3 space-y-3">
        {/* Import textarea */}
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground font-mono uppercase tracking-wider">Paste Proxies</p>
          <p className="text-xs text-muted-foreground">Supported: <code className="bg-muted/30 px-1">host:port:user:pass</code> · <code className="bg-muted/30 px-1">http://user:pass@host:port</code> · <code className="bg-muted/30 px-1">socks5://...</code> · <code className="bg-muted/30 px-1">host:port</code></p>
          <Textarea
            className="font-mono text-xs rounded-none bg-background/50 border-border/50 h-28 resize-none"
            placeholder={"px015601.pointtoserver.com:10780:username:password\nhttp://user:pass@host:port\nsocks5://user:pass@host:1080"}
            value={raw} onChange={e => setRaw(e.target.value)}
          />
          <Button size="sm" className="rounded-none uppercase tracking-wider text-xs" onClick={importProxies} disabled={importing || lineCount === 0}>
            {importing ? <Spinner className="mr-1.5" /> : <Upload className="w-3 h-3 mr-1.5" />}
            Import {lineCount > 0 ? `(${lineCount} lines)` : ""}
          </Button>
        </div>

        {/* Pool list */}
        {proxies.length > 0 && (
          <ScrollArea className="h-52 border border-border/20 rounded-sm">
            <table className="w-full text-xs font-mono">
              <thead className="border-b border-border/20 sticky top-0 bg-card">
                <tr className="text-muted-foreground uppercase tracking-wider">
                  <th className="text-left p-2 font-normal">Proxy</th>
                  <th className="text-left p-2 font-normal">Fails</th>
                  <th className="text-left p-2 font-normal"></th>
                </tr>
              </thead>
              <tbody>
                {proxies.map((p) => (
                  <tr key={p.id} className="border-b border-border/10 hover:bg-white/3">
                    <td className="p-2 max-w-[240px]">
                      <p className="truncate text-foreground">{p.label}</p>
                      <p className="text-muted-foreground truncate">{p.server}</p>
                    </td>
                    <td className="p-2">
                      <span className={p.failCount > 0 ? "text-orange-400" : "text-green-400"}>
                        {p.failCount > 0 ? <><AlertTriangle className="w-3 h-3 inline mr-1" />{p.failCount}</> : "OK"}
                      </span>
                    </td>
                    <td className="p-2">
                      <div className="flex gap-1">
                        {p.failCount > 0 && (
                          <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-muted-foreground hover:text-foreground" onClick={() => resetFails(p.id)}>
                            <RotateCcw className="w-3 h-3" />
                          </Button>
                        )}
                        <Button size="sm" variant="ghost" className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive" onClick={() => doDelete(p.id)} disabled={deleting === p.id}>
                          {deleting === p.id ? <Spinner /> : <Trash2 className="w-3 h-3" />}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollArea>
        )}
      </CardContent>
    </Card>
  );
}

// ── Manual Queue Panel ────────────────────────────────────────────────────

function ManualQueuePanel({ onQueued }: { onQueued: () => void }) {
  const [lines, setLines] = useState("");
  const [queuing, setQueuing] = useState(false);

  const submit = async () => {
    const parsed = lines.split("\n").map(l => l.trim()).filter(Boolean);
    if (parsed.length === 0) { toast({ title: "No lines", variant: "destructive" }); return; }
    setQueuing(true);
    try {
      const r = await fetch(api("/checker/queue-lines"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lines: parsed }),
      });
      const d = await r.json();
      if (r.ok) { toast({ title: `Queued ${parsed.length} line(s)` }); setLines(""); onQueued(); }
      else toast({ title: "Queue failed", description: d.error, variant: "destructive" });
    } finally { setQueuing(false); }
  };

  const cnt = lines.split("\n").filter(Boolean).length;
  return (
    <Card className="border-border/50 bg-card/50">
      <CardHeader className="pb-2 border-b border-border/20">
        <CardTitle className="text-sm uppercase tracking-wider flex items-center gap-2 font-mono">
          <Send className="w-4 h-4 text-primary" /> Manual Check
        </CardTitle>
        <CardDescription className="text-xs text-muted-foreground">Paste card lines to queue them for the next idle slot.</CardDescription>
      </CardHeader>
      <CardContent className="pt-3 space-y-2">
        <Textarea className="font-mono text-xs rounded-none bg-background/50 h-32 resize-none" value={lines} onChange={e => setLines(e.target.value)}
          placeholder={"4258084531628704|062628|202626|707\n4078495087601259|626202|20262|763\n..."} />
        <Button size="sm" className="rounded-none uppercase tracking-wider text-xs" onClick={submit} disabled={queuing}>
          {queuing ? <Spinner className="mr-1.5" /> : <Play className="w-3 h-3 mr-1.5" />}
          Queue {cnt > 0 ? `(${cnt})` : "Lines"}
        </Button>
      </CardContent>
    </Card>
  );
}

// ── Sessions Table ────────────────────────────────────────────────────────

function SessionsTable({ sessions }: { sessions: Session[] }) {
  return (
    <Card className="border-border/50 bg-card/50">
      <CardHeader className="pb-2 border-b border-border/20">
        <CardTitle className="text-sm uppercase tracking-wider font-mono flex items-center gap-2">
          <List className="w-4 h-4" /> Recent Sessions
        </CardTitle>
      </CardHeader>
      <CardContent className="p-0">
        <ScrollArea className="h-64">
          <table className="w-full text-xs font-mono">
            <thead className="border-b border-border/20">
              <tr className="text-muted-foreground uppercase tracking-wider">
                {["ID","Slot","Status","Lives","Dies","Total","Started"].map(h => (
                  <th key={h} className="text-left p-3 font-normal">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sessions.length === 0 && (
                <tr><td colSpan={7} className="text-center text-muted-foreground p-6">No sessions yet.</td></tr>
              )}
              {sessions.map(s => (
                <tr key={s.id} className="border-b border-border/10 hover:bg-white/3">
                  <td className="p-3">#{s.id}</td>
                  <td className="p-3">Slot {s.slotId}</td>
                  <td className="p-3">
                    <span className={s.status === "done" ? "text-green-400" : s.status === "running" ? "text-cyan-400 animate-pulse" : s.status === "error" ? "text-red-400" : "text-muted-foreground"}>
                      {s.status.toUpperCase()}
                    </span>
                  </td>
                  <td className="p-3 text-green-400 font-bold">{s.livesCount}</td>
                  <td className="p-3 text-red-400">{s.diesCount}</td>
                  <td className="p-3">{s.checkedCount}/{s.totalCount}</td>
                  <td className="p-3 text-muted-foreground">{s.startedAt ? format(new Date(s.startedAt), "MMM d HH:mm") : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
      </CardContent>
    </Card>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────

const PLACEHOLDER: SlotState[] = Array.from({ length: 4 }, (_, i) => ({
  slotId: i + 1, name: `Worker ${i + 1}`, status: "idle",
  proxyServer: null, proxyUsername: null, proxyLabel: null,
  currentBatchId: null, currentSessionId: null,
  lives: 0, dies: 0, unknown: 0, checked: 0, total: 0, error: null, startedAt: null,
}));

export default function CheckerPage() {
  const [status, setStatus] = useState<CheckerStatus | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(false);

  const fetchAll = useCallback(async () => {
    try {
      const [sr, se] = await Promise.all([fetch(api("/checker/status")), fetch(api("/checker/sessions?limit=30"))]);
      if (sr.ok) setStatus(await sr.json());
      if (se.ok) setSessions(await se.json());
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { fetchAll(); }, [fetchAll]);
  useEffect(() => { const t = setInterval(fetchAll, 3_000); return () => clearInterval(t); }, [fetchAll]);

  const totalLives = status?.slots.reduce((s, x) => s + x.lives, 0) ?? 0;
  const running    = status?.slots.filter(s => s.status === "running").length ?? 0;

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 font-mono">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight uppercase flex items-center gap-2">
            <ShieldCheck className="w-6 h-6 text-green-400" /> Checker Pool
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {running} of 4 slots active · {status?.queueLength ?? 0} queued · {totalLives} lives found
          </p>
        </div>
        <Button size="sm" variant="outline" className="uppercase tracking-wider rounded-none text-xs" onClick={() => { setLoading(true); fetchAll().finally(() => setLoading(false)); }} disabled={loading}>
          {loading ? <Spinner className="mr-1.5" /> : <RefreshCw className="w-3 h-3 mr-1.5" />} Refresh
        </Button>
      </div>

      {/* Queue banner */}
      {(status?.queueLength ?? 0) > 0 && (
        <div className="border border-cyan-500/40 bg-cyan-950/10 rounded-sm px-4 py-2 flex items-center gap-2 text-xs">
          <Clock className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
          <span className="text-cyan-300 font-bold">{status!.queueLength} batch(es) waiting in queue</span>
          <span className="text-muted-foreground">— will run on next idle slot</span>
        </div>
      )}

      {/* 4 slot cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {(status?.slots ?? PLACEHOLDER).map(slot => (
          <SlotCard key={slot.slotId} slot={slot} onRefresh={fetchAll} />
        ))}
      </div>

      {/* Proxy Pool + Manual Queue */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <ProxyPoolPanel onImported={fetchAll} />
        <ManualQueuePanel onQueued={fetchAll} />
      </div>

      {/* Sessions */}
      <SessionsTable sessions={sessions} />
    </div>
  );
}
