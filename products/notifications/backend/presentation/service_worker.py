from pathlib import Path

from django.http import HttpRequest, HttpResponse
from django.views.decorators.http import require_GET

_SERVICE_WORKER_SOURCE = (Path(__file__).parent / "web_push_service_worker.js").read_text()

# The path the frontend registers. A worker's scope can't be wider than its own directory, so it
# lives at the root to cover every page of the app.
SERVICE_WORKER_PATH = "notifications-sw.js"


@require_GET
def web_push_service_worker(request: HttpRequest) -> HttpResponse:
    """The Web Push service worker script. It holds no user data, so it needs no session."""
    response = HttpResponse(_SERVICE_WORKER_SOURCE, content_type="application/javascript; charset=utf-8")
    # Browsers check for a new worker at least daily anyway; this makes them check on every load.
    response["Cache-Control"] = "no-cache"
    response["X-Content-Type-Options"] = "nosniff"
    return response
