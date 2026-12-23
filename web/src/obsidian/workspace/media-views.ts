// The built-in viewers for attachments: image, audio, video and PDF (vault-format §2.2).
import type * as O from 'obsidian';
import { loadPdfJs } from '../base/loaders';
import { t } from './strings';
import { FileView } from './views';

export const IMAGE_EXTENSIONS = ['bmp', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'avif'];
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', '3gp', 'flac', 'ogg', 'oga', 'opus'];
export const VIDEO_EXTENSIONS = ['mp4', 'webm', 'ogv', 'mov', 'mkv'];
export const PDF_EXTENSIONS = ['pdf'];

abstract class MediaView extends FileView {
  abstract extensions: string[];

  canAcceptExtension(extension: string): boolean {
    return this.extensions.includes(extension.toLowerCase());
  }

  async onLoadFile(file: O.TFile): Promise<void> {
    this.contentEl.empty();
    try {
      await this.showFile(file, this.app.vault.getResourcePath(file));
    } catch (error) {
      console.error(error);
      this.contentEl.empty();
      this.contentEl.createDiv({ cls: 'empty-state', text: t('media.cannot-load') });
    }
  }

  async onUnloadFile(_file: O.TFile): Promise<void> {
    this.contentEl.empty();
  }

  protected abstract showFile(file: O.TFile, url: string): void | Promise<void>;
}

export class ImageView extends MediaView {
  extensions = IMAGE_EXTENSIONS;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'lucide-image';
  }

  getViewType(): string {
    return 'image';
  }

  protected showFile(file: O.TFile, url: string): void {
    this.contentEl.createDiv('image-container').createEl('img', { attr: { src: url, alt: file.basename } });
  }
}

export class AudioView extends MediaView {
  extensions = AUDIO_EXTENSIONS;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'lucide-file-audio';
  }

  getViewType(): string {
    return 'audio';
  }

  protected showFile(file: O.TFile, url: string): void {
    this.contentEl.createDiv('audio-container').createEl('audio', { attr: { src: url, controls: '', preload: 'metadata', 'aria-label': file.basename } });
  }
}

export class VideoView extends MediaView {
  extensions = VIDEO_EXTENSIONS;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'lucide-file-video';
  }

  getViewType(): string {
    return 'video';
  }

  protected showFile(file: O.TFile, url: string): void {
    this.contentEl
      .createDiv('video-container')
      .createEl('video', { attr: { src: url, controls: '', preload: 'metadata', playsinline: '', 'aria-label': file.basename } });
  }
}

interface PdfPage {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> };
}

interface PdfDocument {
  numPages: number;
  getPage(n: number): Promise<PdfPage>;
  destroy?(): Promise<void> | void;
}

/** PDF.js, loaded on first use. Pages are drawn when they scroll into view. */
export class PdfView extends MediaView {
  extensions = PDF_EXTENSIONS;
  pdfDocument: PdfDocument | null;
  observer: IntersectionObserver | null;
  /** State keys the reference keeps for PDFs are round-tripped as they come. */
  extraState: Record<string, unknown>;

  constructor(leaf: O.WorkspaceLeaf) {
    super(leaf);
    this.icon = 'lucide-file-text';
    this.pdfDocument = null;
    this.observer = null;
    this.extraState = {};
  }

  getViewType(): string {
    return 'pdf';
  }

  getState(): Record<string, unknown> {
    return { ...this.extraState, ...super.getState() };
  }

  async setState(state: any, result: O.ViewStateResult): Promise<void> {
    if (state && typeof state === 'object') {
      const { file: _file, ...rest } = state as Record<string, unknown>;
      this.extraState = rest;
    }
    await super.setState(state, result);
  }

  protected async showFile(file: O.TFile, _url: string): Promise<void> {
    const containerEl = this.contentEl.createDiv('pdf-container');
    const statusEl = containerEl.createDiv({ cls: 'pdf-loading', text: t('pdf.loading') });
    const [pdfjs, data] = await Promise.all([loadPdfJs(), this.app.vault.readBinary(file)]);
    if (this.file !== file) return;
    const pdf = (await pdfjs.getDocument({ data }).promise) as PdfDocument;
    if (this.file !== file) {
      void pdf.destroy?.();
      return;
    }
    this.pdfDocument = pdf;
    statusEl.detach();
    const viewerEl = containerEl.createDiv('pdf-viewer');
    const first = await pdf.getPage(1);
    const firstSize = first.getViewport({ scale: 1 });
    const drawn = new Set<number>();
    const draw = async (pageEl: HTMLElement, n: number): Promise<void> => {
      if (drawn.has(n)) return;
      drawn.add(n);
      const page = n === 1 ? first : await pdf.getPage(n);
      const width = pageEl.clientWidth || viewerEl.clientWidth || firstSize.width;
      const base = page.getViewport({ scale: 1 });
      const scale = (width / base.width) * Math.min(2, window.devicePixelRatio || 1);
      const viewport = page.getViewport({ scale });
      const canvas = pageEl.createEl('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = '100%';
      const context = canvas.getContext('2d');
      if (context) await page.render({ canvasContext: context, viewport }).promise;
    };
    const observer =
      typeof IntersectionObserver === 'function'
        ? new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                const pageEl = entry.target as HTMLElement;
                observer?.unobserve(pageEl);
                void draw(pageEl, Number(pageEl.dataset.pageNumber)).catch((error) => console.error(error));
              }
            },
            { root: this.contentEl, rootMargin: '600px 0px' },
          )
        : null;
    this.observer = observer;
    for (let n = 1; n <= pdf.numPages; n++) {
      const pageEl = viewerEl.createDiv({ cls: 'page', attr: { 'data-page-number': String(n), 'aria-label': t('pdf.page', { n }) } });
      // Reserves the page's height before it is drawn, so the scrollbar is right from the start.
      pageEl.style.aspectRatio = `${firstSize.width} / ${firstSize.height}`;
      if (observer) observer.observe(pageEl);
      else if (n <= 3) await draw(pageEl, n);
    }
  }

  async onUnloadFile(file: O.TFile): Promise<void> {
    this.observer?.disconnect();
    this.observer = null;
    const pdf = this.pdfDocument;
    this.pdfDocument = null;
    if (pdf) void Promise.resolve(pdf.destroy?.()).catch(() => undefined);
    await super.onUnloadFile(file);
  }
}
