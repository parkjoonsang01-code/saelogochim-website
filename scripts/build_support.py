"""Assemble the public site from the base site and validated daily editions."""
import base64
from collections import defaultdict
from datetime import date, datetime, time
import json
from pathlib import Path
import re
from shutil import copytree
from unicodedata import normalize
from urllib.parse import parse_qsl, urlsplit

from publish_support import KST, embedded_json, replace_json, update_board


# These fields identify a notice independently of a portal's list and search parameters.
NOTICE_FIELDS = {
    ("bizinfo.go.kr", "selectSIIA200Detail.do"): ("pblancid",),
    ("bizinfo.go.kr", "selectBIZB200Detail.do"): ("mvnentrprsrcritpblancid",),
    ("djbea.or.kr", "view"): ("tsk_pbnc_id",),
    ("iris.go.kr", "retrieveBsnsAncmView.do"): ("ancmid",),
    ("k-startup.go.kr", "bizpbanc-ongoing.do"): ("pbancsn",),
    ("kiat.or.kr", "boardContentsView.do"): ("contents_id",),
    ("kotra.or.kr", "selectBizMntInfoDetail.do"): ("dtlbizmntno",),
    ("mss.go.kr", "View.do"): ("cbidx", "bcidx"),
}


def notice_key(notice):
    url = urlsplit(notice.get("url") or "")
    host = (url.hostname or "").removeprefix("www.")
    path = url.path.split(";", 1)[0].rstrip("/")
    if not host or not path:
        return host, "", notice["id"]
    params = sorted((name.casefold(), value) for name, value in parse_qsl(url.query)
                    if not name.casefold().startswith("utm_"))
    fields = NOTICE_FIELDS.get((host, path.rsplit("/", 1)[-1]), ())
    if fields and all(any(name == field for name, _ in params) for field in fields):
        params = [(name, value) for name, value in params if name in fields]
        return host, path, tuple(params)
    return host, path, tuple(params), url.fragment


def mirror_key(notice):
    # Merge different publishers only when title, deadline and eligibility agree.
    deadline = re.search(r"\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})\b",
                         notice.get("deadlineLabel") or "")
    target = re.search(r"^대상\s*[:：]\s*(.+)$", notice.get("content") or "", re.M)
    if deadline is None or target is None:
        return None
    title = re.sub(r"[\W_]+", "", normalize("NFKC", notice["title"]).casefold())
    eligibility = re.sub(r"\s+", "", normalize("NFKC", target[1]).casefold())
    return title, tuple(map(int, deadline.groups())), eligibility


def index_support_notices(board):
    match, snapshot = embedded_json(board, "board-snapshot")
    posts = {post["id"]: post for post in snapshot.get("sourcePosts", []) + snapshot["posts"]}

    def published_at(notice):
        return datetime.fromisoformat(posts[notice["postId"]]["createdAt"]).timestamp()

    newest_first = sorted(snapshot["notices"], key=published_at, reverse=True)
    by_origin = {}
    for notice in newest_first:
        by_origin.setdefault(notice_key(notice), notice)

    mirrors = defaultdict(list)
    for origin, notice in by_origin.items():
        key = mirror_key(notice)
        if key is not None:
            mirrors[key].append((origin[0], notice["id"]))

    duplicates = set()
    for group in mirrors.values():
        if len({host for host, _ in group}) == len(group):
            duplicates.update(notice_id for _, notice_id in group[1:])
    snapshot["listNoticeIds"] = [notice["id"] for notice in by_origin.values()
                                 if notice["id"] not in duplicates]
    board = replace_json(board, match, snapshot)
    old = "function liveNotices(now=Date.now()){return notices.filter("
    if board.count(old) != 1:
        raise ValueError("Expected support notice list renderer")
    new = ('const listNoticeIds = new Set(data.listNoticeIds);\n'
           'const listedNotices = notices.filter(notice => listNoticeIds.has(notice.id));\n'
           'function liveNotices(now=Date.now()){return listedNotices.filter(')
    return board.replace(old, new, 1)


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

pages["board"] = base64.b64encode(index_support_notices(board).encode()).decode()
copytree(source, output, dirs_exist_ok=True)
(output / "index.html").write_text(replace_json(html, pages_match, pages))
