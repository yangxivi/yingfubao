"""发票买卖方识别回归测试（不依赖 OCR 引擎，纯文本解析）。"""
import unittest

from ocr_service import _parse_structured


def parse(text: str):
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    return _parse_structured(text, lines)


REAL_INVOICE = """发票号码：26422000004262637736
开票日期：2026年11月29日
购买方信息
名称：西安新三力复合材料科技有限公司
统一社会信用代码/纳税人识别号：91610132673261264E
销售方信息
名称：湖北道正汽车科技有限公司
统一社会信用代码/纳税人识别号：91420300665455974H
合计
￥194580.80
￥25295.50
价税合计（大写）
贰拾壹万玖仟捌佰柒拾陆圆叁角整
(小写)￥219876.30"""


class BuyerSellerTests(unittest.TestCase):
    def test_real_invoice_seller_is_hubei_daozheng(self):
        r = parse(REAL_INVOICE)
        self.assertEqual(r["seller_name"], "湖北道正汽车科技有限公司")
        self.assertEqual(r["buyer_name"], "西安新三力复合材料科技有限公司")
        self.assertEqual(r["seller_tax_id"], "91420300665455974H")
        self.assertEqual(r["buyer_tax_id"], "91610132673261264E")
        self.assertEqual(r["invoice_no"], "26422000004262637736")
        self.assertEqual(r["invoice_date"], "2026-11-29")

    def test_anchor_same_line_names_same_line(self):
        text = """购买方信息   销售方信息
名称：西安新三力复合材料科技有限公司   名称：湖北道正汽车科技有限公司
统一社会信用代码/纳税人识别号：91610132673261264E   统一社会信用代码/纳税人识别号：91420300665455974H
(小写)￥219876.30"""
        r = parse(text)
        self.assertEqual(r["buyer_name"], "西安新三力复合材料科技有限公司")
        self.assertEqual(r["seller_name"], "湖北道正汽车科技有限公司")
        self.assertEqual(r["buyer_tax_id"], "91610132673261264E")
        self.assertEqual(r["seller_tax_id"], "91420300665455974H")

    def test_seller_block_first(self):
        text = """销售方信息
名称：湖北道正汽车科技有限公司
统一社会信用代码/纳税人识别号：91420300665455974H
购买方信息
名称：西安新三力复合材料科技有限公司
统一社会信用代码/纳税人识别号：91610132673261264E
(小写)￥219876.30"""
        r = parse(text)
        self.assertEqual(r["seller_name"], "湖北道正汽车科技有限公司")
        self.assertEqual(r["buyer_name"], "西安新三力复合材料科技有限公司")

    def test_no_anchor_falls_back_to_reading_order(self):
        text = """名称：西安新三力复合材料科技有限公司
名称：湖北道正汽车科技有限公司
(小写)￥100.00"""
        r = parse(text)
        self.assertEqual(r["buyer_name"], "西安新三力复合材料科技有限公司")
        self.assertEqual(r["seller_name"], "湖北道正汽车科技有限公司")

    def test_own_company_on_seller_side_not_swapped(self):
        text = """购买方信息
名称：湖北道正汽车科技有限公司
统一社会信用代码/纳税人识别号：91420300665455974H
销售方信息
名称：西安新三力复合材料科技有限公司
统一社会信用代码/纳税人识别号：91610132673261264E
(小写)￥100.00"""
        r = parse(text)
        self.assertEqual(r["seller_name"], "西安新三力复合材料科技有限公司")
        self.assertEqual(r["buyer_name"], "湖北道正汽车科技有限公司")


if __name__ == "__main__":
    unittest.main()
