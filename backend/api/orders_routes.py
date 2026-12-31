from __future__ import annotations

import asyncio
import logging
import unicodedata
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, status
from postgrest.exceptions import APIError
from pydantic import BaseModel, ConfigDict, Field, field_validator

from api.deps import require_accounting, require_pos_staff, require_staff_writer
from api.invoice_file_routes import invoice_file_router
from api.order_photo_routes import attach_order_photo, order_photo_router, prepare_order_photo, purge_order_photos
from api.supabase_client import RpcError, call_rpc, get_supabase
from api.validation import NOTES_MAX, delivery_patch, invoice_on_create, sanitize_text

logger = logging.getLogger(__name__)
orders_router = APIRouter()
orders_router.include_router(order_photo_router)
orders_router.include_router(invoice_file_router)

PaymentMethod = Literal["efectivo", "tarjeta", "transferencia", "pendiente"]
OrderStatus = Literal["recibido", "proceso", "listo", "entregado"]
NEXT_STATUS: dict[str, str] = {"recibido": "proceso", "proceso": "listo", "listo": "entregado"}
MAX_LINES = 50
ORDERS_LIMIT = 500
PAGE_SIZE = 6
_DELIVERED = "folio, customer_id, payment_method, wants_invoice, total_cents, status_updated_at, branch"
_DELIVERED_PLAIN = "folio, customer_id, payment_method, total_cents, status_updated_at, branch"
GARMENT_COLORS = frozenset(
    {"rojo", "amarillo", "verde", "azul", "azul_claro", "morado", "rosa", "naranja", "cafe", "negro", "blanco"}
)
FILLINGS = frozenset({"medio", "abundante", "maxi"})
LENGTHS = frozenset({"tres_cuartos", "mediapierna", "largo", "extra"})
PATTERNS = frozenset({"rayas", "cuadros", "ninguno"})
Branch = Literal["Nereo Rdz.", "Sucursal móvil", "Centro"]

_SELECT_PLAIN = (
    "folio, customer_id, express, delivery_date, delivery_hour, payment_method, wants_invoice, status, notes, branch, created_at, status_updated_at, "
    "base_cents, surcharge_cents, surcharge_pct, subtotal_cents, tax_cents, total_cents, "
    "order_lines(service_id, name, unit, unit_price_cents, qty, pieces, color, fill, length, pattern, press_only), "
    "order_notes(id, body, created_at)"
)
_SELECT = _SELECT_PLAIN + ", order_photos(id, created_at)"


class OrderLineIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    service_id: str = Field(alias="serviceId", min_length=1, max_length=20)
    qty: int = Field(ge=1, le=999)
    color: str = Field(default="", max_length=20)
    fill: str = Field(default="", max_length=20)
    length: str = Field(default="", max_length=20)
    pattern: str = Field(default="", max_length=20)
    press_only: bool = Field(default=False, alias="pressOnly")

    @field_validator("color")
    @classmethod
    def color_ok(cls, v: str) -> str:
        if v and v not in GARMENT_COLORS:
            raise ValueError("Color inválido")
        return v

    @field_validator("fill")
    @classmethod
    def fill_ok(cls, v: str) -> str:
        if v and v not in FILLINGS:
            raise ValueError("Tipo de relleno inválido")
        return v

    @field_validator("length")
    @classmethod
    def length_ok(cls, v: str) -> str:
        if v and v not in LENGTHS:
            raise ValueError("Largo inválido")
        return v

    @field_validator("pattern")
    @classmethod
    def pattern_ok(cls, v: str) -> str:
        if v and v not in PATTERNS:
            raise ValueError("Elige rayas, cuadros o ninguno")
        return v


class OrderCreate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    customer_id: str = Field(alias="customerId", min_length=1, max_length=64)
    express: bool = False
    # Rango (CDMX) lo valida create_order. Domingo se recorre al lunes.
    delivery_date: date = Field(alias="deliveryDate")
    delivery_hour: int | None = Field(default=None, alias="deliveryHour")
    payment: PaymentMethod
    branch: Branch
    notes: str = Field(default="", max_length=2000)
    photo_id: str | None = Field(default=None, alias="photoId")
    wants_invoice: bool = Field(default=False, alias="wantsInvoice")
    lines: list[OrderLineIn] = Field(min_length=1, max_length=MAX_LINES)

    @field_validator("payment")
    @classmethod
    def payment_ok(cls, v: str) -> str:
        if v == "transferencia":
            raise ValueError("Elige efectivo, tarjeta o al recoger.")
        return v

    @field_validator("delivery_hour")
    @classmethod
    def hour_ok(cls, v: int | None) -> int | None:
        if v is None:
            return None
        if v < 9 or v > 19:
            raise ValueError("La hora de entrega es de 9:00 a 19:00")
        return v

    @field_validator("notes")
    @classmethod
    def clean_notes(cls, v: str) -> str:
        return sanitize_text(v, NOTES_MAX).strip()

    @field_validator("photo_id")
    @classmethod
    def photo_ok(cls, v: str | None) -> str | None:
        if not v:
            return None
        try:
            return str(uuid.UUID(v))
        except ValueError:
            raise ValueError("Foto inválida") from None

    @field_validator("lines")
    @classmethod
    def unique_services(cls, v: list[OrderLineIn]) -> list[OrderLineIn]:
        if len({(line.service_id, line.color, line.fill, line.length, line.pattern, line.press_only) for line in v}) != len(v):
            raise ValueError("Cada servicio, color, relleno, largo, diseño y planchado debe aparecer una sola vez")
        return v


class StatusUpdate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    status: OrderStatus
    payment: PaymentMethod | None = None
    wants_invoice: bool = Field(default=False, alias="wantsInvoice")


class NoteCreate(BaseModel):
    body: str = Field(max_length=2000)

    @field_validator("body")
    @classmethod
    def clean_body(cls, v: str) -> str:
        v = sanitize_text(v, NOTES_MAX).strip()
        if not v:
            raise ValueError("La nota no puede estar vacía")
        return v


class OrderNoteOut(BaseModel):
    id: int
    body: str
    createdAt: str


class AttachPhoto(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    photo_id: str = Field(alias="photoId")

    @field_validator("photo_id")
    @classmethod
    def photo_ok(cls, value: str) -> str:
        try:
            return str(uuid.UUID(value))
        except ValueError:
            raise ValueError("Foto inválida") from None


class OrderLineOut(BaseModel):
    serviceId: str
    name: str
    unit: str
    unitPriceCents: int
    qty: int
    pieces: int | None = None
    color: str = ""
    fill: str = ""
    length: str = ""
    pattern: str = ""
    pressOnly: bool = False


class DeliveredOut(BaseModel):
    folio: int
    customerId: str
    payment: PaymentMethod
    wantsInvoice: bool = False
    totalCents: int
    statusUpdatedAt: str
    branch: Branch | None = None
    refunded: bool = False


class RefundMark(BaseModel):
    originalPayment: Literal["efectivo", "tarjeta"]
    recharged: bool


class OrderOut(BaseModel):
    folio: int
    customerId: str
    lines: list[OrderLineOut]
    express: bool
    deliveryDate: str
    deliveryHour: int | None = None
    payment: PaymentMethod
    wantsInvoice: bool = False
    branch: Branch | None
    status: OrderStatus
    notes: str
    photoId: str | None = None
    photoIds: list[str] = []
    staffNotes: list[OrderNoteOut]
    createdAt: str
    statusUpdatedAt: str
    baseCents: int
    surchargeCents: int
    surchargePct: int | None = None
    subtotalCents: int
    taxCents: int
    totalCents: int
    refund: RefundMark | None = None


class OrderPageOut(BaseModel):
    orders: list[OrderOut] = []
    delivered: list[DeliveredOut] = []
    hasMore: bool


class OrderSummaryOut(BaseModel):
    recibido: int
    proceso: int
    listo: int
    entregado: int
    receivableCents: int
    nextFolio: int
    incompleteInvoices: int


class InvoiceGapOut(BaseModel):
    incompleteInvoices: int


class CustomerStatOut(BaseModel):
    customerId: str
    orders: int
    active: int
    spentCents: int


class InvoiceOrderOut(BaseModel):
    folio: int
    customerName: str
    phone: str
    rfc: str | None = None
    legalName: str | None = None
    fiscalZip: str | None = None
    taxRegime: str | None = None
    cfdiUse: str | None = None
    status: OrderStatus
    payment: PaymentMethod
    subtotalCents: int
    taxCents: int
    surchargeCents: int
    totalCents: int
    hasInvoicePdf: bool = False
    hasInvoiceXml: bool = False
    branch: str | None = None
    createdAt: str


def _refund_mark(raw: dict | None) -> RefundMark | None:
    if not raw:
        return None
    payment = raw.get("original_payment")
    if payment not in ("efectivo", "tarjeta"):
        return None
    return RefundMark(originalPayment=payment, recharged=raw.get("recharged_at") is not None)


def _attach_refunds(rows: list[dict]) -> None:
    folios = [int(row["folio"]) for row in rows]
    if not folios:
        return
    try:
        res = (
            get_supabase()
            .table("refunds")
            .select("folio, original_payment, recharged_at")
            .in_("folio", folios)
            .execute()
        )
    except APIError as exc:
        if exc.code in ("42P01", "PGRST205"):
            return
        logger.exception("No se pudieron leer los reembolsos de la página")
        return
    by_folio = {int(item["folio"]): item for item in res.data or []}
    for row in rows:
        hit = by_folio.get(int(row["folio"]))
        if hit:
            row["refund_mark"] = hit


def _iso(value) -> str:
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


def _photo_ids(row: dict) -> list[str]:
    photos = sorted(
        row.get("order_photos") or [],
        key=lambda photo: (str(photo.get("created_at") or ""), str(photo.get("id") or "")),
    )
    return [str(photo["id"]) for photo in photos if photo.get("id")]


def _row_to_order_out(row: dict) -> OrderOut:
    created = row["created_at"]
    photo_ids = _photo_ids(row)
    return OrderOut(
        folio=int(row["folio"]),
        customerId=str(row["customer_id"]),
        lines=[
            OrderLineOut(
                serviceId=str(line["service_id"]),
                name=line["name"],
                unit=line["unit"],
                unitPriceCents=int(line["unit_price_cents"]),
                qty=int(line["qty"]),
                pieces=int(line["pieces"]) if line.get("pieces") is not None else None,
                color=str(line.get("color") or ""),
                fill=str(line.get("fill") or ""),
                length=str(line.get("length") or ""),
                pattern=str(line.get("pattern") or ""),
                pressOnly=bool(line.get("press_only")),
            )
            for line in row.get("order_lines") or []
        ],
        express=bool(row["express"]),
        deliveryDate=str(row["delivery_date"]),
        deliveryHour=int(row["delivery_hour"]) if row.get("delivery_hour") is not None else None,
        payment=row["payment_method"],
        wantsInvoice=bool(row.get("wants_invoice")),
        branch=row.get("branch"),
        status=row["status"],
        notes=row.get("notes") or "",
        photoId=photo_ids[0] if photo_ids else None,
        photoIds=photo_ids,
        staffNotes=[
            OrderNoteOut(id=int(n["id"]), body=n["body"], createdAt=_iso(n["created_at"]))
            for n in sorted(row.get("order_notes") or [], key=lambda n: int(n["id"]))
        ],
        createdAt=created.isoformat() if hasattr(created, "isoformat") else str(created),
        statusUpdatedAt=_iso(row["status_updated_at"]),
        baseCents=int(row["base_cents"]),
        surchargeCents=int(row["surcharge_cents"]),
        surchargePct=int(row["surcharge_pct"]) if row.get("surcharge_pct") is not None else None,
        subtotalCents=int(row["subtotal_cents"]),
        taxCents=int(row["tax_cents"]),
        totalCents=int(row["total_cents"]),
        refund=_refund_mark(row.get("refund_mark")),
    )


def _query_orders(columns: str, folio: int):
    return get_supabase().table("orders").select(columns).eq("folio", folio).limit(1).execute()


def _without_delivery_hour(columns: str) -> str:
    return columns.replace("delivery_hour, ", "")


def _without_line_pieces(columns: str) -> str:
    return columns.replace("qty, pieces, color", "qty, color")


def _without_new_columns(columns: str) -> str:
    return _without_delivery_hour(columns).replace("wants_invoice, ", "").replace(", order_photos(id, created_at)", "")


def _fetch_order(folio: int):
    try:
        return _query_orders(_SELECT, folio)
    except Exception:
        try:
            return _query_orders(_without_line_pieces(_SELECT), folio)
        except Exception:
            try:
                return _query_orders(_without_delivery_hour(_without_line_pieces(_SELECT)), folio)
            except Exception:
                logger.warning("Lectura de orden sin columnas nuevas; aplica migraciones 000007 y 000012")
                return _query_orders(_without_new_columns(_without_line_pieces(_SELECT)), folio)


def _update_status(folio: int, current: str, patch: dict):
    return get_supabase().table("orders").update(patch).eq("folio", folio).eq("status", current).execute()


def _set_wants_invoice(folio: int):
    return get_supabase().table("orders").update({"wants_invoice": True}).eq("folio", folio).execute()


def _insert_note(folio: int, body: str, staff_user_id: str):
    return (
        get_supabase()
        .table("order_notes")
        .insert({"order_folio": folio, "body": body, "staff_user_id": staff_user_id})
        .execute()
    )


def _delete_note(folio: int, note_id: int):
    return (
        get_supabase()
        .table("order_notes")
        .delete()
        .eq("id", note_id)
        .eq("order_folio", folio)
        .execute()
    )


def _clear_intake_notes(folio: int):
    return get_supabase().table("orders").update({"notes": ""}).eq("folio", folio).execute()


async def _get_order_or_404(folio: int) -> dict:
    try:
        res = await asyncio.to_thread(_fetch_order, folio)
    except Exception:
        logger.exception("Lectura de orden falló folio=%s", folio)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo leer la orden") from None
    if not res.data:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Orden no encontrada")
    row = res.data[0]
    _attach_refunds([row])
    return row


def _delivered_out(row: dict) -> DeliveredOut:
    return DeliveredOut(
        folio=int(row["folio"]),
        customerId=str(row["customer_id"]),
        payment=row["payment_method"],
        wantsInvoice=bool(row.get("wants_invoice")),
        totalCents=int(row["total_cents"]),
        statusUpdatedAt=_iso(row["status_updated_at"]),
        branch=row.get("branch"),
        refunded=row.get("refund_mark") is not None,
    )


def _branch_or_422(branch: str) -> str:
    if branch not in ("Nereo Rdz.", "Sucursal móvil", "Centro"):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Sucursal inválida")
    return branch


def order_page_folios(noted: list[int], plain: list[int], *, first: bool, page_size: int) -> tuple[list[int], bool]:
    """Notas primero, folio desc dentro de cada grupo. La primera página lleva todas las notas y un tramo sin nota."""
    chunk = plain[:page_size]
    more = len(plain) > page_size
    if not first:
        return chunk, more
    return noted + chunk, more


def _noted_folios(order_status: str, branch: str) -> set[int]:
    """Texto, foto o nota de staff. Tres lecturas chicas: un OR de embeds no entra en PostgREST."""
    found: set[int] = set()

    def collect(select: str, *, text: bool = False) -> None:
        query = (
            get_supabase()
            .table("orders")
            .select(select)
            .eq("status", order_status)
            .eq("branch", branch)
            .limit(ORDERS_LIMIT)
        )
        if text:
            query = query.neq("notes", "")
        found.update(int(row["folio"]) for row in (query.execute().data or []))

    try:
        collect("folio", text=True)
    except Exception:
        logger.warning("Listado sin columna notes")
        return found
    for embed in ("order_photos!inner(id)", "order_notes!inner(id)"):
        try:
            collect(f"folio, {embed}")
        except Exception:
            logger.warning("Listado sin %s", embed.split("!")[0])
    return found


def _plain_folios(order_status: str, branch: str, before: int | None, q: str, noted: set[int]) -> list[int]:
    """Folios sin nota, desc. Trae uno de más para saber si hay otra página."""
    if q:
        return [folio for folio in _folios_matching(order_status, branch, q, before) if folio not in noted]
    query = (
        get_supabase()
        .table("orders")
        .select("folio")
        .eq("status", order_status)
        .eq("branch", branch)
        .order("folio", desc=True)
        .limit(PAGE_SIZE + 1)
    )
    if before is not None:
        query = query.lt("folio", before)
    if noted:
        query = query.not_.in_("folio", sorted(noted))
    return [int(row["folio"]) for row in (query.execute().data or [])]


def _name_key(value: str) -> str:
    folded = unicodedata.normalize("NFD", value.casefold())
    return "".join(ch for ch in folded if unicodedata.category(ch) != "Mn")


def _folios_matching(order_status: str, branch: str, q: str, before: int | None) -> list[int]:
    """Folio por dígitos. En entregado, un texto busca el nombre del cliente."""
    by_name = bool(q) and not q.isdigit() and order_status == "entregado"
    res = (
        get_supabase()
        .table("orders")
        .select("folio, customer_id" if by_name else "folio")
        .eq("status", order_status)
        .eq("branch", branch)
        .order("folio", desc=True)
        .limit(ORDERS_LIMIT)
        .execute()
    )
    rows = res.data or []
    if by_name:
        names = _customers_by_id(sorted({str(row["customer_id"]) for row in rows}))
        needle = _name_key(q)
        folios = [
            int(row["folio"])
            for row in rows
            if needle in _name_key(str(names.get(str(row["customer_id"]), {}).get("name") or ""))
        ]
    else:
        folios = [int(row["folio"]) for row in rows]
        if q:
            folios = [folio for folio in folios if q in str(folio)]
    if before is not None:
        folios = [folio for folio in folios if folio < before]
    return folios


def _rows_for_folios(columns: str, folios: list[int]) -> list[dict]:
    if not folios:
        return []
    res = get_supabase().table("orders").select(columns).in_("folio", folios).execute()
    by_folio = {int(row["folio"]): row for row in res.data or []}
    return [by_folio[folio] for folio in folios if folio in by_folio]


def _fetch_page(order_status: str, branch: str, before: int | None, q: str) -> tuple[list[dict], bool]:
    columns = _DELIVERED if order_status == "entregado" else _SELECT
    noted = _noted_folios(order_status, branch)
    if q:
        noted = {folio for folio in noted if q in str(folio)}
    plain = _plain_folios(order_status, branch, before, q, noted)
    chosen, has_more = order_page_folios(
        sorted(noted, reverse=True),
        plain,
        first=before is None,
        page_size=PAGE_SIZE,
    )
    try:
        rows = _rows_for_folios(columns, chosen)
    except Exception:
        try:
            rows = _rows_for_folios(_without_line_pieces(columns), chosen)
        except Exception:
            try:
                rows = _rows_for_folios(_without_delivery_hour(_without_line_pieces(columns)), chosen)
            except Exception:
                logger.warning("Listado sin columnas nuevas; aplica migraciones 000007 y 000012")
                fallback = _DELIVERED_PLAIN if order_status == "entregado" else _without_new_columns(_without_line_pieces(_SELECT))
                rows = _rows_for_folios(fallback, chosen)
    _attach_refunds(rows)
    return rows, has_more


def _count_incomplete_invoices() -> int:
    """Facturas marcadas a las que les falta el PDF o el XML. Todas las sucursales."""
    try:
        res = (
            get_supabase()
            .table("orders")
            .select("folio", count="exact", head=True)
            .eq("wants_invoice", True)
            .or_("invoice_pdf_key.is.null,invoice_xml_key.is.null")
            .execute()
        )
    except APIError as exc:
        if exc.code == "42703":
            logger.warning("Conteo de facturas incompletas sin columnas; aplica la migración 000014")
            return 0
        raise
    return int(res.count or 0)


def _count_status(order_status: str, branch: str) -> int:
    res = (
        get_supabase()
        .table("orders")
        .select("folio", count="exact", head=True)
        .eq("status", order_status)
        .eq("branch", branch)
        .execute()
    )
    return int(res.count or 0)


def _fetch_summary(branch: str) -> OrderSummaryOut:
    receivable = (
        get_supabase()
        .table("orders")
        .select("total_cents")
        .eq("branch", branch)
        .eq("payment_method", "pendiente")
        .limit(ORDERS_LIMIT)
        .execute()
    )
    latest = get_supabase().table("orders").select("folio").order("folio", desc=True).limit(1).execute()
    last_folio = int(latest.data[0]["folio"]) if latest.data else 1000
    return OrderSummaryOut(
        recibido=_count_status("recibido", branch),
        proceso=_count_status("proceso", branch),
        listo=_count_status("listo", branch),
        entregado=_count_status("entregado", branch),
        receivableCents=sum(int(row["total_cents"]) for row in receivable.data or []),
        nextFolio=last_folio + 1,
        incompleteInvoices=_count_incomplete_invoices(),
    )


def _fetch_customer_stats(branch: str) -> list[CustomerStatOut]:
    res = (
        get_supabase()
        .table("orders")
        .select("customer_id, status, total_cents")
        .eq("branch", branch)
        .limit(ORDERS_LIMIT)
        .execute()
    )
    grouped: dict[str, CustomerStatOut] = {}
    for row in res.data or []:
        customer_id = str(row["customer_id"])
        stat = grouped.get(customer_id)
        if stat is None:
            stat = CustomerStatOut(customerId=customer_id, orders=0, active=0, spentCents=0)
            grouped[customer_id] = stat
        stat.orders += 1
        stat.spentCents += int(row["total_cents"])
        if row["status"] != "entregado":
            stat.active += 1
    return list(grouped.values())


class _MissingInvoiceColumn(Exception):
    def __init__(self, pending: bool = False) -> None:
        self.pending = pending


_INVOICE_SELECTS = (
    "folio, customer_id, payment_method, status, subtotal_cents, tax_cents, "
    "surcharge_cents, total_cents, branch, created_at, invoice_pdf_key, invoice_xml_key",
    "folio, customer_id, payment_method, status, subtotal_cents, tax_cents, "
    "surcharge_cents, total_cents, branch, created_at",
)


def _invoice_month_bounds(year: int, month: int) -> tuple[str, str]:
    """Mes civil en hora de la tintorería (UTC−6), no UTC."""
    start = datetime(year, month, 1, tzinfo=timezone(timedelta(hours=-6)))
    end = datetime(year + 1, 1, 1, tzinfo=start.tzinfo) if month == 12 else datetime(year, month + 1, 1, tzinfo=start.tzinfo)
    return start.isoformat(), end.isoformat()


def invoice_list_params(scope: str, pending: bool, year: int | None, month: int | None) -> str | None:
    """Detalle 422, o None si el listado de facturas es válido."""
    if scope != "month" and not pending:
        return "El año completo y todo el historial solo aplican a facturas pendientes"
    if scope == "month" and (year is None or month is None):
        return "El mes y el año son obligatorios"
    if scope == "year" and year is None:
        return "El año es obligatorio"
    return None


def invoice_created_window(scope: str, year: int | None, month: int | None) -> tuple[str, str] | None:
    """Rango de created_at en hora de la tienda. None significa sin límite de fecha."""
    if scope == "all":
        return None
    if year is None or (scope == "month" and month is None):
        raise ValueError("Rango de facturas incompleto")
    if scope == "year":
        start = datetime(year, 1, 1, tzinfo=timezone(timedelta(hours=-6)))
        end = datetime(year + 1, 1, 1, tzinfo=start.tzinfo)
        return start.isoformat(), end.isoformat()
    return _invoice_month_bounds(year, month or 1)


def _fetch_invoice_orders(year: int | None, month: int | None, scope: str, pending: bool):
    window = invoice_created_window(scope, year, month)
    selects = (_INVOICE_SELECTS[0],) if pending else _INVOICE_SELECTS
    last: APIError | None = None
    for columns in selects:
        try:
            query = get_supabase().table("orders").select(columns).eq("wants_invoice", True)
            if window is not None:
                start, end = window
                query = query.gte("created_at", start).lt("created_at", end)
            if pending:
                query = query.or_("invoice_pdf_key.is.null,invoice_xml_key.is.null")
            return query.order("folio", desc=True).limit(ORDERS_LIMIT).execute()
        except APIError as exc:
            if exc.code != "42703":
                raise
            last = exc
            logger.warning("Listado de facturas sin columnas nuevas; aplica migraciones 000012 y 000014")
    raise _MissingInvoiceColumn(pending) from last


_CUSTOMER_LOOKUPS = (
    "id, name, phone, rfc, legal_name, fiscal_zip, tax_regime, cfdi_use",
    "id, name, phone, rfc",
    "id, name, phone",
)


def _customers_by_id(ids: list[str]) -> dict[str, dict]:
    found: dict[str, dict] = {}
    selects = list(_CUSTOMER_LOOKUPS)
    for start in range(0, len(ids), 80):
        part = ids[start : start + 80]
        while selects:
            try:
                res = get_supabase().table("customers").select(selects[0]).in_("id", part).execute()
                break
            except APIError as exc:
                if exc.code != "42703" or len(selects) == 1:
                    raise
                selects.pop(0)
                logger.warning("Lectura fiscal de clientes incompleta; aplica migraciones 000012 y 000013")
        for row in res.data or []:
            found[str(row["id"])] = row
    return found


def _invoice_rows(year: int | None, month: int | None, scope: str, pending: bool) -> list[InvoiceOrderOut]:
    res = _fetch_invoice_orders(year, month, scope, pending)
    rows = res.data or []
    customers = _customers_by_id(sorted({str(row["customer_id"]) for row in rows}))
    out: list[InvoiceOrderOut] = []
    for row in rows:
        customer = customers.get(str(row["customer_id"]), {})
        out.append(
            InvoiceOrderOut(
                folio=int(row["folio"]),
                customerName=str(customer.get("name") or "Cliente no encontrado"),
                phone=str(customer.get("phone") or ""),
                rfc=customer.get("rfc") or None,
                legalName=customer.get("legal_name") or None,
                fiscalZip=customer.get("fiscal_zip") or None,
                taxRegime=customer.get("tax_regime") or None,
                cfdiUse=customer.get("cfdi_use") or None,
                status=row["status"],
                payment=row["payment_method"],
                subtotalCents=int(row["subtotal_cents"]),
                taxCents=int(row["tax_cents"]),
                surchargeCents=int(row["surcharge_cents"]),
                totalCents=int(row["total_cents"]),
                hasInvoicePdf=bool(row.get("invoice_pdf_key")),
                hasInvoiceXml=bool(row.get("invoice_xml_key")),
                branch=row.get("branch"),
                createdAt=_iso(row["created_at"]),
            )
        )
    return out


@orders_router.get("", response_model=OrderPageOut)
async def list_orders(
    order_status: OrderStatus = Query(alias="status"),
    branch: str = Query(min_length=1, max_length=40),
    before: int | None = Query(default=None, ge=1),
    q: str = Query(default="", max_length=60),
    _staff: dict = Depends(require_pos_staff),
):
    branch_name = _branch_or_422(branch)
    q = q.strip()
    if q and not q.isdigit() and order_status != "entregado":
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="La búsqueda solo acepta números")
    try:
        rows, has_more = await asyncio.to_thread(_fetch_page, order_status, branch_name, before, q)
    except Exception:
        logger.exception("list_orders falló status=%s", order_status)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudieron leer las órdenes") from None
    if order_status == "entregado":
        return OrderPageOut(delivered=[_delivered_out(row) for row in rows], hasMore=has_more)
    return OrderPageOut(orders=[_row_to_order_out(row) for row in rows], hasMore=has_more)


@orders_router.get("/summary", response_model=OrderSummaryOut)
async def order_summary(
    branch: str = Query(min_length=1, max_length=40),
    _staff: dict = Depends(require_pos_staff),
):
    branch_name = _branch_or_422(branch)
    try:
        return await asyncio.to_thread(_fetch_summary, branch_name)
    except Exception:
        logger.exception("order_summary falló")
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudieron leer las órdenes") from None


@orders_router.get("/stats", response_model=list[CustomerStatOut])
async def customer_order_stats(
    branch: str = Query(min_length=1, max_length=40),
    _staff: dict = Depends(require_pos_staff),
):
    branch_name = _branch_or_422(branch)
    try:
        return await asyncio.to_thread(_fetch_customer_stats, branch_name)
    except Exception:
        logger.exception("customer_order_stats falló")
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudieron leer las órdenes") from None


@orders_router.get("/invoices", response_model=list[InvoiceOrderOut])
async def list_invoice_orders(
    year: int | None = Query(default=None, ge=2020, le=2100),
    month: int | None = Query(default=None, ge=1, le=12),
    scope: Literal["month", "year", "all"] = Query(default="month"),
    pending: bool = Query(default=False),
    _staff: dict = Depends(require_accounting),
):
    detail = invoice_list_params(scope, pending, year, month)
    if detail:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)
    try:
        return await asyncio.to_thread(_invoice_rows, year, month, scope, pending)
    except _MissingInvoiceColumn as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=(
                "Faltan las columnas del PDF y el XML. Aplica la migración 000014 en Supabase."
                if exc.pending
                else "Falta la columna de factura. Aplica la migración 000012 en Supabase."
            ),
        ) from None
    except Exception:
        logger.exception("list_invoice_orders falló")
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="No se pudieron leer las órdenes por facturar",
        ) from None


@orders_router.get("/invoice-gap", response_model=InvoiceGapOut)
async def invoice_gap(_staff: dict = Depends(require_accounting)):
    try:
        count = await asyncio.to_thread(_count_incomplete_invoices)
    except Exception:
        logger.exception("invoice_gap falló")
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="No se pudo contar las facturas pendientes",
        ) from None
    return InvoiceGapOut(incompleteInvoices=count)


@orders_router.get("/{folio}", response_model=OrderOut)
async def get_order(folio: int, _staff: dict = Depends(require_pos_staff)):
    return _row_to_order_out(await _get_order_or_404(folio))


@orders_router.post("", response_model=OrderOut, status_code=status.HTTP_201_CREATED)
async def create_order(
    body: OrderCreate,
    staff: dict = Depends(require_staff_writer),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key", max_length=100),
):
    payload = {
        "p_staff_user_id": staff["user_id"],
        "p_customer_id": body.customer_id,
        "p_express": body.express,
        "p_payment_method": body.payment,
        "p_notes": body.notes,
        "p_lines": [
            {
                "serviceId": line.service_id,
                "qty": line.qty,
                "color": line.color,
                "fill": line.fill,
                "length": line.length,
                "pattern": line.pattern,
                "pressOnly": line.press_only,
            }
            for line in body.lines
        ],
        "p_delivery_date": body.delivery_date.isoformat(),
        "p_branch": body.branch,
        "p_idempotency_key": idempotency_key,
    }
    if body.delivery_hour is not None:
        payload["p_delivery_hour"] = body.delivery_hour
    if body.photo_id:
        try:
            await asyncio.to_thread(prepare_order_photo, body.photo_id, staff["user_id"])
        except HTTPException:
            raise
        except Exception:
            logger.exception("prepare_order_photo falló user_id=%s", staff["user_id"])
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo leer la foto") from None
    try:
        folio = await asyncio.to_thread(call_rpc, "create_order", payload)
    except RpcError as e:
        if e.code in ("22023", "22P02"):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=e.message) from None
        if e.code == "PGRST202" or "delivery_hour" in (e.message or ""):
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Falta la hora de entrega. Aplica la migración 000029 en Supabase.",
            ) from None
        if "pieces" in (e.message or "").lower():
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Falta la cantidad de piezas. Aplica la migración 000033 en Supabase.",
            ) from None
        logger.exception("create_order RPC falló user_id=%s", staff["user_id"])
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo registrar la orden") from None
    except Exception:
        logger.exception("create_order RPC falló user_id=%s", staff["user_id"])
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo registrar la orden") from None

    if invoice_on_create(body.payment, body.wants_invoice):
        try:
            await asyncio.to_thread(_set_wants_invoice, int(folio))
        except Exception:
            logger.exception("wants_invoice falló folio=%s", folio)
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="La orden se registró pero no se pudo marcar para facturar. Intenta de nuevo.",
            ) from None

    if body.photo_id:
        try:
            await asyncio.to_thread(attach_order_photo, body.photo_id, int(folio), staff["user_id"])
        except HTTPException:
            raise
        except Exception:
            logger.exception("attach_order_photo falló folio=%s", folio)
            raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="La orden se creó pero no se pudo ligar la foto") from None
    logger.info("audit order.create user_id=%s folio=%s", staff["user_id"], folio)
    return _row_to_order_out(await _get_order_or_404(int(folio)))


@orders_router.patch("/{folio}/status", response_model=OrderOut)
async def advance_order(folio: int, body: StatusUpdate, staff: dict = Depends(require_staff_writer)):
    row = await _get_order_or_404(folio)
    current = row["status"]
    if NEXT_STATUS.get(current) != body.status:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail=f"No se puede pasar de '{current}' a '{body.status}'",
        )
    try:
        patch = delivery_patch(row["payment_method"], body.status, body.payment, body.wants_invoice)
    except ValueError as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from None
    patch["status_updated_at"] = datetime.now(timezone.utc).isoformat()
    try:
        res = await asyncio.to_thread(_update_status, folio, current, patch)
    except Exception:
        logger.exception("advance_order falló folio=%s", folio)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo actualizar la orden") from None
    if not res.data:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="La orden cambió de estado; recarga e intenta de nuevo")

    logger.info("audit order.status user_id=%s folio=%s %s->%s", staff["user_id"], folio, current, body.status)
    return _row_to_order_out(await _get_order_or_404(folio))


@orders_router.post("/{folio}/notes", response_model=OrderOut, status_code=status.HTTP_201_CREATED)
async def add_order_note(folio: int, body: NoteCreate, staff: dict = Depends(require_staff_writer)):
    await _get_order_or_404(folio)
    try:
        await asyncio.to_thread(_insert_note, folio, body.body, staff["user_id"])
    except Exception:
        logger.exception("add_order_note falló folio=%s", folio)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo guardar la nota") from None

    logger.info("audit order.note user_id=%s folio=%s", staff["user_id"], folio)
    return _row_to_order_out(await _get_order_or_404(folio))


@orders_router.delete("/{folio}/notes/intake", response_model=OrderOut)
async def clear_intake_notes(folio: int, staff: dict = Depends(require_staff_writer)):
    row = await _get_order_or_404(folio)
    if not (row.get("notes") or "").strip():
        return _row_to_order_out(row)
    try:
        await asyncio.to_thread(_clear_intake_notes, folio)
    except Exception:
        logger.exception("clear_intake_notes falló folio=%s", folio)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo borrar la nota") from None
    logger.info("audit order.note.clear_intake user_id=%s folio=%s", staff["user_id"], folio)
    return _row_to_order_out(await _get_order_or_404(folio))


@orders_router.delete("/{folio}/notes/{note_id}", response_model=OrderOut)
async def delete_order_note(folio: int, note_id: int, staff: dict = Depends(require_staff_writer)):
    await _get_order_or_404(folio)
    try:
        res = await asyncio.to_thread(_delete_note, folio, note_id)
    except Exception:
        logger.exception("delete_order_note falló folio=%s note_id=%s", folio, note_id)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo borrar la nota") from None
    if not res.data:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Nota no encontrada")
    logger.info("audit order.note.delete user_id=%s folio=%s note_id=%s", staff["user_id"], folio, note_id)
    return _row_to_order_out(await _get_order_or_404(folio))


@orders_router.post("/{folio}/photos", response_model=OrderOut)
async def add_order_photo(folio: int, body: AttachPhoto, staff: dict = Depends(require_staff_writer)):
    await _get_order_or_404(folio)
    try:
        await asyncio.to_thread(attach_order_photo, body.photo_id, folio, staff["user_id"])
    except HTTPException:
        raise
    except Exception:
        logger.exception("add_order_photo falló folio=%s", folio)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo agregar la foto") from None
    logger.info("audit order.photo.attach user_id=%s folio=%s photo_id=%s", staff["user_id"], folio, body.photo_id)
    return _row_to_order_out(await _get_order_or_404(folio))


@orders_router.delete("/{folio}/photos", response_model=OrderOut)
async def clear_order_photos(folio: int, staff: dict = Depends(require_staff_writer)):
    """Tras imprimir el ticket. La foto ya no se conserva."""
    await _get_order_or_404(folio)
    try:
        removed = await asyncio.to_thread(purge_order_photos, folio)
    except Exception:
        logger.exception("purge_order_photos falló folio=%s", folio)
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No se pudo borrar la foto") from None
    logger.info("audit order.photo.purge user_id=%s folio=%s removed=%s", staff["user_id"], folio, removed)
    return _row_to_order_out(await _get_order_or_404(folio))
