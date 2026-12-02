const DOTS_58 = 384;
const DOTS_80 = 576;
const BLACK_LUM = 180;

function thermalDots(node: HTMLElement): number {
  return node.dataset.ticketMm === "80" ? DOTS_80 : DOTS_58;
}

function ticketScale(node: HTMLElement, dots: number): number {
  const width = node.getBoundingClientRect().width;
  if (width < 1) return 2;
  return Math.min(3, Math.max(2, dots / width));
}

function fitWidth(source: HTMLCanvasElement, dots: number): HTMLCanvasElement {
  const height = Math.max(1, Math.round((source.height * dots) / source.width));
  const out = document.createElement("canvas");
  out.width = dots;
  out.height = height;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("No se pudo armar la imagen del ticket.");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, dots, height);
  ctx.drawImage(source, 0, 0, dots, height);
  return out;
}

/** Raster ESC/POS GS v 0. 1 = punto negro. Ancho fijo del rollo, en bytes. */
function canvasToEscPosHex(canvas: HTMLCanvasElement): string {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("No se pudo armar la imagen del ticket.");
  const { width, height } = canvas;
  const image = ctx.getImageData(0, 0, width, height);
  const widthBytes = width >> 3;
  const raster = new Uint8Array(widthBytes * height);
  const pixels = image.data;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) << 2;
      const lum = pixels[i] * 0.299 + pixels[i + 1] * 0.587 + pixels[i + 2] * 0.114;
      if (lum < BLACK_LUM) raster[y * widthBytes + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }

  const bytes = new Uint8Array(2 + 8 + raster.length);
  bytes[0] = 0x1b;
  bytes[1] = 0x40;
  bytes[2] = 0x1d;
  bytes[3] = 0x76;
  bytes[4] = 0x30;
  bytes[5] = 0x00;
  bytes[6] = widthBytes & 0xff;
  bytes[7] = (widthBytes >> 8) & 0xff;
  bytes[8] = height & 0xff;
  bytes[9] = (height >> 8) & 0xff;
  bytes.set(raster, 10);

  let hex = "";
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, "0");
  return hex.toUpperCase();
}

async function renderTicketCanvas(node: HTMLElement): Promise<HTMLCanvasElement> {
  const dots = thermalDots(node);
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = "position:fixed;left:0;top:0;pointer-events:none;background:#fff;";
  const width = node.getBoundingClientRect().width;
  if (width > 0) host.style.width = `${width}px`;

  const clone = node.cloneNode(true);
  if (!(clone instanceof HTMLElement)) throw new Error("No se pudo armar la imagen del ticket.");
  clone.removeAttribute("id");
  host.appendChild(clone);
  document.body.appendChild(host);

  try {
    const { default: html2canvas } = await import("html2canvas-pro");
    const canvas = await html2canvas(clone, {
      backgroundColor: "#ffffff",
      scale: ticketScale(node, dots),
      useCORS: true,
    });
    return fitWidth(canvas, dots);
  } finally {
    host.remove();
  }
}

/** Hay que llamarla en el clic: Safari pierde el permiso si hay un await antes. */
export function copyHexText(load: () => Promise<string>): Promise<void> {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) {
    return Promise.reject(new Error("Este navegador no puede copiar el ticket."));
  }

  const text = load().then((hex) => new Blob([hex], { type: "text/plain" }));
  return navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]).catch((err: unknown) => {
    if (err instanceof DOMException && err.name === "NotAllowedError") {
      throw new Error("El navegador bloqueó la copia. Toca Copiar otra vez.");
    }
    if (err instanceof Error && err.message.startsWith("No se pudo")) throw err;
    throw new Error("No se pudo copiar el ticket.");
  });
}

/** Copia el ticket como foto en HEX (GS v 0). */
export function copyTicketHex(node: HTMLElement): Promise<void> {
  return copyHexText(async () => canvasToEscPosHex(await renderTicketCanvas(node)));
}
