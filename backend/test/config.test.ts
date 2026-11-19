import { afterEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/config.js";

const KEYS = ["GEMINI_API_KEY", "GEMINI_EXTRACT_MODEL", "GEMINI_EXTRACT_THINKING_LEVEL", "QUICK_ADD_TIMEOUT_MS"];

describe("loadConfig — quick add keys", () => {
  afterEach(() => {
    for (const key of KEYS) vi.unstubAllEnvs();
  });

  it("uses defaults when unset", () => {
    for (const key of KEYS) vi.stubEnv(key, undefined as unknown as string);
    expect(loadConfig()).toMatchObject({
      GEMINI_API_KEY: "",
      GEMINI_EXTRACT_MODEL: "gemini-3.5-flash-lite",
      GEMINI_EXTRACT_THINKING_LEVEL: "minimal",
      QUICK_ADD_TIMEOUT_MS: 15_000
    });
  });

  it("treats empty values as unset instead of crashing", () => {
    vi.stubEnv("GEMINI_EXTRACT_MODEL", "");
    vi.stubEnv("GEMINI_EXTRACT_THINKING_LEVEL", "");
    vi.stubEnv("QUICK_ADD_TIMEOUT_MS", "");
    expect(loadConfig()).toMatchObject({
      GEMINI_EXTRACT_MODEL: "gemini-3.5-flash-lite",
      GEMINI_EXTRACT_THINKING_LEVEL: "minimal",
      QUICK_ADD_TIMEOUT_MS: 15_000
    });
  });

  it("falls back to defaults for invalid values instead of crashing the backend", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("GEMINI_EXTRACT_THINKING_LEVEL", "turbo");
    vi.stubEnv("QUICK_ADD_TIMEOUT_MS", "15s");
    expect(loadConfig()).toMatchObject({ GEMINI_EXTRACT_THINKING_LEVEL: "minimal", QUICK_ADD_TIMEOUT_MS: 15_000 });
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it.each([["999"], ["19001"], ["0"], ["-5"], ["12.5"]])("rejects out-of-range timeout %s", (value) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("QUICK_ADD_TIMEOUT_MS", value);
    expect(loadConfig().QUICK_ADD_TIMEOUT_MS).toBe(15_000);
    warn.mockRestore();
  });

  it("accepts valid overrides", () => {
    vi.stubEnv("GEMINI_EXTRACT_MODEL", "gemini-4-hydrogen");
    vi.stubEnv("GEMINI_EXTRACT_THINKING_LEVEL", "low");
    vi.stubEnv("QUICK_ADD_TIMEOUT_MS", "18000");
    expect(loadConfig()).toMatchObject({
      GEMINI_EXTRACT_MODEL: "gemini-4-hydrogen",
      GEMINI_EXTRACT_THINKING_LEVEL: "low",
      QUICK_ADD_TIMEOUT_MS: 18_000
    });
  });
});
