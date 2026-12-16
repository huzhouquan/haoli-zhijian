CREATE TABLE handoff_issue_events (
    id INTEGER PRIMARY KEY,
    request_id TEXT NOT NULL UNIQUE,
    issue_id TEXT NOT NULL,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    col INTEGER NOT NULL,
    row INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('return', 'reply', 'close', 'reopen')),
    body TEXT NOT NULL,
    first_floor INTEGER NOT NULL,
    compare_floor INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX handoff_issue_history ON handoff_issue_events(revision_id, id);

ALTER TABLE comparison_views ADD COLUMN event_floor INTEGER NOT NULL DEFAULT 0;
DELETE FROM comparison_views;

CREATE TABLE handoff_link_events (
    id INTEGER PRIMARY KEY,
    link_id TEXT NOT NULL,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    action TEXT NOT NULL CHECK (action IN ('add', 'remove')),
    source TEXT NOT NULL,
    target TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (link_id, action)
);
CREATE INDEX handoff_link_history ON handoff_link_events(revision_id, id);

CREATE TABLE comparison_analyses (
    version TEXT PRIMARY KEY,
    new_id TEXT NOT NULL REFERENCES revisions(id),
    state TEXT NOT NULL,
    rule_version INTEGER NOT NULL REFERENCES rules(version),
    reason TEXT NOT NULL,
    changed_tiles TEXT NOT NULL,
    items TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
INSERT INTO comparison_analyses(version,new_id,state,rule_version,reason,changed_tiles,items)
SELECT version,new_id,state,rule_version,reason,changed_tiles,items FROM comparisons;

CREATE TABLE handoff_reports (
    id TEXT PRIMARY KEY,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    snapshot TEXT NOT NULL
);

CREATE TABLE handoff_scope_records (
    id INTEGER PRIMARY KEY,
    revision_id TEXT NOT NULL REFERENCES revisions(id),
    comparison_version TEXT REFERENCES comparison_analyses(version),
    workflow_rule INTEGER NOT NULL,
    scope TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX handoff_scope_history ON handoff_scope_records(revision_id, id);
