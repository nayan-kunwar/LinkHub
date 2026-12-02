"use client";

import { useEffect, useReducer, useState } from "react";
import type { AnalyticsOverview, DailyPoint, Link } from "@linkhub/shared";
import { api, toApiRange } from "./api-client";

export type RangeDays = 7 | 30 | 90;

export const RANGE_OPTIONS: Array<{ value: RangeDays; label: string }> = [
  { value: 7, label: "Last 7 days" },
  { value: 30, label: "Last 30 days" },
  { value: 90, label: "Last 90 days" },
];

export function formatSeriesLabel(date: string): string {
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00.000Z`));
}

export function formatSeriesTick(date: string): string {
  return formatSeriesLabel(date);
}

export function sumSeries(points: DailyPoint[] | undefined): number | null {
  if (!points) return null;
  return points.reduce((total, point) => total + point.count, 0);
}

/**
 * Sums daily unique clicks. Returns null when any day predates unique tracking
 * (or an older API omits the field during a rollout), because a partial sum
 * would understate the period total.
 */
export function sumUniqueSeries(
  points: DailyPoint[] | undefined,
): number | null {
  if (!points) return null;
  let total = 0;
  for (const point of points) {
    const unique = point.uniqueCount;
    if (unique === null || unique === undefined) return null;
    total += unique;
  }
  return total;
}

interface OverviewResult {
  key: string;
  data: AnalyticsOverview | null;
  error: string | null;
}

/**
 * Loads the aggregate analytics payload for a range. A link filter reuses the
 * same endpoint the dashboard uses; the API caps `topLinks` at five but returns
 * complete totals, series and breakdowns for the selected scope.
 */
export function useAnalytics(
  rangeDays: RangeDays,
  linkId?: string,
  enabled = true,
) {
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  const [result, setResult] = useState<OverviewResult | null>(null);
  const key = `${rangeDays}:${linkId ?? ""}:${attempt}`;

  useEffect(() => {
    if (!enabled) return;

    const controller = new AbortController();

    api.analytics
      .overview(toApiRange(rangeDays), linkId, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResult({ key, data, error: null });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setResult({
          key,
          data: null,
          error:
            error instanceof Error
              ? error.message
              : "Analytics could not be loaded. Try again.",
        });
      });

    return () => controller.abort();
  }, [key, rangeDays, linkId, enabled]);

  const current = enabled && result?.key === key ? result : null;
  return {
    data: current?.data ?? null,
    loading: enabled && current === null,
    error: current?.error ?? null,
    retry,
  };
}

interface SeriesCacheEntry {
  at: number;
  data?: DailyPoint[];
  promise?: Promise<DailyPoint[]>;
}

const SERIES_TTL_MS = 60_000;
const seriesCache = new Map<string, SeriesCacheEntry>();
const EMPTY_SERIES: ReadonlyMap<string, DailyPoint[]> = new Map();

/** Drop cached per-link series after a link/category mutation or a new click. */
export function invalidateAnalyticsCache(): void {
  seriesCache.clear();
}

function loadLinkSeries(linkId: string, rangeDays: RangeDays): Promise<DailyPoint[]> {
  const key = `${linkId}:${rangeDays}`;
  const cached = seriesCache.get(key);
  if (cached?.data && Date.now() - cached.at < SERIES_TTL_MS) {
    return Promise.resolve(cached.data);
  }
  if (cached?.promise) return cached.promise;

  const promise = api.analytics
    .timeseries(toApiRange(rangeDays), linkId)
    .then((response) => {
      seriesCache.set(key, { at: Date.now(), data: response.series });
      return response.series;
    })
    .catch((error: unknown) => {
      seriesCache.delete(key);
      throw error;
    });

  seriesCache.set(key, { at: Date.now(), promise });
  return promise;
}

/**
 * Loads the daily series for every link so tables can show per-link totals and
 * sparklines. Requests are cached for a minute and deduped by link id + range.
 * The API has no bulk per-link endpoint, so the browser's connection pool
 * naturally caps concurrency while the cache prevents repeat work across pages.
 */
export function useLinkSeries(
  links: Link[],
  rangeDays: RangeDays,
) {
  const [attempt, retry] = useReducer((count: number) => count + 1, 0);
  const [result, setResult] = useState<{
    key: string;
    seriesById: ReadonlyMap<string, DailyPoint[]>;
  } | null>(null);
  const signature = links.map((link) => link.id).join(",");
  const key = `${rangeDays}:${signature}:${attempt}`;

  useEffect(() => {
    if (!signature) return;
    let cancelled = false;
    Promise.all(
      signature.split(",").map((id) =>
        loadLinkSeries(id, rangeDays)
          .then((series) => [id, series] as const)
          .catch(() => null),
      ),
    ).then((entries) => {
      if (cancelled) return;
      const next = new Map<string, DailyPoint[]>();
      for (const entry of entries) {
        if (entry) next.set(entry[0], entry[1]);
      }
      setResult({ key, seriesById: next });
    });

    return () => {
      cancelled = true;
    };
  }, [key, signature, rangeDays]);

  const current = result?.key === key ? result.seriesById : null;
  return {
    seriesById: current ?? EMPTY_SERIES,
    error: current !== null && current.size < links.length,
    retry,
  };
}
