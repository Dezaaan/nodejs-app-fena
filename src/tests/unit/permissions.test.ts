import { describe, expect, it } from "vitest";
import { getPermissions, isRole } from "../../shared/auth/permissions.js";

describe("permissions", () => {
  it("lets every role view the orders", () => {
    expect(getPermissions("user")).toEqual(["orders.view"]);
    expect(getPermissions("viewer")).toEqual(["orders.view"]);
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
