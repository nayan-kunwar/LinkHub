/** Spreadsheet programs execute cells that start with these characters. */
export function csvCell(value: unknown): string {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\n\r]/.test(text)) text = `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function csvRow(values: unknown[]): string {
  return values.map(csvCell).join(",");
}

interface CsvLink {
  id: string;
  title: string;
  url: string;
  description: string | null;
  categoryId: string | null;
  icon: string;
  isActive: boolean;
  createdAt: Date | string;
  type: string;
  config: unknown;
}

export function buildLinksCsv(
  links: readonly CsvLink[],
  categoryNames: ReadonlyMap<string, string>,
  includeAnalytics: boolean,
  clickTotals?: ReadonlyMap<string, number>,
): string {
  return [
    csvRow([
      "position",
      "title",
      "url",
      "description",
      "category",
      "icon",
      "active",
      "created_at",
      ...(includeAnalytics ? ["clicks_last_365_days"] : []),
      "type",
      "config_json",
    ]),
    ...links.map((link, index) =>
      csvRow([
        index + 1,
        link.title,
        link.url,
        link.description,
        link.categoryId ? categoryNames.get(link.categoryId) : null,
        link.icon,
        link.isActive,
        link.createdAt instanceof Date ? link.createdAt.toISOString() : link.createdAt,
        // The browser preview has no totals for the full export period.
        ...(includeAnalytics ? [clickTotals ? (clickTotals.get(link.id) ?? 0) : ""] : []),
        link.type,
        JSON.stringify(link.config),
      ]),
    ),
  ].join("\n");
}
