// 发票 OCR：统一使用百度高精度通用文字识别（accurate_basic）提取文字，
// 再用正则 + 版面锚点解析出结构化字段。
//
// 调用路径：
// - 桌面端且配置了自有百度 Key：主进程直连百度（规避 CORS、不占共享额度）。
// - 其它情况：通过 Supabase Edge Function（baidu-ocr）使用共享百度 Key，共享额度 800 次/月。
//
// 其它：
// - PDF 支持：pdfjs 渲染成图片后逐页送百度。
// - 字段提取逻辑见 invoice-parser.ts（纯函数，含买卖方版面判定回归测试）。
// - 注：早期版本内置过本机离线 RapidOCR（PP-OCRv4）引擎，现已移除。

import { supabase } from './supabase';
import { getAuthMode } from './auth';
import { isDesktop, electronAPI, getBaiduOcrConfig } from './desktop-env';
import { setOcrQuota } from './ocr-quota';

import { parseStructured } from './invoice-parser';
import type { OcrResult } from './invoice-parser';
export type { OcrResult } from './invoice-parser';

export interface OcrQuota {
  used: number;
  total: number;
}

// ===== 图片/Canvas → base64（去 data: 前缀，百度要求纯 base64）=====
function canvasToBase64(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL('image/jpeg', 0.85).split(',')[1] || '';
}

function loadImageEl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败'));
    img.src = url;
  });
}

// 压缩图片到最长边 maxSide，转 jpeg base64（减小上传体积，百度对 base64 大小有限制）
async function imageToCompressedBase64(file: File, maxSide = 2000): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImageEl(url);
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(img, 0, 0, w, h);
    return canvasToBase64(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// PDF → 每页渲染成 canvas（百度 OCR 不直接收 PDF，需前端转图）
async function pdfToImages(file: File): Promise<HTMLCanvasElement[]> {
  const pdfjsLib = await import('pdfjs-dist');
  const workerSrc = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;

  const buf = await file.arrayBuffer();
  const doc = await pdfjsLib.getDocument({ data: buf }).promise;
  const out: HTMLCanvasElement[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(1.5, 1800 / Math.max(base.width, base.height));
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d')!;
    await page.render({ canvasContext: ctx, viewport }).promise;
    out.push(canvas);
  }
  return out;
}

// ===== 调用 Supabase Edge Function（baidu-ocr）获取共享额度 =====
export async function fetchSharedOcrQuota(): Promise<OcrQuota | null> {
  // 桌面端优先走主进程代理，规避 app:// 协议下的 CORS 拦截
  const api = electronAPI();
  if (isDesktop() && api?.ocrShared) {
    try {
      const r = await api.ocrShared({ action: 'quota' });
      const q = r?.data?.quota as OcrQuota | null;
      if (q) {
        setOcrQuota(q);
        return q;
      }
    } catch (e: any) {
      console.warn('[ocr-quota] 主进程代理获取失败：', e?.message || e);
    }
  }

  if (!supabase) return null;
  try {
    const { data, error } = await supabase.functions.invoke('baidu-ocr', {
      body: { action: 'quota' },
    });
    if (error) {
      console.warn('[ocr-quota] 获取失败：', error.message);
      return null;
    }
    const q = data?.quota as OcrQuota | null;
    if (q) setOcrQuota(q);
    return q;
  } catch (e: any) {
    console.warn('[ocr-quota] 获取失败：', e?.message || e);
    return null;
  }
}

// ===== 调用百度 OCR =====
async function callBaiduOcr(base64: string): Promise<string> {
  // 桌面端且用户配置了自有百度 Key：主进程直连百度，规避 CORS、不占共享额度
  if (isDesktop()) {
    const cfg = getBaiduOcrConfig();
    if (cfg) {
      const api = electronAPI();
      if (api?.baiduOcr) {
        return (await api.baiduOcr(base64, cfg.apiKey, cfg.secretKey)) || '';
      }
    }

    // 桌面端未配自有 Key：走主进程代理调用共享 baidu-ocr（规避渲染进程 CORS）
    const api = electronAPI();
    if (api?.ocrShared) {
      try {
        const r = await api.ocrShared({ image: base64 });
        const d = r?.data;
        if (d?.quota) setOcrQuota(d.quota);
        if (d?.error) {
          throw new Error(d.error);
        }
        if (r?.status && r.status >= 400) {
          throw new Error(d?.error || `共享 OCR 调用失败（HTTP ${r.status}）`);
        }
        return d?.raw_text || '';
      } catch (e: any) {
        // 代理失败回退到下方 supabase 直连（若可用）
        console.warn('[ocr] 主进程代理失败，回退：', e?.message || e);
      }
    }
  }

  if (!supabase) {
    throw new Error(
      '未配置 Supabase（百度 OCR 不可用）。请在 frontend/.env 填写 VITE_SUPABASE_URL 与 VITE_SUPABASE_ANON_KEY',
    );
  }

  const { data, error } = await supabase.functions.invoke('baidu-ocr', {
    body: { image: base64 },
  });

  if (error) {
    throw new Error('调用百度 OCR 失败：' + (error.message || '网络错误'));
  }
  if (data?.error) {
    // 共享额度用完时，Edge Function 返回 429 + quota
    if (data.quota) setOcrQuota(data.quota);
    throw new Error(data.error);
  }
  if (data?.quota) setOcrQuota(data.quota);
  return data?.raw_text || '';
}

/**
 * 单页识别路由（仅桌面端使用）：
 * - 桌面端若用户配置了自有百度 Key，主进程直连百度。
 * - 否则通过 Supabase Edge Function 使用共享百度 Key（受 800 次/月配额限制）。
 */
async function ocrPage(b64: string): Promise<string> {
  const text = await callBaiduOcr(b64);
  return text || '';
}

export async function recognizeInvoice(
  file: File,
  onProgress?: (current: number, total: number) => void,
): Promise<OcrResult> {
  // ===== 桌面端：自有百度 Key 直连；否则走 Supabase Edge Function 共享 Key =====
  if (isDesktop()) {
    const isPdf =
      file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

    const pagesText: string[] = [];

    if (isPdf) {
      try {
        const canvases = await pdfToImages(file);
        for (let i = 0; i < canvases.length; i++) {
          const b64 = canvasToBase64(canvases[i]);
          pagesText.push(await ocrPage(b64));
          onProgress?.(i + 1, canvases.length);
        }
      } catch (e: any) {
        throw new Error('PDF 解析失败：' + (e.message || '文件可能损坏或加密'));
      }
    } else {
      const b64 = await imageToCompressedBase64(file);
      pagesText.push(await ocrPage(b64));
      onProgress?.(1, 1);
    }

    const full = pagesText.join('\n');
    const lines = full
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      throw new Error(
        '百度 OCR 未能识别出文字。请检查图片是否清晰、完整，或换一张图片重试。',
      );
    }

    return parseStructured(full, lines);
  }

  // ===== 非桌面（网站端）：原云端逻辑 =====
  // 本地模式（未配置/未连接 Supabase）下没有云端百度 OCR 能力。
  // 优雅降级：返回空结果，上传流程据此创建空白发票供用户手动填写，
  // 避免本地模式下「上传发票」直接崩溃（此前会抛「未配置 Supabase」）。
  if (getAuthMode() === 'local') {
    console.warn('[ocr] 本地模式未配置 Supabase，跳过云端 OCR，将创建空白发票供手动填写');
    return {
      invoice_no: '',
      invoice_date: '',
      seller_name: '',
      seller_tax_id: '',
      buyer_name: '',
      buyer_tax_id: '',
      amount_excluding_tax: 0,
      tax_amount: 0,
      total_amount: 0,
      tax_rate: '',
      items: [],
      raw_text: '',
    };
  }

  const isPdf =
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');

  const pagesText: string[] = [];

  if (isPdf) {
    try {
      const canvases = await pdfToImages(file);
      for (let i = 0; i < canvases.length; i++) {
        const b64 = canvasToBase64(canvases[i]);
        const text = await callBaiduOcr(b64);
        pagesText.push(text);
        onProgress?.(i + 1, canvases.length);
      }
    } catch (e: any) {
      throw new Error('PDF 解析失败：' + (e.message || '文件可能损坏或加密'));
    }
  } else {
    const b64 = await imageToCompressedBase64(file);
    const text = await callBaiduOcr(b64);
    pagesText.push(text);
    onProgress?.(1, 1);
  }

  const full = pagesText.join('\n');
  const lines = full
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return parseStructured(full, lines);
}
