/**
 * 发票 OCR 结构化字段解析（纯函数，无外部依赖）。
 *
 * 增值税发票的固定版式：购买方在左、销售方在右。
 * 买卖方识别只依赖版面锚点（购买方/销售方）和名称的水平/垂直顺序，
 * 不得按公司名称关键字（如“三力”）硬性判断——本公司也可能出现在发票任意一侧。
 */

export interface OcrResult {
  invoice_no: string;
  invoice_date: string;
  seller_name: string;
  seller_tax_id: string;
  buyer_name: string;
  buyer_tax_id: string;
  amount_excluding_tax: number;
  tax_amount: number;
  total_amount: number;
  tax_rate: string;
  items: any[];
  raw_text: string;
}

// ===== 模糊匹配工具（OCR 可能误识别锚点字或插入空格）=====
const FUZZY_MAP: Record<string, string[]> = {
  '销售方': ['销方', '销售方信息', '销方信息', '销售 方', '销售方', '销舊方', '銷售方', '销舊'],
  '购买方': ['购方', '购买方信息', '购方信息', '购买 方', '購買方', '購方'],
  '名称': ['名 称', '名称:', '名称：', '称:'],
  '纳税人识别号': ['纳税人识别号码', '纳税号', '纳税人号', '统一社会信用代码', '信用代码', '纳税人识别',
                   '纳稅人识别号', '納稅人識別號', '识别号', '税号'],
  '价税合计': ['价税合計', '价 税合计', '价税 合计', '價稅合計', '合计'],
  '小写': ['小写)', '(小写', '小写）', '（小写', '小写 '],
  '合计': ['合 计', '合計'],
  '开票日期': ['开票日期:', '开票日期：', '开票曰期', '开票日期 '],
  '发票号码': ['发票号码:', '发票号码：', '发票号码 ', '发票号码)'],
};

const compact = (text: string): string => text.replace(/[\s\u3000]+/g, '');

/** 检查文本是否包含目标锚点（忽略空格，支持常见 OCR 误识别） */
function hasAnchor(text: string, anchor: string): boolean {
  const target = compact(anchor);
  const c = compact(text);
  if (c.includes(target)) return true;
  return (FUZZY_MAP[anchor] || []).some((alt) => c.includes(compact(alt)));
}

interface AnchorHit { line: number; col: number }
interface NameHit { name: string; line: number; col: number }
interface TaxHit { id: string; line: number; col: number }

function findAnchorHit(lines: string[], anchor: string): AnchorHit | null {
  const target = compact(anchor);
  const alts = (FUZZY_MAP[anchor] || []).map(compact);
  for (let i = 0; i < lines.length; i++) {
    const c = compact(lines[i]);
    let pos = c.indexOf(target);
    if (pos < 0) {
      for (const alt of alts) {
        pos = c.indexOf(alt);
        if (pos >= 0) break;
      }
    }
    if (pos >= 0) return { line: i, col: pos };
  }
  return null;
}

function parseDate(text: string): string | null {
  let m = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (m) return `${m[1]}-${String(+m[2]).padStart(2, '0')}-${String(+m[3]).padStart(2, '0')}`;
  m = text.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return `${m[1]}-${String(+m[2]).padStart(2, '0')}-${String(+m[3]).padStart(2, '0')}`;
  return null;
}

function parseAmount(text: string): number | null {
  const clean = text.replace(/[¥￥$€,，\s]/g, '').trim();
  const m = clean.match(/^(\d+\.?\d*)$/);
  if (m) {
    const v = parseFloat(m[1]);
    return isNaN(v) || v <= 0 ? null : v;
  }
  const m2 = clean.match(/(\d+\.?\d*)/);
  if (m2) {
    const v = parseFloat(m2[1]);
    return isNaN(v) || v <= 0 ? null : v;
  }
  return null;
}

function parseTaxId(text: string): string | null {
  const m = text.match(/([0-9A-HJ-NPQRTUWXY]{2}\d{6}[0-9A-HJ-NPQRTUWXY]{10})/i);
  if (m) return m[1].toUpperCase();
  const m2 = text.match(/\b(\d{15}|\d{17}|\d{20})\b/);
  if (m2 && !text.match(/\d{20}/)) return m2[1];
  return null;
}

const COMPANY_RE = /(公司|厂|中心|有限|合伙|合作社|商行|商店|事务所|研究院|医院|学校|集团)/;

function cleanName(raw: string): string {
  return raw.trim()
    .replace(/^名称[：:\s]*/, '')
    .replace(/[：:，,。;；、\s]+$/, '')
    .trim();
}

function isCompanyName(name: string): boolean {
  return name.length >= 4 && name.length <= 40 && COMPANY_RE.test(name);
}

/** 从所有 OCR 行中提取“名称：xxx公司”，保留行号与列位置供版面判定 */
function collectNameHits(lines: string[]): NameHit[] {
  const nameRe = /名\s*称\s*[:：]?\s*([^\n\r]{2,60}?)(?=\s{2,}|名\s*称|统一社会|统一|纳税|税号|识别号|信用代码|$)/g;
  const hits: NameHit[] = [];
  for (let i = 0; i < lines.length; i++) {
    nameRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = nameRe.exec(lines[i])) !== null) {
      const name = cleanName(m[1]);
      if (isCompanyName(name) && !hits.some((h) => h.name === name)) {
        hits.push({ name, line: i, col: m.index });
      }
    }
  }
  return hits;
}

function companyNames(lines: string[]): string[] {
  const names: string[] = [];
  for (const s of lines) {
    const name = cleanName(s);
    if (isCompanyName(name) && !/^[0-9\s年明月日¥￥]+$/.test(name)) names.push(name);
  }
  return Array.from(new Set(names));
}

function findLineIndex(lines: string[], anchor: string): number {
  for (let i = 0; i < lines.length; i++) {
    if (hasAnchor(lines[i], anchor)) return i;
  }
  return -1;
}

function extractBlock(lines: string[], startIdx: number, endIdx?: number): string {
  const end = endIdx ?? lines.length;
  return lines.slice(startIdx, end).join(' ');
}

/**
 * 按发票版式判定买卖方：
 * 1) 锚点同行（“购买方信息 销售方信息”）：以锚点中点为左右分界，名称在同一行时按列位置分；
 * 2) 锚点分行：按名称所在行归属到购买方/销售方区块；
 * 3) 锚点缺失或名称都在锚点前：按阅读顺序（先左后右、先上后下）兜底：第一个为购买方，第二个为销售方。
 * 严禁按公司名称关键字（如本公司名称）交换买卖方。
 */
function identifyParties(lines: string[], nameHits: NameHit[]): { seller_name: string; buyer_name: string } {
  if (nameHits.length === 0) return { seller_name: '', buyer_name: '' };

  const ordered = [...nameHits].sort((a, b) => a.line - b.line || a.col - b.col);
  const buyerAnchor = findAnchorHit(lines, '购买方');
  const sellerAnchor = findAnchorHit(lines, '销售方');
  let buyer = '';
  let seller = '';

  if (buyerAnchor && sellerAnchor && buyerAnchor.line === sellerAnchor.line && buyerAnchor.col < sellerAnchor.col) {
    const boundary = (buyerAnchor.col + sellerAnchor.col) / 2;
    for (const h of ordered) {
      const cpos = compact(lines[h.line]).indexOf(compact(h.name));
      if (cpos >= boundary) {
        if (!seller) seller = h.name;
      } else if (!buyer) {
        buyer = h.name;
      }
    }
  } else if (buyerAnchor && sellerAnchor) {
    const firstLine = Math.min(buyerAnchor.line, sellerAnchor.line);
    const secondLine = Math.max(buyerAnchor.line, sellerAnchor.line);
    const firstIsBuyer = buyerAnchor.line < sellerAnchor.line;
    for (const h of ordered) {
      if (h.line < firstLine) continue;
      const kind = h.line < secondLine ? (firstIsBuyer ? 'buyer' : 'seller') : (firstIsBuyer ? 'seller' : 'buyer');
      if (kind === 'buyer' && !buyer) buyer = h.name;
      if (kind === 'seller' && !seller) seller = h.name;
    }
  }

  if (!buyer || !seller) {
    if (ordered.length >= 2) {
      if (!buyer) buyer = ordered[0].name;
      if (!seller) seller = ordered[1].name;
    } else {
      if (!buyer) buyer = ordered[0].name;
      if (!seller) seller = ordered[0].name;
    }
  }
  if (buyer === seller && ordered.length >= 2 && ordered[0].name !== ordered[1].name) {
    buyer = ordered[0].name;
    seller = ordered[1].name;
  }
  return { seller_name: seller, buyer_name: buyer };
}

function collectTaxHits(lines: string[]): TaxHit[] {
  const taxRe = /(?:纳税人识别号|纳税人识别号码|统一社会信用代码|信用代码|纳税号|识别号)[号碼：:\s]*([0-9A-HJ-NPQRTUWXY]{18})/gi;
  const hits: TaxHit[] = [];
  for (let i = 0; i < lines.length; i++) {
    taxRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = taxRe.exec(lines[i])) !== null) {
      hits.push({ id: m[1].toUpperCase(), line: i, col: m.index });
    }
  }
  return hits;
}

/**
 * 解析增值税发票结构化字段（基于版面锚点 + 模糊匹配）。
 */
export function parseStructured(full: string, lines: string[]): OcrResult {
  // ---- 1. 发票号 ----
  let invoice_no = '';
  let m = full.match(/发票号码[：:\s]*(\d{8,20})/);
  if (!m) m = full.match(/发票号码[号码碼：:\s]*(\d{8,20})/);
  if (m) invoice_no = m[1].trim();
  else {
    const m2 = full.match(/\b(\d{20})\b/);
    if (m2) invoice_no = m2[1];
    else {
      const nums = full.match(/\b(\d{8,20})\b/g);
      if (nums && nums.length > 0) invoice_no = nums[0];
    }
  }

  // ---- 2. 开票日期 ----
  let invoice_date = '';
  for (const t of lines) {
    const d = parseDate(t);
    if (d) { invoice_date = d; break; }
  }

  // ---- 3. 价税合计（多级回退，确保不为 0）----
  let total_amount = 0;

  const patterns_small = [
    /(?:小写|小写\s*[)）]|（\s*小写\s*[)）])[^\d]*?[￥¥]\s*([\d,]+\.?\d*)/i,
    /[￥¥]\s*([\d,]+\.?\d*)\s*\(.*?小.*?\)/i,
  ];
  for (const pat of patterns_small) {
    const sm = full.match(pat);
    if (sm) {
      total_amount = parseFloat(sm[1].replace(/,/g, '')) || 0;
      if (total_amount > 0) break;
    }
  }

  if (total_amount <= 0) {
    const totalPatterns = [
      /价税合计[^￥¥\d]*(?:￥|¥)\s*([\d,]+\.?\d*)/i,
      /价税合计[^(]*?[￥¥]?\s*([\d,]+\.?\d*)/i,
      /合计[^￥¥\d]*(?:￥|¥)\s*([\d,]+\.?\d*)/i,
    ];
    for (const pat of totalPatterns) {
      const tm = full.match(pat);
      if (tm) {
        total_amount = parseFloat(tm[1].replace(/,/g, '')) || 0;
        if (total_amount > 0) break;
      }
    }
  }

  if (total_amount <= 0) {
    const amounts: number[] = [];
    for (const t of lines) {
      if (t.includes('¥') || t.includes('￥')) {
        const a = parseAmount(t);
        if (a && a >= 1 && a < 1e10) amounts.push(a);
      }
    }
    amounts.sort((a, b) => b - a);
    if (amounts.length > 0) total_amount = amounts[0];
  }

  if (total_amount <= 0) {
    const allAmounts: number[] = [];
    for (const t of lines) {
      const a = parseAmount(t);
      if (a && a >= 1 && a < 1e10) allAmounts.push(a);
    }
    allAmounts.sort((a, b) => b - a);
    if (allAmounts.length > 0) total_amount = allAmounts[0];
  }

  // ---- 4. 税率及金额拆分 ----
  let tax_rate = '';
  let rateNum = 0;
  const rm = full.match(/税率[^%％\d]{0,6}(\d{1,2}(?:\.\d+)?)\s*[%％]/)
          || full.match(/(\d{1,2}(?:\.\d+)?)\s*[%％]/);
  if (rm) {
    tax_rate = `${rm[1]}%`;
    rateNum = parseFloat(rm[1]) || 0;
  }

  let amount_excluding_tax = 0;
  let tax_amount = 0;

  const tableAmounts: number[] = [];
  for (const t of lines) {
    if (hasAnchor(t, '合计') || hasAnchor(t, '价税合计') || hasAnchor(t, '小写')) continue;
    const a = parseAmount(t);
    if (a && a >= 1 && a !== total_amount && a < 1e10) tableAmounts.push(a);
  }
  const uniqTable = Array.from(new Set(tableAmounts.map((a) => Math.round(a * 100) / 100))).sort((a, b) => b - a);

  if (uniqTable.length >= 1 && uniqTable[0] < total_amount) {
    amount_excluding_tax = uniqTable[0];
    tax_amount = Math.round((total_amount - amount_excluding_tax) * 100) / 100;
  } else if (total_amount > 0) {
    const divisor = rateNum > 0 ? (1 + rateNum / 100) : 1.13;
    amount_excluding_tax = Math.round((total_amount / divisor) * 100) / 100;
    tax_amount = Math.round((total_amount - amount_excluding_tax) * 100) / 100;
  }

  // ---- 5. 买卖方名称：按发票版式判定，不再按公司名称关键字硬性交换 ----
  const nameHits = collectNameHits(lines);
  let { seller_name, buyer_name } = identifyParties(lines, nameHits);

  if (!seller_name || !buyer_name) {
    const allCompanies = companyNames(lines);
    if (allCompanies.length >= 2) {
      if (!buyer_name) buyer_name = allCompanies[0];
      if (!seller_name) seller_name = allCompanies[1];
    } else if (allCompanies.length === 1) {
      if (!buyer_name) buyer_name = allCompanies[0];
      if (!seller_name) seller_name = allCompanies[0];
    }
  }

  // ---- 6. 税号：按名称所在行/列就近配对 ----
  const taxHits = collectTaxHits(lines);
  const taxByLineCol = new Map<string, string>();
  const usedTax = new Set<number>();
  for (const n of nameHits) {
    let best = -1;
    let bestScore = Infinity;
    taxHits.forEach((t, i) => {
      if (usedTax.has(i)) return;
      const dl = Math.abs(t.line - n.line);
      let score = dl * 1000;
      if (dl === 0) score = t.col > n.col ? Math.abs(t.col - n.col) : 5000 + Math.abs(t.col - n.col);
      else score += Math.abs(t.col - n.col) / 100;
      if (score < bestScore) { bestScore = score; best = i; }
    });
    if (best >= 0) {
      taxByLineCol.set(n.name, taxHits[best].id);
      usedTax.add(best);
    }
  }

  const findNameHit = (name: string): NameHit | undefined => {
    if (!name) return undefined;
    const exact = nameHits.find((n) => n.name === name);
    if (exact) return exact;
    return nameHits.find((n) => n.name.includes(name) || name.includes(n.name));
  };
  const sellerHit = findNameHit(seller_name);
  const buyerHit = findNameHit(buyer_name);
  let seller_tax_id = sellerHit ? (taxByLineCol.get(sellerHit.name) || '') : '';
  let buyer_tax_id = buyerHit ? (taxByLineCol.get(buyerHit.name) || '') : '';

  if (!seller_tax_id || !buyer_tax_id) {
    const sIdx = findLineIndex(lines, '销售方');
    const bIdx = findLineIndex(lines, '购买方');
    if (!seller_tax_id && sIdx >= 0) {
      const blockEnd = bIdx > sIdx ? bIdx : lines.length;
      const sid = parseTaxId(extractBlock(lines, sIdx + 1, blockEnd));
      if (sid) seller_tax_id = sid;
    }
    if (!buyer_tax_id && bIdx >= 0) {
      const btid = parseTaxId(extractBlock(lines, bIdx + 1));
      if (btid) buyer_tax_id = btid;
    }
  }
  if (!seller_tax_id || !buyer_tax_id) {
    const uniqGlobal = Array.from(new Set(taxHits.map((t) => t.id)));
    if (!buyer_tax_id && uniqGlobal[0]) buyer_tax_id = uniqGlobal[0];
    if (!seller_tax_id && uniqGlobal[1]) seller_tax_id = uniqGlobal[1];
    else if (!seller_tax_id && uniqGlobal[0]) seller_tax_id = uniqGlobal[0];
  }

  return {
    invoice_no,
    invoice_date,
    seller_name,
    seller_tax_id,
    buyer_name,
    buyer_tax_id,
    amount_excluding_tax: Math.round(amount_excluding_tax * 100) / 100,
    tax_amount: Math.round(tax_amount * 100) / 100,
    total_amount: Math.round(total_amount * 100) / 100,
    tax_rate,
    items: [],
    raw_text: full.slice(0, 2000),
  };
}
