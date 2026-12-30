// Uso: node scripts/sync-bloque.js 1..4  (todo lo sensible llega por Secrets)
const fs = require("fs"), crypto = require("crypto"), cheerio = require("cheerio");
const { PROVIDER_URL, CLOUDINARY_CLOUD_NAME: CLOUD, CLOUDINARY_API_KEY: KEY, CLOUDINARY_API_SECRET: SECRET,
  SHEETS_WEBHOOK_URL, SHEETS_SECRET, DESC_BLOQUEAR = "" } = process.env;
// Mismos nombres que usa js/app.js
const CATEGORIAS = ["Nuevos Productos","Tecnología / Gadgets y Accesorios","Herramientas / Ferretería","Salud y Belleza","Hogar y Cocina","Vapeadores","Mascotas","Juguetería Infantil","Remates","Motos / Bicis / Autos","Moda","Gorras"];
const CONCURRENCIA = 5;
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
// [costo máximo del tramo, multiplicador, ganancia mínima]
const TRAMOS = [[8000,1.80,4500],[20000,1.55,8000],[45000,1.48,15000],[90000,1.42,22000],
  [180000,1.35,38000],[350000,1.28,55000],[Infinity,1.20,90000]];
function precioVenta(c) {
  let piso = 0; // precio en el tope del tramo anterior: ningún tramo vende por debajo
  for (const [tope, m, g] of TRAMOS) {
    // Se quitan los decimales de coma flotante antes de redondear hacia arriba
    const precio = x => Math.max(piso, Math.ceil(Math.round(Math.max(x * m, x + g)) / 500) * 500);
    if (c <= tope) return precio(c);
    piso = precio(tope);
  }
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
const SELECTOR_PRODUCTO = ".oe_product a[itemprop=url], .oe_product .o_wsale_products_item_title a, a.oe_product_image_link";
const idDe = u => Number(u.match(/-(\d+)$/)?.[1] || 0);
const enPagina = $ => [...new Set($(SELECTOR_PRODUCTO).toArray().map(a => abs($(a).attr("href")).split(/[?#]/)[0]))];

// Recorre un listado paginado. "rechazar" corta si la tienda ignoró el filtro de categoría
async function listar(inicio, rechazar) {
  const out = new Set(), vistas = new Set();
  let url = inicio;
  while (url && !vistas.has(url)) {
    vistas.add(url);
    const $ = await html(url), pagina = enPagina($);
    pagina.forEach(u => out.add(u));
    if (rechazar?.(pagina, out.size)) return null;
    const sig = $(".pagination li:not(.disabled):last-child a").attr("href");
    url = sig && abs(sig);
  }
  return [...out];
}

// Mapa ID_Producto -> {categoria, nuevo} a partir de los enlaces y el selector de categorías
async function mapaCategorias($, primera, total) {
  const buscadas = new Map([...CATEGORIAS, "Prueba"].map(c => [norm(c), c]));
  const links = new Map();
  const anotar = (texto, href) => {
    const c = buscadas.get(norm(texto.replace(/\(\d+\)/g, "")));
    if (c && href) links.set(c, [...(links.get(c) || []), abs(href)]);
  };
  $("a[href*='/shop/category/'], a[href*='category=']").each((_, a) => anotar($(a).text(), $(a).attr("href")));
  $("option[value], input[name=category][value]").each((_, e) => {
    const v = $(e).attr("value"), texto = $(e).text().trim() || $(e).closest("label").text() || $(e).next("label").text();
    const ruta = v.includes("/shop") ? v : /^\d+$/.test(v) ? `/shop/category/${v}` : null;
    anotar(texto, ruta);
  });
  const firma = primera.join("|");
  const ignorado = (pagina, acumulado) => pagina.join("|") === firma || acumulado > total * 0.6;
  const mapa = new Map();
  await Promise.all([...links].map(async ([categoria, urls]) => {
    // Variantes: el enlace tal cual y el filtro por parámetro ?category=ID
    const id = urls[0].match(/(?:-|category[\/=])(\d+)(?:[/?#]|$)/)?.[1];
    const variantes = [...new Set([...urls, ...(id ? [`${PROVIDER_URL.split("?")[0]}?category=${id}`] : [])])];
    for (const url of variantes) {
      try {
        const lista = await listar(url, ignorado);
        if (!lista?.length) continue;
        for (const u of lista) {
          const m = mapa.get(idDe(u)) || {categoria: null, nuevo: false, prueba: false};
          if (categoria === "Prueba") m.prueba = true;
          else if (categoria === CATEGORIAS[0]) m.nuevo = true;
          else m.categoria = m.categoria || categoria;
          mapa.set(idDe(u), m);
        }
        console.log(`Categoría ${categoria}: ${lista.length} productos`);
        return;
      } catch (e) { console.warn(`Categoría ${categoria}: ${e.message}`); }
    }
    console.warn(`Categoría ${categoria}: la tienda no aplica el filtro, se usarán palabras clave`);
  }));
  console.log(`Productos con categoría del catálogo: ${mapa.size} de ${total}`);
  return mapa;
}

// Respaldo por título (sin tildes, en minúsculas). El orden importa
const PALABRAS = [
  ["Vapeadores", /\b(vape\w*|vapor desechable|pod desechable)/],
  ["Mascotas", /\b(mascotas?|perros?|gatos?|felinos?|caninos?|acuario|comedero)\b/],
  ["Juguetería Infantil", /\b(juguetes?|munec[ao]s?|peluches?|didactic\w*|ninos?|ninas?|bebes?|lego)\b/],
  ["Motos / Bicis / Autos", /\b(motos?|motocicletas?|bicicletas?|bicis?|patineta\w*|autos?|carros?|vehiculos?|cascos?|llantas?)\b/],
  ["Gorras", /\b(gorras?|cachuchas?)\b/],
  ["Herramientas / Ferretería", /\b(taladros?|herramientas?|destornillador\w*|alicates?|llaves?|pulidora|soldador\w*|cinta metrica|multimetro|hidrolavadora|candado)\b/],
  ["Salud y Belleza", /\b(masajeador\w*|secador\w*|plancha (de|para) (pelo|cabello)|maquillaje|cosmetic\w*|afeitadora|depilador\w*|cepillo dental|tensiometro|faja|facial|unas)\b/],
  ["Moda", /\b(camisetas?|camisas?|bolsos?|billeteras?|morral\w*|maletas?|zapatos?|tenis|medias|gafas|correas?|chaquetas?)\b/],
  ["Hogar y Cocina", /\b(cocina|ollas?|sarten\w*|cuchillos?|licuadora|freidora|vasos?|termos?|organizador\w*|cortinas?|sabanas?|aspiradora|ventilador|lamparas?|humidificador|dispensador|hogar|bano)\b/],
  ["Tecnología / Gadgets y Accesorios", /\b(audifonos?|parlantes?|cargador\w*|cables?|usb|bluetooth|smartwatch|reloj|camaras?|celular\w*|teclado|mouse|microfono|proyector|power ?bank|memoria|consola|led)\b/]
];
const porTitulo = nombre => {
  const t = nombre.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return PALABRAS.find(([, re]) => re.test(t))?.[0];
};

async function producto(url, mapa) {
  const $ = await html(url);
  const previo = mapa.previo, enMapa = mapa.info;
  const migas = $(".breadcrumb li, #product_detail a[href*='/shop/category/']").toArray().map(e => $(e).text().trim());
  if (enMapa?.prueba || migas.some(m => norm(m) === "prueba")) return null;
  const id = Number(url.match(/-(\d+)$/)?.[1] || $("input[name=product_template_id]").val());
  const raiz = $("#product_detail, #product_details").first();
  const costo = Number($("#product_detail [itemprop=price], #product_details [itemprop=price]").first().text().replace(/[^\d.]/g, ""))
    || Number(raiz.find(".oe_price .oe_currency_value").first().text().replace(/,\d{1,2}$/, "").replace(/\D/g, ""));
  const nombre = limpiar($("h1[itemprop=name], #product_details h1").first().text());
  if (!id || !nombre || !costo) throw new Error("ficha incompleta");
  const bloque = $("#product_full_description, #o_wsale_product_details_description, [itemprop=description], #product_details .text-muted");
  bloque.find("br").replaceWith("\n"); bloque.find("p,li,div,h2,h3").append("\n");
  const descripcion = limpiar([...new Set(bloque.toArray().map(e => $(e).text().trim()))].filter(Boolean).join("\n"))
    .replace(/^(?:\s*\$\s?\d[\d.,]*\s*)+/, ""); // precio del proveedor al inicio
  const fuentes = [...new Set($("#o-carousel-product .carousel-item img, img[itemprop=image]").toArray()
    .map(i => $(i).attr("data-zoom-image") || $(i).attr("src")).filter(s => s && !s.startsWith("data:")).map(abs))];
  const subidas = await Promise.allSettled(fuentes.slice(0, 6).map(f => subir(f, previo?.imagenes || [])));
  const imagenes = subidas.filter(r => r.status === "fulfilled").map(r => r.value);
  if (imagenes.length < subidas.length) console.warn(`Imágenes omitidas en id ${id}: ${subidas.length - imagenes.length}`);
  const deMigas = CATEGORIAS.slice(1).find(c => migas.some(m => norm(m) === norm(c)));
  const deTitulo = porTitulo(nombre);
  const origen = enMapa?.categoria || deMigas ? "catalogo" : deTitulo ? "titulo" : "defecto";
  const categoria = enMapa?.categoria || deMigas || deTitulo || CATEGORIAS[0];
  const nuevo = !!enMapa?.nuevo || norm($("#product_detail .o_ribbon, #product_details .o_ribbon").text()).includes("nuevo");
  return { publico: {id, nombre, descripcion, categoria, imagenes, nuevo, precio: precioVenta(costo)}, url, origen };
}

(async () => {
  if (!PROVIDER_URL || !["1","2","3","4"].includes(n)) throw new Error("Falta PROVIDER_URL o el número de bloque (1 a 4)");
  // Productos ya publicados en cualquier bloque: un producto puede cambiar de cuarto
  const anteriores = new Map([1,2,3,4].flatMap(i => {
    const f = `data/bloque-${i}.json`;
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : [];
  }).map(p => [p.id, p]));

  const $shop = await html(PROVIDER_URL);
  const todos = (await listar(PROVIDER_URL)).sort((a, b) => idDe(a) - idDe(b) || a.localeCompare(b));
  const corte = i => Math.floor(todos.length * i / 4);
  const lista = todos.slice(corte(n - 1), corte(Number(n)));
  console.log(`Lista maestra: ${todos.length}. Bloque ${n}: índices ${corte(n - 1)} a ${corte(Number(n)) - 1} (${lista.length})`);

  const mapa = await mapaCategorias($shop, enPagina($shop), todos.length);
  const salida = new Map(), privados = [];
  let errores = 0, pruebas = 0;
  const origenes = {catalogo: 0, titulo: 0, defecto: 0};
  for (let i = 0; i < lista.length; i += CONCURRENCIA) {
    await Promise.all(lista.slice(i, i + CONCURRENCIA).map(async url => {
      const previo = anteriores.get(Number(url.match(/-(\d+)$/)?.[1]));
      try {
        const r = await producto(url, {previo, info: mapa.get(idDe(url))});
        if (!r) { pruebas++; return; }
        origenes[r.origen]++;
        salida.set(r.publico.id, r.publico);
        privados.push({id: r.publico.id, nombre: r.publico.nombre, url_proveedor: r.url, precio: r.publico.precio});
      } catch (e) {
        errores++;
        console.warn(`Ficha con error: ${e.message}`);
        if (previo) salida.set(previo.id, previo);
      }
    }));
  }
  console.log(`Guardados: ${salida.size}. Errores: ${errores}. Prueba descartados: ${pruebas}. Categoría por catálogo: ${origenes.catalogo}, por título: ${origenes.titulo}, por defecto: ${origenes.defecto}`);
  if (!salida.size) throw new Error("0 productos: no se sobrescribe el catálogo");
  fs.writeFileSync(archivo, JSON.stringify([...salida.values()].sort((a,b) => b.id - a.id), null, 1));
  if (SHEETS_WEBHOOK_URL) {
    const r = await fetch(SHEETS_WEBHOOK_URL, {method:"POST", body: JSON.stringify({action:"sync_inventario", secret:SHEETS_SECRET, productos:privados})});
    const res = await r.json().catch(() => ({}));
    if (!res.ok) console.warn("::warning::No se pudo sincronizar el inventario privado");
  }
})().catch(e => { console.error(e.message); process.exit(1); });
