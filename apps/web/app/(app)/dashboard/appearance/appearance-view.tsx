"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  Eye,
  Image as ImageIcon,
  LayoutList,
  Palette,
  RotateCcw,
  Sparkles,
  Square,
  Type,
  X,
} from "lucide-react";
import {
  DEFAULT_APPEARANCE,
  THEME_PRESETS,
  type AppearanceColorKey,
  type AppearanceSettings,
  type ThemePresetDef,
} from "@linkhub/shared";
import {
  AppearancePreview,
  AppearancePreviewModes,
  AppearancePreviewViewport,
  type AppearancePreviewMode,
} from "@/components/appearance-preview";
import { DashboardFrame } from "@/components/dashboard-frame";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { applyThemePreset, themeFor, themeVars } from "@/lib/appearance";
import { useAppData } from "@/lib/store";
import { usePendingAction } from "@/lib/use-pending-action";
import { cn } from "@/lib/utils";
import {
  AppearanceColors,
  hasCustomColors,
  invalidColors,
  type ColorEdits,
} from "./appearance-colors";
import {
  BackgroundOptions,
  ButtonOptions,
  LayoutContentOptions,
  TypographyOptions,
} from "./appearance-options";
import { AppearancePanel } from "./appearance-panel";

const APPEARANCE_TABS = [
  { id: "theme", label: "Theme", icon: Sparkles },
  { id: "background", label: "Background", icon: ImageIcon },
  { id: "buttons", label: "Buttons", icon: Square },
  { id: "colors", label: "Colors", icon: Palette },
  { id: "typography", label: "Typography", icon: Type },
  { id: "layout", label: "Layout & Content", icon: LayoutList },
] as const;

type AppearanceTab = (typeof APPEARANCE_TABS)[number]["id"];

type UndoEntry = {
  name: string;
  appearance: AppearanceSettings;
  colorEdits: ColorEdits;
};

function settingsMatch(left: AppearanceSettings, right: AppearanceSettings): boolean {
  const keys = Object.keys({ ...left, ...right }) as (keyof AppearanceSettings)[];
  return keys.every((key) => left[key] === right[key]);
}

function StatusPill({ label, tone, testId }: {
  label: string;
  tone: "saved" | "dirty" | "error";
  testId: string;
}) {
  return (
    <span
      role="status"
      data-testid={testId}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-1 text-[10px] font-semibold sm:text-xs",
        tone === "saved" && "border-emerald-200 bg-emerald-50 text-emerald-700",
        tone === "dirty" && "border-amber-200 bg-amber-50 text-amber-800",
        tone === "error" && "border-red-200 bg-red-50 text-red-700",
      )}
    >
      <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      {label}
    </span>
  );
}

function ThemeOptions({ active, customized, onChoose, onReset }: {
  active: ThemePresetDef;
  customized: boolean;
  onChoose: (preset: ThemePresetDef, trigger: HTMLButtonElement) => void;
  onReset: (trigger: HTMLButtonElement) => void;
}) {
  return (
    <AppearancePanel
      title="Choose a theme"
      description="Presets set colors, typography, and button styles."
      action={
        <span
          data-testid={customized ? "theme-custom" : "theme-exact"}
          className="rounded-full border border-line-strong bg-violet-50 px-2.5 py-1 text-xs font-semibold text-violet-800"
        >
          {customized ? `Custom (based on ${active.name})` : `${active.name} selected`}
        </span>
      }
    >
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {THEME_PRESETS.map((preset) => {
          const selected = preset.id === active.id;
          const settings = applyThemePreset(DEFAULT_APPEARANCE, preset, { force: true });
          return (
            <button
              key={preset.id}
              type="button"
              aria-pressed={selected}
              data-preset={preset.id}
              className="group rounded-xl border border-line p-2 text-left transition hover:border-violet-300 hover:bg-violet-50/50 aria-pressed:border-violet-500 aria-pressed:bg-violet-50 disabled:opacity-60"
              onClick={(event) => onChoose(preset, event.currentTarget)}
            >
              <span
                aria-hidden="true"
                style={themeVars(settings, preset)}
                className="relative flex h-24 flex-col items-center justify-center gap-1.5 overflow-hidden rounded-lg border border-black/10 text-[color:var(--lh-text)] [background:var(--lh-bg)]"
              >
                <span className="size-5 rounded-full bg-(--lh-accent)" />
                <span className="h-1 w-8 rounded-full bg-current opacity-65" />
                <span className="lh-card grid h-3 w-[54%] place-items-center">
                  <span className="h-0.5 w-5 rounded-full bg-current opacity-60" />
                </span>
                <span className="lh-card grid h-3 w-[54%] place-items-center">
                  <span className="h-0.5 w-5 rounded-full bg-current opacity-60" />
                </span>
                {selected ? (
                  <span className="absolute right-1.5 top-1.5 grid size-5 place-items-center rounded-full bg-violet-700 text-white">
                    <Check className="size-3" strokeWidth={2.5} />
                  </span>
                ) : null}
              </span>
              <span className="block px-1 pb-1 pt-2 text-sm font-semibold text-zinc-800 group-aria-pressed:text-violet-900">
                {preset.name}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-4 flex justify-end border-t border-line pt-2">
        <Button variant="link" size="sm" className="px-0" onClick={(event) => onReset(event.currentTarget)}>
          <RotateCcw aria-hidden="true" className="size-3.5" />
          Reset all appearance settings
        </Button>
      </div>
    </AppearancePanel>
  );
}

export function AppearanceView() {
  const { state, hydrated, setAppearance } = useAppData();
  const { pending, run } = usePendingAction();
  const [draft, setDraft] = useState(state.appearance);
  const [colorEdits, setColorEdits] = useState<ColorEdits>({});
  const [tab, setTab] = useState<AppearanceTab>("theme");
  const [undo, setUndo] = useState<UndoEntry | null>(null);
  const [presetTarget, setPresetTarget] = useState<ThemePresetDef | null>(null);
  const [resetOpen, setResetOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<AppearancePreviewMode>("mobile");
  const [scrolled, setScrolled] = useState(false);
  const synced = useRef(false);
  const colorPanel = useRef<HTMLDivElement>(null);
  const colorToFocus = useRef<AppearanceColorKey | null>(null);
  const dialogTrigger = useRef<HTMLElement | null>(null);

  const activePreset = themeFor(draft);
  const invalidKeys = invalidColors(colorEdits);
  const invalidCount = invalidKeys.length;
  const dirty = !settingsMatch(draft, state.appearance);
  const hasChanges = dirty || invalidCount > 0;
  const saving = pending === "save";
  const controlsDisabled = !hydrated || saving;
  const customized =
    invalidCount > 0 ||
    hasCustomColors(draft, activePreset) ||
    draft.background !== DEFAULT_APPEARANCE.background ||
    draft.button !== (activePreset.button ?? DEFAULT_APPEARANCE.button) ||
    draft.card !== (activePreset.card ?? DEFAULT_APPEARANCE.card) ||
    draft.font !== (activePreset.font ?? DEFAULT_APPEARANCE.font);
  const saveState = invalidCount
    ? `Fix ${invalidCount} ${invalidCount === 1 ? "color" : "colors"}`
    : saving ? "Saving changes" : dirty ? "Unsaved changes" : "All changes saved";
  const statusTone = invalidCount ? "error" : dirty || saving ? "dirty" : "saved";
  const previewProfile = {
    appearance: draft,
    profile: state.profile,
    categories: state.categories,
    links: state.links,
  };

  useEffect(() => {
    if (!hydrated || synced.current) return;
    setDraft(state.appearance);
    synced.current = true;
  }, [hydrated, state.appearance]);

  useEffect(() => {
    if (!hasChanges && !saving) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasChanges, saving]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 96);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const focusRequestedColor = useCallback((key: AppearanceColorKey, input: HTMLInputElement | null) => {
    if (!input || colorToFocus.current !== key) return;
    colorToFocus.current = null;
    input.focus({ preventScroll: true });
    input.scrollIntoView({ block: "center" });
    input.select();
  }, []);

  function update<Key extends keyof AppearanceSettings>(key: Key, value: AppearanceSettings[Key]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }

  function visitColor(key: AppearanceColorKey) {
    colorToFocus.current = key;
    if (tab === "colors") {
      const input = colorPanel.current?.querySelector<HTMLInputElement>(`[data-color-input="${key}"]`);
      focusRequestedColor(key, input ?? null);
      return;
    }
    setTab("colors");
  }

  function changeTab(value: string) {
    if (tab === "colors" && value !== "colors") {
      setColorEdits((edits) => Object.fromEntries(
        invalidColors(edits).map((key) => [key, edits[key]]),
      ));
    }
    setTab(value as AppearanceTab);
  }

  function rememberDraft(name: string) {
    setUndo({ name, appearance: draft, colorEdits });
  }

  function applyPreset(preset: ThemePresetDef) {
    rememberDraft(preset.name);
    setDraft(applyThemePreset(draft, preset, { force: true }));
    setColorEdits({});
    setPresetTarget(null);
  }

  function choosePreset(preset: ThemePresetDef, trigger: HTMLButtonElement) {
    if (customized) {
      dialogTrigger.current = trigger;
      setPresetTarget(preset);
    } else if (preset.id !== activePreset.id) {
      applyPreset(preset);
    }
  }

  function undoLast() {
    if (!undo) return;
    setDraft(undo.appearance);
    setColorEdits(undo.colorEdits);
    setUndo(null);
  }

  function saveDraft() {
    const firstInvalid = invalidKeys[0];
    if (firstInvalid) {
      visitColor(firstInvalid);
      return;
    }
    if (!dirty) return;
    void run("save", async () => {
      if (await setAppearance(draft)) setUndo(null);
    });
  }

  function discardDraft() {
    setDraft(state.appearance);
    setColorEdits({});
    setUndo(null);
  }

  function resetDraft() {
    rememberDraft("Default appearance");
    setDraft(DEFAULT_APPEARANCE);
    setColorEdits({});
    setResetOpen(false);
  }

  function openPreview() {
    const trigger = document.activeElement;
    dialogTrigger.current = trigger instanceof HTMLElement ? trigger : null;
    setPreviewOpen(true);
  }

  function restoreDialogFocus(event: Event) {
    event.preventDefault();
    dialogTrigger.current?.focus();
  }

  return (
    <DashboardFrame
      className="pb-28 sm:pb-24"
      preview={
        <AppearancePreview
          {...previewProfile}
          dirty={hasChanges || saving}
          mode={previewMode}
          onModeChange={setPreviewMode}
          onExpand={openPreview}
        />
      }
      previewClassName="min-[1400px]:block"
    >
      <div className="mx-auto w-full max-w-[900px]">
        <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-violet-100 text-violet-700">
              <Palette aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0">
              <h1 className="text-2xl font-bold leading-tight tracking-tight text-zinc-900 sm:text-3xl">
                Appearance
              </h1>
              <p className="mt-1 text-sm text-zinc-600">Customize your public profile.</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 sm:hidden">
                <StatusPill label={saveState} tone={statusTone} testId="appearance-status-mobile" />
                <Button
                  variant="secondary"
                  size="sm"
                  data-testid="appearance-preview-mobile"
                  onClick={openPreview}
                >
                  <Eye aria-hidden="true" className="size-3.5" />
                  Preview
                </Button>
              </div>
            </div>
          </div>

          <div className="hidden shrink-0 flex-wrap items-center gap-2 sm:flex">
            <StatusPill label={saveState} tone={statusTone} testId="appearance-status-header" />
            <Button
              variant="secondary"
              size="icon"
              data-testid="appearance-preview-header"
              onClick={openPreview}
              aria-label="Open live preview"
              title="Live preview"
              className="min-[1400px]:hidden"
            >
              <Eye aria-hidden="true" className="size-4" />
            </Button>
            <Button
              variant="secondary"
              data-testid="appearance-discard"
              onClick={discardDraft}
              disabled={!hasChanges || controlsDisabled}
            >
              Discard
            </Button>
            <Button
              data-testid="appearance-save"
              onClick={saveDraft}
              disabled={!hasChanges || controlsDisabled}
              loading={saving}
            >
              {!saving ? <Check aria-hidden="true" className="size-4" /> : null}
              Save changes
            </Button>
          </div>
        </header>

        <fieldset disabled={controlsDisabled} className="min-w-0">
          <Tabs value={tab} onValueChange={changeTab}>
            <TabsList
              aria-label="Appearance settings"
              className="sticky top-17 z-20 grid grid-cols-3 gap-1 overflow-visible rounded-xl border border-line bg-white p-1.5 shadow-card sm:gap-1 min-[760px]:grid-cols-6"
            >
              {APPEARANCE_TABS.map(({ id, label, icon: Icon }) => (
                <TabsTrigger
                  key={id}
                  value={id}
                  className="m-0 min-h-11 min-w-0 justify-center gap-1.5 rounded-lg border-0 px-1 py-2 text-center text-xs leading-tight hover:bg-violet-50 data-[state=active]:bg-violet-100 [&>svg]:shrink-0"
                >
                  <Icon aria-hidden="true" className="hidden size-4 min-[375px]:block" />
                  <span>{label}</span>
                </TabsTrigger>
              ))}
            </TabsList>

            {undo ? (
              <div data-testid="appearance-undo" className="mt-3 flex items-center gap-2 rounded-xl border border-line-strong bg-violet-50 px-3 py-1.5 text-sm text-violet-900">
                <span role="status" className="font-medium">
                  {undo.name} applied.
                </span>
                <Button variant="link" size="sm" data-undo="" onClick={undoLast} className="ml-auto px-1">
                  Undo
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label="Dismiss undo" onClick={() => setUndo(null)}>
                  <X aria-hidden="true" className="size-4" />
                </Button>
              </div>
            ) : null}

            <TabsContent value="theme" className="mt-3">
              <ThemeOptions
                active={activePreset}
                customized={customized}
                onChoose={choosePreset}
                onReset={(trigger) => {
                  dialogTrigger.current = trigger;
                  setResetOpen(true);
                }}
              />
            </TabsContent>
            <TabsContent value="background" className="mt-3">
              <BackgroundOptions
                appearance={draft}
                onChange={(value) => update("background", value)}
                onEditColor={() => visitColor("background")}
              />
            </TabsContent>
            <TabsContent value="buttons" className="mt-3">
              <ButtonOptions
                appearance={draft}
                onButtonChange={(value) => update("button", value)}
                onCornerChange={(value) => update("card", value)}
                onEditColors={() => visitColor("buttons")}
              />
            </TabsContent>
            <TabsContent value="colors" className="mt-3" ref={colorPanel}>
              <AppearanceColors
                appearance={draft}
                edits={colorEdits}
                invalidKeys={invalidKeys}
                setAppearance={setDraft}
                setEdits={setColorEdits}
                onInputReady={focusRequestedColor}
              />
            </TabsContent>
            <TabsContent value="typography" className="mt-3">
              <TypographyOptions font={draft.font} onChange={(value) => update("font", value)} />
            </TabsContent>
            <TabsContent value="layout" className="mt-3">
              <LayoutContentOptions
                appearance={draft}
                onLayoutChange={(value) => update("layout", value)}
                onToggle={update}
              />
            </TabsContent>
          </Tabs>
        </fieldset>
      </div>

      {hasChanges || saving ? (
        <div
          data-testid="appearance-savebar"
          role="region"
          aria-label="Unsaved appearance changes"
          className={cn(
            "fixed inset-x-0 bottom-0 z-40 flex flex-wrap items-center justify-between gap-1.5 border-t border-line bg-white/95 px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 shadow-[0_-14px_34px_-22px_rgba(76,29,149,0.45)] backdrop-blur sm:inset-x-auto sm:bottom-5 sm:left-1/2 sm:w-[min(520px,calc(100vw-3rem))] sm:-translate-x-1/2 sm:gap-2.5 sm:rounded-xl sm:border sm:p-2.5 lg:left-[calc(50%+7.5rem)] min-[1400px]:left-[calc(50%-3.125rem)]",
            !scrolled && "sm:invisible sm:pointer-events-none",
          )}
        >
          <StatusPill label={saveState} tone={statusTone} testId="appearance-status-savebar" />
          <div className="ml-auto flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="icon-sm"
              data-testid="appearance-preview-savebar"
              aria-label="Open live preview"
              title="Live preview"
              onClick={openPreview}
              className="min-[1400px]:hidden"
            >
              <Eye aria-hidden="true" className="size-4" />
            </Button>
            <Button
              variant="secondary"
              size="sm"
              data-testid="appearance-savebar-discard"
              onClick={discardDraft}
              disabled={controlsDisabled}
              className="max-sm:px-2"
            >
              Discard
            </Button>
            <Button
              size="sm"
              data-testid="appearance-savebar-save"
              onClick={saveDraft}
              disabled={controlsDisabled}
              loading={saving}
              className="max-sm:px-2"
            >
              {!saving ? <Check aria-hidden="true" className="size-3.5" /> : null}
              Save changes
            </Button>
          </div>
        </div>
      ) : null}

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent
          aria-describedby={undefined}
          onCloseAutoFocus={restoreDialogFocus}
          className={cn(
            "appearance-preview-dialog space-y-3 p-4",
            previewMode === "desktop" ? "max-w-5xl" : "max-w-[380px]",
          )}
        >
          <DialogHeader className="mb-0">
            <DialogTitle>Live preview</DialogTitle>
          </DialogHeader>
          <AppearancePreviewModes mode={previewMode} onChange={setPreviewMode} />
          <AppearancePreviewViewport mode={previewMode} {...previewProfile} />
          <Button variant="secondary" onClick={() => setPreviewOpen(false)} className="w-full">
            Close preview
          </Button>
        </DialogContent>
      </Dialog>

      <Dialog open={presetTarget !== null} onOpenChange={(open) => {
        if (!open) setPresetTarget(null);
      }}>
        <DialogContent className="max-w-md" onCloseAutoFocus={restoreDialogFocus}>
          <DialogHeader>
            <AlertTriangle aria-hidden="true" className="mb-2 size-5 text-amber-700" />
            <DialogTitle>
              {presetTarget?.id === activePreset.id ? "Reset your custom settings?" : "Replace your custom settings?"}
            </DialogTitle>
            <DialogDescription>
              Applying {presetTarget?.name} replaces colors, background style, typography, and button styling. You can undo this in the editor.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setPresetTarget(null)}>Keep editing</Button>
            <Button onClick={() => {
              if (presetTarget) applyPreset(presetTarget);
            }}>
              {presetTarget?.id === activePreset.id ? `Reset to ${activePreset.name}` : `Apply ${presetTarget?.name}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={resetOpen} onOpenChange={setResetOpen}>
        <DialogContent className="max-w-md" onCloseAutoFocus={restoreDialogFocus}>
          <DialogHeader>
            <DialogTitle>Reset all appearance settings?</DialogTitle>
            <DialogDescription>
              This restores the default theme, style, and content visibility in your draft. You can undo this in the editor.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setResetOpen(false)}>Cancel</Button>
            <Button onClick={resetDraft}>Reset appearance</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DashboardFrame>
  );
}
