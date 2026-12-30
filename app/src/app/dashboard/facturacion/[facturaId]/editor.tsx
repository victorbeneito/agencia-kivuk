"use client";

import { useEffect, useState, useTransition } from "react";
import { CheckCircle2, Pencil, Plus, Trash2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  euros,
  FORMAS_PAGO,
  importeLinea,
  num,
  porcentaje,
  type Factura,
  type LineaFactura,
} from "@/lib/facturacion";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { actualizarFactura, actualizarLinea, anadirLinea, borrarLinea } from "../acciones";

/**
 * Edición de un borrador.
 *
 * Solo aparece mientras la factura es borrador: en cuanto se emite, el
 * documento se congela y esta pantalla se sustituye por la vista de lectura. La
 * comprobación de verdad está en las server actions, esto es únicamente no
 * enseñar campos que no se van a poder guardar.
 */
const claseSelect =
  "border-input h-9 w-full rounded-md border bg-transparent px-3 text-sm shadow-xs";

export function EditorFactura({
  factura,
  lineas,
}: {
  factura: Factura;
  lineas: LineaFactura[];
}) {
  const [pendiente, empezar] = useTransition();
  const [editando, setEditando] = useState<string | null>(null);
  const [aviso, setAviso] = useState<{ ok: boolean; mensaje: string } | null>(null);
  const [guardando, guardar] = useTransition();

  // El «guardado» se va solo a los pocos segundos; un error se queda hasta el
  // siguiente intento, que es cuando deja de importar.
  useEffect(() => {
    if (!aviso?.ok) return;
    const t = setTimeout(() => setAviso(null), 4000);
    return () => clearTimeout(t);
  }, [aviso]);

  return (
    <div className="flex flex-col gap-6">
      <form
        // La clave cambia con cada guardado (`updated_at`), y el formulario se
        // vuelve a montar con lo que ha quedado guardado. Sin ella, React 19
        // restablece el formulario al terminar la acción con los valores con
        // los que se pintó la primera vez: el desplegable de forma de pago
        // volvía a «Domiciliación» aunque en la base ya ponía «Transferencia».
        key={factura.updated_at ?? factura.id}
        action={(formData) =>
          guardar(async () => {
            setAviso(await actualizarFactura(formData));
          })
        }
        className="flex flex-col gap-4 rounded-xl border bg-card p-4"
      >
        <input type="hidden" name="id" value={factura.id} />

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="fecha_emision">Fecha de emisión</Label>
            <Input
              id="fecha_emision"
              name="fecha_emision"
              type="date"
              defaultValue={factura.fecha_emision?.slice(0, 10)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="fecha_vencimiento">Vencimiento</Label>
            <Input
              id="fecha_vencimiento"
              name="fecha_vencimiento"
              type="date"
              defaultValue={factura.fecha_vencimiento?.slice(0, 10) ?? ""}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="periodo_inicio">Periodo desde</Label>
            <Input
              id="periodo_inicio"
              name="periodo_inicio"
              type="date"
              defaultValue={factura.periodo_inicio?.slice(0, 10) ?? ""}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="periodo_fin">Periodo hasta</Label>
            <Input
              id="periodo_fin"
              name="periodo_fin"
              type="date"
              defaultValue={factura.periodo_fin?.slice(0, 10) ?? ""}
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="concepto">Concepto</Label>
          <Input
            id="concepto"
            name="concepto"
            defaultValue={factura.concepto}
            placeholder="Servicios de septiembre de 2026"
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="iva_pct">IVA (%)</Label>
            <Input
              id="iva_pct"
              name="iva_pct"
              type="number"
              step="0.01"
              min="0"
              defaultValue={num(factura.iva_pct)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="irpf_pct">Retención IRPF (%)</Label>
            <Input
              id="irpf_pct"
              name="irpf_pct"
              type="number"
              step="0.01"
              min="0"
              defaultValue={num(factura.irpf_pct)}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="forma_pago">Forma de pago</Label>
            <select
              id="forma_pago"
              name="forma_pago"
              defaultValue={factura.forma_pago}
              className={claseSelect}
            >
              {FORMAS_PAGO.map((f) => (
                <option key={f.valor} value={f.valor}>
                  {f.etiqueta}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="enlace_pago">Enlace de pago (opcional)</Label>
            <Input
              id="enlace_pago"
              name="enlace_pago"
              defaultValue={factura.enlace_pago ?? ""}
              placeholder="https://buy.stripe.com/…"
            />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Label htmlFor="notas">Notas (salen en la factura)</Label>
          <Textarea
            id="notas"
            name="notas"
            rows={2}
            defaultValue={factura.notas}
            placeholder="Gracias por confiar en nosotros. Pago a 15 días."
          />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className="w-fit" disabled={guardando}>
            {guardando ? "Guardando…" : "Guardar cambios"}
          </Button>
          {aviso && (
            <p
              role="status"
              className={`flex items-center gap-1.5 text-sm ${
                aviso.ok ? "text-emerald-700" : "text-destructive"
              }`}
            >
              {aviso.ok && <CheckCircle2 className="size-4" />}
              {aviso.mensaje}
            </p>
          )}
        </div>
      </form>

      <div className="rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Concepto</TableHead>
              <TableHead className="text-right">Cant.</TableHead>
              <TableHead className="text-right">Precio</TableHead>
              <TableHead className="text-right">Dto.</TableHead>
              <TableHead className="text-right">Importe</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {lineas.map((l) =>
              editando === l.id ? (
                <TableRow key={l.id}>
                  <TableCell colSpan={6} className="whitespace-normal">
                    <EditarLinea
                      facturaId={factura.id}
                      linea={l}
                      alTerminar={() => setEditando(null)}
                    />
                  </TableCell>
                </TableRow>
              ) : (
                <TableRow key={l.id}>
                  <TableCell className="whitespace-normal">
                    <span className="font-medium">{l.concepto}</span>
                    {l.descripcion && (
                      <span className="block text-xs text-muted-foreground">
                        {l.descripcion}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {num(l.cantidad)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {euros(num(l.precio))}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {num(l.descuento_pct) > 0 ? porcentaje(l.descuento_pct) : ""}
                  </TableCell>
                  <TableCell className="text-right font-medium tabular-nums">
                    {euros(importeLinea(l))}
                  </TableCell>
                  <TableCell className="w-20">
                    <div className="flex justify-end gap-1">
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Editar línea"
                        disabled={pendiente}
                        onClick={() => setEditando(l.id!)}
                      >
                        <Pencil />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Quitar línea"
                        disabled={pendiente}
                        onClick={() => empezar(() => borrarLinea(factura.id, l.id!))}
                      >
                        <Trash2 className="text-destructive" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )
            )}
            {lineas.length === 0 && (
              <TableRow>
                <TableCell colSpan={6} className="text-muted-foreground">
                  Sin líneas todavía. Una factura sin líneas no se puede emitir.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>

        <form
          action={anadirLinea}
          className="flex flex-wrap items-end gap-3 border-t p-4"
        >
          <input type="hidden" name="invoice_id" value={factura.id} />

          <div className="flex min-w-[220px] flex-1 flex-col gap-2">
            <Label htmlFor="concepto-linea">Nueva línea</Label>
            <Input
              id="concepto-linea"
              name="concepto"
              required
              placeholder="Campaña de septiembre"
            />
          </div>
          <div className="flex min-w-[200px] flex-1 flex-col gap-2">
            <Label htmlFor="descripcion-linea">Detalle (opcional)</Label>
            <Input
              id="descripcion-linea"
              name="descripcion"
              placeholder="12 piezas y 4 reels"
            />
          </div>
          <div className="flex w-20 flex-col gap-2">
            <Label htmlFor="cantidad-linea">Cant.</Label>
            <Input
              id="cantidad-linea"
              name="cantidad"
              type="number"
              step="0.01"
              defaultValue={1}
            />
          </div>
          <div className="flex w-28 flex-col gap-2">
            <Label htmlFor="precio-linea">Precio (€)</Label>
            <Input
              id="precio-linea"
              name="precio"
              type="number"
              step="0.01"
              defaultValue={0}
            />
          </div>
          <div className="flex w-20 flex-col gap-2">
            <Label htmlFor="descuento-linea">Dto. %</Label>
            <Input
              id="descuento-linea"
              name="descuento_pct"
              type="number"
              step="0.01"
              min="0"
              max="100"
              defaultValue={0}
            />
          </div>
          <Button type="submit" variant="outline">
            <Plus className="size-4" />
            Añadir
          </Button>
        </form>
      </div>
    </div>
  );
}

/** Una línea del borrador en modo edición, en su propia fila de la tabla. */
function EditarLinea({
  facturaId,
  linea: l,
  alTerminar,
}: {
  facturaId: string;
  linea: LineaFactura;
  alTerminar: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const id = (campo: string) => `${campo}-${l.id}`;

  return (
    <form
      action={async (formData) => {
        try {
          await actualizarLinea(formData);
          alTerminar();
        } catch (e) {
          setError(e instanceof Error ? e.message : "No se pudo guardar.");
        }
      }}
      className="flex flex-col gap-3 py-2"
    >
      <input type="hidden" name="invoice_id" value={facturaId} />
      <input type="hidden" name="id" value={l.id} />

      <div className="flex flex-col gap-2">
        <Label htmlFor={id("concepto")}>Concepto</Label>
        <Input id={id("concepto")} name="concepto" defaultValue={l.concepto} required />
      </div>

      <div className="flex flex-col gap-2">
        <Label htmlFor={id("descripcion")}>Detalle (opcional)</Label>
        <Textarea
          id={id("descripcion")}
          name="descripcion"
          rows={3}
          defaultValue={l.descripcion ?? ""}
        />
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <div className="flex w-24 flex-col gap-2">
          <Label htmlFor={id("cantidad")}>Cant.</Label>
          <Input
            id={id("cantidad")}
            name="cantidad"
            type="number"
            step="0.01"
            defaultValue={num(l.cantidad)}
          />
        </div>
        <div className="flex w-32 flex-col gap-2">
          <Label htmlFor={id("precio")}>Precio (€)</Label>
          <Input
            id={id("precio")}
            name="precio"
            type="number"
            step="0.01"
            defaultValue={num(l.precio)}
          />
        </div>
        <div className="flex w-24 flex-col gap-2">
          <Label htmlFor={id("descuento")}>Dto. %</Label>
          <Input
            id={id("descuento")}
            name="descuento_pct"
            type="number"
            step="0.01"
            min="0"
            max="100"
            defaultValue={num(l.descuento_pct)}
          />
        </div>
        <div className="flex gap-2">
          <Button type="submit">Guardar línea</Button>
          <Button type="button" variant="ghost" onClick={alTerminar}>
            Cancelar
          </Button>
        </div>
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}
    </form>
  );
}
