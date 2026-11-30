import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStructured } from '../src/lib/invoice-parser.ts';

const run = (text) => parseStructured(text, text.split('\n').map((l) => l.trim()).filter(Boolean));

// 真实百度 OCR 原始文本（发票 26422000004262637736，2026-11-30 复现）
const REAL_INVOICE = `发票号码：26422000004262637736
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
(小写)￥219876.30`;

test('真实发票：销售方必须是湖北道正，不能把本公司（购买方）当供应商', () => {
  const r = run(REAL_INVOICE);
  assert.equal(r.seller_name, '湖北道正汽车科技有限公司');
  assert.equal(r.buyer_name, '西安新三力复合材料科技有限公司');
  assert.equal(r.seller_tax_id, '91420300665455974H');
  assert.equal(r.buyer_tax_id, '91610132673261264E');
  assert.equal(r.total_amount, 219876.3);
  assert.equal(r.invoice_no, '26422000004262637736');
  assert.equal(r.invoice_date, '2026-11-29');
});

test('锚点同行 + 名称同行：按左右列判定买卖方', () => {
  const text = `购买方信息   销售方信息
名称：西安新三力复合材料科技有限公司   名称：湖北道正汽车科技有限公司
统一社会信用代码/纳税人识别号：91610132673261264E   统一社会信用代码/纳税人识别号：91420300665455974H
(小写)￥219876.30`;
  const r = run(text);
  assert.equal(r.buyer_name, '西安新三力复合材料科技有限公司');
  assert.equal(r.seller_name, '湖北道正汽车科技有限公司');
  assert.equal(r.buyer_tax_id, '91610132673261264E');
  assert.equal(r.seller_tax_id, '91420300665455974H');
});

test('OCR 将名称识别为“名 称”且销售方区块在前', () => {
  const text = `销 售 方 信 息
名 称：湖北道正汽车科技有限公司
统一社会信用代码/纳税人识别号：91420300665455974H
购 买 方 信 息
名 称：西安新三力复合材料科技有限公司
统一社会信用代码/纳税人识别号：91610132673261264E
(小写)￥219876.30`;
  const r = run(text);
  assert.equal(r.seller_name, '湖北道正汽车科技有限公司');
  assert.equal(r.buyer_name, '西安新三力复合材料科技有限公司');
});

test('无锚点时按阅读顺序：先购买方、后销售方', () => {
  const text = `名称：西安新三力复合材料科技有限公司
名称：湖北道正汽车科技有限公司
(小写)￥100.00`;
  const r = run(text);
  assert.equal(r.buyer_name, '西安新三力复合材料科技有限公司');
  assert.equal(r.seller_name, '湖北道正汽车科技有限公司');
});

test('本公司名称出现在销售方时不得被强行交换', () => {
  const text = `购买方信息
名称：湖北道正汽车科技有限公司
统一社会信用代码/纳税人识别号：91420300665455974H
销售方信息
名称：西安新三力复合材料科技有限公司
统一社会信用代码/纳税人识别号：91610132673261264E
(小写)￥100.00`;
  const r = run(text);
  assert.equal(r.seller_name, '西安新三力复合材料科技有限公司');
  assert.equal(r.buyer_name, '湖北道正汽车科技有限公司');
});
