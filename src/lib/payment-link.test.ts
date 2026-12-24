import { describe, expect, it } from "vitest";
import {
  LINK_TTL_MAX_MINUTES,
  LINK_TTL_MIN_MINUTES,
  LINK_TTL_PRESETS,
  clampLinkTtlMinutes,
  linkTtlLabel,
  linkTtlMinutesSchema,
  resolveLinkTtlMinutes,
  returnUrlFieldSchema,
  returnUrlSchema,
} from "./payment-link";

describe("resolveLinkTtlMinutes", () => {
  it("prefers the requested lifetime", () => {
    expect(resolveLinkTtlMinutes(60, 1440, 30)).toBe(60);
  });
  it("falls back to the merchant's default", () => {
    expect(resolveLinkTtlMinutes(undefined, 1440, 30)).toBe(1440);
  });
  it("falls back to the gateway's default", () => {
    expect(resolveLinkTtlMinutes(undefined, null, 30)).toBe(30);
    expect(resolveLinkTtlMinutes(undefined, undefined, 30)).toBe(30);
  });
});

describe("linkTtlMinutesSchema", () => {
  it("accepts whole minutes from 10 to 30 days", () => {
    expect(linkTtlMinutesSchema.safeParse(LINK_TTL_MIN_MINUTES).success).toBe(true);
    expect(linkTtlMinutesSchema.safeParse(LINK_TTL_MAX_MINUTES).success).toBe(true);
    expect(LINK_TTL_MAX_MINUTES).toBe(43_200);
  });
  it("refuses out of range and fractional values", () => {
    expect(linkTtlMinutesSchema.safeParse(9).success).toBe(false);
    expect(linkTtlMinutesSchema.safeParse(43_201).success).toBe(false);
    expect(linkTtlMinutesSchema.safeParse(10.5).success).toBe(false);
  });
  it("every preset is valid", () => {
    for (const p of LINK_TTL_PRESETS)
      expect(linkTtlMinutesSchema.safeParse(p.minutes).success).toBe(true);
  });
});

describe("return URLs", () => {
  it("accepts absolute http(s) URLs only", () => {
    expect(returnUrlSchema.safeParse("https://shop.example/thanks").success).toBe(true);
    expect(returnUrlSchema.safeParse("http://localhost:4000").success).toBe(true);
    for (const bad of ["", "shop.example", "/thanks", "javascript:alert(1)"]) {
      expect(returnUrlSchema.safeParse(bad).success).toBe(false);
    }
  });

  it("lets a form field be empty", () => {
    expect(returnUrlFieldSchema.safeParse("").success).toBe(true);
    expect(returnUrlFieldSchema.safeParse("shop.example").success).toBe(false);
  });
});

describe("linkTtlLabel", () => {
  it("names presets and other lifetimes in the largest whole unit", () => {
    expect(linkTtlLabel(30)).toBe("30 minutes");
    expect(linkTtlLabel(60)).toBe("1 hour");
    expect(linkTtlLabel(90)).toBe("90 minutes");
    expect(linkTtlLabel(1440)).toBe("24 hours");
    expect(linkTtlLabel(120)).toBe("2 hours");
    expect(linkTtlLabel(10_080)).toBe("7 days");
    expect(linkTtlLabel(2_880)).toBe("2 days");
  });
});

describe("clampLinkTtlMinutes", () => {
  it("brings any configured lifetime into the accepted whole-minute range", () => {
    expect(clampLinkTtlMinutes(30)).toBe(30);
    expect(clampLinkTtlMinutes(5)).toBe(10);
    expect(clampLinkTtlMinutes(0.5)).toBe(10);
    expect(clampLinkTtlMinutes(30.4)).toBe(30);
    expect(clampLinkTtlMinutes(50_000)).toBe(43_200);
    expect(linkTtlMinutesSchema.safeParse(clampLinkTtlMinutes(12.7)).success).toBe(true);
  });
});
