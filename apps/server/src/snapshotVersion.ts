/**
 * snapshotVersion.ts — the snapshot schema and its migrations.
 *
 * Every save file carries a `version`. Anything arriving without one is a v0
 * save (written before versioning existed) and is upgraded to v1 on read; a
 * higher version than we know is refused with a message that names both
 * numbers instead of failing later with a confusing field error.
 *
 * Nothing here writes to disk and nothing here guesses: a save that does not
 * match the contract is rejected, never half-adopted.
 */
import type { WorldSaveData } from './world';

/** Current on-disk snapshot schema. Bump together with a migration below. */
export const SAVE_FILE_VERSION = 1;

/** A save with no `version` field at all. */
export const LEGACY_VERSION = 0;

export type SnapshotRejectionCode =
  | 'not-a-snapshot'
  | 'future-version'
  | 'missing-fields'
  | 'bad-grid';

export class SnapshotVersionError extends Error {
  readonly code: SnapshotRejectionCode;
  /** The version we found, when the payload had one. */
  readonly found?: number;

  constructor(code: SnapshotRejectionCode, message: string, found?: number) {
    super(message);
    this.name = 'SnapshotVersionError';
    this.code = code;
    this.found = found;
  }
}

/**
 * Upgrade a parsed-but-untrusted snapshot to the current schema.
 * Throws `SnapshotVersionError` with a machine-readable `code` so callers can
 * turn it into a WS reply or a startup log line without string matching.
 */
export function migrateSnapshot(raw: unknown): WorldSaveData {
  if (!isRecord(raw)) {
    throw new SnapshotVersionError('not-a-snapshot', 'snapshot is not a JSON object');
  }

  const declared = raw.version;
  if (declared === undefined || declared === null) {
    return migrateV0ToV1(raw);
  }
  if (typeof declared !== 'number' || !Number.isInteger(declared) || declared < 0) {
    throw new SnapshotVersionError(
      'not-a-snapshot',
      `snapshot version is not a version number (${JSON.stringify(declared)})`,
    );
  }
  if (declared > SAVE_FILE_VERSION) {
    throw new SnapshotVersionError(
      'future-version',
      `snapshot version ${declared} is newer than this engine (reads up to ${SAVE_FILE_VERSION}) — upgrade autopolis to open it`,
      declared,
    );
  }
  // v1 is the current schema: validate and pass through. Any older known
  // version would get its own migration step here.
  return assertCurrent(raw);
}

/** v0 → v1: the only change is stating the version the file always implied. */
function migrateV0ToV1(raw: Record<string, unknown>): WorldSaveData {
  const current = assertCurrent(raw);
  return { ...current, version: SAVE_FILE_VERSION };
}

/** Field-level contract shared by every version that reaches this engine. */
function assertCurrent(raw: Record<string, unknown>): WorldSaveData {
  if (!isRecord(raw.grid)) {
    throw new SnapshotVersionError('missing-fields', 'snapshot missing required field: grid');
  }
  if (typeof raw.seed !== 'number' || typeof raw.tick !== 'number') {
    throw new SnapshotVersionError(
      'missing-fields',
      'snapshot missing required numeric fields (seed/tick)',
    );
  }
  const gw = Number(raw.grid.width);
  const gh = Number(raw.grid.height);
  if (!Number.isInteger(gw) || !Number.isInteger(gh) || gw <= 0 || gh <= 0) {
    throw new SnapshotVersionError(
      'bad-grid',
      `snapshot has invalid grid dimensions ${String(raw.grid.width)}x${String(raw.grid.height)}`,
    );
  }
  const cells = gw * gh;
  if (!Array.isArray(raw.grid.types) || raw.grid.types.length !== cells) {
    throw new SnapshotVersionError(
      'bad-grid',
      `snapshot grid types must hold ${cells} tiles for a ${gw}x${gh} grid`,
    );
  }
  if (!Array.isArray(raw.grid.elevations) || raw.grid.elevations.length !== cells) {
    throw new SnapshotVersionError(
      'bad-grid',
      `snapshot grid elevations must hold ${cells} values for a ${gw}x${gh} grid`,
    );
  }
  // Shape is proven; the rest of WorldSaveData is defensive-defaulted by
  // World.adopt() rather than duplicated here.
  return raw as unknown as WorldSaveData;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
