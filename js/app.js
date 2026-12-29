const $ = s => document.querySelector(s), $$ = s => document.querySelectorAll(s);
const CATS = ["Nuevos Productos","Tecnología / Gadgets y Accesorios","Herramientas / Ferretería","Salud y Belleza","Hogar y Cocina","Vapeadores","Mascotas","Juguetería Infantil","Remates","Motos / Bicis / Autos","Moda","Gorras"];
const POR_PAGINA = 24;
const cop = n => new Intl.NumberFormat("es-CO",{style:"currency",currency:"COP",maximumFractionDigits:0}).format(n);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const norm = s => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]/g,"");
let productos = [], pagina = 1, carro = {};
try { carro = JSON.parse(localStorage.zavraCarro || "{}"); } catch {}
const buscar = id => productos.find(p => String(p.id) === String(id));
const foto = p => esc(p.imagenes?.[0] || CONFIG.LOGO);

async function cargar() {
  const bloques = await Promise.all([1,2,3,4].map(n =>
    fetch(`data/bloque-${n}.json`, {cache:"no-cache"}).then(r => r.ok ? r.json() : []).catch(() => [])));
  const mapa = new Map();
  for (const p of bloques.flat()) {
    const previo = mapa.get(p.id), esNuevos = norm(p.categoria) === norm(CATS[0]);
    if (!previo) mapa.set(p.id, p);
    else mapa.set(p.id, {...(esNuevos ? previo : p), nuevo: previo.nuevo || p.nuevo});
  }
  productos = [...mapa.values()];
  pintar(); pintarCarro();
}

function pintar() {
  const q = norm($("#q").value), cat = $("#cat").value, orden = $("#orden").value;
  const lista = productos.filter(p =>
    (!cat || (cat === CATS[0] && p.nuevo) || norm(p.categoria) === norm(cat)) && norm(p.nombre + p.descripcion).includes(q));
  lista.sort((a,b) => orden === "asc" ? a.precio-b.precio : orden === "desc" ? b.precio-a.precio :
    orden === "az" ? a.nombre.localeCompare(b.nombre,"es") : b.nuevo-a.nuevo);
  const paginas = Math.max(1, Math.ceil(lista.length / POR_PAGINA));
  pagina = Math.min(pagina, paginas);
  $("#titulo").textContent = `Tienda - ${cat || "Todos los productos"}`;
  $("#total").textContent = lista.length ? `${lista.length} resultados` : "No hay productos con ese filtro. Prueba otra búsqueda o categoría.";
  $("#grid").innerHTML = lista.slice((pagina-1)*POR_PAGINA, pagina*POR_PAGINA).map(p => `
    <article class="card" data-id="${esc(p.id)}">${p.nuevo ? '<span class="nuevo">NUEVO</span>' : ""}
    <img src="${foto(p)}" alt="${esc(p.nombre)}" loading="lazy" data-ver><h3 data-ver>${esc(p.nombre)}</h3><p>${esc(p.descripcion)}</p>
    <span class="precio">${cop(p.precio)}</span><button class="btn" data-add>Agregar al carrito</button><button data-ver>Ver detalles</button></article>`).join("");
  $("#pag").innerHTML = paginas > 1 ? `<button data-pag="-1" ${pagina===1?"disabled":""}>Anterior</button><span>${pagina} de ${paginas}</span><button data-pag="1" ${pagina===paginas?"disabled":""}>Siguiente</button>` : "";
}

function cambiar(id, d) {
  carro[id] = (carro[id] || 0) + d;
  if (carro[id] <= 0) delete carro[id];
  try { localStorage.zavraCarro = JSON.stringify(carro); } catch {}
  pintarCarro();
}
const lineas = () => Object.entries(carro).map(([id,cantidad]) => ({p: buscar(id), cantidad})).filter(l => l.p);
const subtotal = () => lineas().reduce((s,l) => s + l.p.precio*l.cantidad, 0);

function pintarCarro() {
  const l = lineas();
  $$(".count").forEach(e => e.textContent = l.reduce((s,x) => s+x.cantidad, 0));
  $("#items").innerHTML = l.map(({p,cantidad}) => `<div class="item" data-id="${esc(p.id)}"><img src="${foto(p)}" alt=""><div>${esc(p.nombre)}<br><b>${cop(p.precio*cantidad)}</b></div><button data-d="-1" aria-label="Quitar uno">−</button>${cantidad}<button data-d="1" aria-label="Agregar uno">+</button></div>`).join("") || "<p>Tu carro está vacío. Agrega productos desde la tienda.</p>";
  $("#subtotal").textContent = cop(subtotal());
  $("#fin").hidden = !l.length || !$("#form").hidden;
  if (!l.length) $("#form").hidden = true;
}

function ver(p) {
  $("#detalle").innerHTML = `<div class="galeria">${(p.imagenes?.length ? p.imagenes : [CONFIG.LOGO]).map(u => `<img src="${esc(u)}" alt="${esc(p.nombre)}">`).join("")}</div>
  ${p.imagenes?.length > 1 ? "<small>Desliza para ver más fotos</small>" : ""}<h2>${esc(p.nombre)}</h2><p class="precio">${cop(p.precio)}</p><p class="desc">${esc(p.descripcion)}</p><div data-id="${esc(p.id)}"><button class="btn" data-add>Agregar al carrito</button></div>`;
  $("#modal").showModal();
}

function filtrarCat(c) { $("#cat").value = c; pagina = 1; pintar(); $("#menu").close(); scrollTo(0,0); }

document.addEventListener("click", e => {
  const t = e.target, id = t.closest("[data-id]")?.dataset.id;
  if (t.closest("[data-open]")) $("#" + t.closest("[data-open]").dataset.open).showModal();
  else if (t.matches("[data-close]") || t.matches("dialog")) t.closest("dialog").close();
  else if (t.matches("[data-add]")) { cambiar(id, 1); t.textContent = "Agregado ✓"; setTimeout(() => t.textContent = "Agregar al carrito", 1200); }
  else if (t.matches("[data-ver]")) ver(buscar(id));
  else if (t.dataset.d) cambiar(id, +t.dataset.d);
  else if (t.dataset.pag) { pagina += +t.dataset.pag; pintar(); scrollTo(0,0); }
  else if (t.dataset.cat !== undefined) filtrarCat(t.dataset.cat);
});

$("#logo").src = CONFIG.LOGO; $("#ig").href = CONFIG.INSTAGRAM; $("#tt").href = CONFIG.TIKTOK;
$$(".wa-link").forEach(a => a.href = `https://wa.me/${CONFIG.WHATSAPP}`);
$("#cat").innerHTML = '<option value="">Todas las categorías</option>' + CATS.map(c => `<option>${c}</option>`).join("");
$("#cats").innerHTML = '<button data-cat="">Todos los productos</button>' + CATS.map(c => `<button data-cat="${c}">${c}</button>`).join("");
["q","cat","orden"].forEach(i => $("#"+i).addEventListener("input", () => { pagina = 1; pintar(); }));
$("#q2").addEventListener("input", e => { $("#q").value = e.target.value; $("#cat").value = ""; pagina = 1; pintar(); });
$("#q2").addEventListener("keydown", e => { if (e.key === "Enter") $("#menu").close(); });
$("#lupa").onclick = () => { $("#q").scrollIntoView({block:"center"}); $("#q").focus(); };
$("#irTienda").onclick = () => { $("#q").value = ""; filtrarCat(""); };
$("#fin").onclick = () => { $("#form").hidden = false; $("#fin").hidden = true; $("#form").nombre.focus(); };

$("#form").addEventListener("submit", e => {
  e.preventDefault();
  const f = e.target;
  for (const el of f.querySelectorAll("[required]")) {
    if (el.type !== "radio" && el.type !== "checkbox") el.value = el.value.trim();
  }
  if (!f.reportValidity() || !lineas().length) return;
  const d = Object.fromEntries(new FormData(f));
  const pedidoId = "ZV-" + Date.now().toString(36).toUpperCase();
  const items = lineas().map(l => ({id: l.p.id, nombre: l.p.nombre, cantidad: l.cantidad}));
  if (CONFIG.GOOGLE_SHEETS_WEBAPP_URL.startsWith("https://"))
    fetch(CONFIG.GOOGLE_SHEETS_WEBAPP_URL, {method:"POST", mode:"no-cors", keepalive:true,
      headers:{"Content-Type":"text/plain"}, body: JSON.stringify({action:"pedido", pedidoId, ...d, items, subtotal: subtotal()})}).catch(() => {});
  const msg = [`*Pedido ${pedidoId} - ${CONFIG.NOMBRE}*`, "",
    ...lineas().map(l => `${l.cantidad} x ${l.p.nombre} (${cop(l.p.precio*l.cantidad)})`), "",
    `Subtotal: ${cop(subtotal())}`, `Pago: ${d.pago}`, `Transportadora: ${CONFIG.TRANSPORTADORA}`, "",
    `Nombre: ${d.nombre} ${d.apellido}`, `Cédula: ${d.cedula}`, `Teléfono: ${d.telefono}`, `Ciudad y departamento: ${d.ciudad}`,
    `Dirección: ${d.direccion}`, `Barrio/Conjunto/Apto: ${d.barrio}`, `Entrega: ${d.detalles}`].join("\n");
  location.href = `https://wa.me/${CONFIG.WHATSAPP}?text=${encodeURIComponent(msg)}`;
});
cargar();
