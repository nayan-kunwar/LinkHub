import { Button } from "./ui/button";
import { Card } from "./ui/card";

export function AnalyticsError({
  message = "Could not load analytics.",
  onRetry,
}: {
  message?: string;
  onRetry: () => void;
}) {
  return (
    <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 border-amber-200 bg-amber-50 p-3">
      <p role="alert" className="text-sm text-amber-900">{message}</p>
      <Button variant="secondary" size="sm" onClick={onRetry}>Try again</Button>
    </Card>
  );
}
