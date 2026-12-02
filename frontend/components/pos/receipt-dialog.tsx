"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Copy, Printer, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { copyTicketHex } from "@/lib/copy-ticket-image";
import { copyTicketHybrid } from "@/lib/copy-ticket-hybrid";
import { formatMoney, type Order } from "@/lib/pos-data";
import {
  applyTicketPageStyle,
  readTicketWidthMm,
  subscribeTicketWidth,
  ticketContentWidthMm,
  type TicketWidthMm,
} from "@/lib/ticket-width";
import { usePos } from "./pos-provider";
import { PrintableTicket } from "./printable-ticket";

const ticketWidthServer = () => 58 as TicketWidthMm;

export function ReceiptDialog({
  order,
  onClose,
  onPhotosCleared,
}: {
  order: Order | null;
  onClose: () => void;
  onPhotosCleared?: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const purged = useRef(false);
  const copyReset = useRef<number | null>(null);
  const [copyUi, setCopyUi] = useState<{
    folio: number;
    kind: "hex" | "hybrid";
    copying: boolean;
    copied: boolean;
    error: string | null;
  } | null>(null);
  const { getCustomer, clearOrderPhotos } = usePos();
  const widthMm = useSyncExternalStore(subscribeTicketWidth, readTicketWidthMm, ticketWidthServer);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (order && !dialog.open) dialog.showModal();
    if (!order && dialog.open) dialog.close();
  }, [order]);

  useEffect(() => {
    purged.current = false;
  }, [order?.folio]);

  useEffect(() => {
    return () => {
      if (copyReset.current != null) window.clearTimeout(copyReset.current);
    };
  }, []);

  useEffect(() => {
    if (!order) return;
    applyTicketPageStyle(widthMm);
  }, [order, widthMm]);

  const printTicket = () => {
    if (!order) return;
    const source = document.getElementById("print-ticket");
    if (!source) return;

    applyTicketPageStyle(readTicketWidthMm());

    document.getElementById("print-ticket-root")?.remove();
    const root = document.createElement("div");
    root.id = "print-ticket-root";
    root.appendChild(source.cloneNode(true));
    document.body.appendChild(root);
    document.documentElement.classList.add("printing-ticket");

    const folio = order.folio;
    const hasPhoto = Boolean(order.photoId || order.photoIds?.length);
    let closed = false;
    const media = window.matchMedia("print");
    const done = () => {
      if (closed) return;
      closed = true;
      window.removeEventListener("afterprint", done);
      media.removeEventListener("change", onMedia);
      document.documentElement.classList.remove("printing-ticket");
      root.remove();
      // ponytail: el navegador no distingue imprimir de cancelar el diálogo.
      if (!hasPhoto || purged.current) return;
      purged.current = true;
      void clearOrderPhotos(folio)
        .then(() => onPhotosCleared?.())
        .catch(() => {
          purged.current = false;
        });
    };
    const onMedia = (event: MediaQueryListEvent) => {
      if (!event.matches) done();
    };

    window.addEventListener("afterprint", done);
    media.addEventListener("change", onMedia);
    window.print();
  };

  const customer = order ? getCustomer(order.customerId) : undefined;

  const copyTicket = (kind: "hex" | "hybrid") => {
    if (!order || (copyUi?.folio === order.folio && copyUi.copying)) return;
    const source = document.getElementById("print-ticket");
    if (kind === "hex" && !(source instanceof HTMLElement)) return;
    const folio = order.folio;
    if (copyReset.current != null) window.clearTimeout(copyReset.current);
    setCopyUi({ folio, kind, copying: true, copied: false, error: null });
    const job =
      kind === "hex" && source instanceof HTMLElement
        ? copyTicketHex(source)
        : copyTicketHybrid(order, customer, widthMm);
    void job.then(
      () => {
        setCopyUi({ folio, kind, copying: false, copied: true, error: null });
        copyReset.current = window.setTimeout(() => {
          setCopyUi((prev) => (prev?.folio === folio && prev.kind === kind ? { ...prev, copied: false } : prev));
        }, 2000);
      },
      (err: unknown) => {
        setCopyUi({
          folio,
          kind,
          copying: false,
          copied: false,
          error: err instanceof Error ? err.message : "No se pudo copiar el ticket.",
        });
      },
    );
  };

  const copyState = copyUi?.folio === order?.folio ? copyUi : null;
  const copying = copyState?.copying ?? false;
  const copyError = copyState?.error ?? null;
  const copyLabel = (kind: "hex" | "hybrid", idle: string) => {
    if (copyState?.kind !== kind) return idle;
    if (copyState.copying) return "Copiando";
    if (copyState.copied) return "Copiado";
    return idle;
  };

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="receipt-title"
      className="m-auto max-h-[calc(100svh-1rem)] w-[calc(100%-1rem)] max-w-md bg-transparent p-0 backdrop:bg-foreground/50 backdrop:backdrop-blur-sm"
    >
      {order && (
        <div className="flex max-h-[calc(100svh-1rem)] flex-col overflow-hidden rounded-2xl bg-background shadow-2xl animate-in fade-in zoom-in-95">
          <div className="flex shrink-0 items-start gap-3 border-b px-5 py-4">
            <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <Check className="size-4" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <h2 id="receipt-title" className="font-semibold tracking-tight">
                Orden #{order.folio} registrada
              </h2>
              <p className="truncate text-xs text-muted-foreground">
                {customer?.name} · <span className="font-mono">{formatMoney(order.totalCents)}</span> · Vista previa de impresión
              </p>
            </div>
            <button
              type="button"
              onClick={() => ref.current?.close()}
              aria-label="Cerrar"
              className="inline-flex size-8 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto bg-muted px-4 py-6">
            <div
              className="mx-auto drop-shadow-lg print:filter-none"
              style={{ maxWidth: `${ticketContentWidthMm(widthMm)}mm` }}
            >
              <PrintableTicket order={order} customer={customer} widthMm={widthMm} />
              <div className="ticket-edge" aria-hidden />
            </div>
          </div>

          <div className="flex shrink-0 flex-col gap-2 border-t px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
            <Button
              variant="outline"
              className="w-full rounded-xl"
              disabled={copying}
              aria-live="polite"
              onClick={() => copyTicket("hex")}
            >
              <Copy aria-hidden /> {copyLabel("hex", "Copiar HEX")}
            </Button>
            <Button
              variant="outline"
              className="w-full rounded-xl"
              disabled={copying}
              aria-live="polite"
              onClick={() => copyTicket("hybrid")}
            >
              <Copy aria-hidden /> {copyLabel("hybrid", "Copiar híbrido")}
            </Button>
            <p className="text-xs text-muted-foreground">Copiar híbrido se imprime como HEX.</p>
            <Button className="w-full rounded-xl" onClick={printTicket}>
              <Printer aria-hidden /> Imprimir ticket
            </Button>
            {copyError ? (
              <p className="text-xs text-destructive" role="alert">
                {copyError}
              </p>
            ) : null}
            <Button variant="outline" className="w-full rounded-xl" onClick={() => ref.current?.close()}>
              Nueva venta
            </Button>
          </div>
        </div>
      )}
    </dialog>
  );
}
