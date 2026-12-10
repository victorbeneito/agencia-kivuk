import { NextResponse } from "next/server";

import { euros } from "@/lib/facturacion";
import { generarBorradoresDelPeriodo, type BorradorCreado } from "@/lib/facturacion-recurrente";
import { createServiceRoleClient } from "@/lib/supabase/server";
import { KIVUK } from "@/lib/web/kivuk";

/**
 * La generación de los borradores del periodo, sin nadie delante.
 *
 * La llama el workflow «Facturación - Programada» de n8n cada mañana. Hace lo
 * mismo que el botón «Generar facturas del periodo», para todas las agencias:
 * a cada servicio contratado le llega su borrador el día de su
 * `proxima_factura` (el 3 de cada mes, si se contrató un 3). Si un día no corre,
 * al siguiente lo recoge igual, porque busca todo lo que vence hoy *o antes*.
 * Y no duplica: si el botón ya lo había hecho, el periodo ya tiene factura.
 *
 * Deja borradores, no emite: emitir, enviar y cobrar siguen siendo un gesto de
 * la agencia. Por eso, si ha creado alguno, se lo dice por correo.
 *
 * Mismo secreto que el resto de llamadas de n8n al panel (`x-kivuk-token`).
 */
export const runtime = "nodejs";

/** La fecha de hoy en España, no en UTC: entre medianoche y la 1 o las 2 serían días distintos. */
function hoyEnEspana(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Madrid" }).format(new Date());
}

export async function POST(request: Request) {
  const esperado = process.env.N8N_WEBHOOK_TOKEN;
  if (!esperado || request.headers.get("x-kivuk-token") !== esperado) {
    return NextResponse.json({ ok: false, mensaje: "Petición no autorizada." }, { status: 401 });
  }

  const admin = createServiceRoleClient();
  const hoy = hoyEnEspana();

  const { data: agencias, error } = await admin.from("agencies").select("id, name");
  if (error) {
    return NextResponse.json({ ok: false, mensaje: error.message }, { status: 500 });
  }

  const resumen = [];

  for (const agencia of agencias ?? []) {
    const { data: ajustes } = await admin
      .from("agency_billing_settings")
      .select("email, dias_vencimiento, iva_por_defecto, irpf_por_defecto")
      .eq("agency_id", agencia.id)
      .maybeSingle();

    const r = await generarBorradoresDelPeriodo(admin, agencia.id, ajustes, hoy);

    let aviso: string | null = null;
    if (r.creados.length || r.fallidos.length) {
      aviso = await avisarAgencia(ajustes?.email || KIVUK.email, r.creados, r.fallidos);
    }

    resumen.push({
      agencia: agencia.name,
      creados: r.creados.map((c) => c.cliente),
      omitidos: r.omitidos,
      fallidos: r.fallidos,
      aviso,
    });
  }

  // Un borrador que no se pudo crear es un cliente que este mes no factura: que
  // la ejecución de n8n salga en rojo y no pase desapercibida.
  const hayFallos = resumen.some((a) => a.fallidos.length);
  return NextResponse.json({ ok: !hayFallos, hoy, agencias: resumen }, { status: hayFallos ? 500 : 200 });
}

/**
 * Correo a la agencia con los borradores del día. Devuelve en qué quedó, para
 * que salga en la ejecución de n8n: un correo que no llega no puede romper la
 * generación, que ya está hecha.
 */
async function avisarAgencia(
  para: string,
  creados: BorradorCreado[],
  fallidos: string[]
): Promise<string> {
  const apiKey = process.env.RESEND_API_KEY;
  const remitente = process.env.FACTURAS_REMITENTE;
  if (!apiKey || !remitente) return "sin configurar (RESEND_API_KEY / FACTURAS_REMITENTE)";

  const panel = process.env.PANEL_URL || "https://panel.agenciakivuk.com";

  const filas = creados
    .map(
      (c) =>
        `<tr><td style="padding:6px 16px 6px 0">${c.cliente}</td>` +
        `<td style="padding:6px 16px 6px 0;text-align:right">${euros(c.total)}</td>` +
        `<td style="padding:6px 0"><a href="${panel}/dashboard/facturacion/${c.id}">Revisar</a></td></tr>`
    )
    .join("");

  const html = `
    <div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#222;max-width:560px">
      ${
        creados.length
          ? `<p>Hoy toca facturar. He dejado ${creados.length === 1 ? "este borrador preparado" : `estos ${creados.length} borradores preparados`}:</p>
             <table style="border-collapse:collapse;font-size:14px">${filas}</table>
             <p>Revísalos, emítelos y envíalos. Los domiciliados se pueden cobrar dos días después de enviarlos.</p>`
          : ""
      }
      ${
        fallidos.length
          ? `<p style="color:#B45831"><strong>No se pudo preparar el borrador de: ${fallidos.join(", ")}.</strong> Pulsa «Generar facturas del periodo» en el panel o hazlo a mano.</p>`
          : ""
      }
      <p style="margin:24px 0"><a href="${panel}/dashboard/facturacion" style="background:#B45831;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;display:inline-block">Abrir facturación</a></p>
    </div>`;

  const asunto = creados.length
    ? `${creados.length === 1 ? "1 factura" : `${creados.length} facturas`} por emitir: ${creados.map((c) => c.cliente).join(", ")}`
    : "No se pudieron preparar las facturas de hoy";

  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: remitente, to: [para], subject: asunto, html }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!r.ok) return `Resend respondió ${r.status}`;
  } catch (e) {
    return `no se pudo enviar: ${e instanceof Error ? e.message : String(e)}`;
  }
  return `enviado a ${para}`;
}
