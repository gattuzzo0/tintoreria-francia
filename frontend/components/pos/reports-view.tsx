"use client";

import { useEffect, useState } from "react";
import { Loader2, Package, Wallet, type LucideIcon } from "lucide-react";
import { formatMoney, PAYMENT_LABEL } from "@/lib/pos-data";
import { readBranch } from "@/lib/branches";
import { readReportCache, writeReportCache } from "@/lib/reports-cache";
import { fetchReport, type Report } from "@/lib/reports-api";
import { cn } from "@/lib/utils";
import { ExpensesView } from "./expenses-view";
import { InventoryView } from "./inventory-view";
import { BarList, CARD, DailyChart, Heatmap, Kpi, LABEL, SectionTitle, Stat } from "./report-charts";
import { usePos } from "./pos-provider";

type Preset = "hoy" | "7d" | "mes" | "mes-anterior" | "anual" | "custom";

const PRESETS: { id: Exclude<Preset, "custom">; label: string }[] = [
  { id: "hoy", label: "Hoy" },
  { id: "7d", label: "7 días" },
  { id: "mes", label: "Este mes" },
  { id: "mes-anterior", label: "Mes anterior" },
  { id: "anual", label: "Anual" },
];

const MAX_RANGE_DAYS = 366;

type Section = "reportes" | "gastos" | "inventario";

const SECTIONS: { id: Section; label: string; icon?: LucideIcon }[] = [
  { id: "reportes", label: "Reportes" },
  { id: "gastos", label: "Gastos", icon: Wallet },
  { id: "inventario", label: "Inventario", icon: Package },
];

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function presetRange(p: Exclude<Preset, "custom">): { start: string; end: string } {
  const today = new Date();
  const y = today.getFullYear();
  const m = today.getMonth();
  const daysAgo = (n: number) => new Date(y, m, today.getDate() - n);
  switch (p) {
    case "hoy":
      return { start: iso(today), end: iso(today) };
    case "7d":
      return { start: iso(daysAgo(6)), end: iso(today) };
    case "mes":
      return { start: iso(new Date(y, m, 1)), end: iso(today) };
    case "mes-anterior":
      return { start: iso(new Date(y, m - 1, 1)), end: iso(new Date(y, m, 0)) };
    case "anual":
      return { start: `${y}-01-01`, end: `${y}-12-31` };
  }
}

function byMonth(points: Report["daily"]): Report["daily"] {
  const months = new Map<string, { date: string; salesCents: number; orders: number }>();
  for (const point of points) {
    const key = point.date.slice(0, 7);
    const row = months.get(key) ?? { date: `${key}-01`, salesCents: 0, orders: 0 };
    row.salesCents += point.salesCents;
    row.orders += point.orders;
    months.set(key, row);
  }
  return [...months.values()];
}

function rangeError(start: string, end: string): string | null {
  if (!start || !end) return "Elige ambas fechas.";
  if (end < start) return "La fecha final debe ser igual o posterior a la inicial.";
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
  if (days > MAX_RANGE_DAYS) return `El periodo máximo es de ${MAX_RANGE_DAYS} días.`;
  return null;
}

function formatHours(h: number | null): string {
  if (h === null) return "—";
  return h < 48 ? `${h.toFixed(1)} h` : `${(h / 24).toFixed(1)} días`;
}

export function ReportsView() {
  const { withAuth } = usePos();
  const branch = readBranch();
  const [preset, setPreset] = useState<Preset>("mes");
  const [range, setRange] = useState(() => presetRange("mes"));
  const [report, setReport] = useState<Report | null>(() => {
    const initial = presetRange("mes");
    return branch ? readReportCache(branch, initial.start, initial.end) : null;
  });
  const [error, setError] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("reportes");
  const invalid = rangeError(range.start, range.end);
  const fetchKey = !branch || invalid ? "" : `${branch}:${range.start}:${range.end}`;
  const [fetchedKey, setFetchedKey] = useState(fetchKey);
  if (fetchedKey !== fetchKey) {
    setFetchedKey(fetchKey);
    setError(null);
    const hit = branch ? readReportCache(branch, range.start, range.end) : null;
    if (hit) setReport(hit);
  }

  useEffect(() => {
    if (!branch || invalid || readReportCache(branch, range.start, range.end)) return;
    let cancelled = false;
    withAuth((t) => fetchReport(t, branch, range.start, range.end)).then(
      (r) => {
        if (cancelled) return;
        writeReportCache(branch, range.start, range.end, r);
        setReport(r);
        setError(null);
      },
      (e: unknown) => !cancelled && setError(e instanceof Error ? e.message : "No se pudo generar el reporte."),
    );
    return () => {
      cancelled = true;
    };
  }, [withAuth, branch, range.start, range.end, invalid]);

  const loading =
    Boolean(branch) &&
    !invalid &&
    (!report || report.branch !== branch || report.start !== range.start || report.end !== range.end) &&
    !error;

  const choosePreset = (p: Exclude<Preset, "custom">) => {
    setPreset(p);
    setRange(presetRange(p));
    setError(null);
  };

  return (
    <section className="flex flex-col gap-6" aria-labelledby="reports-title">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted-foreground">Estadística</p>
          <h1 id="reports-title" className="text-2xl font-semibold tracking-tight">
            Reportes
          </h1>
          {branch && <p className="text-sm text-muted-foreground">{branch}</p>}
        </div>
        <div className="flex flex-1 justify-center self-center">
          <div className="flex gap-1 rounded-xl border bg-card p-1" role="group" aria-label="Sección">
            {SECTIONS.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  aria-pressed={active}
                  className={cn(
                    "inline-flex h-8 items-center gap-2 rounded-lg px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/30",
                    active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {Icon && <Icon className="size-4" aria-hidden />}
                  {item.label}
                </button>
              );
            })}
          </div>
        </div>
        {section === "reportes" && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="flex flex-wrap gap-1 rounded-xl border bg-card p-1" role="group" aria-label="Periodo">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => choosePreset(p.id)}
                aria-pressed={preset === p.id}
                className={cn(
                  "h-8 rounded-lg px-3 text-sm font-medium outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/30",
                  preset === p.id ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {p.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1">
              <span className={LABEL}>Desde</span>
              <input
                type="date"
                value={range.start}
                max={range.end || undefined}
                onChange={(e) => {
                  setPreset("custom");
                  setRange((r) => ({ ...r, start: e.target.value }));
                  setError(null);
                }}
                className="h-10 rounded-xl border border-input bg-background px-3 font-mono text-base outline-none sm:text-sm focus-visible:ring-3 focus-visible:ring-ring/30"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className={LABEL}>Hasta</span>
              <input
                type="date"
                value={range.end}
                min={range.start || undefined}
                onChange={(e) => {
                  setPreset("custom");
                  setRange((r) => ({ ...r, end: e.target.value }));
                  setError(null);
                }}
                className="h-10 rounded-xl border border-input bg-background px-3 font-mono text-base outline-none sm:text-sm focus-visible:ring-3 focus-visible:ring-ring/30"
              />
            </label>
          </div>
        </div>
        )}
      </div>

      {section === "gastos" ? (
        <ExpensesView />
      ) : section === "inventario" ? (
        <InventoryView />
      ) : invalid || error ? (
        <p role="alert" className="text-sm text-destructive">
          {invalid ?? error}
        </p>
      ) : loading || !report ? (
        <div className="flex justify-center py-24">
          <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Generando reporte" />
        </div>
      ) : (
        <ReportBody report={report} monthly={preset === "anual"} />
      )}
    </section>
  );
}

function ReportBody({ report: r, monthly }: { report: Report; monthly: boolean }) {
  const { summary: s, previous: p } = r;
  const totalPayments = r.payments.reduce((n, x) => n + x.salesCents, 0);
  const totalCustomers = r.customers.newCount + r.customers.returningCount;

  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Kpi label="Ventas" value={formatMoney(s.salesCents)} current={s.salesCents} previous={p.salesCents} />
        <Kpi label="Órdenes" value={String(s.orders)} current={s.orders} previous={p.orders} />
        <Kpi label="Ticket promedio" value={formatMoney(s.avgTicketCents)} current={s.avgTicketCents} previous={p.avgTicketCents} />
        <Kpi label="Prendas recibidas" value={String(s.pieces)} current={s.pieces} previous={p.pieces} />
        <Kpi label="Órdenes exprés" value={`${s.expressPct.toFixed(1)}%`} current={s.expressPct} previous={p.expressPct} />
      </div>

      <section className={CARD} aria-labelledby="rep-daily">
        <SectionTitle id="rep-daily" eyebrow="Tendencia" title={monthly ? "Ventas por mes" : "Ventas por día"} />
        <DailyChart points={monthly ? byMonth(r.daily) : r.daily} monthly={monthly} />
      </section>

      <section className={CARD} aria-labelledby="rep-pending">
        <SectionTitle id="rep-pending" eyebrow="Hoy en tienda" title="Pendientes" />
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[16rem_1fr_1.4fr]">
          <div className="flex flex-col gap-4">
            <Stat
              label="Por cobrar"
              value={formatMoney(r.pending.receivableCents)}
              hint={`${r.pending.receivableOrders} órdenes con pago al recoger`}
            />
            <Stat label="Listas sin recoger" value={`${r.pending.readyOrders} órdenes`} hint={`${r.pending.readyPieces} prendas`} />
          </div>
          <div>
            <p className={cn(LABEL, "mb-3")}>Antigüedad de lo listo</p>
            <BarList
              rows={r.pending.aging.map((a) => ({
                key: a.label,
                label: a.label,
                value: a.orders,
                display: `${a.orders}`,
                hint: `${a.pieces} prendas`,
              }))}
            />
          </div>
          <div>
            <p className={cn(LABEL, "mb-3")}>Más tiempo esperando</p>
            {r.pending.oldestReady.length === 0 ? (
              <p className="text-sm text-muted-foreground">No hay órdenes listas pendientes.</p>
            ) : (
              <ul className="divide-y text-sm">
                {r.pending.oldestReady.map((o) => (
                  <li key={o.folio} className="flex items-center gap-3 py-2">
                    <span className="font-mono">#{o.folio}</span>
                    <span className="min-w-0 flex-1 truncate">{o.customerName}</span>
                    <span className={cn("font-mono text-xs", o.days > 30 ? "text-destructive" : "text-muted-foreground")}>
                      {o.days} d
                    </span>
                    <span className="w-24 text-right font-mono">{formatMoney(o.totalCents)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <section className={CARD} aria-labelledby="rep-services">
          <SectionTitle id="rep-services" eyebrow="Sin cargo exprés" title="Servicios más vendidos" />
          <BarList
            rows={r.services.slice(0, 10).map((x) => ({
              key: `${x.serviceId}:${x.pressOnly ? "press" : "full"}`,
              label: x.name,
              value: x.revenueCents,
              display: formatMoney(x.revenueCents),
              hint: `× ${x.qty}`,
            }))}
          />
        </section>
        <div className="flex flex-col gap-6">
          <section className={CARD} aria-labelledby="rep-categories">
            <SectionTitle id="rep-categories" eyebrow="Mezcla" title="Ventas por categoría" />
            <BarList
              rows={r.categories.map((c) => ({
                key: c.category,
                label: c.category,
                value: c.revenueCents,
                display: formatMoney(c.revenueCents),
                hint: `× ${c.qty}`,
              }))}
            />
          </section>
          <section className={CARD} aria-labelledby="rep-payments">
            <SectionTitle id="rep-payments" eyebrow="Cobro" title="Métodos de pago" />
            <BarList
              rows={r.payments.map((x) => ({
                key: x.method,
                label: PAYMENT_LABEL[x.method],
                value: x.salesCents,
                display: formatMoney(x.salesCents),
                hint: totalPayments ? `${Math.round((x.salesCents / totalPayments) * 100)}% · ${x.orders} órd.` : undefined,
              }))}
            />
          </section>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
        <section className={CARD} aria-labelledby="rep-customers">
          <SectionTitle id="rep-customers" eyebrow="Clientes" title="Nuevos y recurrentes" />
          <div className="mb-5 grid grid-cols-2 gap-4">
            <Stat
              label="Nuevos"
              value={String(r.customers.newCount)}
              hint={totalCustomers ? `${Math.round((r.customers.newCount / totalCustomers) * 100)}%` : undefined}
            />
            <Stat
              label="Recurrentes"
              value={String(r.customers.returningCount)}
              hint={totalCustomers ? `${Math.round((r.customers.returningCount / totalCustomers) * 100)}%` : undefined}
            />
          </div>
          <p className={cn(LABEL, "mb-3")}>Los que más compran</p>
          {r.customers.top.length === 0 ? (
            <p className="text-sm text-muted-foreground">Sin datos en el periodo.</p>
          ) : (
            <ol className="divide-y text-sm">
              {r.customers.top.map((c, i) => (
                <li key={c.customerId} className="flex items-center gap-3 py-2">
                  <span className="w-5 font-mono text-xs text-muted-foreground">{i + 1}</span>
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  <span className="font-mono text-xs text-muted-foreground">{c.orders} órd.</span>
                  <span className="w-24 text-right font-mono">{formatMoney(c.salesCents)}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
        <section className={CARD} aria-labelledby="rep-peak">
          <SectionTitle id="rep-peak" eyebrow="Para planear personal" title="Horas y días pico de recepción" />
          <Heatmap cells={r.peak} />
        </section>
      </div>

      <section className={CARD} aria-labelledby="rep-cycle">
        <SectionTitle id="rep-cycle" eyebrow="Operación" title="Tiempo de proceso" />
        {!r.cycle.available ? (
          <p className="text-sm text-muted-foreground">
            Disponible al aplicar la actualización de base de datos (historial de estados).
          </p>
        ) : r.cycle.measured === 0 ? (
          <p className="text-sm text-muted-foreground">Aún no hay órdenes del periodo marcadas como listas.</p>
        ) : (
          <div className="grid gap-6 sm:grid-cols-4">
            <Stat label="Recibido → listo" value={formatHours(r.cycle.readyHoursAvg)} hint="promedio" />
            <Stat label="Listo → entregado" value={formatHours(r.cycle.pickupHoursAvg)} hint="promedio" />
            <Stat
              label="A tiempo"
              value={r.cycle.onTimePct === null ? "—" : `${r.cycle.onTimePct.toFixed(1)}%`}
              hint="listas dentro de la fecha prometida"
            />
            <Stat label="Medidas" value={String(r.cycle.measured)} hint="órdenes del periodo" />
          </div>
        )}
      </section>
    </div>
  );
}
