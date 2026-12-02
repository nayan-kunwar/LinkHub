import type { Dispatch, SetStateAction } from "react";
import { AlertTriangle, RotateCcw, Sparkles } from "lucide-react";
import {
  APPEARANCE_COLOR_KEYS,
  AUTO_COLOR,
  DEFAULT_APPEARANCE,
  normalizeHexColor,
  type AppearanceColorKey,
  type AppearanceSettings,
  type ThemePresetDef,
} from "@linkhub/shared";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  backgroundFor,
  defaultButtonText,
  paletteContrast,
  resolvedPalette,
  themeFor,
} from "@/lib/appearance";
import { cn } from "@/lib/utils";
import { AppearancePanel } from "./appearance-panel";

const COLOR_INFO = {
  background: { field: "backgroundColor", label: "Background", note: "Page background", text: false },
  buttons: { field: "color", label: "Buttons", note: "Button fill and accent", text: false },
  buttonText: { field: "buttonTextColor", label: "Button text", note: "Only used by Brand-style buttons", text: true },
  pageText: { field: "pageTextColor", label: "Page text", note: "Bio and link descriptions", text: true },
  title: { field: "titleColor", label: "Title", note: "Your name and category headings", text: true },
} as const;

const TEXT_KEYS = ["buttonText", "pageText", "title"] as const;

export type ColorEdits = Partial<Record<AppearanceColorKey, string>>;

function parseColorInput(key: AppearanceColorKey, value: string): string | null {
  if (COLOR_INFO[key].text && /^auto/i.test(value.trim())) return AUTO_COLOR;
  return normalizeHexColor(value);
}

export function invalidColors(edits: ColorEdits): AppearanceColorKey[] {
  return APPEARANCE_COLOR_KEYS.filter((key) => {
    const value = edits[key];
    return value !== undefined && parseColorInput(key, value) === null;
  });
}

function presetColors(preset: ThemePresetDef) {
  const buttons = preset.accent ?? DEFAULT_APPEARANCE.color;
  return {
    background: preset.solid,
    buttons,
    buttonText: defaultButtonText(buttons),
    pageText: preset.muted,
    title: preset.text,
  };
}

function isCustomColor(value: string | undefined, preset: string): boolean {
  if (value === undefined) return false;
  return normalizeHexColor(value) !== normalizeHexColor(preset);
}

export function hasCustomColors(appearance: AppearanceSettings, preset: ThemePresetDef): boolean {
  const defaults = presetColors(preset);
  return APPEARANCE_COLOR_KEYS.some((key) =>
    isCustomColor(appearance[COLOR_INFO[key].field], defaults[key]),
  );
}

function withColor(
  appearance: AppearanceSettings,
  key: AppearanceColorKey,
  value: string | undefined,
): AppearanceSettings {
  if (key === "buttons") {
    return { ...appearance, color: value ?? presetColors(themeFor(appearance)).buttons };
  }
  return { ...appearance, [COLOR_INFO[key].field]: value };
}

export function AppearanceColors({
  appearance,
  edits,
  invalidKeys,
  setAppearance,
  setEdits,
  onInputReady,
}: {
  appearance: AppearanceSettings;
  edits: ColorEdits;
  invalidKeys: AppearanceColorKey[];
  setAppearance: Dispatch<SetStateAction<AppearanceSettings>>;
  setEdits: Dispatch<SetStateAction<ColorEdits>>;
  onInputReady: (key: AppearanceColorKey, input: HTMLInputElement | null) => void;
}) {
  const theme = themeFor(appearance);
  const defaults = presetColors(theme);
  const palette = resolvedPalette(appearance, theme);
  const allTextAuto = TEXT_KEYS.every((key) => appearance[COLOR_INFO[key].field] === AUTO_COLOR);

  function clearEdits(...keys: AppearanceColorKey[]) {
    setEdits((current) => {
      const next = { ...current };
      for (const key of keys) delete next[key];
      return next;
    });
  }

  function setColor(key: AppearanceColorKey, value: string | undefined) {
    setAppearance((current) => withColor(current, key, value));
    clearEdits(key);
  }

  function changeColorInput(key: AppearanceColorKey, raw: string) {
    setEdits((current) => ({ ...current, [key]: raw }));
    const color = parseColorInput(key, raw);
    if (color !== null) setAppearance((current) => withColor(current, key, color));
  }

  function setAllTextAuto() {
    setAppearance((current) => ({
      ...current,
      buttonTextColor: AUTO_COLOR,
      pageTextColor: AUTO_COLOR,
      titleColor: AUTO_COLOR,
    }));
    clearEdits(...TEXT_KEYS);
  }

  function resetColors() {
    setAppearance((current) => ({
      ...current,
      color: defaults.buttons,
      backgroundColor: undefined,
      buttonTextColor: undefined,
      pageTextColor: undefined,
      titleColor: undefined,
    }));
    setEdits({});
  }

  return (
    <AppearancePanel
      title="Colors"
      description="Auto picks black or white for the best text contrast."
      action={
        <Button
          variant="secondary"
          size="sm"
          data-auto-all=""
          onClick={setAllTextAuto}
          disabled={allTextAuto && !invalidKeys.some((key) => COLOR_INFO[key].text)}
        >
          <Sparkles aria-hidden="true" className="size-3.5" />
          Auto all text
        </Button>
      }
    >
      <div className="grid gap-3 min-[720px]:grid-cols-2">
        {APPEARANCE_COLOR_KEYS.map((key) => {
          const { field, label, note, text } = COLOR_INFO[key];
          const stored = appearance[field];
          const auto = stored === AUTO_COLOR;
          const custom = !auto && isCustomColor(stored, defaults[key]);
          const invalid = invalidKeys.includes(key);
          const ratio = auto || invalid ? null : paletteContrast(key, appearance, theme);
          const warning = ratio !== null && ratio < 4.5;
          const formatted = normalizeHexColor(palette[key]) ?? palette[key];
          const inputId = `appearance-color-${key}`;

          return (
            <div key={key} data-color-row={key} className="min-w-0 rounded-xl border border-line bg-violet-50/35 p-3">
              <div className="flex min-h-8 flex-wrap items-center gap-2">
                <label htmlFor={inputId} className="text-sm font-semibold text-zinc-800">
                  {label}
                </label>
                {custom ? (
                  <span className="rounded-full bg-violet-100 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800">
                    Custom
                  </span>
                ) : null}
                <div className="ml-auto flex items-center gap-1.5">
                  {text ? (
                    <label className="flex cursor-pointer items-center gap-1.5 text-xs font-medium text-zinc-600">
                      Auto
                      <Switch
                        aria-label={`Auto ${label.toLowerCase()} color`}
                        checked={auto}
                        onCheckedChange={(checked) => setColor(key, checked ? AUTO_COLOR : palette[key])}
                      />
                    </label>
                  ) : null}
                  {custom || auto || invalid ? (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Reset ${label.toLowerCase()} to ${theme.name}`}
                      onClick={() => setColor(key, undefined)}
                    >
                      <RotateCcw aria-hidden="true" className="size-3.5" />
                    </Button>
                  ) : null}
                </div>
              </div>

              <div className="mt-2 flex items-center gap-2">
                <label
                  className="relative size-10 shrink-0 cursor-pointer rounded-lg border border-black/15 focus-within:ring-2 focus-within:ring-violet-600 focus-within:ring-offset-2"
                  style={{ background: key === "background" ? backgroundFor(appearance, theme) : palette[key] }}
                >
                  <input
                    type="color"
                    aria-label={`Choose ${label.toLowerCase()} color`}
                    value={normalizeHexColor(palette[key])?.toLowerCase() ?? "#000000"}
                    onChange={(event) => setColor(key, normalizeHexColor(event.target.value) ?? undefined)}
                    className="absolute inset-0 size-full cursor-pointer opacity-0"
                  />
                </label>
                <div className={cn(
                  "flex h-10 min-w-0 flex-1 items-center gap-0.5 rounded-lg border bg-white px-2.5 focus-within:ring-2",
                  invalid ? "border-red-400 focus-within:ring-red-200" : "border-line-strong focus-within:ring-violet-200",
                )}>
                  {!auto && !edits[key]?.startsWith("#") ? (
                    <span aria-hidden="true" className="font-mono text-sm text-zinc-500">#</span>
                  ) : null}
                  <input
                    ref={(input) => onInputReady(key, input)}
                    id={inputId}
                    data-color-input={key}
                    aria-label={`${label} color value`}
                    aria-invalid={invalid || undefined}
                    aria-describedby={`${inputId}-hint`}
                    value={edits[key] ?? (auto ? `Auto · ${formatted}` : formatted.replace(/^#/, ""))}
                    onChange={(event) => changeColorInput(key, event.target.value)}
                    onBlur={() => {
                      if (edits[key] !== undefined && !invalid) clearEdits(key);
                    }}
                    onFocus={(event) => {
                      if (auto) event.currentTarget.select();
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                    }}
                    maxLength={14}
                    spellCheck={false}
                    autoComplete="off"
                    className="w-full min-w-0 bg-transparent font-mono text-base text-zinc-800 outline-none focus-visible:outline-none sm:text-sm"
                  />
                </div>
              </div>

              <div className="mt-2 flex min-h-5 flex-wrap items-center justify-between gap-x-2 gap-y-1 text-xs">
                <span id={`${inputId}-hint`} className={cn(
                  "inline-flex items-center gap-1",
                  invalid ? "font-medium text-red-700" : "text-zinc-600",
                  warning && "font-medium text-amber-800",
                )}>
                  {warning ? <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" /> : null}
                  {invalid ? "Use a 3 or 6 digit hex value." : warning ? `Low contrast ${ratio.toFixed(1)}:1` : note}
                </span>
                {warning ? (
                  <button
                    type="button"
                    data-use-auto=""
                    onClick={() => setColor(key, AUTO_COLOR)}
                    className="rounded-md bg-amber-100 px-2 py-1 font-semibold text-amber-900 transition hover:bg-amber-200"
                  >
                    Use Auto
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <div className="mt-4 flex justify-end border-t border-line pt-2">
        <Button
          variant="link"
          size="sm"
          className="px-0"
          disabled={!hasCustomColors(appearance, theme) && invalidKeys.length === 0}
          onClick={resetColors}
        >
          <RotateCcw aria-hidden="true" className="size-3.5" />
          Reset colors to {theme.name}
        </Button>
      </div>
    </AppearancePanel>
  );
}
