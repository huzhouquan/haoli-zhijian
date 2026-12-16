from fastapi.testclient import TestClient

from backend.main import VERSION, app


def test_health_reports_version_and_detected_capabilities():
    with TestClient(app) as client:
        response = client.get("/api/health")

    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["version"] == VERSION
    assert payload["capabilities"]["sqlite"]["available"] is True
    assert payload["capabilities"]["sqlite"]["detail"].startswith("SQLite ")
    png = payload["capabilities"]["vips_png"]
    assert isinstance(png["available"], bool)
    assert png["detail"]
