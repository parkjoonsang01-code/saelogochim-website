"""Add or update one dated briefing in a full gotosaelo production bundle."""
import argparse
import base64
from datetime import date, datetime, time, timedelta
import json
import re
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile
from zoneinfo import ZoneInfo
from support_dedupe import direct_url, unique_notices

KST = ZoneInfo("Asia/Seoul")
AUTHOR = "새로고침"
SOURCES = (
    "K-Startup",
    "기업마당",
    "중소벤처기업부",
    "중소벤처24",
    "중소벤처기업진흥공단",
    "소상공인24",
    "SMTECH",
    "IRIS",
    "NTIS",
    "중소기업기술정보진흥원",
    "한국산업기술진흥원",
    "한국산업기술기획평가원",
    "정보통신산업진흥원",
    "KOTRA",
    "수출지원기반활용사업",
    "대전테크노파크",
    "대전일자리경제진흥원",
    "대덕연구개발특구",
    "대전정보문화산업진흥원",
    "창업진흥원",
    "한국발명진흥회",
    "한국데이터산업진흥원",
    "창조경제혁신센터",
    "판판대로",
    "한국보건산업진흥원",
    "한국디자인진흥원",
    "한국환경산업기술원",
    "스마트공장 사업관리시스템",
    "한국벤처투자",
    "산업통상부",
    "한국산업단지공단",
    "한국로봇산업진흥원",
    "문화체육관광부",
    "국민체육진흥공단",
)


def embedded_json(html, element_id):
    match = re.search(r'(<script\b[^>]*\bid="' + element_id + r'"[^>]*>)(.*?)</script>', html, re.S)
    if match is None:
        raise ValueError(f"Expected site structure not found: {element_id}")
    return match, json.loads(match[2])


def replace_json(html, match, value):
    payload = json.dumps(value, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    return html[:match.start(2)] + payload + html[match.end(2):]


def rows_for(programs, edition, post_id, now):
    groups = {}
    validated = []
    for item in programs:
        for key in ("title", "target", "support", "url"):
            value = item[key]
            if not isinstance(value, str) or value != value.strip() or not value or "\n" in value or "\r" in value:
                raise ValueError(f"Invalid {key} in {item!r}")
        url = urlsplit(item["url"])
        if (url.scheme != "https" or not url.hostname or url.username is not None
                or any(c.isspace() for c in item["url"])):
            raise ValueError(f"Invalid source: {item['url']}")
        item = {**item, "url": direct_url(item["url"])}
        if item["source"] not in SOURCES:
            raise ValueError(f"Unknown source: {item['source']}")
        end = date.fromisoformat(item["end"]) if item.get("end") else None
        start = date.fromisoformat(item["start"]) if item.get("start") else None
        clock = time.fromisoformat(item["time"]) if item.get("time") else None
        if (not end and not item.get("rolling")) or (start and end and start > end):
            raise ValueError(f"No valid application window: {item['title']}")
        expiry = (datetime.combine(end, clock, KST) if clock else
                  datetime.combine(end + timedelta(days=1), time.min, KST)) if end else None
        if expiry and expiry <= now:
            raise ValueError(f"Application closed: {item['title']}")
        def display(day):
            return day.strftime("%m/%d" if day.year == edition.year else "%Y/%m/%d")
        days = (end-edition).days if end else None
        urgent = days is not None and 0 <= days <= 7
        label = {0:" (오늘 마감)", 1:" (내일 마감)"}.get(days, " (마감 임박)" if urgent else "")
        if start and start > edition:
            deadline = f"접수: {display(start)}~{display(end)}" + (f" {clock:%H:%M}" if clock else "") + " (예정)"
        elif item.get("rolling"):
            deadline = "접수: 상시" + (f" (~{display(end)}" + (f" {clock:%H:%M}" if clock else "") + ")" if end else "")
        else:
            deadline = f"마감: {display(end)}" + (f" {clock:%H:%M}" if clock else "") + label
        validated.append((item, end, expiry, deadline, urgent))

    # Deduplicate even within an incoming edition, without rejecting all
    # subsequent valid entries that happen to share a generic website link.
    for item in unique_notices([entry[0] for entry in validated]):
        entry = next(entry for entry in validated if entry[0] is item)
        groups.setdefault(item["source"], []).append(entry)

    notices, blocks = [], []
    for source in SOURCES:
        group = groups.get(source, [])
        if not group:
            continue
        group.sort(key=lambda entry: (entry[4], entry[1] or date.max) if entry[4] else (False, date.min))
        contents = []
        for number, (item, end, expiry, deadline, _) in enumerate(group, 1):
            marker = chr(0x2460 + number - 1) if number <= 20 else f"({number})"
            content = f"{marker} {item['title']}\n\n대상: {item['target']}\n지원: {item['support']}\n{deadline}\n{item['url']}"
            contents.append(content)
            notices.append({"id": f"{post_id}:{len(notices)+1}", "postId": post_id,
                            "title": item["title"], "content": content, "source": source,
                            "section": source, "summary": item["support"], "deadline": deadline.split(": ",1)[1],
                            "url": item["url"], "expiresAt": int(expiry.timestamp()*1000) if expiry else None,
                            "deadlineLabel": end.strftime("%Y.%m.%d") if end else "상시"})
        blocks.append(f"■ {source}\n\n" + "\n\n".join(contents))
    body = edition.strftime("%m월 %d일 지원사업 안내") + "\n\n"
    body += "\n\n\n".join(blocks) if blocks else "오늘 확인된 지원사업이 없습니다."
    return body, notices


def update_board(html, edition, programs, now):
    match, data = embedded_json(html, "board-snapshot")
    title = f"{edition:%Y.%m.%d}.({'월화수목금토일'[edition.weekday()]}) 정부지원사업 브리핑"
    post_id = f"support-{edition:%Y%m%d}"
    existing = [post for post in data["posts"] if post["title"] == title or post["id"] == post_id]
    if len(existing) > 1 or (existing and existing[0]["author"] != AUTHOR):
        raise ValueError("Existing date conflict requires inspection")
    if existing:
        post_id = existing[0]["id"]
    body, notices = rows_for(programs, edition, post_id, now)
    expires = max([n["expiresAt"] or 0 for n in notices] +
                  [int((now + timedelta(days=1)).timestamp()*1000)])
    previous = existing[0] if existing else {}
    post = {**previous, "id":post_id, "title":title, "content":body, "author":AUTHOR,
            "createdAt":previous.get("createdAt", now.isoformat()), "updatedAt":now.isoformat(),
            "expiresAt":expires, "noticeCount":len(notices), "publicBriefing":True}
    if existing:
        data["posts"][data["posts"].index(existing[0])] = post
    else:
        data["posts"].append(post)
    data["notices"] = [n for n in data["notices"] if n["postId"] != post_id] + notices
    html = replace_json(html, match, data)
    if "function openLinkedBriefing(" not in html:
        replacements = {
            "briefingRecords.filter(r=>r.post.expiresAt>now)": "briefingRecords.filter(r=>r.post.publicBriefing||r.post.expiresAt>now)",
            "rec.full?rec.post.expiresAt>now": "rec.full?(rec.post.publicBriefing||rec.post.expiresAt>now)",
            "function showList(){view.hidden=true;": """function openLinkedBriefing(){
  const hash=window.parent.location.hash;
  if(!hash.startsWith('#board@'))return;
  const id=hash.slice('#board@'.length);
  const record=briefingById.get(id);
  if(record?.post.publicBriefing){
    document.querySelector('[data-mode="posts"]').click();
    openPost(record);
  }
}
function showList(){if(current?.post.publicBriefing&&current.full)window.parent.history.replaceState(null,'','#board');view.hidden=true;""",
            "current=rec;$('detail-title')": """current=rec;if(rec.full&&rec.post.publicBriefing)window.parent.history.replaceState(null,'','#board@'+rec.id);$('detail-title')""",
            "window.addEventListener('focus',updateExpiry);updateExpiry();": "window.addEventListener('focus',updateExpiry);updateExpiry();openLinkedBriefing();",
        }
        for source, target in replacements.items():
            if html.count(source) != 1:
                raise ValueError(f"Board script differs from expected version: {source}")
            html = html.replace(source, target, 1)
    return html, post


def build(source, output, edition, programs, now):
    if source.resolve() == output.resolve():
        raise ValueError("Use a different output file")
    with ZipFile(source) as bundle:
        html = bundle.read("index.html").decode()
        match, pages = embedded_json(html, "page-data")
        board, post = update_board(base64.b64decode(pages["board"], validate=True).decode(), edition, programs, now)
        pages["board"] = base64.b64encode(board.encode()).decode()
        patched = replace_json(html, match, pages)
        temporary = output.with_suffix(".tmp")
        with ZipFile(temporary, "w") as release:
            for info in bundle.infolist():
                release.writestr(info, patched.encode() if info.filename == "index.html" else bundle.read(info))
        with ZipFile(temporary) as release:
            if release.testzip() is not None:
                raise ValueError("Release archive integrity check failed")
        temporary.replace(output)
    return post


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("programs", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--date", type=date.fromisoformat)
    args = parser.parse_args()
    now = datetime.now(KST)
    edition = args.date or now.date()
    if edition != now.date():
        parser.error("The briefing must match today's date in Korea.")
    post = build(args.source, args.output, edition, json.loads(args.programs.read_text()), now)
    print(json.dumps({k:post[k] for k in ("id", "title", "noticeCount")}, ensure_ascii=False))
