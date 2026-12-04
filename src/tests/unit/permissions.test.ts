import { describe, expect, it } from "vitest";
import { getPermissions, isRole } from "../../shared/auth/permissions.js";

describe("permissions", () => {
  it("gives no role a permission until a feature adds one", () => {
    expect(getPermissions("user")).toEqual([]);
    expect(getPermissions("viewer")).toEqual([]);
  });

  it("recognises only known roles", () => {
    expect(isRole("user")).toBe(true);
    expect(isRole("viewer")).toBe(true);
    expect(isRole("admin")).toBe(false);
    expect(isRole(undefined)).toBe(false);
  });

  it("returns a copy that callers cannot use to change a role", () => {
    expect(getPermissions("viewer")).not.toBe(getPermissions("viewer"));
  });
});
