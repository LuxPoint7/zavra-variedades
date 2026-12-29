// Uso: node scripts/sync-bloque.js 1..4  (todo lo sensible llega por Secrets)
const fs = require("fs"), crypto = require("crypto"), cheerio = require("cheerio");
const { PROVIDER_URL, CLOUDINARY_CLOUD_NAME: CLOUD, CLOUDINARY_API_KEY: KEY, CLOUDINARY_API_SECRET: SECRET,
  SHEETS_WEBHOOK_URL, SHEETS_SECRET, DESC_BLOQUEAR = "" } = process.env;
const BLOQUES = {
  1: ["NUEVOS PRODUCTOS","TECNOLOGÍA / GADGETS Y ACCESORIOS","VAPEADORES"],
  2: ["HOGAR Y COCINA","HERRAMIENTAS / FERRETERÍA","MASCOTAS"],
  3: ["JUGUETERÍA INFANTIL","SALUD Y BELLEZA","Moda","GORRAS"],
  4: ["MOTOS / BICIS / AUTOS","REMATES"]
};
const n = process.argv[2], archivo = `data/bloque-${n}.json`;
const norm = s => s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g,"");
const sha1 = s => crypto.createHash("sha1").update(s).digest("hex");
const abs = u => new URL(u, PROVIDER_URL).href;
const espera = ms => new Promise(r => setTimeout(r, ms));

async function html(url, intento = 1) {
  try {
    const r = await fetch(url, {headers:{"User-Agent":"Mozilla/5.0"}, signal: AbortSignal.timeout(30000)});
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return cheerio.load(await r.text());
  } catch (e) {
    if (intento >= 3) throw e;
    await espera(2000 * intento); return html(url, intento + 1);
  }
}
function limpiar(t) {
  t = t.replace(/^\s*(\[[^\]]*\]\s*)+/, "").replace(/\(\s*BOX[^)]*\)/gi, "")
    .replace(/https?:\/\/\S+|www\.\S+|\S+@\S+\.\S+/gi, "")
    .replace(/(\+?57[\s.-]?)?\b(3\d{2}|60\d)[\s.-]?\d{3}[\s.-]?\d{4}\b/g, "");
  for (const w of DESC_BLOQUEAR.split(/[,\n]/).map(s => s.trim()).filter(Boolean))
    t = t.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "");
  return t.replace(/[^\S\n]+/g, " ").replace(/\s*\n\s*/g, "\n").trim();
}
function precioVenta(c) {
  if (c > 350000) return Math.ceil(Math.max(c + 50000, c * 1.13) / 1000) * 1000;
  const [, g] = [[5000,2500],[10000,5000],[20000,8000],[40000,12000],[80000,18000],[150000,30000],[350000,50000]].find(([tope]) => c <= tope);
  return Math.ceil((c + g) / 100) * 100;
}
async function subir(origen, previas) {
  const id = "zavra/" + sha1(origen).slice(0, 20);
  const ya = previas.find(u => u.includes(id));
  if (ya) return ya;
  const r0 = await fetch(origen, {signal: AbortSignal.timeout(30000)});
  if (!r0.ok) throw new Error("imagen no disponible");
  const params = {format:"webp", public_id:id, timestamp: Math.floor(Date.now()/1000), transformation:"c_limit,w_1000,q_auto"};
  const firma = sha1(Object.keys(params).sort().map(k => `${k}=${params[k]}`).join("&") + SECRET);
  const form = new FormData();
  for (const [k,v] of Object.entries({...params, api_key:KEY, signature:firma})) form.append(k, String(v));
  form.append("file", new Blob([await r0.arrayBuffer()]), "img");
  const r = await fetch(`https://api.cloudinary.com/v1_1/${CLOUD}/image/upload`, {method:"POST", body:form});
  if (!r.ok) throw new Error(`Cloudinary ${r.status}`);
  return (await r.json()).secure_url;
}
async function enlaces(urlCategoria) {
  const out = new Set(), vistas = new Set();
  let url = urlCategoria;
  while (url && !vistas.has(url)) {
    vistas.add(url);
    const $ = await html(url);
    $(".oe_product a[itemprop=url], .oe_product .o_wsale_products_item_title a, a.oe_product_image_link").each((_, a) => out.add(abs($(a).attr("href")).split(/[?#]/)[0]));
    const sig = $(".pagination li:not(.disabled):last-child a").attr("href");
    url = sig && abs(sig);
  }
  return [...out];
}
async function producto(url, categoria, previo) {
  const $ = await html(url);
  const id = Number(url.match(/-(\d+)$/)?.[1] || $("input[name=product_template_id]").val());
  const raiz = $("#product_detail, #product_details").first();
  const costo = Number($("#product_detail [itemprop=price], #product_details [itemprop=price]").first().text().replace(/[^\d.]/g, ""))
    || Number(raiz.find(".oe_price .oe_currency_value").first().text().replace(/,\d{1,2}$/, "").replace(/\D/g, ""));
  const nombre = limpiar($("h1[itemprop=name], #product_details h1").first().text());
  if (!id || !nombre || !costo) throw new Error("ficha incompleta");
  const bloque = $("#product_full_description, #o_wsale_product_details_description, [itemprop=description], #product_details .text-muted");
  bloque.find("br").replaceWith("\n"); bloque.find("p,li,div,h2,h3").append("\n");
  const descripcion = limpiar([...new Set(bloque.toArray().map(e => $(e).text().trim()))].filter(Boolean).join("\n"));
  const fuentes = [...new Set($("#o-carousel-product .carousel-item img, img[itemprop=image]").toArray()
    .map(i => $(i).attr("data-zoom-image") || $(i).attr("src")).filter(s => s && !s.startsWith("data:")).map(abs))];
  const imagenes = [];
  for (const f of fuentes.slice(0, 6)) {
    try { imagenes.push(await subir(f, previo?.imagenes || [])); }
    catch (e) { console.warn(`Imagen omitida (id ${id}): ${e.message}`); }
  }
  return { publico: {id, nombre, descripcion, categoria, imagenes, nuevo: categoria === "NUEVOS PRODUCTOS", precio: precioVenta(costo)}, url };
}

(async () => {
  if (!PROVIDER_URL || !BLOQUES[n]) throw new Error("Falta PROVIDER_URL o el número de bloque");
  const anteriores = fs.existsSync(archivo) ? JSON.parse(fs.readFileSync(archivo, "utf8")) : [];
  const $ = await html(PROVIDER_URL);
  const cats = new Map($("a[href*='/shop/category/']").toArray().map(a => [norm($(a).text()), abs($(a).attr("href"))]));
  const salida = new Map(), privados = [];
  for (const categoria of BLOQUES[n]) {
    const link = cats.get(norm(categoria));
    // Si una categoría no aparece o falla, se aborta y se conserva el JSON anterior
    if (!link) throw new Error(`No se encontró la categoría ${categoria}`);
    const lista = await enlaces(link);
    console.log(`${categoria}: ${lista.length}`);
    for (let i = 0; i < lista.length; i += 4) {
      await Promise.all(lista.slice(i, i+4).map(async url => {
        const previo = anteriores.find(p => url.endsWith(`-${p.id}`));
        try {
          const r = await producto(url, categoria, previo);
          if (!salida.has(r.publico.id)) salida.set(r.publico.id, r.publico);
          privados.push({id: r.publico.id, nombre: r.publico.nombre, url_proveedor: r.url, precio: r.publico.precio});
        } catch (e) {
          console.warn(`Ficha con error: ${e.message}`);
          if (previo) salida.set(previo.id, previo);
        }
      }));
    }
  }
  if (!salida.size) throw new Error("0 productos: no se sobrescribe el catálogo");
  fs.writeFileSync(archivo, JSON.stringify([...salida.values()].sort((a,b) => b.id - a.id), null, 1));
  if (SHEETS_WEBHOOK_URL) {
    const r = await fetch(SHEETS_WEBHOOK_URL, {method:"POST", body: JSON.stringify({action:"sync_inventario", secret:SHEETS_SECRET, productos:privados})});
    const res = await r.json().catch(() => ({}));
    if (!res.ok) console.warn("::warning::No se pudo sincronizar el inventario privado");
  }
})().catch(e => { console.error(e.message); process.exit(1); });
