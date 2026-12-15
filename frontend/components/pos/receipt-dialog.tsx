"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import type { Order } from "@/lib/pos-data";
import {
  applyTicketPageStyle,
  readTicketWidthMm,
  subscribeTicketWidth,
  ticketContentWidthMm,
  type TicketWidthMm,
} from "@/lib/ticket-width";
import { printMountedTicket } from "@/lib/print-ticket";
import { usePos } from "./pos-provider";
import { PrintableTicket } from "./printable-ticket";

const ticketWidthServer = () => 58 as TicketWidthMm;
// ponytail: sobrevive al doble montaje de Strict Mode. Un folio, una impresión.
const printedFolios = new Set<number>();

export function ReceiptDialog({
  order,
  onClose,
  onPhotosCleared,
}: {
  order: Order | null;
  onClose: () => void;
  onPhotosCleared?: () => void;
}) {
  const purged = useRef(false);
  const { getCustomer, clearOrderPhotos } = usePos();
  const actions = useRef({ onClose, onPhotosCleared, clearOrderPhotos });
  const widthMm = useSyncExternalStore(subscribeTicketWidth, readTicketWidthMm, ticketWidthServer);

  useEffect(() => {
    actions.current = { onClose, onPhotosCleared, clearOrderPhotos };
  }, [onClose, onPhotosCleared, clearOrderPhotos]);

  useEffect(() => {
    purged.current = false;
  }, [order?.folio]);

  useEffect(() => {
    if (!order) return;
    applyTicketPageStyle(widthMm);
  }, [order, widthMm]);

  useEffect(() => {
    if (!order || printedFolios.has(order.folio)) return;
    const folio = order.folio;
    const hasPhoto = Boolean(order.photoId || order.photoIds?.length);
    let cancel = false;

    const run = () => {
      if (cancel || printedFolios.has(folio)) return;
      if (!document.getElementById("print-ticket")) return;
      printedFolios.add(folio);
      printMountedTicket(() => {
        // ponytail: el navegador no distingue imprimir de cancelar el diálogo.
        if (hasPhoto && !purged.current) {
          purged.current = true;
          void actions.current
            .clearOrderPhotos(folio)
            .then(() => actions.current.onPhotosCleared?.())
            .catch(() => {
              purged.current = false;
            });
        }
        actions.current.onClose();
      }, () => cancel);
    };

    const frame = requestAnimationFrame(run);
    return () => {
      cancel = true;
      cancelAnimationFrame(frame);
    };
  }, [order]);

  if (!order) return null;

  return (
    <div aria-hidden className="pointer-events-none fixed top-0 -left-[10000px]" style={{ width: `${ticketContentWidthMm(widthMm)}mm` }}>
      <PrintableTicket order={order} customer={getCustomer(order.customerId)} widthMm={widthMm} />
    </div>
  );
}
