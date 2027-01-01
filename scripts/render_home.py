"""Render the integrated home and keep previously shared article URLs."""
from pathlib import Path
from html import escape as e
import re,json,base64
from hashlib import sha256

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
    reader_folder=output/'issue-brief/read'
    reader_folder.mkdir(parents=True,exist_ok=True)
    reader_template=Path(__file__).with_name('issue_reader.html').read_text(encoding='utf-8')
    for obj in sorted(editions,key=lambda x:x['createdAt'],reverse=True):
        date=obj['createdAt'][:10]
        cover=e(obj['thumbnail'])
        doc=e(obj['pdf'])
        # A stable reader URL per edition; no user-controlled path segments.
        slug=date+'-'+sha256(str(obj['id']).encode()).hexdigest()[:12]+'.html'
        reader_url='/issue-brief/read/'+slug
        values={'TITLE':e(obj['title']), 'PDF':doc,
                'DOWNLOAD':'SAELOGOCHIM_'+date+'.pdf',
                'META':e(obj['volume'])+' · '+date+' · '+e(obj['category'])}
        reader=re.sub(r'\{\{(TITLE|PDF|DOWNLOAD|META)\}\}',lambda m:values[m[1]],reader_template)
        (reader_folder/slug).write_text(reader,encoding='utf-8')
        h+=f'''<article class="issueReadCard rounded-2xl overflow-hidden border border-line bg-white flex flex-col">
        <div class="issueCover"><img alt="{e(obj['title'])} 표지" class="coverImage" src="{cover}"></div>
        <div class="issueText flex flex-col flex-1 p-5"><p class="text-royal text-xs font-bold">{e(obj['volume'])} · {date} · {e(obj['category'])}</p>
        <h2 class="mt-3 text-xl font-black text-navy">{e(obj['title'])}</h2>
        <p class="text-sm text-slate-600 mt-3 mb-6 leading-relaxed">{e(obj['content'])}</p>
        <a class="issueReadLink mt-auto text-center bg-royal rounded-xl text-white font-bold py-3" href="{reader_url}" aria-label="{e(obj['title'])} 원문 열람">원문 열람 →</a></div></article>'''
    issues=h
    h=''
    def links(txt):
     return ''.join(f'<a class="underline text-royal break-all" href="{e(x)}" target="_blank" rel="noopener noreferrer">{e(x)}</a>' if x.startswith(('https://','http://')) else e(x) for x in re.split(r"""(https?://[^\s<>"']+)""",txt))
    idx={x:j for j,x in enumerate(d['listNoticeIds'])}
    for mode,rows in enumerate([sorted([n for n in d['notices'] if n['id'] in idx],key=lambda n:(n['expiresAt'] or 10**15,idx[n['id']])),sorted(d['posts'],key=lambda n:n['createdAt'],reverse=True)]):
     for n in rows:
      exp=0 if n.get('publicBriefing') else n['expiresAt'] or 0
      label=n['author'] if mode else n['source']
      end=str(n['noticeCount'])+'건' if mode else n['deadlineLabel'] or n['deadline']
      link='' if mode or not n['url'].startswith('http') else f'<a href="{e(n["url"])}" target="_blank" rel="noopener noreferrer" class="inline-block mt-5 font-bold text-royal">공고 원문 보기 ↗</a>'
      tags=classify(n["title"]+" "+n["content"]) if not mode else ""
      badge=f'<span class="feedBadge">{tags}</span>' if tags else ""
      h+=f'''<details data-cats="{tags.replace(' · ','|')}" data-mode="{mode}" data-exp="{exp}" hidden><summary class="cursor-pointer py-5 px-2 text-navy">{badge}<span class="text-xs font-bold text-royal">{e(label)}　·　{e(end)}</span><strong class="block mt-1">{e(n['title'])}</strong></summary><div class="p-5 bg-slate-50 text-sm leading-7"><div style="white-space:pre-wrap;overflow-wrap:anywhere">{links(n['content'])}</div>{link}</div></details>'''
    latest=max(p['title'][:10] for p in d['posts'])
    template=Path(__file__).with_name('homepage.html').read_text()
    # Only the IssueBrief list changes. Preserve the support board archive link.
    template=template.replace('　<a class="underline" href="/archive.html#issue-report" target="_blank" rel="noopener">기존 게시판 보기 ↗</a>', '',1)
    template=template.replace('.issueText a[download]{grid-column:2;grid-row:4}\n.issueText a[target]{grid-column:1;grid-row:4}', '.issueText .issueReadLink{grid-column:1/-1;grid-row:4}',1)
    card_css="""<style>
.issueReadCard{position:relative;cursor:pointer;transition:border-color .15s,box-shadow .15s}
.issueReadCard:hover,.issueReadCard:focus-within{border-color:#0755b0;box-shadow:0 3px 14px rgba(16,40,65,.10)}
.issueReadLink::after{content:"";position:absolute;inset:0;z-index:1}
.issueReadLink:focus-visible{outline:3px solid #4596ef;outline-offset:3px}
</style>"""
    template=template.replace('</head>',card_css+'</head>',1)
    page=template.replace('{{DATE}}',latest).replace('{{ISSUES}}',issues).replace('{{ROWS}}',h)
    (output/'index.html').replace(output/'archive.html')
    (output/'index.html').write_text(page)
