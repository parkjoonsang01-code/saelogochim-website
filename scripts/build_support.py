"""Assemble the public site from the base site and validated daily editions."""
import base64
from datetime import date, datetime, time
import json
from pathlib import Path
from shutil import copytree

from publish_support import KST, embedded_json, replace_json, update_board

root = Path(__file__).resolve().parents[1]
source = root / "public"
output = root / "dist"
edition_dir = root / "briefings"
today = datetime.now(KST).date()

html = (source / "index.html").read_text()
pages_match, pages = embedded_json(html, "page-data")
board = base64.b64decode(pages["board"], validate=True).decode()

for path in sorted(edition_dir.glob("*.json")):
    edition = date.fromisoformat(path.stem)
    if path.stem != edition.isoformat() or edition > today:
        raise ValueError(f"Invalid or future edition: {path.name}")
    released_at = datetime.combine(edition, time(7), KST)
    entries = json.loads(path.read_text())
    if not isinstance(entries, list):
        raise ValueError(f"Expected a list of programs: {path.name}")
    board, post = update_board(board, edition, entries, released_at)
    print(f"{post['title']} ({post['noticeCount']})")

pages["board"] = base64.b64encode(board.encode()).decode()
copytree(source, output, dirs_exist_ok=True)
(output / "index.html").write_text(replace_json(html, pages_match, pages))
