"use client";

import { useRef, useState } from "react";
import { CalendarDays, Camera, Loader2, Minus, Plus, Trash2, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { agreedHours, deliveryOn, formatDeliveryLong, formatDeliveryShort, formatHour, isAllowedDelivery, REGULAR_MIN_DAYS, rushPct } from "@/lib/delivery";
import { fillingText } from "@/lib/fillings";
import { lengthText } from "@/lib/lengths";
import { deleteOrderPhoto, uploadOrderPhoto } from "@/lib/pos-api";
import { orderPieces } from "@/lib/garment-pieces";
import { formatMoney, type Order } from "@/lib/pos-data";
import { cn } from "@/lib/utils";
import { NOTES_MAX, sanitizeText } from "@/lib/validation";
import { GarmentColorMark } from "./color-revolver";
import { CheckoutConfirmDialog } from "./checkout-confirm-dialog";
import { customerFiscal } from "./fiscal-form";
import { InvoiceDialog } from "./invoice-dialog";
import { CustomerLookup } from "./customer-lookup";
import { DeliveryDateDialog, ExpressDeliveryDialog } from "./delivery-date-dialog";
import { ReceiptDialog } from "./receipt-dialog";
import { OrderPhoto, PhotoZoom } from "./order-photo";
import { usePos } from "./pos-provider";

const LABEL = "font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground";
const FOCUS = "outline-none focus-visible:ring-3 focus-visible:ring-ring/30";

export function TicketPanel({
  onRegisterPhone,
  lookupKey = 0,
  onSaleComplete,
}: {
  onRegisterPhone: (phone: string) => void;
  lookupKey?: number;
  onSaleComplete?: () => void;
}) {
  const { draft, draftLines, draftTotals, summary, rushRates, setQty, updateDraft, checkout, getCustomer, saveCustomerFiscal, withAuth } = usePos();
  const photoInput = useRef<HTMLInputElement>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const customer = draft.customerId ? getCustomer(draft.customerId) : undefined;
  const photoOk = Boolean(draft.customerId) && draftLines.length > 0;

  const [receipt, setReceipt] = useState<Order | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [pickingDate, setPickingDate] = useState(false);
  const [pickingExpress, setPickingExpress] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [invoicing, setInvoicing] = useState(false);
  const needsHour =
    draft.express === true && (draft.deliveryDate === deliveryOn(0) || draft.deliveryDate === deliveryOn(1));
  const hourOk = !needsHour || (draft.deliveryHour != null && agreedHours(draft.deliveryDate).includes(draft.deliveryHour));
  const deliveryOk =
    draft.express !== null && Boolean(draft.deliveryDate) && isAllowedDelivery(draft.deliveryDate, draft.express) && hourOk;

  const chooseDelivery = (express: boolean) => {
    if (express) {
      updateDraft({ express: true });
      setPickingExpress(true);
      return;
    }
    updateDraft({ express: false, deliveryDate: deliveryOn(REGULAR_MIN_DAYS), deliveryHour: null });
  };

  const nextFolio = summary.nextFolio;
  const pieces = orderPieces(draftLines);

  const finishSale = async (wantsInvoice: boolean) => {
    setCheckoutError(null);
    setBusy(true);
    try {
      const order = await checkout(wantsInvoice);
      if (!order) throw new Error("No se pudo registrar la orden.");
      setConfirming(false);
      setInvoicing(false);
      setReceipt(order);
      onSaleComplete?.();
    } catch (err) {
      const message = err instanceof Error ? err.message : "No se pudo registrar la orden.";
      setCheckoutError(message);
      if (draft.payment === "pendiente") setConfirming(false);
      throw new Error(message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside
      aria-label="Ticket actual"
      className="flex flex-col overflow-hidden rounded-2xl border bg-card shadow-[0_20px_50px_-30px] shadow-foreground/25 lg:sticky lg:top-24 lg:max-h-[calc(100dvh-7.5rem)] lg:w-[400px] lg:shrink-0"
    >
      <div className="bg-primary text-primary-foreground">
        <div className="flex items-center justify-between px-5 py-3 short:py-2">
          <div>
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] opacity-60">Folio</p>
            <p className="font-mono text-xl tracking-wider">#{nextFolio}</p>
          </div>
          <div className="text-right">
            <p className="font-mono text-[10px] uppercase tracking-[0.2em] opacity-60">Prendas</p>
            <p className="font-mono text-xl tracking-wider">{String(pieces).padStart(2, "0")}</p>
          </div>
        </div>
        <div className="perforation h-2 bg-primary" aria-hidden />
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-3.5 short:gap-2.5 short:py-3">
        <CustomerLookup key={lookupKey} onRegisterPhone={onRegisterPhone} autoFocus className="hidden shrink-0 lg:flex" />

        <div className="flex min-h-0 flex-1 flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <h2 className={LABEL}>Prendas</h2>
            {draftLines.length > 0 && (
              <button
                type="button"
                onClick={() => updateDraft({ quantities: {} })}
                className={cn("inline-flex min-h-8 items-center gap-1 rounded px-1 text-xs text-muted-foreground hover:text-destructive", FOCUS)}
              >
                <Trash2 className="size-3.5" aria-hidden /> Vaciar
              </button>
            )}
          </div>
          {draftLines.length === 0 ? (
            <p className="rounded-xl border border-dashed px-4 py-4 text-center text-sm text-muted-foreground">
              Toca un servicio del catálogo para agregarlo al ticket.
            </p>
          ) : (
            <ul className="min-h-0 divide-y overflow-y-auto rounded-xl border">
              {draftLines.map((l) => (
                <li key={`${l.serviceId}:${l.color}:${l.fill}:${l.length}:${l.pattern}:${l.pressOnly}`} className="flex items-center gap-3 px-3 py-1.5">
                  <p className="min-w-0 flex-1 text-sm">
                    <span className="block truncate font-medium">{l.name}</span>
                    <span className="flex flex-wrap items-center gap-x-1.5">
                      <GarmentColorMark color={l.color} pattern={l.pattern} pressOnly={l.pressOnly} />
                      {l.fill ? <span className="text-xs text-muted-foreground">{fillingText(l.fill)}</span> : null}
                      {l.length ? <span className="text-xs text-muted-foreground">{lengthText(l.length)}</span> : null}
                      <span className="font-mono text-xs text-muted-foreground">{formatMoney(l.unitPriceCents)}</span>
                    </span>
                  </p>
                  <div className="flex items-center rounded-lg border">
                    <button
                      type="button"
                      onClick={() => setQty(l.serviceId, l.color, l.fill, l.length, l.pattern, l.pressOnly, l.qty - 1)}
                      aria-label={`Quitar una unidad de ${l.name}`}
                      className={cn("inline-flex size-8 items-center justify-center rounded-md hover:bg-muted md:size-6", FOCUS)}
                    >
                      <Minus className="size-3" aria-hidden />
                    </button>
                    <span className="w-7 text-center font-mono text-xs">{l.qty}</span>
                    <button
                      type="button"
                      onClick={() => setQty(l.serviceId, l.color, l.fill, l.length, l.pattern, l.pressOnly, l.qty + 1)}
                      aria-label={`Agregar una unidad de ${l.name}`}
                      className={cn("inline-flex size-8 items-center justify-center rounded-md hover:bg-muted md:size-6", FOCUS)}
                    >
                      <Plus className="size-3" aria-hidden />
                    </button>
                  </div>
                  <span className="w-20 text-right font-mono text-sm">{formatMoney(l.unitPriceCents * l.qty)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <fieldset className="shrink-0">
          <legend className="mb-1.5 flex w-full items-center justify-between gap-2">
            <span className={LABEL}>Entrega</span>
            <span className="text-[11px] text-muted-foreground">
              {draft.express === null
                ? "Elige tipo y fecha"
                : draft.express
                  ? !isAllowedDelivery(draft.deliveryDate, true)
                    ? "Elige la fecha"
                    : needsHour && !hourOk
                      ? "Elige la hora"
                      : `Cargo de ${rushPct(draft.deliveryDate, true, rushRates)}%`
                  : "Sin cargo extra"}
            </span>
          </legend>
          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              aria-pressed={draft.express === false}
              onClick={() => chooseDelivery(false)}
              className={cn(
                "h-10 rounded-xl border text-sm font-medium transition-colors",
                FOCUS,
                draft.express === false ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
              )}
            >
              Regular
            </button>
            <button
              type="button"
              aria-pressed={draft.express === true}
              onClick={() => chooseDelivery(true)}
              className={cn(
                "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border text-sm font-medium transition-colors",
                FOCUS,
                draft.express
                  ? "border-primary bg-primary text-primary-foreground"
                  : "bg-card text-primary hover:bg-accent",
              )}
            >
              <Zap className="size-4" aria-hidden /> Exprés
            </button>
            <button
              type="button"
              onClick={() => (draft.express ? setPickingExpress(true) : setPickingDate(true))}
              disabled={draft.express === null}
              aria-label={
                deliveryOk
                  ? `Entrega: ${formatDeliveryLong(draft.deliveryDate)}${draft.deliveryHour != null ? ` a las ${formatHour(draft.deliveryHour)}` : ""}`
                  : needsHour
                    ? "Elegir hora de entrega"
                    : "Elegir fecha de entrega"
              }
              className={cn(
                "inline-flex h-10 items-center justify-center gap-1.5 rounded-xl border px-2 text-xs font-medium transition-colors",
                FOCUS,
                deliveryOk ? "border-primary text-primary hover:bg-accent" : "border-dashed text-muted-foreground hover:bg-muted",
                "disabled:pointer-events-none disabled:opacity-50",
              )}
            >
              <CalendarDays className="size-4 shrink-0" aria-hidden />
              <span className="truncate">
                {draft.deliveryDate && isAllowedDelivery(draft.deliveryDate, draft.express === true)
                  ? needsHour
                    ? `${draft.deliveryDate === deliveryOn(0) ? "Hoy" : formatDeliveryShort(draft.deliveryDate)}${
                        draft.deliveryHour != null ? ` ${formatHour(draft.deliveryHour)}` : ""
                      }`
                    : formatDeliveryShort(draft.deliveryDate)
                  : "Fecha"}
              </span>
            </button>
          </div>
        </fieldset>

        <div className="flex shrink-0 flex-col gap-1.5">
          <div className="flex items-center justify-between">
            <label htmlFor="notes" className={LABEL}>
              Observaciones
            </label>
            <span className="font-mono text-[11px] text-muted-foreground">
              {draft.notes.length}/{NOTES_MAX}
            </span>
          </div>
          <div className="flex items-start gap-2">
            <textarea
              id="notes"
              rows={2}
              maxLength={NOTES_MAX}
              value={draft.notes}
              onChange={(e) => updateDraft({ notes: sanitizeText(e.target.value, NOTES_MAX) })}
              placeholder="Manchas, botones faltantes, almidón…"
              className={cn(
                "min-w-0 flex-1 resize-none rounded-xl border border-input bg-background px-3 py-2 text-base placeholder:text-muted-foreground sm:text-sm short:h-9 short:[scrollbar-width:none]",
                FOCUS,
              )}
            />
            <button
              type="button"
              onClick={() => photoInput.current?.click()}
              disabled={!photoOk || photoBusy}
              aria-label="Tomar foto o subir imagen"
              title={photoOk ? "Tomar foto o subir imagen" : "Elige un cliente y agrega una prenda"}
              className={cn(
                "inline-flex size-10 shrink-0 items-center justify-center rounded-xl border bg-card text-muted-foreground hover:text-foreground disabled:pointer-events-none disabled:opacity-50",
                FOCUS,
              )}
            >
              {photoBusy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Camera className="size-4" aria-hidden />}
            </button>
            <input
              ref={photoInput}
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (!file || !draft.customerId || draftLines.length === 0) return;
                const previous = draft.photoId;
                setPhotoBusy(true);
                setPhotoError(null);
                void withAuth((token) => uploadOrderPhoto(token, file))
                  .then(({ id }) => {
                    if (previous) void withAuth((token) => deleteOrderPhoto(token, previous)).catch(() => {});
                    setPhotoUrl((current) => {
                      if (current) URL.revokeObjectURL(current);
                      return URL.createObjectURL(file);
                    });
                    updateDraft({ photoId: id });
                  })
                  .catch((err: unknown) => {
                    setPhotoError(err instanceof Error ? err.message : "No se pudo subir la foto.");
                  })
                  .finally(() => setPhotoBusy(false));
              }}
            />
          </div>
          {(photoUrl || draft.photoId) && (
            <div className="relative w-fit">
              {photoUrl ? (
                <PhotoZoom src={photoUrl} className="h-16 w-16 rounded-lg object-cover" />
              ) : (
                draft.photoId && <OrderPhoto photoId={draft.photoId} />
              )}
              <button
                type="button"
                aria-label="Quitar foto"
                onClick={() => {
                  const id = draft.photoId;
                  updateDraft({ photoId: null });
                  setPhotoUrl((current) => {
                    if (current) URL.revokeObjectURL(current);
                    return null;
                  });
                  if (id) void withAuth((token) => deleteOrderPhoto(token, id)).catch(() => {});
                }}
                className="absolute -top-1.5 -right-1.5 z-10 inline-flex size-5 items-center justify-center rounded-full bg-foreground text-background"
              >
                <X className="size-3" aria-hidden />
              </button>
            </div>
          )}
          {photoError && <p className="text-xs text-destructive">{photoError}</p>}
        </div>

      </div>

      <div className="shrink-0 border-t bg-muted/60 px-5 py-3">
        <dl className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 font-mono text-xs text-muted-foreground">
          <div className="flex gap-2">
            <dt>Subtotal</dt>
            <dd>{formatMoney(draftTotals.subtotal)}</dd>
          </div>
          <div className="flex gap-2">
            <dt>IVA 16%</dt>
            <dd>{formatMoney(draftTotals.tax)}</dd>
          </div>
          {draft.express && (
            <div className="flex basis-full justify-between text-primary">
              <dt>Incluye exprés ({rushPct(draft.deliveryDate, true, rushRates)}%)</dt>
              <dd>{formatMoney(draftTotals.surcharge)}</dd>
            </div>
          )}
        </dl>
        <div className="flex flex-col short:flex-row short:items-center short:gap-4">
          <dl className="mt-1 flex items-baseline justify-between font-mono short:mt-0 short:flex-col short:items-start short:gap-0">
            <dt className="font-sans text-sm font-medium">Total</dt>
            <dd className="text-2xl font-medium tracking-tight">{formatMoney(draftTotals.total)}</dd>
          </dl>
          <Button
            size="lg"
            className="mt-2.5 w-full rounded-xl short:mt-0 short:flex-1"
            disabled={draftLines.length === 0 || !customer || !deliveryOk || busy}
            onClick={() => {
              setCheckoutError(null);
              setConfirming(true);
            }}
          >
            Cobrar {formatMoney(draftTotals.total)}
          </Button>
        </div>
        {checkoutError && (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {checkoutError}
          </p>
        )}
      </div>

      <CheckoutConfirmDialog
        open={confirming}
        deliveryDate={draft.deliveryDate}
        deliveryHour={draft.deliveryHour}
        totalCents={draftTotals.total}
        payment={draft.payment}
        busy={busy}
        onPaymentChange={(payment) => updateDraft({ payment })}
        onConfirm={() => {
          if (draft.payment === "pendiente") {
            void finishSale(false).catch(() => {});
            return;
          }
          setConfirming(false);
          setInvoicing(true);
        }}
        onClose={() => {
          if (!busy) setConfirming(false);
        }}
      />
      {customer && (
        <InvoiceDialog
          open={invoicing}
          customerName={customer.name}
          fiscal={customerFiscal(customer)}
          askPayment={false}
          onSaveFiscal={async (fiscal) => {
            await saveCustomerFiscal(customer.id, fiscal);
          }}
          onDone={(result) => finishSale(result.wantsInvoice)}
          onAbort={() => setInvoicing(false)}
        />
      )}
      <ReceiptDialog
        order={receipt}
        onClose={() => setReceipt(null)}
        onPhotosCleared={() => setReceipt((current) => (current ? { ...current, photoId: null, photoIds: [] } : current))}
      />
      <DeliveryDateDialog
        open={pickingDate}
        value={draft.express === false ? draft.deliveryDate : ""}
        onSelect={(deliveryDate) => updateDraft({ deliveryDate, deliveryHour: null })}
        onClose={() => setPickingDate(false)}
      />
      <ExpressDeliveryDialog
        open={pickingExpress}
        value={draft.deliveryDate}
        hour={draft.deliveryHour}
        rates={rushRates}
        onSelect={(deliveryDate, deliveryHour) => updateDraft({ express: true, deliveryDate, deliveryHour })}
        onClose={() => setPickingExpress(false)}
      />
    </aside>
  );
}
