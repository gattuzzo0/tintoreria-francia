from __future__ import annotations

from datetime import date

from api.supabase_client import RpcError, call_rpc

MAX_RANGE_DAYS = 366
BRANCHES = ("Nereo Rdz.", "Sucursal móvil", "Centro")


def build_report(start: date, end: date, branch: str) -> dict:
    try:
        raw = call_rpc(
            "sales_report",
            {"p_branch": branch, "p_start": start.isoformat(), "p_end": end.isoformat()},
        )
    except RpcError as exc:
        if exc.code in ("PGRST202", "42883"):
            raise RuntimeError("Falta la función del reporte. Aplica la migración 000031.") from None
        raise
    if not isinstance(raw, dict):
        raise RuntimeError("El reporte no devolvió datos.")
    return raw
