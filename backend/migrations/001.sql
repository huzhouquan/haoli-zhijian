CREATE TABLE albums (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE rules (
    version INTEGER PRIMARY KEY,
    description TEXT NOT NULL
);
INSERT INTO rules VALUES (1, 'RGB8 pixels, SHA-256, 512-pixel review segments');

CREATE TABLE revisions (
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
    UNIQUE (album_id, number),
    UNIQUE (album_id, pixel_sha256)
);

CREATE TRIGGER keep_revision_immutable BEFORE UPDATE ON revisions
BEGIN
    SELECT RAISE(ABORT, 'revision is immutable');
END;

CREATE TABLE tiles (
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    level INTEGER NOT NULL CHECK (level >= 0),
    col INTEGER NOT NULL CHECK (col >= 0),
    row INTEGER NOT NULL CHECK (row >= 0),
    x INTEGER NOT NULL,
    y INTEGER NOT NULL,
    width INTEGER NOT NULL CHECK (width > 0),
    height INTEGER NOT NULL CHECK (height > 0),
    pixel_sha256 TEXT,
    PRIMARY KEY (revision_id, level, col, row)
);

CREATE TABLE jobs (
    id TEXT PRIMARY KEY,
    album_id TEXT NOT NULL REFERENCES albums(id),
    filename TEXT NOT NULL,
    total_bytes INTEGER NOT NULL CHECK (total_bytes > 0),
    received_bytes INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL CHECK (state IN ('awaiting', 'uploading', 'queued', 'processing', 'cancelling', 'cancelled', 'failed', 'ready')),
    stage TEXT NOT NULL DEFAULT '',
    progress REAL NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 1),
    error TEXT,
    revision_id TEXT REFERENCES revisions(id),
    metrics TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX one_active_job_per_album ON jobs(album_id)
WHERE state IN ('awaiting', 'uploading', 'queued', 'processing', 'cancelling');

CREATE TABLE regions (
    id TEXT PRIMARY KEY,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    x0 INTEGER NOT NULL CHECK (x0 >= 0),
    y0 INTEGER NOT NULL CHECK (y0 >= 0),
    x1 INTEGER NOT NULL CHECK (x1 > x0),
    y1 INTEGER NOT NULL CHECK (y1 > y0),
    label TEXT NOT NULL,
    UNIQUE (revision_id, x0, y0, x1, y1)
);

CREATE TABLE region_links (
    source_id TEXT NOT NULL REFERENCES regions(id),
    target_id TEXT NOT NULL REFERENCES regions(id),
    PRIMARY KEY (source_id, target_id),
    CHECK (source_id <> target_id)
);

CREATE TABLE annotations (
    region_id TEXT PRIMARY KEY REFERENCES regions(id),
    body TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE review_events (
    id INTEGER PRIMARY KEY,
    region_id TEXT NOT NULL REFERENCES regions(id),
    col INTEGER NOT NULL CHECK (col >= 0),
    row INTEGER NOT NULL CHECK (row >= 0),
    action TEXT NOT NULL CHECK (action IN ('confirm', 'undo')),
    rule_version INTEGER NOT NULL REFERENCES rules(version),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX events_by_region ON review_events(region_id, col, row, id);

CREATE TABLE locations (
    album_id TEXT PRIMARY KEY REFERENCES albums(id),
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    region_id TEXT REFERENCES regions(id),
    x REAL NOT NULL,
    y REAL NOT NULL,
    zoom REAL NOT NULL CHECK (zoom > 0)
);
