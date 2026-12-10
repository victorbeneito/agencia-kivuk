import type { SupabaseClient } from "@supabase/supabase-js";

import {
  calcularTotales,
  DIAS_AVISO_SEPA,
  mesesDe,
  nombreDelMes,
  num,
  sumarDias,
  sumarMeses,
  type Recurrencia,
} from "@/lib/facturacion";

/**
 * La generación de los borradores del periodo, sin sesión de por medio.
 *
 * La usan dos sitios: el botón «Generar facturas del periodo» (con la sesión de
 * la agencia, que respeta la RLS) y `/api/facturacion/generar`, que llama n8n
 * cada mañana con `service_role`. Por eso recibe el cliente de Supabase en vez
 * de crearlo: así las dos vías hacen exactamente lo mismo.
 *
 * No vive en `dashboard/facturacion/acciones.ts` porque ese archivo es
 * `"use server"`: todo lo que exporta se puede invocar desde el navegador, y
 * esta función acepta un `agencyId` cualquiera.
 */

export type AjustesVencimiento = {
  dias_vencimiento?: number | null;
  iva_por_defecto?: number | null;
  irpf_por_defecto?: number | null;
};

/**
 * Cuántos días después de la emisión vence una factura nueva.
 *
 * Domiciliada, vence el primer día en que se puede cargar: los
 * `DIAS_AVISO_SEPA` de aviso previo que pacta la orden firmada. Darle 15 días
 * no tiene sentido cuando el cliente no tiene que hacer nada. Antes tampoco
 * puede ser, porque la factura diría que vence un día en que aún no se puede
 * cobrar. Con transferencia, los «Días para pagar» del cliente o, si no tiene,
 * los de la agencia.
 */
export function diasHastaVencer(
  formaPago: string,
  perfil: { dias_vencimiento?: number | null } | null,
  ajustes: { dias_vencimiento?: number | null } | null
): number {
  if (formaPago === "domiciliacion") return DIAS_AVISO_SEPA;
  return perfil?.dias_vencimiento ?? ajustes?.dias_vencimiento ?? 15;
}

/** Recalcula base, IVA, IRPF y total a partir de las líneas guardadas. Devuelve el total. */
export async function recalcularFactura(
  supabase: SupabaseClient,
  invoiceId: string
): Promise<number> {
  const [{ data: factura }, { data: lineas }] = await Promise.all([
    supabase.from("invoices").select("iva_pct, irpf_pct").eq("id", invoiceId).single(),
    supabase.from("invoice_items").select("cantidad, precio").eq("invoice_id", invoiceId),
  ]);

  if (!factura) return 0;

  const totales = calcularTotales(
    (lineas ?? []).map((l) => ({ cantidad: num(l.cantidad), precio: num(l.precio) })),
    num(factura.iva_pct),
    num(factura.irpf_pct)
  );

  await supabase
    .from("invoices")
    .update({ ...totales, updated_at: new Date().toISOString() })
    .eq("id", invoiceId);

  return totales.total;
}

export type BorradorCreado = { id: string; cliente: string; total: number };

export type ResultadoGeneracion = {
  creados: BorradorCreado[];
  /** Clientes que ya tenían factura viva para ese periodo. */
  omitidos: string[];
  /** Clientes a los que tocaba y no se les pudo crear el borrador. */
  fallidos: string[];
  sinClientes: boolean;
};

/**
 * Prepara los borradores del periodo de una agencia: una factura por cliente
 * con todo lo que le toca facturar `hoy` o antes.
 *
 * Deja borradores, no facturas emitidas. La generación es automática; darle al
 * botón de emitir, no. Entre una cosa y otra hay una persona mirando que el mes
 * es el que es y que nadie se ha dado de baja.
 *
 * La fecha del borrador es `hoy`, no la `proxima_factura` del servicio: la
 * fecha de una factura es la de su expedición, y el mes que cubre ya lo dice el
 * periodo. Por eso n8n la llama cada mañana: así sale el día que toca.
 */
export async function generarBorradoresDelPeriodo(
  supabase: SupabaseClient,
  agencyId: string,
  ajustes: AjustesVencimiento | null,
  hoy: string
): Promise<ResultadoGeneracion> {
  const resultado: ResultadoGeneracion = {
    creados: [],
    omitidos: [],
    fallidos: [],
    sinClientes: false,
  };

  const { data: clientes } = await supabase
    .from("clients")
    .select("id, name")
    .eq("agency_id", agencyId);

  if (!clientes?.length) {
    resultado.sinClientes = true;
    return resultado;
  }

  const nombreDe = (clientId: string) =>
    clientes.find((c) => c.id === clientId)?.name ?? "cliente";

  const { data: contratados } = await supabase
    .from("client_services")
    .select("id, client_id, nombre, descripcion, precio, cantidad, recurrencia, proxima_factura")
    .in(
      "client_id",
      clientes.map((c) => c.id)
    )
    .eq("estado", "activo")
    .not("proxima_factura", "is", null)
    .lte("proxima_factura", hoy);

  if (!contratados?.length) return resultado;

  const porCliente = new Map<string, typeof contratados>();
  for (const c of contratados) {
    porCliente.set(c.client_id, [...(porCliente.get(c.client_id) ?? []), c]);
  }

  for (const [clientId, servicios] of porCliente) {
    // El periodo lo marca el servicio que antes vencía: si algo lleva dos meses
    // sin facturarse, la factura cubre desde entonces.
    const inicio = servicios
      .map((s) => s.proxima_factura as string)
      .sort()[0]
      .slice(0, 10);

    // ¿Ya hay una factura viva para ese periodo? Darle dos veces al botón (o
    // que el botón y n8n coincidan el mismo día) no puede duplicar el cobro.
    const { data: yaHay } = await supabase
      .from("invoices")
      .select("id")
      .eq("client_id", clientId)
      .eq("periodo_inicio", inicio)
      .neq("estado", "anulada")
      .limit(1)
      .maybeSingle();

    if (yaHay) {
      resultado.omitidos.push(nombreDe(clientId));
      continue;
    }

    const { data: perfil } = await supabase
      .from("client_billing_profiles")
      .select("iva, irpf, dias_vencimiento, forma_pago")
      .eq("client_id", clientId)
      .maybeSingle();

    const formaPago = perfil?.forma_pago ?? "transferencia";

    const { data: factura, error } = await supabase
      .from("invoices")
      .insert({
        agency_id: agencyId,
        client_id: clientId,
        fecha_emision: hoy,
        fecha_vencimiento: sumarDias(hoy, diasHastaVencer(formaPago, perfil, ajustes)),
        periodo_inicio: inicio,
        periodo_fin: sumarDias(sumarMeses(inicio, 1), -1),
        concepto: `Servicios de ${nombreDelMes(inicio)}`,
        iva_pct: perfil?.iva ?? ajustes?.iva_por_defecto ?? 21,
        irpf_pct: perfil?.irpf ?? ajustes?.irpf_por_defecto ?? 0,
        forma_pago: formaPago,
      })
      .select("id")
      .single();

    if (error || !factura) {
      resultado.fallidos.push(nombreDe(clientId));
      continue;
    }

    await supabase.from("invoice_items").insert(
      servicios.map((s, i) => ({
        invoice_id: factura.id,
        client_service_id: s.id,
        concepto: s.nombre,
        descripcion: s.descripcion,
        cantidad: num(s.cantidad),
        precio: num(s.precio),
        posicion: i,
      }))
    );

    const total = await recalcularFactura(supabase, factura.id);

    // Y se adelanta el contador de cada servicio. Los de pago único se quedan a
    // null: ya están facturados y no vuelven.
    for (const s of servicios) {
      const meses = mesesDe(s.recurrencia as Recurrencia);
      await supabase
        .from("client_services")
        .update({
          proxima_factura: meses
            ? sumarMeses((s.proxima_factura as string).slice(0, 10), meses)
            : null,
        })
        .eq("id", s.id);
    }

    resultado.creados.push({ id: factura.id, cliente: nombreDe(clientId), total });
  }

  return resultado;
}
