import unittest
from urllib.parse import urlencode
from datetime import date, datetime, time
from publish_support import KST, rows_for
from support_dedupe import direct_url, origin_key, unique_notices

def item(title="2027년 테스트 사업 모집 공고", source="기업마당", url="https://bizinfo.go.kr/notice", end="2027-01-31", **extra):
    return dict(title=title, source=source, url=url, end=end, target="중소기업", support="사업화 지원", **extra)

class SupportDedupe(unittest.TestCase):
    def test_email_wrapper(self):
        url="https://www.djbea.or.kr/mps/bizTskPbnc/view?tsk_pbnc_id=2026-0119&menuKey=abc"
        wrapped="https://www.google.com/url?"+urlencode({"q":url,"ust":"123","source":"gmail"})
        a=item(source="대전일자리경제진흥원",url=wrapped)
        b=item(source=a["source"],url=url.replace("www.","").replace("menuKey=abc","pageNum=2"))
        self.assertEqual(direct_url(wrapped),url)
        self.assertEqual(origin_key(a),origin_key(b))
        self.assertEqual(unique_notices([a,b]),[a])

    def test_mirror_and_generic(self):
        a=item(url="https://www.bizinfo.go.kr/sii/siia/selectSIIA200Detail.do?pblancId=P1")
        b=item(title="2027년도 테스트 사업 모집공고", source="중소벤처기업부",url="https://mss.go.kr/site/smba/ex/bbs/View.do?cbIdx=310&bcIdx=123")
        c=item(title="(공고) 2027년 테스트 사업 모집 공고",source=b["source"],url="https://mss.go.kr/site/smba/ex/bbs/List.do?cbIdx=310")
        self.assertEqual(unique_notices([a,c,b]),[b])

    def test_distinct_notices_preserved(self):
        a=item(url="https://www.bizinfo.go.kr/sii/siia/selectSIIA200Detail.do?pblancId=P1")
        b=item(url=a["url"].replace("P1","P2"))
        self.assertEqual(unique_notices([a,b]),[a,b])
        a=item(title="서울 사업",url="https://www.smart-factory.kr/")
        b=item(title="대전 사업",url=a["url"])
        self.assertEqual(unique_notices([a,b]),[a,b])
        self.assertEqual(len(rows_for([a,a,b],date(2026,12,29),"test",datetime(2026,12,29,7,tzinfo=KST))[1]),2)

    def test_latest_revision(self):
        a=item(url="https://www.iris.go.kr/contents/retrieveBsnsAncmView.do?ancmId=1",end="2027-02-01")
        b=item(url=a["url"]+"&ancmPrg=ancmPre")
        self.assertEqual(unique_notices([a,b]),[a])

if __name__=="__main__":
    unittest.main()
