import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { csvCell } from "@linkhub/shared";
import JSZip from "jszip";
import { prisma } from "../../lib/db";
import { AppError } from "../../lib/errors";
import { parseExportOptions } from "./export.schema";
import { buildExport } from "./export.service";

const describeDb = process.env.RUN_DB_TESTS === "1" ? describe : describe.skip;

describe("export CSV escaping", () => {
  it("prefixes formula-leading cells before quoting", () => {
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("+SUM(A1)")).toBe("'+SUM(A1)");
    expect(csvCell("-2")).toBe("'-2");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(csvCell("\tfoo")).toBe("'\tfoo");
    expect(csvCell("\rfoo")).toBe('"\'\rfoo"');
    expect(csvCell("=1,2")).toBe('"\'=1,2"');
  });

  it("quotes commas, quotes, LF and CR with doubled quotes", () => {
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("line\nbreak")).toBe('"line\nbreak"');
    expect(csvCell("line\rbreak")).toBe('"line\rbreak"');
  });

  it("leaves ordinary cells untouched", () => {
    expect(csvCell("Nayan Kunwar")).toBe("Nayan Kunwar");
    expect(csvCell(42)).toBe("42");
    expect(csvCell(false)).toBe("false");
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
  });
});

describe("export options", () => {
  it("defaults to every section", () => {
    const options = parseExportOptions({ format: "json" });
    expect(options.format).toBe("json");
    expect(options.sections).toEqual(
      new Set(["profile", "links", "categories", "analytics"]),
    );
  });

  it("accepts a comma-separated include list", () => {
    const options = parseExportOptions({ format: "csv", include: "profile, links" });
    expect(options.sections).toEqual(new Set(["profile", "links"]));
  });

  it("accepts repeated include query values", () => {
    const options = parseExportOptions({
      format: "json",
      include: ["categories", "analytics"],
    });
    expect(options.sections).toEqual(new Set(["categories", "analytics"]));
  });

  it("forces profile and links for the profile-only format", () => {
    const options = parseExportOptions({ format: "profile", include: "analytics" });
    expect(options.sections).toEqual(new Set(["profile", "links"]));
  });

  it("rejects unknown or empty sections", () => {
    expect(() => parseExportOptions({ format: "json", include: "profile,nope" })).toThrow(
      AppError,
    );
    expect(() => parseExportOptions({ format: "json", include: "" })).toThrow(AppError);
    expect(() => parseExportOptions({ format: "json", include: [] })).toThrow(AppError);
  });
});

describe("export option wrapper", () => {
  it("returns the same shape as the schema parser", () => {
    const options = parseExportOptions({ format: "csv", include: "links" });
    expect(options.sections).toEqual(new Set(["links"]));
  });
});

describeDb("link CSV download", () => {
  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("keeps block settings and appends the new columns after the existing columns", async () => {
    const username = `csv-${randomUUID().slice(0, 18)}`;
    const contact = {
      email: "hello@example.org",
      phone: "+15551234567",
      whatsapp: "+15559876543",
    };
    const user = await prisma.user.create({
      data: {
        email: `${username}@example.test`,
        profile: { create: { username, displayName: "Test export" } },
        links: { create: { title: "Contact us", type: "contact", url: "", config: contact } },
      },
    });

    try {
      const artifact = await buildExport(
        user.id,
        "free",
        parseExportOptions({ format: "csv", include: "links,analytics" }),
      );
      const zip = await JSZip.loadAsync(artifact.body);
      const links = zip.file("links.csv");
      expect(links).not.toBeNull();
      const [header, row] = (await links!.async("string")).split("\n");
      expect(header).toBe(
        "position,title,url,description,category,icon,active,created_at,clicks_last_365_days,type,config_json",
      );
      const [columns, config] = row.split(",contact,");
      expect(columns).toMatch(/^1,Contact us,,,,auto,true,.*Z,0$/);
      expect(config).toMatch(/^".*"$/);
      expect(JSON.parse(config.slice(1, -1).replaceAll('""', '"'))).toEqual(contact);
    } finally {
      await prisma.user.delete({ where: { id: user.id } });
    }
  });
});
