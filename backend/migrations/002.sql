CREATE TABLE revision_replacement (
    id TEXT PRIMARY KEY,
    album_id TEXT NOT NULL REFERENCES albums(id),
    number INTEGER NOT NULL CHECK (number > 0),
    filename TEXT NOT NULL,
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    max_level INTEGER NOT NULL,
    tile_size INTEGER NOT NULL,
    source_sha256 TEXT NOT NULL,
    pixel_sha256 TEXT NOT NULL,
    hash_algorithm TEXT NOT NULL,
    rule_version INTEGER NOT NULL REFERENCES rules(version),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    pixel_format TEXT NOT NULL DEFAULT 'rgb8',
    coordinates TEXT NOT NULL DEFAULT 'top-left-pixel',
    UNIQUE (album_id, number)
);
INSERT INTO revision_replacement (
    id, album_id, number, filename, width, height, max_level, tile_size,
    source_sha256, pixel_sha256, hash_algorithm, rule_version, created_at
)
SELECT id, album_id, number, filename, width, height, max_level, tile_size,
    source_sha256, pixel_sha256, hash_algorithm, rule_version, created_at FROM revisions;
DROP TABLE revisions;
ALTER TABLE revision_replacement RENAME TO revisions;
CREATE TRIGGER keep_revision_immutable BEFORE UPDATE ON revisions
BEGIN
    SELECT RAISE(ABORT, 'revision is immutable');
END;

ALTER TABLE jobs ADD COLUMN base_revision_id TEXT REFERENCES revisions(id);

CREATE TABLE comparisons (
    new_id TEXT PRIMARY KEY REFERENCES revisions(id),
    old_id TEXT NOT NULL REFERENCES revisions(id),
    state TEXT NOT NULL CHECK (state IN ('aligned', 'full')),
    reason TEXT NOT NULL,
    version TEXT NOT NULL,
    rule_version INTEGER NOT NULL REFERENCES rules(version),
    changed_tiles TEXT NOT NULL,
    items TEXT NOT NULL
);

CREATE TABLE comparison_views (
    session TEXT PRIMARY KEY,
    new_id TEXT NOT NULL REFERENCES comparisons(new_id),
    generation INTEGER NOT NULL,
    version TEXT NOT NULL,
    evidence_id TEXT,
    item TEXT,
    col INTEGER,
    row INTEGER,
    expires_at REAL NOT NULL
);

CREATE TABLE comparison_events (
    id INTEGER PRIMARY KEY,
    new_id TEXT NOT NULL REFERENCES comparisons(new_id),
    version TEXT NOT NULL,
    item TEXT NOT NULL,
    col INTEGER NOT NULL,
    row INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('confirm', 'undo')),
    evidence_id TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX comparison_item_events ON comparison_events(new_id, version, item, col, row, id);
CREATE UNIQUE INDEX comparison_one_event_per_evidence ON comparison_events(evidence_id) WHERE evidence_id IS NOT NULL;
