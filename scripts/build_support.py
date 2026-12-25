"""Assemble the public site from the base site and validated daily editions."""
import base64
from collections import defaultdict
from datetime import date, datetime, time
from hashlib import sha256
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



def add_issue_briefs(pages, edition_dir, public, today):
    posts = []
    for path in sorted(edition_dir.glob("*.json")):
        if not re.fullmatch(r"20\d{2}-\d{2}-\d{2}", path.stem) or path.stat().st_size == 0:
            print(f"Skipping invalid or empty ISSUE BRIEF file: {path.name}")
            continue
        edition = date.fromisoformat(path.stem)
        if path.stem != edition.isoformat() or edition > today:
            raise ValueError(f"Invalid ISSUE BRIEF date: {path.name}")
        data = json.loads(path.read_text())
        fields = {"title": 160, "summary": 3000, "volume": 60, "category": 40}
        for field, limit in fields.items():
            value = data.get(field)
            if not isinstance(value, str) or not value.strip() or len(value) > limit:
                raise ValueError(f"Invalid {field} in {path.name}")
        if data.get("date") != path.stem or edition <= date(2026, 12, 11):
            raise ValueError(f"Invalid or already published date: {path.name}")
        folder = public / "issue-brief" / "files"
        pdf = folder / f"{path.stem}.pdf"
        thumbnail = folder / f"{path.stem}.png"
        for asset, digest, signature, maximum in (
            (pdf, "pdfSha256", b"%PDF-", 2_850_000),
            (thumbnail, "thumbnailSha256", b"\x89PNG\r\n\x1a\n", 1_050_000),
        ):
            content = asset.read_bytes()
            if (not content.startswith(signature) or len(content) > maximum
                    or sha256(content).hexdigest() != data.get(digest)):
                raise ValueError(f"Invalid or mismatched ISSUE BRIEF asset: {asset.name}")
        posts.append({
            "id": f"issue-brief-{path.stem}",
            "createdAt": datetime.combine(edition, time(8), KST).isoformat(),
            "title": data["title"].strip(),
            "content": data["summary"].strip(),
            "volume": data["volume"].strip(),
            "category": data["category"].strip(),
            "pdf": f"/issue-brief/files/{pdf.name}",
            "thumbnail": f"/issue-brief/files/{thumbnail.name}",
        })
    issue = base64.b64decode(pages["issue-report"], validate=True).decode()
    anchors = {
        " let sharedBriefs=[initialBrief];":
            " const scheduledBriefs=" + json.dumps(posts, ensure_ascii=True).replace("<", "\\u003c")
            + ";\n let sharedBriefs=[initialBrief,...scheduledBriefs];",
        "if(deepLink===encodeURIComponent(initialBrief.id))open(initialBrief.id);":
            "if(sharedBriefs.some(p=>encodeURIComponent(p.id)===deepLink))open(deepLink);",
        "   sharedBriefs=posts.filter(":
            "   const serverBriefs=posts.filter(",
        "     assetPath(p.thumbnail)&&assetPath(p.pdf));":
            "     assetPath(p.thumbnail)&&assetPath(p.pdf));\n"
            "   const editionKey=p=>p.createdAt.slice(0,10)+'|'+p.title.normalize('NFKC').toLowerCase().replace(/[\\p{P}\\p{S}\\s]/gu,'');\n"
            "   const byEdition=new Map([...serverBriefs,...scheduledBriefs].map(p=>[editionKey(p),p]));\n"
            "   sharedBriefs=[...byEdition.values()];",
    }
    for original, replacement in anchors.items():
        if issue.count(original) != 1:
            raise ValueError(f"Expected one ISSUE BRIEF integration point: {original}")
        issue = issue.replace(original, replacement, 1)
    pages["issue-report"] = base64.b64encode(issue.encode()).decode()
    return len(posts)


root = Path(__file__).resolve().parents[1]
source = root / "public"
output = root / "dist"
edition_dir = root / "briefings"
today = datetime.now(KST).date()

html = (source / "index.html").read_text()
pages_match, pages = embedded_json(html, "page-data")
board = base64.b64decode(pages["board"], validate=True).decode()

for path in sorted(edition_dir.glob("*.json")):
    if not re.fullmatch(r"20\d{2}-\d{2}-\d{2}", path.stem) or path.stat().st_size == 0:
        print(f"Skipping invalid or empty briefing file: {path.name}")
        continue
    edition = date.fromisoformat(path.stem)
    if path.stem != edition.isoformat() or edition > today:
        raise ValueError(f"Invalid or future edition: {path.name}")
    released_at = datetime.combine(edition, time(7), KST)
    raw = path.read_text().strip()
    raw = raw[10:].strip() if raw.startswith("JSON_START") else raw
    entries = json.loads(raw)
    if not isinstance(entries, list):
        raise ValueError(f"Expected a list of programs: {path.name}")
    board, post = update_board(board, edition, entries, released_at)
    print(f"{post['title']} ({post['noticeCount']})")

pages["board"] = base64.b64encode(index_support_notices(board).encode()).decode()
print(f"ISSUE BRIEF editions: {add_issue_briefs(pages, root / 'issue-briefs', source, today)}")
copytree(source, output, dirs_exist_ok=True)
(output / "index.html").write_text(replace_json(html, pages_match, pages))

from render_home import render_home
render_home(output, pages, embedded_json)


# Search engines should use the official custom domain.
canonical_url = "https://gotosaelo.com/"
homepage_path = output / "index.html"
homepage = homepage_path.read_text(encoding="utf-8")
if not re.search(r'<link\b[^>]*\brel=["\']canonical["\']', homepage, re.I):
    homepage = homepage.replace(
        "</head>", f'  <link rel="canonical" href="{canonical_url}">\n</head>', 1
    )
    homepage_path.write_text(homepage, encoding="utf-8")

# Naver Search Advisor ownership verification, placed in the published HTML head.
verification_tag = '  <meta name="naver-site-verification" content="9972d0e2dc570488eea4c142badff47d60341045" />'
if verification_tag not in homepage:
    homepage = re.sub(
        r'<meta\b[^>]*\bname=["\']naver-site-verification["\'][^>]*>\s*',
        "", homepage, flags=re.I,
    )
    if "</head>" not in homepage:
        raise ValueError("Homepage head missing for Naver site verification")
    homepage = homepage.replace("</head>", verification_tag + "\n</head>", 1)
    homepage_path.write_text(homepage, encoding="utf-8")

# Only include the canonical public page. Section anchors are not separate URLs.
(output / "robots.txt").write_text(
    "User-agent: *\nAllow: /\n"
    f"Sitemap: {canonical_url}sitemap.xml\n",
    encoding="utf-8",
)
(output / "sitemap.xml").write_text(
    '<?xml version="1.0" encoding="UTF-8"?>\n'
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    f"  <url><loc>{canonical_url}</loc></url>\n"
    "</urlset>\n",
    encoding="utf-8",
)
