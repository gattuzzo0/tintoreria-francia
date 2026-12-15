import { applyTicketPageStyle, readTicketWidthMm } from "@/lib/ticket-width";

/** Clona el ticket ya montado en #print-ticket y abre la impresión. */
export function printMountedTicket(onDone?: () => void, isCancelled?: () => boolean): void {
  if (isCancelled?.()) return;
  const source = document.getElementById("print-ticket");
  if (!(source instanceof HTMLElement)) return;
  const pending = [...source.querySelectorAll("img")].filter((img) => !img.complete);
  if (pending.length > 0) {
    let left = pending.length;
    const next = () => {
      left -= 1;
      if (left === 0) printMountedTicket(onDone, isCancelled);
    };
    for (const img of pending) {
      img.addEventListener("load", next, { once: true });
      img.addEventListener("error", next, { once: true });
    }
    return;
  }

  applyTicketPageStyle(readTicketWidthMm());
  document.getElementById("print-ticket-root")?.remove();
  const root = document.createElement("div");
  root.id = "print-ticket-root";
  root.appendChild(source.cloneNode(true));
  document.body.appendChild(root);
  document.documentElement.classList.add("printing-ticket");

  let closed = false;
  const media = window.matchMedia("print");
  const done = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("afterprint", done);
    media.removeEventListener("change", onMedia);
    document.documentElement.classList.remove("printing-ticket");
    root.remove();
    onDone?.();
  };
  const onMedia = (event: MediaQueryListEvent) => {
    if (!event.matches) done();
  };

  window.addEventListener("afterprint", done);
  media.addEventListener("change", onMedia);
  window.print();
}
