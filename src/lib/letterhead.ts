/**
 * The K.L. Mahajan & Sons letterhead for PDFs: gold INVINCIBLE logo, firm name, rule and line of
 * business at the top; certification logos and the correspondence address at the bottom. Used by
 * the F&F statement and the exit letters (experience, relieving).
 */
import { jsPDF } from "jspdf";
import footerLogosUrl from "@/assets/letterhead/footer-logos.png";
import logoSvg from "@/assets/letterhead/invincible-gold.svg?raw";

export type RGB = [number, number, number];
export const RED: RGB = [237, 31, 36];
export const GREY: RGB = [120, 118, 119];
export const INK: RGB = [20, 20, 20];

export const PAGE_W = 210;
/** The firm on the letterhead; its documents are signed for it. */
export const FIRM = "K.L. Mahajan & Sons";
/** Content runs between the letterhead's header and its footer logos (mm). */
export const CONTENT_TOP = 26;
export const CONTENT_BOTTOM = 234;
const FOOTER_LOGOS = { x: 15, y: 237, w: 60 };

export interface LetterheadArt {
  logo: string;
  logoRatio: number;
  footer: string;
  footerRatio: number;
}
let art: Promise<LetterheadArt> | null = null;

async function loadImage(src: string) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

function toPng(img: HTMLImageElement, w: number, h: number) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  c.getContext("2d")!.drawImage(img, 0, 0, w, h);
  return c.toDataURL("image/png");
}

/** The gold INVINCIBLE logo (vector, drawn sharp) and the footer certification logos. */
export function loadLetterhead(): Promise<LetterheadArt> {
  art ??= (async () => {
    const vb = (/viewBox="([^"]+)"/.exec(logoSvg)?.[1] ?? "0 0 257.5 44").trim().split(/\s+/).map(Number);
    const logoRatio = vb[3] / vb[2];
    const W = 1200;
    const H = Math.round(W * logoRatio);
    const svg = logoSvg.replace("<svg ", `<svg width="${W}" height="${H}" `);
    const logo = toPng(await loadImage("data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg)), W, H);
    const f = await loadImage(footerLogosUrl);
    return { logo, logoRatio, footer: toPng(f, f.naturalWidth, f.naturalHeight), footerRatio: f.naturalHeight / f.naturalWidth };
  })();
  art.catch(() => (art = null));
  return art;
}

/** Draws the letterhead once on the current page (images are embedded once and reused). */
export function drawLetterhead(doc: jsPDF, a: LetterheadArt) {
  const page = doc.getCurrentPageInfo().pageNumber;
  const done = ((doc as unknown as { __letterhead?: Set<number> }).__letterhead ??= new Set<number>());
  if (done.has(page)) return;
  done.add(page);
  // Header: logo left; firm name, rule and line of business right.
  doc.addImage(a.logo, "PNG", 8, 8, 76, 76 * a.logoRatio, "klm-logo", "FAST");
  doc.setFont("times", "bolditalic");
  doc.setFontSize(19);
  doc.setTextColor(...RED);
  doc.text(FIRM, 201, 12.2, { align: "right" });
  doc.setDrawColor(...RED);
  doc.setLineWidth(0.35);
  doc.line(86, 14.6, 203, 14.6);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(6.6);
  doc.setTextColor(...GREY);
  doc.text("Manufacturer & Exporter of Finest Quality Combat Equipment & Apparels", 201, 19.2, { align: "right" });
  // Footer: certification logos, then the correspondence address.
  doc.addImage(a.footer, "PNG", FOOTER_LOGOS.x, FOOTER_LOGOS.y, FOOTER_LOGOS.w, FOOTER_LOGOS.w * a.footerRatio, "klm-footer", "FAST");
  doc.setDrawColor(40, 40, 40);
  doc.setLineWidth(0.5);
  doc.line(12, 270.5, 80, 270.5);
  doc.line(130, 270.5, 197, 270.5);
  doc.setFontSize(6.8);
  doc.setTextColor(70, 70, 70);
  doc.text("Correspondence Address", PAGE_W / 2, 271.4, { align: "center" });
  doc.text("Office/Factory : 521 Achronda Road, Gagol Road, Partapur, Meerut - 250103 E-mail :", PAGE_W / 2, 276, { align: "center" });
  doc.text("info@klmahajan.com                    Web : www.klmahajan.com; www.invincible.in", PAGE_W / 2, 280.2, { align: "center" });
  doc.setTextColor(...INK);
}

/* ------------------------------------------------------------------ */
/* Letter on the letterhead                                            */
/* ------------------------------------------------------------------ */

export interface LetterheadLetter {
  /** e.g. "Experience Letter" */
  title: string;
  /** Reference number, top left. */
  ref: string;
  /** Date shown top right, already formatted. */
  date: string;
  /** "TO WHOMSOEVER IT MAY CONCERN" or the addressee's lines. */
  to: string[];
  body: string[];
  signatory?: string;
  filename: string;
}

const MARGIN = 22;
const TEXT_W = PAGE_W - MARGIN * 2;

export async function buildLetterheadLetter(l: LetterheadLetter): Promise<jsPDF> {
  const a = await loadLetterhead();
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  drawLetterhead(doc, a);
  const newPage = () => {
    doc.addPage();
    drawLetterhead(doc, a);
    return CONTENT_TOP + 10;
  };

  doc.setTextColor(...INK);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  let y = CONTENT_TOP + 12;
  doc.text(`Ref: ${l.ref}`, MARGIN, y);
  doc.text(`Date: ${l.date}`, PAGE_W - MARGIN, y, { align: "right" });

  y += 16;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  const title = l.title.toUpperCase();
  doc.text(title, PAGE_W / 2, y, { align: "center" });
  const tw = doc.getTextWidth(title);
  doc.setLineWidth(0.3);
  doc.setDrawColor(...INK);
  doc.line(PAGE_W / 2 - tw / 2, y + 1.2, PAGE_W / 2 + tw / 2, y + 1.2);

  y += 14;
  doc.setFontSize(10.5);
  for (const line of l.to) {
    doc.text(line, l.to.length === 1 ? PAGE_W / 2 : MARGIN, y, { align: l.to.length === 1 ? "center" : "left" });
    doc.setFont("helvetica", "normal");
    y += 5.5;
  }

  y += 7;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  const lh = 6;
  for (const para of l.body) {
    const lines: string[] = doc.splitTextToSize(para, TEXT_W);
    if (y + lines.length * lh > CONTENT_BOTTOM - 40) y = newPage();
    lines.forEach((ln, i) => doc.text(ln, MARGIN, y + i * lh, i < lines.length - 1 ? { align: "justify", maxWidth: TEXT_W } : undefined));
    y += lines.length * lh + 5;
  }

  y += 10;
  if (y > CONTENT_BOTTOM - 32) y = newPage();
  doc.setFont("helvetica", "bold");
  doc.text(`For ${FIRM}`, MARGIN, y);
  doc.setFont("helvetica", "normal");
  doc.text(l.signatory ?? "Authorised Signatory", MARGIN, y + 24);
  doc.setFontSize(9.5);
  doc.setTextColor(...GREY);
  doc.text("HR Department", MARGIN, y + 29);
  doc.setTextColor(...INK);
  return doc;
}

export async function downloadLetterheadLetter(l: LetterheadLetter) {
  (await buildLetterheadLetter(l)).save(l.filename);
}
