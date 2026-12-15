/** whatsapp:// abre la app. 10 dígitos → 52. Sin +. ponytail: números ya internacionales se dejan como vienen. */
export function whatsappSendUrl(phone: string, text: string): string {
  const digits = phone.replace(/\D/g, "");
  const full = digits.length === 10 ? `52${digits}` : digits;
  return `whatsapp://send?phone=${full}&text=${encodeURIComponent(text)}`;
}

export function noteMessage(name: string, folio: number, note: string): string {
  const body = note.trim().replace(/[.!?]+$/, "");
  return `Hola ${name}, te escribimos de Tintorería Francia. Orden #${folio} Encontramos el siguiente detalle al recibir sus prendas: ${body}. Favor de contestar si está de acuerdo en que continuemos con el proceso de limpieza aceptando esta condición como ya existente`;
}

{
  const url = whatsappSendUrl("4441234567", "hola");
  if (url !== "whatsapp://send?phone=524441234567&text=hola") throw new Error("whatsappSendUrl");
  const note = noteMessage("Ana", 12, "  Tiene un pelo.  ");
  if (
    note !==
    "Hola Ana, te escribimos de Tintorería Francia. Orden #12 Encontramos el siguiente detalle al recibir sus prendas: Tiene un pelo. Favor de contestar si está de acuerdo en que continuemos con el proceso de limpieza aceptando esta condición como ya existente"
  ) {
    throw new Error("noteMessage");
  }
  const many = noteMessage("Genaro", 1117, "llego roto del cierre; tambien esta manchada");
  if (!many.includes("llego roto del cierre; tambien esta manchada")) throw new Error("noteMessage many");
}
