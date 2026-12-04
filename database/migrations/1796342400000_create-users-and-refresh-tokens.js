export const up = (pgm) => {
  pgm.createTable("users", {
    id: { type: "uuid", primaryKey: true },
    // Stored lowercased by the app, so uniqueness is case-insensitive.
    email: { type: "varchar(254)", notNull: true, unique: true },
    password_hash: { type: "text", notNull: true },
    // Roles decide what a user may do; the app maps each role to permissions.
    role: {
      type: "varchar(20)",
      notNull: true,
      default: "user",
      check: "role IN ('user', 'viewer')",
    },
    created_at: { type: "timestamptz", notNull: true },
    updated_at: { type: "timestamptz", notNull: true },
  });

  pgm.createTable("refresh_tokens", {
    id: { type: "uuid", primaryKey: true },
    user_id: {
      type: "uuid",
      notNull: true,
      references: "users",
      onDelete: "CASCADE",
    },
    // All tokens rotated from one login share a family, so a reused token can
    // revoke the whole session.
    family_id: { type: "uuid", notNull: true },
    // SHA-256 of the token; the raw token is never stored.
    token_hash: { type: "char(64)", notNull: true, unique: true },
    expires_at: { type: "timestamptz", notNull: true },
    revoked_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true },
  });

  pgm.createIndex("refresh_tokens", "user_id");
  pgm.createIndex("refresh_tokens", "family_id");
  // Lets the hourly cleanup find expired tokens without scanning the table.
  pgm.createIndex("refresh_tokens", "expires_at");
};

export const down = (pgm) => {
  pgm.dropTable("refresh_tokens");
  pgm.dropTable("users");
};
