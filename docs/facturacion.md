# Facturación — cómo funciona y por qué está así

El panel ya sabía todo del trabajo que se hace para el cliente y nada del
dinero. Este módulo cierra ese hueco: datos fiscales de las dos partes, catálogo
de servicios, qué tiene contratado cada cliente, y las facturas que salen de
ahí — con su PDF y su envío por correo.

Migración: `supabase/migrations/0013_facturacion.sql`.

## Las tres decisiones que lo condicionan todo

**1. El borrador no lleva número.** En España la numeración tiene que ser
correlativa y sin huecos. Si se numerase al crear, cada borrador descartado
dejaría un agujero que hay que justificar ante Hacienda. El número se asigna al
pulsar «Emitir», y desde ese momento la factura no se edita: si está mal, se
anula y se hace otra. La anulada se queda a la vista con su número — un hueco en
la serie es peor que una factura tachada.

**2. La factura emitida guarda una copia de los datos fiscales** de emisor y
receptor (columnas `emisor` y `receptor`, jsonb). Si el cliente se muda o cambia
de razón social, sus facturas viejas siguen enseñando lo que tenían el día que
se emitieron. Son documentos, no vistas de la ficha actual.

**3. El número lo reparte la base de datos, no el código.** La función
`siguiente_numero_factura(agency_id, fecha)` hace `select ... for update` sobre
la fila de ajustes: bloquea, lee, incrementa y suelta. Dos pestañas emitiendo a
la vez no pueden llevarse el mismo número. Un «leer, sumar uno, escribir» desde
Next.js sí lo haría, y una numeración repetida es justo lo que no se perdona.
Formato: `F2026-0001` — serie, ejercicio y contador, que se reinicia solo al
cambiar de año.

## Las tablas

| Tabla | Qué guarda | Quién la ve |
| --- | --- | --- |
| `agency_billing_settings` | Datos fiscales de la agencia, IBAN, serie y contador, IVA/IRPF por defecto, texto del pie | Solo la agencia |
| `client_billing_profiles` | Datos fiscales del cliente, correo de facturación, forma de pago, excepciones de IVA/IRPF | Agencia (escribe) y cliente (lee) |
| `services` | Catálogo de la agencia: qué vende y a qué precio de tarifa | Solo la agencia |
| `client_services` | Lo que un cliente concreto tiene contratado, con su precio acordado y cuándo toca facturarlo | Agencia (escribe) y cliente (lee) |
| `invoices` | La factura: estado, fechas, tipos, totales y la copia de los datos fiscales | Agencia; el cliente ve las suyas **no** borrador |
| `invoice_items` | Las líneas | Igual que la factura |

El catálogo y lo contratado están separados a propósito: **subir la tarifa no
puede cambiar retroactivamente lo que paga quien ya firmó**. Al contratar, el
nombre y el precio se copian, y desde ahí el contrato vive por su cuenta.

Un tipo de IVA y uno de IRPF **por factura**, no por línea. Una agencia factura
servicios, todos al mismo tipo; permitir tipos mezclados complicaría la pantalla
y el PDF a cambio de un caso que aquí no se da.

**El descuento va por línea, en porcentaje** (migración `0037`,
`invoice_items.descuento_pct`). Es lo que pide el reglamento de facturación:
el precio unitario y, aparte, el descuento que no esté incluido en él. Así el
cliente ve «40 €/h, -15 %» y no un precio rebajado sin explicación. El importe
de la línea es `cantidad × precio × (1 − descuento/100)`, calculado siempre por
`importeLinea()` en `lib/facturacion.ts`. Si alguna línea lleva descuento, el PDF
y la vista enseñan la columna «Dto.» y, en los totales, la suma sin descontar y
lo descontado antes de la base. En un borrador se pone al añadir la línea o
editándola: cada línea de un borrador se puede corregir entera (concepto,
detalle, cantidad, precio y descuento) sin borrarla ni perder su posición.

## El ciclo de vida

```
borrador  ──emitir──►  emitida  ──enviar──►  enviada  ──cobrar──►  pagada
   │                      │                    │
 borrar                   └──────anular────────┘
```

- **borrador** — sin número, se edita entero. Sale de la generación del periodo
  o del botón «Factura suelta». Se puede borrar sin dejar rastro.
- **emitida** — número asignado, datos congelados. Ya no se toca.
- **enviada** — se mandó por correo con el PDF adjunto. La marca la pone el
  propio envío.
- **pagada** — con su fecha y, si se quiere, la referencia del cobro.
- **anulada** — el número se queda ocupado. Es la única forma de deshacer una
  emisión.

«Vencida» no es un estado guardado: es una factura emitida o enviada cuyo
vencimiento ya pasó. Se calcula al pintar. Guardarlo obligaría a un proceso
nocturno que repasara la tabla, y podría quedarse desfasado. Una factura con el
cargo SEPA en curso no cuenta como vencida: el cliente ya ha pagado y es el
banco el que tarda en confirmarlo.

**El vencimiento depende de la forma de pago.** Con transferencia, los «Días
para pagar» del cliente (o, si no tiene, los de la agencia). Domiciliada, vence
el primer día en que se puede cargar: los `DIAS_AVISO_SEPA` (2) de aviso previo.
Un día antes no puede ser, porque la factura diría que vence un día en que aún
no se puede cobrar.

## Facturación recurrente

Cada servicio contratado lleva una `proxima_factura`. El botón **«Generar
facturas del periodo»** busca todo lo que tenga esa fecha vencida, agrupa por
cliente, crea **un borrador por cliente** con sus líneas y adelanta el contador
según la recurrencia (mensual, trimestral, anual; los de pago único se quedan a
null porque ya están facturados).

La fecha de los borradores es **el día en que se pulsa el botón**, no la
`proxima_factura` del servicio: la fecha de una factura es la de su expedición,
y el mes que cubre ya lo dice el periodo. Para que salgan el día que toca, lo
hace n8n cada mañana (ver abajo). Un servicio
contratado se puede editar (concepto, precio, cantidad, recurrencia y próxima
factura); las facturas ya hechas no cambian porque sus líneas son copias.

Deja borradores, no facturas emitidas. **La generación es automática; darle a
emitir, no.** Entre una cosa y otra hay una persona comprobando que el mes es el
que es y que nadie se ha dado de baja. Si se pulsa dos veces el mismo día, no
duplica: antes de crear, mira si ya hay una factura viva para ese mismo periodo
y cliente.

## Generación automática

El workflow «Facturación - Programada» (`n8n/workflows/facturacion-programada.json`)
llama **cada mañana a las 7:00** a `POST /api/facturacion/generar`, con la
cabecera `x-kivuk-token` (el mismo `PANEL_WEBHOOK_TOKEN` del resto de llamadas
de n8n al panel). Corre todos los días y no solo el 3 porque cada servicio
factura el día de su `proxima_factura`: un cliente dado de alta un 15 factura
los 15.

- **La lógica es una sola**, `app/src/lib/facturacion-recurrente.ts`, que usan el
  botón (con la sesión de la agencia) y el endpoint (con `service_role`, para
  todas las agencias). No vive en `acciones.ts` porque ese archivo es
  `"use server"` y todo lo que exporta se puede llamar desde el navegador.
- **No duplica.** Si ese día ya se pulsó el botón, el periodo ya tiene factura y
  se omite. **No se pierde un día.** Si el servidor no corre, al día siguiente
  recoge todo lo que venció antes.
- **No emite.** Deja borradores y manda un correo a la agencia (al correo de sus
  datos fiscales) con la lista y un enlace a cada uno.
- **Si a un cliente no se le pudo crear el borrador**, el correo lo dice y el
  endpoint responde 500, así que la ejecución sale en rojo en n8n.

## El PDF

Se genera con `pdf-lib` (`app/src/lib/factura-pdf.ts`), dibujando el documento a
mano. Sin Puppeteer ni conversores de HTML: son binarios de cientos de megas que
en Vercel hay que empaquetar aparte y que fallan de formas raras. Son cuatro
cajas y una tabla, y así funciona igual en local, en Vercel y en el VPS sin
instalar nada. Las fuentes estándar no se incrustan; lo que pesa (unos 85 KB) es
el logo de la cabecera, el mismo `public/kivuk-logo.png` de la web. Se lee de
`public/` al generar, y si faltara la factura sale igual, sin logo.

El precio de esas fuentes es su codificación, WinAnsi (Latin-1 ampliado): los
acentos y el € entran, pero un carácter fuera de esa tabla haría reventar la
generación entera. Por eso todo el texto pasa antes por `limpiar()`, que
sustituye lo que puede y descarta lo que no.

Se sirve en `/api/facturas/[facturaId]/pdf`, **una sola ruta para la agencia y
para el cliente**: quién puede verla no lo decide el código, lo deciden las
políticas de RLS. Si la consulta no devuelve fila, es que no le corresponde.

## El envío por correo

`enviarFactura()` manda el correo por Resend **desde el panel**, no por n8n. Es
la diferencia con los avisos del cliente: allí quien escribe es su negocio con
sus credenciales, aquí quien escribe es la agencia con su dominio. La clave vive
en el entorno del panel:

```
RESEND_API_KEY=
FACTURAS_REMITENTE="Kivuk Agencia <facturacion@agenciakivuk.com>"
```

El correo lleva el importe, las fechas, el IBAN y el PDF adjunto (si la factura
va domiciliada y el cliente ha firmado, en vez del IBAN dice en qué cuenta y
desde qué día se carga: es el aviso previo del adeudo); si la factura
tiene `enlace_pago` (un Payment Link de Stripe pegado a mano), añade un botón de
pagar. Sin esas dos variables el botón avisa en pantalla en vez de fallar en
silencio.

## Qué ve el cliente

En `/panel/facturas`, solo lectura y solo las emitidas — el filtro lo hace la
RLS, no la pantalla. Puede descargar el PDF y, si la hay, seguir el URL de pago.
La sección solo aparece cuando ya tiene alguna factura: un cliente recién dado
de alta no ve una pantalla vacía.

## Lo que falta

- ~~**Cobro automático.**~~ **Hecho** (migración `0023`): domiciliación SEPA
  con Stripe como pasarela. Stripe cobra el total de la factura emitida aquí,
  sin generar facturas propias, y un webhook la marca como pagada. Todo en
  `docs/cobro-stripe.md`. Queda pendiente lanzar los cargos sin botón.
- ~~**Cron de la generación mensual.**~~ **Hecho**: ver «Generación automática».
- **Aviso de vencidas.** Un recordatorio automático al cliente a los X días de
  pasarse la fecha, y a la agencia el resumen.
- **Verifactu.** Desde 2026 el software de facturación en España tiene que
  cumplir el reglamento antifraude (registro encadenado con hash, código QR en
  la factura, envío a la AEAT). Mientras se facture a través de una gestoría que
  emita las oficiales, esto es un control interno; si se pasa a emitir de
  verdad desde aquí, hay que implementarlo antes.
