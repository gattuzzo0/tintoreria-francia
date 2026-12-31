export const CATEGORIES = [
  "Abrigos, gabardinas y prendas de invierno",
  "Chamarras y prendas deportivas",
  "Sacos, blazers y trajes",
  "Pantalones y prendas inferiores",
  "Camisas, blusas y prendas superiores",
  "Vestidos",
  "Faldas",
  "Suéteres y tejidos",
  "Ropa de caballero y accesorios",
  "Ropa infantil y de bebé",
  "Ropa de cama",
  "Cortinas y decoración textil",
  "Uniformes y ropa de trabajo",
  "Artículos especiales",
  "Servicios adicionales de lavandería",
  "Desmanchado y otros servicios",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** Catálogo nuevo completo. Si la base sigue en el viejo, esas categorías. */
export function categoriesForMenu(present: Iterable<string>): readonly string[] {
  const set = present instanceof Set ? present : new Set(present);
  if (CATEGORIES.some((c) => set.has(c))) return CATEGORIES;
  return [...set];
}
export type Unit = "pza" | "kg" | "par" | "m";

export type Service = {
  id: string;
  name: string;
  category: Category;
  unit: Unit;
  priceCents: number;
  /** Piezas que suma una unidad en el ticket. */
  pieces: number;
  imagePath: string | null;
  active: boolean;
};

export type Customer = {
  id: string;
  name: string;
  phone: string;
  email?: string | null;
  rfc?: string | null;
  legalName?: string | null;
  fiscalZip?: string | null;
  taxRegime?: string | null;
  cfdiUse?: string | null;
};

export type OrderStatus = "recibido" | "proceso" | "listo" | "entregado";

export type PaymentMethod = "efectivo" | "tarjeta" | "transferencia" | "pendiente";
export type PaidMethod = "efectivo" | "tarjeta";

export type OrderLine = {
  serviceId: string;
  name: string;
  unit: Unit;
  unitPriceCents: number;
  qty: number;
  /** Piezas por unidad. Si falta, el ticket lo saca del nombre. */
  pieces?: number;
  /** Vacío en órdenes anteriores al color. */
  color: string;
  /** Vacío si la prenda no lleva relleno. medio, abundante o maxi. */
  fill: string;
  /** Vacío si la prenda no lleva largo. tres_cuartos, mediapierna, largo o extra. */
  length: string;
  /** rayas, cuadros o ninguno. Vacío en kilo y en órdenes anteriores. */
  pattern: string;
  /** Solo planchado: la línea se cobró al 60%. */
  pressOnly: boolean;
};

export type OrderNote = { id: number; body: string; createdAt: string };

export type Order = {
  folio: number;
  customerId: string;
  lines: OrderLine[];
  express: boolean;
  /** YYYY-MM-DD */
  deliveryDate: string;
  /** Hora en punto de extra urgente hoy. null en el resto y en órdenes viejas. */
  deliveryHour?: number | null;
  payment: PaymentMethod;
  wantsInvoice?: boolean;
  /** null en órdenes anteriores a la columna branch. */
  branch: string | null;
  status: OrderStatus;
  /** Observaciones capturadas al recibir la orden. */
  notes: string;
  /** Primera foto (recepción). null si no hay. */
  photoId?: string | null;
  /** Todas las fotos de la orden, la de recepción primero. */
  photoIds?: string[];
  /** Notas del staff durante el proceso, en orden de captura. */
  staffNotes: OrderNote[];
  createdAt: string;
  /** Último cambio de estado. En una orden entregada, es el momento de la entrega. */
  statusUpdatedAt?: string;
  baseCents: number;
  surchargeCents: number;
  /** null en órdenes de antes de 000011: el ticket asume 30% si son exprés. */
  surchargePct?: number | null;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  /** Presente si ya se devolvió el efectivo de esta orden. */
  refund?: { originalPayment: "efectivo" | "tarjeta"; recharged: boolean } | null;
};

/** Fila del tab Entregado: sin líneas, notas ni fotos. El detalle se pide al abrirla. */
export type DeliveredOrder = {
  folio: number;
  customerId: string;
  payment: PaymentMethod;
  wantsInvoice?: boolean;
  totalCents: number;
  /** Momento en que pasó a entregado. */
  statusUpdatedAt: string;
  /** null en órdenes anteriores a la sucursal. */
  branch?: string | null;
  /** El efectivo de esta orden ya se devolvió. */
  refunded?: boolean;
};

export const UNITS: Unit[] = ["pza", "kg", "par", "m"];

export const TAX_RATE = 0.16;
/** Centavos enteros; misma fórmula que tintoreria_francia.recalc_order_totals (precios con IVA). */
export function computeTotals(lines: OrderLine[], surchargePct: number) {
  const base = lines.reduce((sum, l) => sum + l.unitPriceCents * l.qty, 0);
  const surcharge = Math.round((base * surchargePct) / 100);
  const total = base + surcharge;
  const subtotal = Math.round((total * 100) / 116);
  return { base, surcharge, subtotal, tax: total - subtotal, total };
}

export function orderSurchargePct(order: Pick<Order, "express" | "surchargePct" | "baseCents" | "surchargeCents">): number {
  if (!order.express) return 0;
  if (order.surchargePct != null) return order.surchargePct;
  if (!order.baseCents) return 0;
  return Math.round((order.surchargeCents * 100) / order.baseCents);
}

const moneyFmt = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
export const formatMoney = (cents: number) => moneyFmt.format(cents / 100);

const dateFmt = new Intl.DateTimeFormat("es-MX", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});
export const formatDate = (iso: string) => dateFmt.format(new Date(iso));

const dateTimeFmt = new Intl.DateTimeFormat("es-MX", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
export const formatDateTime = (iso: string) => dateTimeFmt.format(new Date(iso));

const shortDateFmt = new Intl.DateTimeFormat("es-MX", { day: "numeric", month: "short" });
export const formatShortDate = (iso: string) =>
  shortDateFmt.format(new Date(iso)).replace(".", "").replace(/ de /g, " ");

export const STATUS_META: Record<OrderStatus, { label: string; next?: OrderStatus; action?: string }> = {
  recibido: { label: "Recibido", next: "proceso", action: "Iniciar" },
  proceso: { label: "En proceso", next: "listo", action: "Marcar listo" },
  listo: { label: "Listo", next: "entregado", action: "Entregar" },
  entregado: { label: "Entregado" },
};

export const PAYMENT_LABEL: Record<PaymentMethod, string> = {
  efectivo: "Efectivo",
  tarjeta: "Tarjeta",
  transferencia: "Transferencia",
  pendiente: "Paga al recoger",
};
