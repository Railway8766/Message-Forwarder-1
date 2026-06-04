import { useMemo } from "react";
import { useGetPipelineStatus, getGetPipelineStatusQueryKey, useStartPipeline, useStopPipeline, useClearBuffer, useListActivity, getListActivityQueryKey } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Play, Square, Trash2, Activity, Database, Zap, AlertTriangle, Terminal } from "lucide-react";
import { toast } from "@/hooks/use-toast";
import { format } from "date-fns";

export default function Dashboard() {
  const { data: status } = useGetPipelineStatus({ query: { refetchInterval: 3000, queryKey: getGetPipelineStatusQueryKey() } });
  const { data: activities } = useListActivity({ limit: 50 }, { query: { refetchInterval: 3000, queryKey: getListActivityQueryKey({ limit: 50 }) } });
  
  const startPipeline = useStartPipeline();
  const stopPipeline = useStopPipeline();
  const clearBuffer = useClearBuffer();

  const handleStart = () => {
    startPipeline.mutate(undefined, {
      onSuccess: () => toast({ title: "Pipeline initialized", description: "Engine is starting." }),
      onError: (err: any) => toast({ title: "Startup failed", description: err.message, variant: "destructive" })
    });
  };

  const handleStop = () => {
    stopPipeline.mutate(undefined, {
      onSuccess: () => toast({ title: "Pipeline halted", description: "Engine stopped gracefully." }),
      onError: (err: any) => toast({ title: "Stop failed", description: err.message, variant: "destructive" })
    });
  };

  const handleClear = () => {
    clearBuffer.mutate(undefined, {
      onSuccess: () => toast({ title: "Buffer purged", description: "Current batch buffer cleared." }),
      onError: (err: any) => toast({ title: "Clear failed", description: err.message, variant: "destructive" })
    });
  };

  const progressPercent = status ? Math.min(100, Math.round((status.lineCount / (status.batchTarget || 1)) * 100)) : 0;

  const getActivityColor = (type: string) => {
    switch (type) {
      case "extract": return "text-blue-400";
      case "generate": return "text-green-400";
      case "batch_complete": return "text-yellow-400";
      case "error": return "text-red-400";
      default: return "text-muted-foreground";
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto space-y-6 font-mono">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight uppercase flex items-center gap-2">
            <Terminal className="w-6 h-6 text-primary" />
            Control Room
          </h1>
          <p className="text-sm text-muted-foreground">Real-time telemetry and pipeline execution</p>
        </div>

        <div className="flex gap-2">
          {status?.running ? (
            <Button 
              variant="destructive" 
              onClick={handleStop}
              disabled={stopPipeline.isPending}
              className="uppercase tracking-wider font-bold"
              data-testid="button-stop-pipeline"
            >
              <Square className="w-4 h-4 mr-2" fill="currentColor" /> Stop
            </Button>
          ) : (
            <Button 
              onClick={handleStart}
              disabled={startPipeline.isPending}
              className="bg-primary hover:bg-primary/90 text-primary-foreground uppercase tracking-wider font-bold"
              data-testid="button-start-pipeline"
            >
              <Play className="w-4 h-4 mr-2" fill="currentColor" /> Start
            </Button>
          )}
          <Button 
            variant="outline" 
            onClick={handleClear}
            disabled={clearBuffer.isPending}
            className="uppercase tracking-wider border-border/50 hover:bg-destructive/10 hover:text-destructive"
            data-testid="button-clear-buffer"
          >
            <Trash2 className="w-4 h-4 mr-2" /> Purge Buffer
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Card className="bg-card/50 border-border/50">
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground uppercase tracking-widest">Engine Status</p>
                <div className="flex items-center gap-2">
                  <div className={`w-2 h-2 rounded-full ${status?.running ? "bg-green-500 animate-pulse" : "bg-muted"}`} />
                  <span className="text-2xl font-bold uppercase">{status?.running ? "Online" : "Offline"}</span>
                </div>
              </div>
              <Activity className="w-8 h-8 text-primary/30" />
            </div>
          </CardContent>
        </Card>

        <Card className="bg-card/50 border-border/50">
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground uppercase tracking-widest">Active Batch</p>
                <div className="flex items-end gap-2">
                  <span className="text-2xl font-bold">{status?.lineCount || 0}</span>
                  <span className="text-sm text-muted-foreground mb-1">/ {status?.batchTarget || 400}</span>
                </div>
              </div>
              <Database className="w-8 h-8 text-primary/30" />
            </div>
          </CardContent>
        </Card>

        <Card className="bg-card/50 border-border/50">
          <CardContent className="pt-6">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground uppercase tracking-widest">Pending Strings</p>
                <div className="flex items-center gap-2">
                  <span className="text-2xl font-bold">{status?.pendingStrings || 0}</span>
                </div>
              </div>
              <Zap className="w-8 h-8 text-primary/30" />
            </div>
          </CardContent>
        </Card>
      </div>

      <Card className="bg-card/50 border-border/50">
        <CardHeader className="pb-3 border-b border-border/20">
          <CardTitle className="text-sm uppercase tracking-widest text-muted-foreground flex justify-between">
            <span>Batch Progress</span>
            <span>{progressPercent}%</span>
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-6">
          <Progress value={progressPercent} className="h-2 rounded-none bg-muted/30" data-testid="progress-batch" />
        </CardContent>
      </Card>

      <Card className="bg-[#05090c] border-border/30 overflow-hidden">
        <CardHeader className="border-b border-border/20 bg-card/30">
          <CardTitle className="text-sm uppercase tracking-widest flex items-center gap-2">
            <Terminal className="w-4 h-4" /> Live Telemetry
          </CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          <ScrollArea className="h-[400px]">
            <div className="p-4 space-y-1">
              {!activities?.length && (
                <div className="text-muted-foreground text-sm p-4 text-center">No telemetry data available.</div>
              )}
              {activities?.map((entry) => (
                <div key={entry.id} className="text-xs flex items-start gap-4 py-1.5 hover:bg-white/5 px-2 rounded-sm transition-colors group" data-testid={`activity-${entry.id}`}>
                  <span className="text-muted-foreground/50 shrink-0 w-24">
                    {format(new Date(entry.createdAt), "HH:mm:ss.SSS")}
                  </span>
                  <span className={`shrink-0 w-28 uppercase ${getActivityColor(entry.type)}`}>
                    [{entry.type}]
                  </span>
                  <span className="text-foreground/90 group-hover:text-foreground">
                    {entry.message}
                  </span>
                </div>
              ))}
            </div>
          </ScrollArea>
        </CardContent>
      </Card>
    </div>
  );
}
