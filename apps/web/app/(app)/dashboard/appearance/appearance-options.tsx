import type { ReactNode } from "react";
import { ArrowRight, Link2 } from "lucide-react";
import {
  BACKGROUND_STYLES,
  BUTTON_STYLES,
  CARD_STYLES,
  FONT_CHOICES,
  PROFILE_LAYOUTS,
  type AppearanceSettings,
} from "@linkhub/shared";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  backgroundFor,
  BUTTON_LABELS,
  CARD_LABELS,
  FONT_STACK,
  themeFor,
  themeVars,
} from "@/lib/appearance";
import { AppearancePanel } from "./appearance-panel";

const BACKGROUND_LABELS = {
  solid: "Solid",
  gradient: "Gradient",
  pattern: "Pattern",
  blur: "Blur",
};

const FONT_LABELS = { sans: "Sans", serif: "Serif" };
const LAYOUT_LABELS = { grouped: "Grouped", flat: "Simple list" };

const CONTENT_OPTIONS = [
  { key: "showAvatar", label: "Profile picture" },
  { key: "showBio", label: "Bio" },
  { key: "showSocial", label: "Social icons" },
  { key: "showDescription", label: "Link descriptions" },
] as const;

function ChoiceGrid<Value extends string>({
  name,
  label,
  options,
  labels,
  value,
  onChange,
  renderSample,
}: {
  name: string;
  label: string;
  options: readonly Value[];
  labels: Record<Value, string>;
  value: Value;
  onChange: (value: Value) => void;
  renderSample: (value: Value) => ReactNode;
}) {
  return (
    <fieldset className="min-w-0">
      <legend className="sr-only">{label}</legend>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(120px,1fr))]">
        {options.map((option) => (
          <label key={option} className="relative min-w-0 cursor-pointer">
            <input
              type="radio"
              name={`appearance-${name}`}
              value={option}
              checked={value === option}
              onChange={() => onChange(option)}
              className="peer absolute inset-0 z-10 size-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
            />
            <span className="block rounded-xl border border-line bg-white p-2 transition peer-hover:border-violet-300 peer-checked:border-violet-500 peer-checked:bg-violet-50 peer-focus-visible:ring-2 peer-focus-visible:ring-violet-600 peer-focus-visible:ring-offset-2 peer-disabled:opacity-60">
              {renderSample(option)}
              <span className="block px-1 pb-1 pt-2 text-sm font-semibold text-zinc-800">
                {labels[option]}
              </span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function BackgroundOptions({
  appearance,
  onChange,
  onEditColor,
}: {
  appearance: AppearanceSettings;
  onChange: (value: AppearanceSettings["background"]) => void;
  onEditColor: () => void;
}) {
  const theme = themeFor(appearance);
  return (
    <AppearancePanel
      title="Background"
      description="Choose the surface behind your profile and links."
      action={
        <Button variant="secondary" size="sm" onClick={onEditColor}>
          Edit background color
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </Button>
      }
    >
      <ChoiceGrid
        name="background"
        label="Background style"
        options={BACKGROUND_STYLES}
        labels={BACKGROUND_LABELS}
        value={appearance.background}
        onChange={onChange}
        renderSample={(background) => (
          <span
            aria-hidden="true"
            className="block h-20 rounded-lg border border-black/10 sm:h-24"
            style={{ background: backgroundFor({ ...appearance, background }, theme) }}
          />
        )}
      />
    </AppearancePanel>
  );
}

function ButtonSample({ appearance }: { appearance: AppearanceSettings }) {
  return (
    <span
      aria-hidden="true"
      style={themeVars(appearance, themeFor(appearance))}
      className="grid h-16 place-items-center rounded-lg border border-black/10 [background:var(--lh-bg)]"
    >
      <span className="lh-card flex min-h-7 w-[78%] items-center justify-center gap-1.5 px-1 text-[11px] font-semibold">
        <Link2 className="size-3" />
        Link
      </span>
    </span>
  );
}

export function ButtonOptions({
  appearance,
  onButtonChange,
  onCornerChange,
  onEditColors,
}: {
  appearance: AppearanceSettings;
  onButtonChange: (value: AppearanceSettings["button"]) => void;
  onCornerChange: (value: AppearanceSettings["card"]) => void;
  onEditColors: () => void;
}) {
  return (
    <div className="space-y-3">
      <AppearancePanel
        title="Button style"
        description="Choose how your link cards look."
        action={
          <Button variant="secondary" size="sm" onClick={onEditColors}>
            Edit button colors
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Button>
        }
      >
        <ChoiceGrid
          name="button"
          label="Button style"
          options={BUTTON_STYLES}
          labels={BUTTON_LABELS}
          value={appearance.button}
          onChange={onButtonChange}
          renderSample={(button) => <ButtonSample appearance={{ ...appearance, button }} />}
        />
      </AppearancePanel>
      <AppearancePanel title="Corners">
        <ChoiceGrid
          name="card"
          label="Button corners"
          options={CARD_STYLES}
          labels={CARD_LABELS}
          value={appearance.card}
          onChange={onCornerChange}
          renderSample={(card) => <ButtonSample appearance={{ ...appearance, card }} />}
        />
      </AppearancePanel>
    </div>
  );
}

export function TypographyOptions({
  font,
  onChange,
}: {
  font: AppearanceSettings["font"];
  onChange: (value: AppearanceSettings["font"]) => void;
}) {
  return (
    <AppearancePanel
      title="Typography"
      description="Choose a font for your profile and links."
    >
      <ChoiceGrid
        name="font"
        label="Profile font"
        options={FONT_CHOICES}
        labels={FONT_LABELS}
        value={font}
        onChange={onChange}
        renderSample={(value) => (
          <span
            aria-hidden="true"
            style={{ fontFamily: FONT_STACK[value] }}
            className="grid h-24 place-items-center rounded-lg bg-violet-50 text-4xl font-semibold tracking-tight text-violet-950"
          >
            Aa
          </span>
        )}
      />
    </AppearancePanel>
  );
}

export function LayoutContentOptions({
  appearance,
  onLayoutChange,
  onToggle,
}: {
  appearance: AppearanceSettings;
  onLayoutChange: (value: AppearanceSettings["layout"]) => void;
  onToggle: (key: (typeof CONTENT_OPTIONS)[number]["key"], checked: boolean) => void;
}) {
  return (
    <div className="space-y-3">
      <AppearancePanel title="Link layout" description="Group links by category or show one list.">
        <ChoiceGrid
          name="layout"
          label="Link layout"
          options={PROFILE_LAYOUTS}
          labels={LAYOUT_LABELS}
          value={appearance.layout}
          onChange={onLayoutChange}
          renderSample={(layout) => (
            <span aria-hidden="true" className="grid h-24 place-items-center rounded-lg bg-violet-50">
              <span className="grid w-16 gap-1.5 sm:w-24">
                {layout === "grouped" ? (
                  <span className="mx-auto h-1 w-6 rounded-full bg-violet-500" />
                ) : null}
                <span className="h-2.5 rounded-sm bg-violet-200" />
                <span className="h-2.5 rounded-sm bg-violet-200" />
                {layout === "grouped" ? (
                  <span className="mx-auto mt-1 h-1 w-6 rounded-full bg-violet-500" />
                ) : null}
                <span className="h-2.5 rounded-sm bg-violet-200" />
              </span>
            </span>
          )}
        />
      </AppearancePanel>
      <AppearancePanel title="Content visibility" description="Choose what appears on your public profile.">
        <div className="grid gap-2 sm:grid-cols-2">
          {CONTENT_OPTIONS.map(({ key, label }) => (
            <label key={key} className="flex min-h-12 items-center justify-between gap-3 rounded-xl border border-line bg-violet-50/40 px-3 py-2 text-sm font-medium text-zinc-800">
              {label}
              <Switch
                checked={appearance[key]}
                onCheckedChange={(checked) => onToggle(key, checked)}
                data-visible={key}
              />
            </label>
          ))}
        </div>
      </AppearancePanel>
    </div>
  );
}
