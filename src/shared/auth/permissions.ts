// The single place that decides what each role may do. The frontend receives
// the resulting permissions and only uses them to show or hide things.
//
// To add a permission, list it in PERMISSIONS, give it to the roles that may
// use it, and guard its routes with requirePermission().
//
// orders.view: the list of every customer's orders. Not checked while that
// list is public (the assessment has no login).

export const ROLES = ["user", "viewer"] as const;

export type Role = (typeof ROLES)[number];

export const DEFAULT_ROLE: Role = "user";

export const PERMISSIONS = ["orders.view"] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  user: ["orders.view"],
  viewer: ["orders.view"],
};

export const isRole = (value: unknown): value is Role =>
  typeof value === "string" && (ROLES as readonly string[]).includes(value);

export const getPermissions = (role: Role): Permission[] => [
  ...ROLE_PERMISSIONS[role],
];

export const hasPermission = (role: Role, permission: Permission): boolean =>
  ROLE_PERMISSIONS[role].includes(permission);
