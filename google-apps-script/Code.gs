/*
INSTALACIÓN
1. Crea una hoja de cálculo en Google Sheets > Extensiones > Apps Script. Pega este archivo y guarda.
2. Configuración del proyecto (engranaje) > Propiedades de la secuencia de comandos:
   SHEETS_SECRET = la misma clave larga que pondrás en GitHub Secrets.
3. En el editor, elige la función "instalar", pulsa Ejecutar y acepta los permisos.
   Crea las pestañas y el disparador instalable de edición (no lo agregues a mano otra vez).
4. Implementar > Nueva implementación > Aplicación web. Ejecutar como: Yo. Acceso: Cualquier usuario.
5. Copia la URL que termina en /exec: va en js/config.js y en el Secret SHEETS_WEBHOOK_URL.
Si cambias el código: Implementar > Gestionar implementaciones > Editar > Nueva versión.
*/
const COLS = ["Fecha/Hora","ID Pedido","Nombre","Apellido","Cédula","Teléfono","Ciudad y departamento","Municipio","Dirección","Barrio/Conjunto/Apto","Detalles de entrega","Transportadora","Método de pago","IDs y Cantidades","Productos","Subtotal COP","Estado de pago","Texto Despacho Proveedor"];

function hoja(nombre, encabezado) {
  const ss = SpreadsheetApp.getActive();
  let h = ss.getSheetByName(nombre);
  if (!h) { h = ss.insertSheet(nombre); h.appendRow(encabezado); h.setFrozenRows(1); }
  return h;
}
function inventarioHoja() { return hoja("Inventario_Privado", ["id","nombre","url_proveedor","precio"]); }
function instalar() {
  hoja("Pedidos", COLS);
  inventarioHoja().hideSheet();
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger("onEditInstalable").forSpreadsheet(SpreadsheetApp.getActive()).onEdit().create();
}
function inventario() {
  return new Map(inventarioHoja().getDataRange().getValues().slice(1).map(f => [String(f[0]), f]));
}
// Evita que un texto del cliente se ejecute como fórmula y conserva ceros iniciales
function txt(v) { return "'" + String(v || "").trim().slice(0, 500); }
function json(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const d = JSON.parse(e.postData.contents);
    if (d.action === "sync_inventario") {
      const clave = PropertiesService.getScriptProperties().getProperty("SHEETS_SECRET");
      if (!clave || d.secret !== clave) return json({ok:false});
      const h = inventarioHoja(), mapa = inventario();
      d.productos.forEach(p => mapa.set(String(p.id), [p.id, txt(p.nombre), p.url_proveedor, p.precio]));
      const filas = [...mapa.values()];
      if (filas.length) h.getRange(2, 1, filas.length, 4).setValues(filas);
      return json({ok:true});
    }
    if (d.action === "pedido") {
      const inv = inventario();
      // Nombre y subtotal salen del inventario, no de lo que envía el navegador
      const items = d.items.slice(0, 50).map(i => {
        const f = inv.get(String(i.id));
        return {id: Number(i.id), cantidad: Math.max(1, Math.min(99, parseInt(i.cantidad) || 1)),
          nombre: f ? String(f[1]) : String(i.nombre), precio: f ? Number(f[3]) : 0, ok: !!f};
      });
      const subtotal = items.every(i => i.ok) ? items.reduce((s,i) => s + i.precio * i.cantidad, 0) : "REVISAR";
      const h = hoja("Pedidos", COLS);
      h.appendRow([new Date(), txt(d.pedidoId), txt(d.nombre), txt(d.apellido), txt(d.cedula), txt(d.telefono), txt(d.ciudad),
        txt(String(d.ciudad).split(/[,\-\/]/)[0]), txt(d.direccion), txt(d.barrio), txt(d.detalles), "Servientrega",
        d.pago === "Nequi" ? "Nequi" : "Llave Bre-B", JSON.stringify(items.map(i => ({id:i.id, cantidad:i.cantidad}))),
        txt(items.map(i => i.cantidad + " x " + i.nombre).join("\n")), subtotal, "Pago pendiente", ""]);
      h.getRange(h.getLastRow(), 17).setDataValidation(SpreadsheetApp.newDataValidation()
        .requireValueInList(["Pago pendiente","Pago éxito"], true).setAllowInvalid(false).build());
      return json({ok:true});
    }
    return json({ok:false});
  } finally { lock.releaseLock(); }
}

function onEditInstalable(e) {
  const h = e.range.getSheet();
  if (h.getName() !== "Pedidos") return;
  const inicio = e.range.getRow(), fin = e.range.getLastRow();
  if (e.range.getColumn() > 17 || e.range.getLastColumn() < 17) return;
  const inv = inventario();
  for (let fila = Math.max(2, inicio); fila <= fin; fila++) {
    const v = h.getRange(fila, 1, 1, COLS.length).getDisplayValues()[0];
    if (v[16] !== "Pago éxito") continue;
    const productos = JSON.parse(v[13]).map(i => {
      const f = inv.get(String(i.id));
      return i.cantidad + " x " + (f ? f[1] : "ID " + i.id) + "\nLink: " + (f ? f[2] : "NO ENCONTRADO EN INVENTARIO");
    }).join("\n\n");
    h.getRange(fila, 18).setValue(
`Copia y pega (Proveedor)

Remitente:
Nombre: ZAVRA
Ciudad: Neiva
Teléfono: 3134447403

Destinatario:
Nombre y apellido: ${v[2]} ${v[3]}
Cédula: ${v[4]}
Teléfono: ${v[5]}
Ciudad y departamento: ${v[6]}
Dirección: ${v[8]} - ${v[9]}
Detalles de entrega / Portería: ${v[10]}
Transportadora: Servientrega

Producto(s) a comprar:
${productos}

Observaciones: Pedido ya pagado por transferencia (SIN RECAUDO / SIN CONTRAENTREGA). No incluir factura ni precios en la caja.`);
  }
}
