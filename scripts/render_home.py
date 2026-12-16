"""Render the integrated home and keep previously shared article URLs."""
from pathlib import Path
from html import escape as e
import re,json,base64

def classify(text):
    rules=[('창업','창업|스타트업|예비창업|초기창업'),('기술사업화','기술|R&D|실증|사업화'),('수출·글로벌','수출|글로벌|해외|바이어|무역'),('투자',r'투자|TIPS|팁스|\bIR\b'),('교육·멘토링','교육|멘토링|코칭')]
    return ' · '.join(label for label,pattern in rules if re.search(pattern,text)) or '기타'

def render_home(output,pages,embedded_json):
    d=embedded_json(base64.b64decode(pages['board']).decode(),'board-snapshot')[1]
    text=base64.b64decode(pages['issue-report']).decode()
    asset=embedded_json(text,'issue-paper-data')[1]
    def data(key):
        return json.JSONDecoder().raw_decode(text.split('const '+key+'=',1)[1].lstrip())[0]
    editions=[data('initialBrief'),*data('scheduledBriefs')]
    folder=output/'issue-brief/files'
    folder.mkdir(parents=True,exist_ok=True)
    (folder/'vol01.png').write_bytes(base64.b64decode(asset['pages'][0]))
    editions.append(dict(asset['report'],thumbnail='/issue-brief/files/vol01.png',pdf='/issue-brief/files/vol01.pdf'))
    h=''
    for obj in sorted(editions,key=lambda x:x['createdAt'],reverse=True):
        date=obj['createdAt'][:10]
        cover=e(obj['thumbnail'])
        doc=e(obj['pdf'])
        h+=f'''<article class="rounded-2xl overflow-hidden border border-line bg-white flex flex-col">
        <div class="issueCover"><img alt="{e(obj['title'])} 표지" class="coverImage" src="{cover}"></div>
        <div class="issueText flex flex-col flex-1 p-5"><p class="text-royal text-xs font-bold">{e(obj['volume'])} · {date} · {e(obj['category'])}</p>
        <h2 class="mt-3 text-xl font-black text-navy">{e(obj['title'])}</h2>
        <p class="text-sm text-slate-600 mt-3 mb-6 leading-relaxed">{e(obj['content'])}</p>
        <a class="mt-auto text-center bg-royal rounded-xl text-white font-bold py-3" download="SAELOGOCHIM_{date}.pdf" href="{doc}">PDF 다운로드 ↓</a>
        <a class="text-center mt-4 text-sm font-bold text-royal" target="_blank" rel="noopener" href="/archive.html#issue-report@{e(obj['id'])}">원문 보기 ↗</a></div></article>'''
    issues=h
    h=''
    def links(txt):
     return ''.join(f'<a class="underline text-royal break-all" href="{e(x)}" target="_blank" rel="noopener noreferrer">{e(x)}</a>' if x.startswith(('https://','http://')) else e(x) for x in re.split(r"""(https?://[^\s<>"']+)""",txt))
    idx={x:j for j,x in enumerate(d['listNoticeIds'])}
    seen=set()
    for mode,rows in enumerate([sorted([n for n in d['notices'] if n['id'] in idx],key=lambda n:(n['expiresAt'] or 10**15,idx[n['id']])),sorted(d['posts'],key=lambda n:n['createdAt'],reverse=True)]):
     for n in rows:
      if not mode:
       if n['url'] in seen:continue
       seen.add(n['url'])
      exp=0 if n.get('publicBriefing') else n['expiresAt'] or 0
      label=n['author'] if mode else n['source']
      end=str(n['noticeCount'])+'건' if mode else n['deadlineLabel'] or n['deadline']
      link='' if mode or not n['url'].startswith('http') else f'<a href="{e(n["url"])}" target="_blank" rel="noopener noreferrer" class="inline-block mt-5 font-bold text-royal">공고 원문 보기 ↗</a>'
      tags=classify(n["title"]+" "+n["content"]) if not mode else ""
      badge=f'<span class="feedBadge">{tags}</span>' if tags else ""
      h+=f'''<details data-cats="{tags.replace(' · ','|')}" data-mode="{mode}" data-exp="{exp}" hidden><summary class="cursor-pointer py-5 px-2 text-navy">{badge}<span class="text-xs font-bold text-royal">{e(label)}　·　{e(end)}</span><strong class="block mt-1">{e(n['title'])}</strong></summary><div class="p-5 bg-slate-50 text-sm leading-7"><div style="white-space:pre-wrap;overflow-wrap:anywhere">{links(n['content'])}</div>{link}</div></details>'''
    latest=max(p['title'][:10] for p in d['posts'])
    template=Path(__file__).with_name('homepage.html').read_text()
    page=template.replace('{{DATE}}',latest).replace('{{ISSUES}}',issues).replace('{{ROWS}}',h)
    (output/'index.html').replace(output/'archive.html')
    (output/'index.html').write_text(page)
