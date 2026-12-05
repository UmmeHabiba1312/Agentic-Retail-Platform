import { describe, expect, it } from "vitest";
import * as queries from "../src/queries";

function collect(name: string, value: unknown): [string, string][] {
  if (typeof value === "string") {
    return /^\s*(SELECT|WITH|INSERT|UPDATE|DELETE)\b/i.test(value) ? [[name, value]] : [];
  }
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => collect(`${name}.${k}`, v));
  }
  return [];
}

// DESCRIBE_* read catalog metadata, not company rows.
const business = collect("q", queries).filter(([name]) => !name.includes("DESCRIBE_"));

describe("every business query filters by company", () => {
  it("finds the queries", () => expect(business.length).toBeGreaterThan(5));
  it.each(business)("%s", (_name, sql) => {
    expect(sql).toMatch(/org_id\s*=\s*\$1|\(\s*org_id[\s\S]*VALUES\s*\(\s*\$1/);
  });
});
