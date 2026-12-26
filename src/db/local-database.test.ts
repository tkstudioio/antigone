import { describe, expect, it } from "vitest";
import { assertLocalDatabase } from "./local-database";

const none = { argv: [], env: {} as NodeJS.ProcessEnv };
const url = (host: string, query = "") =>
  `postgresql://someuser:sekret@${host}:5432/antigone_pay${query}`;

describe("assertLocalDatabase", () => {
  it("accepts localhost, 127.0.0.1 and [::1]", () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      expect(() => assertLocalDatabase(url(host), none)).not.toThrow();
    }
  });

  it("refuses a remote host without naming it or the credentials", () => {
    let message = "";
    try {
      assertLocalDatabase(url("db.example.com"), none);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("remote host");
    expect(message).not.toMatch(/sekret|someuser|example\.com/);
  });

  it("refuses a host query parameter that leaves the machine", () => {
    expect(() => assertLocalDatabase(url("localhost", "?host=db.example.com"), none)).toThrow();
  });

  it("refuses what it cannot read", () => {
    for (const bad of [undefined, "", "not a url", "postgresql:///antigone_pay"]) {
      expect(() => assertLocalDatabase(bad, none)).toThrow("cannot be determined");
    }
  });

  it("lets an explicit opt-in through", () => {
    const remote = url("db.example.com");
    expect(() =>
      assertLocalDatabase(remote, { ...none, argv: ["--allow-remote-db"] })
    ).not.toThrow();
    const env = { ALLOW_REMOTE_DB: "true" } as unknown as NodeJS.ProcessEnv;
    expect(() => assertLocalDatabase(remote, { ...none, env })).not.toThrow();
  });
});
