from fastapi import HTTPException


def require_current(db, revision):
    if db.execute("SELECT 1 FROM revisions WHERE album_id=? AND number>?",
                  (revision["album_id"], revision["number"])).fetchone():
        raise HTTPException(409, "已有更新稿次，此稿的复核记录只供查阅")


def issue_floor(db, revision_id, col, row, comparison):
    column = "compare_floor" if comparison else "first_floor"
    return db.execute(
        f"""SELECT coalesce(max({column}),0) FROM handoff_issue_events
            WHERE revision_id=? AND col=? AND row=? AND action IN ('return','reply','reopen')""",
        (revision_id, col, row),
    ).fetchone()[0]
