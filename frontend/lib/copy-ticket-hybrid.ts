import { getBranchInfo } from "@/lib/branches";
import { formatDeliveryLong, formatHour } from "@/lib/delivery";
import { fillingText } from "@/lib/fillings";
import { garmentColor, patternText } from "@/lib/garment-colors";
import { lengthText } from "@/lib/lengths";
import { formatMoney, orderSurchargePct, PAYMENT_LABEL, type Customer, type Order } from "@/lib/pos-data";
import type { TicketWidthMm } from "@/lib/ticket-width";
import { copyHexText } from "@/lib/copy-ticket-image";

const STORE = {
  name: "Tintorería Francia",
  tagline: "Lavado en seco · Planchado · Cuidado textil",
  legalName: "Servicios Textiles del Valle S.A. de C.V.",
  rfc: "STV190312KQ4",
};

/** PC850. ESC t 2 en impresoras ESC/POS. */
const CP850: Record<string, number> = {
  á: 0xa0,
  é: 0x82,
  í: 0xa1,
  ó: 0xa2,
  ú: 0xa3,
  Á: 0xb5,
  É: 0x90,
  Í: 0xd6,
  Ó: 0xe0,
  Ú: 0xe9,
  ñ: 0xa4,
  Ñ: 0xa5,
  ü: 0x81,
  Ü: 0x9a,
  "¿": 0xa8,
  "¡": 0xad,
  "·": 0xfa,
};

function colsFor(widthMm: TicketWidthMm): number {
  return widthMm === 80 ? 48 : 32;
}

function pushText(bytes: number[], value: string): void {
  const text = value.replaceAll("\u00A0", " ").replaceAll("\u202F", " ").replaceAll("—", "-").replaceAll("×", "x");
  for (const ch of text) {
    if (ch === "\n") {
      bytes.push(0x0a);
      continue;
    }
    const code = ch.charCodeAt(0);
    if (code >= 32 && code <= 126) {
      bytes.push(code);
      continue;
    }
    bytes.push(CP850[ch] ?? 0x3f);
  }
}

function wrap(text: string, cols: number): string[] {
  const words = text.split(" ");
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= cols) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    if (word.length <= cols) {
      line = word;
      continue;
    }
    for (let i = 0; i < word.length; i += cols) lines.push(word.slice(i, i + cols));
    line = "";
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [""];
}

function row(label: string, value: string, cols: number): string {
  if (label.length + value.length + 1 <= cols) return label + " ".repeat(cols - label.length - value.length) + value;
  return `${label}\n${value}`;
}

function qrCommands(bytes: number[], data: string, moduleSize: number): void {
  const store = data.length + 3;
  bytes.push(
    0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00,
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, moduleSize,
    0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, 0x33,
    0x1d, 0x28, 0x6b, store & 0xff, (store >> 8) & 0xff, 0x31, 0x50, 0x30,
  );
  pushText(bytes, data);
  bytes.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
}

function toHex(bytes: number[]): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex.toUpperCase();
}

/** Texto ESC/POS más el QR del folio. El HEX es corto: no es la foto del ticket. */
export function hybridTicketHex(order: Order, customer: Customer | undefined, widthMm: TicketWidthMm): string {
  const cols = colsFor(widthMm);
  const bytes: number[] = [0x1b, 0x40, 0x1b, 0x74, 0x02, 0x1b, 0x61, 0x01, 0x1b, 0x45, 0x01];
  const line = (value: string) => {
    for (const chunk of value.split("\n")) {
      for (const part of wrap(chunk, cols)) pushText(bytes, part + "\n");
    }
  };
  const rule = () => pushText(bytes, "-".repeat(cols) + "\n");

  line(STORE.name);
  bytes.push(0x1b, 0x45, 0x00);
  line(STORE.tagline);
  line(STORE.legalName);
  line(`RFC ${STORE.rfc}`);
  const branchInfo = getBranchInfo(order.branch);
  if (branchInfo) {
    line(branchInfo.address);
    line(branchInfo.city);
    line(`Tel. ${branchInfo.phone}`);
  }

  bytes.push(0x1b, 0x61, 0x00);
  rule();
  const created = new Date(order.createdAt);
  line(row("Folio", `#${order.folio}`, cols));
  line(
    row(
      "Fecha",
      created.toLocaleString("es-MX", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      }),
      cols,
    ),
  );
  line(row("Sucursal", order.branch ?? "-", cols));
  rule();
  line("CLIENTE");
  bytes.push(0x1b, 0x45, 0x01);
  line(customer?.name ?? "-");
  bytes.push(0x1b, 0x45, 0x00);
  if (customer) line(`Tel. ${customer.phone}`);
  rule();
  line(row("CANT · SERVICIO", "IMPORTE", cols));

  let items = 0;
  for (const item of order.lines) {
    items += item.qty;
    const color = garmentColor(item.color);
    const detail = [
      `${item.qty} ${item.unit}`,
      item.name,
      color?.label,
      patternText(item.pattern),
      item.pressOnly ? "Solo planchado" : "",
      item.fill ? fillingText(item.fill) : "",
      item.length ? lengthText(item.length) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    line(row(detail, formatMoney(item.unitPriceCents * item.qty), cols));
    line(`${item.qty} x ${formatMoney(item.unitPriceCents)}`);
  }
  line(`${items} ${items === 1 ? "artículo recibido" : "artículos recibidos"}`);
  rule();
  line(row("Servicios", formatMoney(order.baseCents), cols));
  if (order.express) line(row(`Cargo exprés (${orderSurchargePct(order)}%)`, formatMoney(order.surchargeCents), cols));
  line(row("Subtotal", formatMoney(order.subtotalCents), cols));
  line(row("IVA 16%", formatMoney(order.taxCents), cols));
  bytes.push(0x1b, 0x45, 0x01);
  line(row("TOTAL", formatMoney(order.totalCents), cols));
  bytes.push(0x1b, 0x45, 0x00);
  if (order.wantsInvoice) line("Facturar");
  line(row("Forma de pago", PAYMENT_LABEL[order.payment], cols));
  line(row(order.payment === "pendiente" ? "Saldo pendiente" : "Pagado", formatMoney(order.totalCents), cols));
  rule();
  line(`ENTREGA ${order.express ? "EXPRÉS" : "REGULAR"}`);
  bytes.push(0x1b, 0x45, 0x01);
  const delivery =
    order.deliveryHour != null
      ? `${formatDeliveryLong(order.deliveryDate)} · ${formatHour(order.deliveryHour)}`
      : formatDeliveryLong(order.deliveryDate);
  line(delivery);
  bytes.push(0x1b, 0x45, 0x00);
  if (order.notes) line(`Obs.: ${order.notes}`);
  const photos = order.photoIds?.length ?? (order.photoId ? 1 : 0);
  if (photos > 0) line(photos > 1 ? "Fotos adjuntas" : "Foto adjunta");

  bytes.push(0x1b, 0x61, 0x01);
  rule();
  qrCommands(bytes, String(order.folio), widthMm === 80 ? 8 : 6);
  pushText(bytes, "\n");
  bytes.push(0x1b, 0x45, 0x01);
  line(String(order.folio));
  bytes.push(0x1b, 0x45, 0x00);
  if (order.branch) line(order.branch);
  line("Presente este código para recoger su pedido");
  rule();
  line("Prendas no reclamadas en 30 días causan cargo por resguardo.");
  line("No nos hacemos responsables por objetos olvidados en las prendas.");
  if (branchInfo?.hours) line(branchInfo.hours);
  bytes.push(0x1b, 0x45, 0x01);
  line("¡Gracias por su preferencia!");
  bytes.push(0x1b, 0x45, 0x00, 0x0a, 0x0a, 0x0a);

  return toHex(bytes);
}

export function copyTicketHybrid(order: Order, customer: Customer | undefined, widthMm: TicketWidthMm): Promise<void> {
  return copyHexText(() => Promise.resolve(hybridTicketHex(order, customer, widthMm)));
}
