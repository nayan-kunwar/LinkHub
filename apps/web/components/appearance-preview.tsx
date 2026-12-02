"use client";

import Link from "next/link";
import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { ExternalLink, Maximize2, Monitor, Smartphone } from "lucide-react";
import { SITE_URL } from "@linkhub/shared";
import { cn } from "@/lib/utils";
import { PhoneFrame } from "./phone-frame";
import { ProfileView } from "./profile-view";
import { Button } from "./ui/button";
import { Card } from "./ui/card";

const PROFILE_HOST = SITE_URL.replace(/^https?:\/\//, "").replace(/\/$/, "");
const DESKTOP_WIDTH = 960;

export type AppearancePreviewMode = "mobile" | "desktop";

type PreviewProfile = Pick<
  ComponentProps<typeof ProfileView>,
  "appearance" | "profile" | "categories" | "links"
>;

const MODES = [
  { value: "mobile", label: "Mobile", icon: Smartphone },
  { value: "desktop", label: "Desktop", icon: Monitor },
] as const;

export function AppearancePreviewModes({
  mode,
  onChange,
}: {
  mode: AppearancePreviewMode;
  onChange: (mode: AppearancePreviewMode) => void;
}) {
  return (
    <div role="group" aria-label="Preview device" className="grid grid-cols-2 gap-1 rounded-xl bg-violet-50 p-1">
      {MODES.map(({ value, label, icon: Icon }) => (
        <button
          key={value}
          type="button"
          aria-pressed={mode === value}
          onClick={() => onChange(value)}
          className="flex min-h-9 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-zinc-600 transition hover:text-violet-800 aria-pressed:bg-white aria-pressed:text-violet-800 aria-pressed:shadow-sm"
        >
          <Icon aria-hidden="true" className="size-4" />
          {label}
        </button>
      ))}
    </div>
  );
}

function DesktopProfilePreview(props: PreviewProfile) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const fit = () => {
      if (viewport.clientWidth > 0) setScale(Math.min(1, viewport.clientWidth / DESKTOP_WIDTH));
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="overflow-hidden rounded-xl border border-zinc-200 bg-zinc-100">
      <div aria-hidden="true" className="flex items-center gap-1 border-b border-zinc-200 px-3 py-2.5">
        <span className="size-1.5 rounded-full bg-zinc-300" />
        <span className="size-1.5 rounded-full bg-zinc-300" />
        <span className="size-1.5 rounded-full bg-zinc-300" />
      </div>
      <div
        ref={viewportRef}
        aria-label="Desktop profile preview"
        role="region"
        tabIndex={0}
        className="max-h-[min(55dvh,34rem)] overflow-x-hidden overflow-y-auto bg-white overscroll-contain"
      >
        <div style={{ width: DESKTOP_WIDTH, zoom: scale }}>
          <ProfileView {...props} variant="page" className="min-h-[640px]" showUnpublishedNote />
        </div>
      </div>
    </div>
  );
}

export function AppearancePreviewViewport({ mode, ...profile }: PreviewProfile & { mode: AppearancePreviewMode }) {
  if (mode === "desktop") return <DesktopProfilePreview {...profile} />;

  return (
    <PhoneFrame className="max-w-full" screenClassName="h-[min(55dvh,560px)] overscroll-contain">
      <ProfileView {...profile} variant="phone" showUnpublishedNote />
    </PhoneFrame>
  );
}

export function AppearancePreview({
  appearance,
  profile,
  categories,
  links,
  dirty,
  mode,
  onModeChange,
  onExpand,
}: PreviewProfile & {
  dirty: boolean;
  mode: AppearancePreviewMode;
  onModeChange: (mode: AppearancePreviewMode) => void;
  onExpand: () => void;
}) {
  return (
    <Card className="sticky top-20 space-y-3 p-4 shadow-[0_18px_45px_-30px_rgba(76,29,149,0.45)]">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-base font-bold tracking-tight text-zinc-900">
            Live preview
          </h2>
          <p className="mt-0.5 truncate text-xs text-zinc-600">
            {PROFILE_HOST}/{profile.username}
          </p>
        </div>
        <span
          role="status"
          className={cn(
            "mt-0.5 shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold",
            dirty
              ? "border-amber-200 bg-amber-50 text-amber-700"
              : "border-emerald-200 bg-emerald-50 text-emerald-700",
          )}
        >
          {dirty ? "Unsaved preview" : "Saved"}
        </span>
      </div>

      <AppearancePreviewModes mode={mode} onChange={onModeChange} />
      <AppearancePreviewViewport
        mode={mode}
        profile={profile}
        categories={categories}
        links={links}
        appearance={appearance}
      />

      <div className="flex items-center gap-2">
        <Button asChild variant="secondary" className="flex-1">
          <Link href={`/${profile.username}`} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden="true" className="size-4" />
            Open profile
          </Link>
        </Button>
        <Button
          variant="secondary"
          size="icon"
          aria-label="Expand live preview"
          title="Expand live preview"
          onClick={onExpand}
        >
          <Maximize2 aria-hidden="true" className="size-4" />
        </Button>
      </div>
    </Card>
  );
}
