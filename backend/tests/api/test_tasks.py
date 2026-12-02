"""Task lists (features/tasks): what GET /tasks and the service return."""

from app.core.db import get_sessionmaker
from app.features.tasks import service
from tests.conftest import requires_db

pytestmark = requires_db


async def test_a_capped_list_drops_finished_tasks_never_open_ones(authed):
    """Audit B4: past the list's limit, open tasks used to vanish without a sign."""
    for i in range(3):
        t = (await authed.post("/api/tasks", json={"title": f"Old done {i}"})).json()
        await authed.patch(f"/api/tasks/{t['id']}", json={"status": "done"})
    await authed.post("/api/tasks", json={"title": "Still to do"})
    async with get_sessionmaker()() as db:
        listed = await service.list_tasks(db, status="all", limit=2)
    assert "Still to do" in [t.title for t in listed]
