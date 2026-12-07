// Types for scripts/hosted-migrate.mjs (plain Node so it runs without a build).
export interface Migration { version: string; name: string; file: string; sql: string; checksum: string }
export interface MigrationClient { query(text: string, values?: unknown[]): Promise<{ rows: any[] }> }
export const MIGRATIONS_DIR: string;
export function listMigrations(directory?: string): Migration[];
export function migrate(client: MigrationClient, options?: { directory?: string; log?: (line: string) => void }): Promise<string[]>;
