import { useEffect } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useGetPipelineConfig, useUpdatePipelineConfig } from "@workspace/api-client-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage, FormDescription } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/hooks/use-toast";
import { Settings2, Save } from "lucide-react";

const configSchema = z.object({
  sourceChannel: z.string().min(1, "Source channel is required"),
  generatorBot: z.string().min(1, "Generator bot is required"),
  destinationBot: z.string().min(1, "Destination bot is required"),
  batchSize: z.coerce.number().min(10, "Minimum batch size is 10").max(10000, "Maximum batch size is 10000"),
  lineFilter: z.string().min(1, "Line filter pattern is required"),
});

export default function Settings() {
  const { data: config, isLoading } = useGetPipelineConfig();
  const updateConfig = useUpdatePipelineConfig();

  const form = useForm<z.infer<typeof configSchema>>({
    resolver: zodResolver(configSchema),
    defaultValues: {
      sourceChannel: "",
      generatorBot: "",
      destinationBot: "",
      batchSize: 400,
      lineFilter: "\\b\\d{16,}\\b",
    }
  });

  useEffect(() => {
    if (config) {
      form.reset({
        sourceChannel: config.sourceChannel,
        generatorBot: config.generatorBot,
        destinationBot: config.destinationBot,
        batchSize: config.batchSize,
        lineFilter: config.lineFilter,
      });
    }
  }, [config, form]);

  const onSubmit = (values: z.infer<typeof configSchema>) => {
    updateConfig.mutate({ data: values }, {
      onSuccess: () => {
        toast({ title: "Configuration Updated", description: "Pipeline parameters have been saved." });
      },
      onError: (err: any) => {
        toast({ title: "Update Failed", description: err.message, variant: "destructive" });
      }
    });
  };

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6 font-mono">
      <div className="flex items-center gap-3 mb-8">
        <Settings2 className="w-6 h-6 text-primary" />
        <div>
          <h1 className="text-2xl font-bold tracking-tight uppercase">System Configuration</h1>
          <p className="text-sm text-muted-foreground">Adjust pipeline parameters and routing</p>
        </div>
      </div>

      <Card className="bg-card/50 border-border/50">
        <CardHeader className="border-b border-border/20 bg-muted/10">
          <CardTitle className="uppercase text-sm tracking-widest">Routing Settings</CardTitle>
          <CardDescription className="text-xs">Configure the flow of data through Telegram entities</CardDescription>
        </CardHeader>
        <CardContent className="pt-6">
          {isLoading ? (
            <div className="h-64 flex items-center justify-center">
              <Spinner />
            </div>
          ) : (
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <FormField
                    control={form.control}
                    name="sourceChannel"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase text-muted-foreground">Source Channel</FormLabel>
                        <FormControl>
                          <Input className="font-mono bg-background/50 rounded-none border-border/50" placeholder="@channel or chat ID" {...field} data-testid="input-source-channel" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="batchSize"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase text-muted-foreground">Target Batch Size</FormLabel>
                        <FormControl>
                          <Input type="number" className="font-mono bg-background/50 rounded-none border-border/50" {...field} data-testid="input-batch-size" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="generatorBot"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase text-muted-foreground">Generator Bot</FormLabel>
                        <FormControl>
                          <Input className="font-mono bg-background/50 rounded-none border-border/50" placeholder="@bot_username" {...field} data-testid="input-generator-bot" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="destinationBot"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel className="text-xs uppercase text-muted-foreground">Destination Bot</FormLabel>
                        <FormControl>
                          <Input className="font-mono bg-background/50 rounded-none border-border/50" placeholder="@bot_username" {...field} data-testid="input-destination-bot" />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>

                <FormField
                  control={form.control}
                  name="lineFilter"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="text-xs uppercase text-muted-foreground">Line Filter Pattern</FormLabel>
                      <FormControl>
                        <Input className="font-mono bg-background/50 rounded-none border-border/50" placeholder="\b\d{16,}\b" {...field} data-testid="input-line-filter" />
                      </FormControl>
                      <FormDescription className="text-xs text-muted-foreground">
                        {"Regex pattern — lines from the generator bot that match this are captured into the batch. Default: \\b\\d{16,}\\b (16+ digit strings)."}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="flex justify-end pt-4 border-t border-border/20">
                  <Button
                    type="submit"
                    className="uppercase tracking-wider font-bold rounded-none"
                    disabled={updateConfig.isPending}
                    data-testid="button-save-config"
                  >
                    {updateConfig.isPending ? <Spinner className="mr-2" /> : <Save className="w-4 h-4 mr-2" />}
                    Save Configuration
                  </Button>
                </div>
              </form>
            </Form>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
