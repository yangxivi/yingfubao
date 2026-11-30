/**
 * 发票附件图片的存储压缩。
 *
 * 与 OCR 上传压缩（ocr.ts）独立：OCR 只关心识别，附件要保留细体字可读性。
 * 旧参数 1200px / JPEG 0.75 在放大查看时字边发虚，这里提高分辨率与编码质量，
 * 同时仍限制在 2000px 宽、JPEG 0.9，避免 Supabase 单行 base64 过大。
 */
const STORAGE_MAX_WIDTH = 2000;
const STORAGE_QUALITY = 0.9;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('文件读取失败'));
    reader.readAsDataURL(file);
  });
}

/** 将发票附件转为适合持久化的 data URL。非图片（如 PDF）原样保留。 */
export function fileToStorageDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) return readAsDataUrl(file);

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new window.Image();
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const canvas = document.createElement('canvas');
      let { width, height } = img;
      if (width > STORAGE_MAX_WIDTH) {
        height = Math.round(height * STORAGE_MAX_WIDTH / width);
        width = STORAGE_MAX_WIDTH;
      }
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) { reject(new Error('Canvas 不可用')); return; }
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL('image/jpeg', STORAGE_QUALITY));
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('图片加载失败'));
    };
    img.src = objectUrl;
  });
}
