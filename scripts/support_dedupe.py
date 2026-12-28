"""Stable, conservative identity for public support-program announcements."""
from collections import defaultdict
import re
from unicodedata import normalize
from urllib.parse import parse_qsl, urlsplit

NOTICE_FIELDS = {
    ("bizinfo.go.kr", "selectsiia200detail.do"): ("pblancid",),
    ("bizinfo.go.kr", "selectbizb200detail.do"): ("mvnentrprsrcritpblancid",),
    ("djbea.or.kr", "view"): ("tsk_pbnc_id",),
    ("iris.go.kr", "retrievebsnsancmview.do"): ("ancmid",),
    ("k-startup.go.kr", "bizpbanc-ongoing.do"): ("pbancsn",),
    ("kiat.or.kr", "boardcontentsview.do"): ("contents_id",),
    ("kotra.or.kr", "selectbizmntinfodetail.do"): ("dtlbizmntno",),
    ("mss.go.kr", "view.do"): ("cbidx", "bcidx"),
    ("keiti.re.kr", "view.do"): ("cbidx", "bcidx"),
    ("pms.dicia.or.kr", "mjggmgmtview.do"): ("mjggsbbeonho", "sbsesbbeonho"),
    ("hp.kosmes.or.kr", "shnts001f0.do"): ("seqno",),
    ("exportvoucher.com", "boardview"): ("bbs_id", "ntt_id"),
    ("fanfandaero.kr", "presprtbizpbancdetail.do"): ("sprtbizcd",),
    ("khidi.or.kr", "view"): ("linkid",),
    ("kvic.or.kr", "investment-business-notice"): ("id",),
    ("kicox.or.kr", "1016"): ("bbsseq",),
    ("kiria.org", "portalinfobusinesswrite.do"): ("ibuscode",),
}

def direct_url(value):
    """Decode Google's email link wrapper without fetching any URL."""
    parts = urlsplit(value or "")
    if parts.hostname in {"google.com", "www.google.com"} and parts.path == "/url":
        params = dict(parse_qsl(parts.query))
        destination = params.get("q") or params.get("url")
        if destination:
            resolved = urlsplit(destination)
            if resolved.scheme == "https" and resolved.hostname and not resolved.username and not any(c.isspace() for c in destination):
                return destination
    return value

def title_key(value):
    title = normalize("NFKC", value or "").casefold()
    title = re.sub(r"^\s*[\[(]\s*공고\s*[\])]\s*", "", title)
    title = re.sub(r"(20\d{2})\s*년도", r"\1년", title)
    return re.sub(r"[\W_]+", "", title)

def deadline_key(notice):
    date = re.search(r"\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})\b",
                     notice.get("end") or notice.get("deadlineLabel") or "")
    if date:
        return tuple(map(int, date.groups()))
    if notice.get("rolling") or notice.get("deadlineLabel") == "상시":
        return ("rolling",)
    return None

def origin_key(notice):
    url = urlsplit(direct_url(notice.get("url")) or "")
    host = (url.hostname or "").lower().removeprefix("www.")
    path = url.path.split(";", 1)[0].rstrip("/")
    params = dict((k.casefold(), v) for k, v in parse_qsl(url.query) if v)
    fields = NOTICE_FIELDS.get((host, path.rsplit("/", 1)[-1].casefold()), ())
    if host and fields and all(params.get(field) for field in fields):
        return ("notice", host, path.rsplit("/", 1)[-1].casefold(), tuple((k, params[k]) for k in fields))
    # Direct numbered article paths (not a list or homepage).
    if host and re.search(r"/(?:view/id/\d+|article/[^/]+/\d+/view|home/\d+-\d+/\d+)$", path):
        return ("notice", host, path)
    # Unknown/generic URLs can describe multiple distinct announcements.
    # Retain title, publisher and deadline instead of merging by URL alone.
    return ("title", notice.get("source") or host, title_key(notice.get("title")), deadline_key(notice))

def unique_notices(newest_first):
    primary = {}
    for notice in newest_first:
        primary.setdefault(origin_key(notice), notice)
    groups = defaultdict(list)
    for origin, notice in primary.items():
        title, deadline = title_key(notice.get("title")), deadline_key(notice)
        if title and deadline:
            groups[(title, deadline)].append((origin, notice))
    removed = set()
    for group in groups.values():
        if len(group) < 2:
            continue
        strong_by_source = defaultdict(set)
        for origin, notice in group:
            if origin[0] == "notice":
                strong_by_source[notice.get("source") or origin[1]].add(origin)
        # A generic list link and a direct notice can be duplicates even
        # within one publisher. Preserve distinct direct IDs from a single
        # publisher; these can be separate opportunities with the same name.
        if any(len(keys) > 1 for keys in strong_by_source.values()):
            continue
        def quality(entry):
            origin, notice = entry
            return (origin[0] == "notice", notice.get("source") != "기업마당")
        winner = max(range(len(group)), key=lambda i: quality(group[i]))
        removed.update(origin for i, (origin, _) in enumerate(group) if i != winner)
    return [notice for origin, notice in primary.items() if origin not in removed]
