"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronRight, Loader2, Menu, Minus, Plus, Save, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RushRates } from "@/lib/delivery";
import { piecesInName } from "@/lib/garment-pieces";
import { createService, deleteService, fetchDeliveryRates, fetchServices, updateDeliveryRates, updateService, type ServiceInput } from "@/lib/pos-api";
import { CATEGORIES, categoriesForMenu, formatMoney, UNITS, type Category, type Service, type Unit } from "@/lib/pos-data";
import { cn } from "@/lib/utils";
import { NAME_MAX, sanitizeText } from "@/lib/validation";
import { CategoryDrawer } from "./category-drawer";
import { usePos } from "./pos-provider";

const FOCUS = "outline-none focus-visible:ring-3 focus-visible:ring-ring/30";
const INPUT =
  "h-9 w-full rounded-lg border border-input bg-background px-2.5 text-base sm:text-sm placeholder:text-muted-foreground aria-invalid:border-destructive " +
  FOCUS;
const LABEL = "font-mono text-[11px] uppercase tracking-[0.16em] text-muted-foreground";

type FormState = { name: string; category: Category; unit: Unit; price: string; pieces: number };

const PRICE_MAX_DIGITS = 5;
const PIECES_MIN = 1;
const PIECES_MAX = 20;

function servicePieces(s: Service): number {
  return s.pieces >= 1 ? s.pieces : piecesInName(s.name);
}

const toForm = (s: Service): FormState => ({
  name: s.name,
  category: s.category,
  unit: s.unit,
  price: String(Math.round(s.priceCents / 100)),
  pieces: servicePieces(s),
});

/** Pesos enteros positivos de hasta 5 cifras → centavos; null si no es válido. */
function parsePriceCents(value: string): number | null {
  if (!new RegExp(`^[0-9]{1,${PRICE_MAX_DIGITS}}$`).test(value)) return null;
  const pesos = Number(value);
  return pesos > 0 ? pesos * 100 : null;
}

const RATE_FIELDS = [
  ["extraSamePct", "Extra urgente · mismo día"],
  ["extraNextPct", "Extra urgente · día siguiente"],
  ["urgentPct", "Urgente · 2 días"],
] as const;

function parsePct(value: string): number | null {
  if (!/^\d{1,3}$/.test(value)) return null;
  const n = Number(value);
  return n <= 100 ? n : null;
}

function RushRatesCard() {
  const { withAuth, rushRates, setRushRates } = usePos();
  const [form, setForm] = useState({
    extraSamePct: String(rushRates.extraSamePct),
    extraNextPct: String(rushRates.extraNextPct),
    urgentPct: String(rushRates.urgentPct),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    withAuth(fetchDeliveryRates).then(
      (rates) => {
        if (cancelled) return;
        setRushRates(rates);
        setForm({
          extraSamePct: String(rates.extraSamePct),
          extraNextPct: String(rates.extraNextPct),
          urgentPct: String(rates.urgentPct),
        });
      },
      () => !cancelled && setError("No se pudieron leer los cargos. Aplica la migración 000011."),
    );
    return () => {
      cancelled = true;
    };
  }, [withAuth, setRushRates]);

  const save = async () => {
    const next = {} as RushRates;
    for (const [key] of RATE_FIELDS) {
      const pct = parsePct(form[key]);
      if (pct === null) {
        setError("Cada cargo es un entero de 0 a 100.");
        return;
      }
      next[key] = pct;
    }
    setBusy(true);
    setError(null);
    try {
      setRushRates(await withAuth((t) => updateDeliveryRates(t, next)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron guardar los cargos.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="grid gap-3 rounded-2xl border bg-card p-4 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <p className={`${LABEL} sm:col-span-4`}>Cargos exprés</p>
      {RATE_FIELDS.map(([key, label]) => (
        <label key={key} className="grid gap-1">
          <span className={LABEL}>{label}</span>
          <span className="relative">
            <input
              inputMode="numeric"
              value={form[key]}
              aria-label={`${label} (%)`}
              onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value.replace(/\D/g, "").slice(0, 3) }))}
              className={cn(INPUT, "pr-7 text-right font-mono")}
            />
            <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 font-mono text-sm font-bold text-foreground" aria-hidden>
              %
            </span>
          </span>
        </label>
      ))}
      <Button type="submit" className="h-9 rounded-xl" disabled={busy}>
        {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Save aria-hidden />}
        Guardar
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive sm:col-span-4">
          {error}
        </p>
      )}
    </form>
  );
}

function toInput(f: FormState): ServiceInput | string {
  const name = sanitizeText(f.name, NAME_MAX).trim().replace(/\s+/g, " ");
  if (!name) return "El nombre es obligatorio.";
  const priceCents = parsePriceCents(f.price);
  if (priceCents === null) return "Precio inválido: solo pesos enteros, de 1 a 99999.";
  if (f.pieces < PIECES_MIN || f.pieces > PIECES_MAX) return "Las piezas van de 1 a 20.";
  return { name, category: f.category, unit: f.unit, priceCents, pieces: f.pieces };
}

export function CatalogAdmin() {
  const { withAuth, setServices } = usePos();
  const [list, setList] = useState<Service[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [filter, setFilter] = useState<Category | null>(null);
  const [menu, setMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const visible = filter ? list?.filter((s) => s.category === filter) : list;
  const menuCategories = categoriesForMenu((list ?? []).map((s) => s.category));

  useEffect(() => {
    let cancelled = false;
    withAuth((t) => fetchServices(t, true)).then(
      (s) => !cancelled && setList(s),
      (e: unknown) => !cancelled && setLoadError(e instanceof Error ? e.message : "No se pudo cargar el catálogo."),
    );
    return () => {
      cancelled = true;
    };
  }, [withAuth]);

  const commit = (saved: Service) => {
    const prev = list ?? [];
    const next = prev.some((s) => s.id === saved.id) ? prev.map((s) => (s.id === saved.id ? saved : s)) : [...prev, saved];
    setList(next);
    setServices(next);
  };

  return (
    <section className="flex flex-col gap-6" aria-labelledby="catalog-title">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-muted-foreground">Administración</p>
          <h1 id="catalog-title" className="text-2xl font-semibold tracking-tight">
            Catálogo de servicios
          </h1>
        </div>
        <Button
          variant={adding ? "outline" : "default"}
          className="h-10 rounded-xl"
          onClick={() => setAdding((v) => !v)}
          aria-expanded={adding}
          disabled={!list}
        >
          {adding ? <X aria-hidden /> : <Plus aria-hidden />}
          {adding ? "Cancelar" : "Nuevo servicio"}
        </Button>
      </div>

      <RushRatesCard />

      {adding && (
        <ServiceForm
          initial={{ name: "", category: CATEGORIES[0], unit: "pza", price: "", pieces: 1 }}
          submitLabel="Crear servicio"
          onSubmit={async (input) => {
            commit(await withAuth((t) => createService(t, input)));
            setAdding(false);
          }}
        />
      )}

      {loadError ? (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      ) : !list ? (
        <div className="flex justify-center py-16">
          <Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Cargando catálogo" />
        </div>
      ) : (
        <>
          <button
            ref={menuButton}
            type="button"
            aria-expanded={menu}
            aria-controls="category-drawer"
            onClick={() => setMenu(true)}
            className={cn("flex h-12 w-full items-center gap-3 rounded-xl border bg-card px-3 text-left", FOCUS)}
          >
            <Menu className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="block font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Categoría</span>
              <span className="block truncate text-sm font-medium">{filter ?? "Todos"}</span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
          <CategoryDrawer
            open={menu}
            items={[
              { id: "", label: "Todos", count: list.length, selected: filter === null },
              ...menuCategories.map((c) => ({
                id: c,
                label: c,
                count: list.filter((s) => s.category === c).length,
                selected: filter === c,
              })),
            ]}
            onPick={(id) => {
              setFilter(id ? (id as Category) : null);
              setMenu(false);
              menuButton.current?.focus();
            }}
            onClose={() => {
              setMenu(false);
              menuButton.current?.focus();
            }}
          />
          {visible?.length === 0 && (
            <p className="rounded-xl border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
              Sin servicios en esta categoría.
            </p>
          )}
          <ul className="flex flex-col gap-2">
            {visible?.map((s) => (
              <ServiceRow
                key={s.id}
                service={s}
                onSave={async (patch) => commit(await withAuth((t) => updateService(t, s.id, patch)))}
                onDelete={async () => {
                  await withAuth((t) => deleteService(t, s.id));
                  const next = list.filter((x) => x.id !== s.id);
                  setList(next);
                  setServices(next);
                }}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function ServiceRow({
  service,
  onSave,
  onDelete,
}: {
  service: Service;
  onSave: (patch: Partial<ServiceInput & { active: boolean }>) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDelete();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo eliminar.");
      setConfirming(false);
      setBusy(false);
    }
  };

  const toggleActive = async () => {
    setBusy(true);
    setError(null);
    try {
      await onSave({ active: !service.active });
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo actualizar.");
    } finally {
      setBusy(false);
    }
  };

  const changePieces = async (next: number) => {
    if (next < PIECES_MIN || next > PIECES_MAX || next === servicePieces(service)) return;
    setBusy(true);
    setError(null);
    try {
      await onSave({ pieces: next });
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo actualizar.");
    } finally {
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <li>
        <ServiceForm
          initial={toForm(service)}
          submitLabel="Guardar cambios"
          onCancel={() => setEditing(false)}
          onSubmit={async (input) => {
            await onSave(input);
            setEditing(false);
          }}
        />
      </li>
    );
  }

  return (
    <li className={cn("flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3", !service.active && "border-dashed bg-muted/40")}>
      <span className="w-10 font-mono text-xs text-muted-foreground">{service.id}</span>
      <span className="min-w-40 flex-1 text-sm font-medium">{service.name}</span>
      <span className="w-44 text-xs leading-snug text-muted-foreground">{service.category}</span>
      <span className="w-28 text-right font-mono text-sm">
        {formatMoney(service.priceCents)}
        <span className="text-xs text-muted-foreground"> /{service.unit}</span>
      </span>
      <span className="flex items-center gap-2">
        <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-muted-foreground">Piezas</span>
        <PiecesStepper
          name={service.name}
          value={servicePieces(service)}
          disabled={busy}
          onChange={(next) => void changePieces(next)}
        />
      </span>
      <div className="ml-auto flex gap-2">
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          Editar
        </Button>
        <Button size="sm" variant={service.active ? "outline" : "default"} disabled={busy} onClick={() => void toggleActive()}>
          {service.active ? "Desactivar" : "Activar"}
        </Button>
        {confirming ? (
          <>
            <Button size="sm" className="bg-destructive text-primary-foreground hover:bg-destructive/90" disabled={busy} onClick={() => void remove()}>
              Confirmar
            </Button>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirming(false)}>
              No
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            className="text-destructive hover:text-destructive"
            disabled={busy}
            onClick={() => setConfirming(true)}
          >
            <Trash2 aria-hidden /> Eliminar
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="w-full text-xs text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

function PiecesStepper({
  name,
  value,
  disabled,
  onChange,
}: {
  name: string;
  value: number;
  disabled?: boolean;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex items-center rounded-lg border" aria-label={`Piezas de ${name}`}>
      <button
        type="button"
        disabled={disabled || value <= PIECES_MIN}
        onClick={() => onChange(value - 1)}
        aria-label={`Restar una pieza de ${name}`}
        className={cn("inline-flex size-8 items-center justify-center rounded-md hover:bg-muted disabled:opacity-40 md:size-7", FOCUS)}
      >
        <Minus className="size-3" aria-hidden />
      </button>
      <span className="w-8 text-center font-mono text-xs">{value}</span>
      <button
        type="button"
        disabled={disabled || value >= PIECES_MAX}
        onClick={() => onChange(value + 1)}
        aria-label={`Sumar una pieza de ${name}`}
        className={cn("inline-flex size-8 items-center justify-center rounded-md hover:bg-muted disabled:opacity-40 md:size-7", FOCUS)}
      >
        <Plus className="size-3" aria-hidden />
      </button>
    </div>
  );
}

function ServiceForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: FormState;
  submitLabel: string;
  onSubmit: (input: ServiceInput) => Promise<void>;
  onCancel?: () => void;
}) {
  const [form, setForm] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<FormState>) => setForm((f) => ({ ...f, ...patch }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = toInput(form);
    if (typeof input === "string") {
      setError(input);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSubmit(input);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo guardar.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form noValidate onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.2fr)_minmax(14rem,1fr)_5rem_7rem_auto]">
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Nombre</span>
          <input
            autoFocus
            maxLength={NAME_MAX}
            value={form.name}
            onChange={(e) => set({ name: sanitizeText(e.target.value, NAME_MAX) })}
            className={INPUT}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Categoría</span>
          <select value={form.category} onChange={(e) => set({ category: e.target.value as Category })} className={INPUT}>
            {CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Unidad</span>
          <select value={form.unit} onChange={(e) => set({ unit: e.target.value as Unit })} className={INPUT}>
            {UNITS.map((u) => (
              <option key={u}>{u}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className={LABEL}>Precio (MXN)</span>
          <input
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={PRICE_MAX_DIGITS}
            placeholder="180"
            value={form.price}
            onChange={(e) => set({ price: e.target.value.replace(/\D/g, "").slice(0, PRICE_MAX_DIGITS) })}
            className={cn(INPUT, "font-mono")}
          />
        </label>
        <div className="flex flex-col gap-1">
          <span className={LABEL}>Piezas</span>
          <PiecesStepper name={form.name || "el servicio"} value={form.pieces} onChange={(pieces) => set({ pieces })} />
        </div>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          <Save aria-hidden /> {submitLabel}
        </Button>
        {onCancel && (
          <Button type="button" size="sm" variant="outline" onClick={onCancel}>
            Cancelar
          </Button>
        )}
      </div>
    </form>
  );
}
