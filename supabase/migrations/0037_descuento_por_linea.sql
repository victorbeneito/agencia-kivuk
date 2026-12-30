-- Descuento por línea de factura.
--
-- Caso que lo pide: un pack de más de 10 horas lleva un 15 % menos. Hasta ahora
-- la única forma era bajar el precio de la hora a mano, y entonces la factura
-- no dice que hay descuento: el cliente ve «34 €/h» en vez de «40 €/h, -15 %».
--
-- Va en la línea y no en la factura porque es como lo pide el reglamento de
-- facturación (RD 1619/2012, art. 6.1.f): el precio unitario sin impuestos y
-- «cualquier descuento o rebaja que no esté incluido en dicho precio». Y porque
-- un descuento por volumen es de un concepto, no de todo lo que se factura.
--
-- Porcentaje, no importe: es como se pacta («un 15 % por pack») y no se
-- descuadra si cambian las horas. El importe de la línea es
-- cantidad × precio × (1 − descuento / 100), redondeado a céntimos.
--
-- invoice_items ya tiene RLS (0013): la columna hereda sus políticas. Las líneas
-- que ya existen quedan a 0, que es exactamente lo que valían.

alter table invoice_items
  add column if not exists descuento_pct numeric(5,2) not null default 0;

alter table invoice_items
  drop constraint if exists invoice_items_descuento_pct_rango;

alter table invoice_items
  add constraint invoice_items_descuento_pct_rango
  check (descuento_pct >= 0 and descuento_pct <= 100);
