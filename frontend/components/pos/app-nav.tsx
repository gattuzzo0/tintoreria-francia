"use client";

import { useSyncExternalStore } from "react";
import Link from "next/link";
import { BarChart3, BookOpen, ClipboardList, LayoutGrid, LogOut, Receipt, ShieldCheck, Tags, Users } from "lucide-react";
import { useAuth } from "@/components/auth/auth-provider";
import { readBranch } from "@/lib/branches";
import { staffPhoneFromLoginEmail } from "@/lib/staff-login";
import { cn } from "@/lib/utils";
import { BrandMark } from "./brand-mark";
import { usePos } from "./pos-provider";

const subscribeNoop = () => () => {};
const getBranchClient = () => readBranch() ?? "";
const getBranchServer = () => "";

export type View = "venta" | "ordenes" | "clientes" | "contabilidad" | "reportes" | "catalogo" | "admins";

const ITEMS = [
  { id: "venta", label: "Venta", icon: LayoutGrid, adminOnly: false },
  { id: "ordenes", label: "Órdenes", icon: ClipboardList, adminOnly: false },
  { id: "clientes", label: "Clientes", icon: Users, adminOnly: false },
  { id: "contabilidad", label: "Contabilidad", icon: Receipt, adminOnly: false },
  { id: "reportes", label: "Reportes", icon: BarChart3, adminOnly: true },
  { id: "catalogo", label: "Catálogo", icon: Tags, adminOnly: true },
  { id: "admins", label: "Administradores", icon: ShieldCheck, adminOnly: true },
] as const;

type NavItem = (typeof ITEMS)[number];

function SectionButton({
  item,
  active,
  onNavigate,
  readyCount,
  incompleteInvoices,
  prominent,
}: {
  item: NavItem;
  active: boolean;
  onNavigate: (v: View) => void;
  readyCount: number;
  incompleteInvoices: number;
  prominent?: boolean;
}) {
  const { id, label, icon: Icon } = item;
  return (
    <button
      type="button"
      onClick={() => onNavigate(id)}
      aria-current={active ? "page" : undefined}
      className={cn(
        "inline-flex items-center justify-center font-medium transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/30",
        prominent
          ? "relative z-10 size-16 shrink-0 -translate-y-3 rounded-full bg-primary text-primary-foreground shadow-lg ring-2 ring-background"
          : "h-12 max-w-14 flex-1 gap-2 rounded-lg px-1 text-sm md:h-8 md:max-w-none md:flex-none md:px-3",
        !prominent && (active ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"),
        prominent && active && "ring-primary-foreground",
      )}
    >
      <Icon className={prominent ? "size-8" : "size-5 md:size-4"} aria-hidden />
      <span className={prominent ? "sr-only" : "hidden lg:inline"}>{label}</span>
      {!prominent && <span className="sr-only lg:hidden">{label}</span>}
      {id === "ordenes" && readyCount > 0 && (
        <span
          className={cn(
            "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px]",
            active ? "bg-background text-foreground" : "bg-primary text-primary-foreground",
          )}
        >
          {readyCount}
          <span className="sr-only"> órdenes listas</span>
        </span>
      )}
      {id === "contabilidad" && incompleteInvoices > 0 && (
        <span
          className={cn(
            "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[10px]",
            active ? "bg-background text-foreground" : "bg-primary text-primary-foreground",
          )}
        >
          {incompleteInvoices}
          <span className="sr-only">
            {incompleteInvoices === 1 ? " factura sin PDF o XML" : " facturas sin PDF o XML"}
          </span>
        </span>
      )}
    </button>
  );
}

function MobileSections({
  items,
  view,
  onNavigate,
  readyCount,
  incompleteInvoices,
}: {
  items: readonly NavItem[];
  view: View;
  onNavigate: (v: View) => void;
  readyCount: number;
  incompleteInvoices: number;
}) {
  const venta = items.find((item) => item.id === "venta");
  const rest = items.filter((item) => item.id !== "venta");
  const centerVenta = Boolean(venta && rest.length > 0);
  const mid = Math.ceil(rest.length / 2);
  const left = centerVenta ? rest.slice(0, mid) : items;
  const right = centerVenta ? rest.slice(mid) : [];
  const button = (item: NavItem, prominent = false) => (
    <SectionButton
      key={item.id}
      item={item}
      active={view === item.id}
      onNavigate={onNavigate}
      readyCount={readyCount}
      incompleteInvoices={incompleteInvoices}
      prominent={prominent}
    />
  );

  return (
    <div className="flex w-full items-end md:hidden">
      <div className="flex min-w-0 flex-1 items-center justify-end">{left.map((item) => button(item))}</div>
      {centerVenta && venta ? button(venta, true) : null}
      {right.length > 0 && (
        <div className="flex min-w-0 flex-1 items-center justify-start">{right.map((item) => button(item))}</div>
      )}
    </div>
  );
}

export function AppNav({ view, onNavigate }: { view: View; onNavigate: (v: View) => void }) {
  const { summary } = usePos();
  const { isAdmin, role, email, fullName, signOut } = useAuth();
  const branch = useSyncExternalStore(subscribeNoop, getBranchClient, getBranchServer);
  const readyCount = summary.listo;
  const incompleteInvoices = summary.incompleteInvoices;
  const sections = ITEMS.filter((item) => (role === "contador" ? item.id === "contabilidad" : isAdmin || !item.adminOnly));

  return (
    <header className="sticky top-0 z-30 border-b bg-background md:bg-background/85 md:backdrop-blur-md">
      <div className="flex h-16 items-center justify-between gap-4 px-4 lg:px-6">
        <BrandMark />
        <nav
          aria-label="Secciones"
          className="fixed inset-x-0 bottom-0 z-30 border-t bg-card p-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] md:static md:flex md:gap-1 md:rounded-xl md:border md:pb-1"
        >
          <MobileSections
            items={sections}
            view={view}
            onNavigate={onNavigate}
            readyCount={readyCount}
            incompleteInvoices={incompleteInvoices}
          />
          <div className="hidden md:contents">
            {sections.map((item) => (
              <SectionButton
                key={item.id}
                item={item}
                active={view === item.id}
                onNavigate={onNavigate}
                readyCount={readyCount}
                incompleteInvoices={incompleteInvoices}
              />
            ))}
          </div>
        </nav>
        <div className="flex items-center gap-4">
          {role !== "contador" && (
            <div className="hidden items-center gap-2 xl:flex">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-50" />
                <span className="relative inline-flex size-2 rounded-full bg-primary" />
              </span>
              <span className="font-mono text-xs uppercase tracking-[0.14em] text-muted-foreground">
                {branch ? `${branch} · Abierta` : "Caja · Abierta"}
              </span>
            </div>
          )}
          <Link
            href="/manual.html"
            title="Manual de uso"
            className="inline-flex h-11 items-center gap-2 rounded-lg px-2 text-sm text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30 md:h-8"
          >
            <BookOpen className="size-4" aria-hidden />
            <span className="hidden xl:inline">Manual</span>
            <span className="sr-only xl:hidden">Manual de uso</span>
          </Link>
          <button
            type="button"
            onClick={signOut}
            title={fullName ?? staffPhoneFromLoginEmail(email) ?? email ?? undefined}
            className="inline-flex h-11 items-center gap-2 rounded-lg px-3 text-sm md:h-8 md:px-2 text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30"
          >
            <LogOut className="size-4" aria-hidden />
            <span className="hidden md:inline">Cerrar sesión</span>
            <span className="sr-only md:hidden">Cerrar sesión</span>
          </button>
        </div>
      </div>
    </header>
  );
}
