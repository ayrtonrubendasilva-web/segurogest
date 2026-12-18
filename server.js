const express = require("express");
const compression = require("compression");
const { google } = require("googleapis");
require("dotenv").config();
const { enviarCorreo } = require("./mailer");
const cron = require("node-cron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const app = express();
app.disable("x-powered-by");
app.use(compression()); // Gzip/Brotli: las respuestas grandes viajan mucho más rápido.
app.use(express.json({ limit: "5mb" }));
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  next();
});

function pruebasHabilitadas(req, res, next) {
  if (process.env.ENABLE_TEST_ENDPOINTS === "true") return next();
  return res.status(404).json({ ok: false, error: "Ruta no encontrada" });
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const SPREADSHEET_ID = process.env.SPREADSHEET_ID;
const FRONTEND_URL = String(process.env.FRONTEND_URL || "").replace(/\/$/, "");
const APP_PASSWORD = String(process.env.APP_PASSWORD || "");
const sesiones = new Map();

function esMismoOrigen(req, origen) {
  try {
    return new URL(origen).host === req.headers.host;
  } catch (error) {
    return false;
  }
}

app.use((req, res, next) => {
  const origen = req.headers.origin;
  const mismoOrigen = origen ? esMismoOrigen(req, origen) : false;
  const origenPermitido =
    !origen || mismoOrigen || !FRONTEND_URL || origen === FRONTEND_URL;

  if (origen && !origenPermitido) {
    return res.status(403).json({ ok: false, error: "Origen no autorizado" });
  }

  if (origen) {
    res.setHeader("Access-Control-Allow-Origin", origen);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  }

  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

function leerCookie(req, nombre) {
  const cookies = String(req.headers.cookie || "").split(";").map(c => c.trim());
  const cookie = cookies.find(c => c.startsWith(`${nombre}=`));
  return cookie ? decodeURIComponent(cookie.slice(nombre.length + 1)) : "";
}

function leerTokenSesion(req) {
  const cookie = leerCookie(req, "segurogest_session");
  if (cookie) return cookie;

  const autorizacion = String(req.headers.authorization || "");
  return autorizacion.startsWith("Bearer ")
    ? autorizacion.slice(7).trim()
    : "";
}

function requiereAutenticacion(req, res, next) {
  const rutasPublicas = [
    "/",
    "/index.html",
    "/health",
    "/auth/login",
    "/auth/status",
    "/auth/logout",
    "/app.js",
    "/style.css",
    "/config.js",
    "/manifest.webmanifest",
    "/service-worker.js",
    "/icon-192.svg",
    "/icon-512.svg"
  ];

  if (rutasPublicas.includes(req.path) || req.method === "OPTIONS") {
    return next();
  }

  const token = leerTokenSesion(req);
  const vencimiento = sesiones.get(token);

  if (!APP_PASSWORD || !token || !vencimiento || vencimiento < Date.now()) {
    if (token) sesiones.delete(token);
    return res.status(401).json({
      ok: false,
      error: "Sesión requerida"
    });
  }

  next();
}

app.use(requiereAutenticacion);

// =========================
// GOOGLE SHEETS + CACHE
// =========================

function cargarCredencialesGoogle() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    try {
      return JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    } catch (error) {
      console.error(
        "GOOGLE_SERVICE_ACCOUNT_JSON no contiene un JSON válido:",
        error.message
      );
      return undefined;
    }
  }

  if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) return undefined;

  const ruta = path.resolve(
    __dirname,
    process.env.GOOGLE_APPLICATION_CREDENTIALS
  );

  try {
    return JSON.parse(fs.readFileSync(ruta, "utf8"));
  } catch (error) {
    console.error("No se pudo leer la credencial de Google:", error.message);
    return undefined;
  }
}

const credencialesGoogle = cargarCredencialesGoogle();
const SCOPES = ["https://www.googleapis.com/auth/spreadsheets"];

let clienteAuth = null;

function getAuthClient() {
  if (!clienteAuth) {
    if (credencialesGoogle?.client_email && credencialesGoogle?.private_key) {
      // Service account: constructor recomendado por google-auth-library.
      clienteAuth = Promise.resolve(
        new google.auth.JWT({
          email: credencialesGoogle.client_email,
          key: credencialesGoogle.private_key,
          scopes: SCOPES,
        })
      );
    } else {
      // Fallback: Application Default Credentials.
      clienteAuth = new google.auth.GoogleAuth({ scopes: SCOPES }).getClient();
    }

    clienteAuth = clienteAuth.catch((error) => {
      clienteAuth = null;
      throw error;
    });
  }

  return clienteAuth;
}

// El cliente se crea una sola vez y se reutiliza (antes se autenticaba
// en cada petición, lo que agregaba cientos de milisegundos).
let clienteSheets = null;

async function getSheets() {
  if (!clienteSheets) {
    clienteSheets = getAuthClient()
      .then((authClient) => google.sheets({ version: "v4", auth: authClient }))
      .catch((error) => {
        clienteSheets = null;
        throw error;
      });
  }

  return clienteSheets;
}

// Cache en memoria para no consultar Google Sheets en cada visita.
// Se invalida automáticamente al guardar, editar o eliminar datos.
const CACHE_TTL_MS = Number(process.env.CACHE_TTL_MS) || 20000;
const cacheHojas = new Map();
const lecturasEnCurso = new Map();
let ultimaSincronizacionAlertas = 0;

async function leerRango(range, { forzar = false } = {}) {
  const ahora = Date.now();
  const enCache = cacheHojas.get(range);

  if (!forzar && enCache && enCache.expira > ahora) {
    return enCache.datos;
  }

  // Si dos peticiones piden lo mismo al mismo tiempo, comparten la lectura.
  if (lecturasEnCurso.has(range)) {
    return lecturasEnCurso.get(range);
  }

  const promesa = (async () => {
    const sheets = await getSheets();
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range,
    });

    const datos = response.data.values || [];
    cacheHojas.set(range, { datos, expira: Date.now() + CACHE_TTL_MS });
    return datos;
  })().finally(() => lecturasEnCurso.delete(range));

  lecturasEnCurso.set(range, promesa);
  return promesa;
}

function invalidarCache(prefijo) {
  if (!prefijo) {
    cacheHojas.clear();
    ultimaSincronizacionAlertas = 0;
    return;
  }

  for (const clave of cacheHojas.keys()) {
    if (clave.startsWith(prefijo)) cacheHojas.delete(clave);
  }

  // Si cambió una póliza, permitimos que la próxima visita a Alertas
  // vuelva a sincronizar de inmediato.
  if (prefijo === "POLIZAS") ultimaSincronizacionAlertas = 0;
}

function responderError(res, error, mensaje = "Error interno") {
  console.error(mensaje, error);
  res.status(500).json({ ok: false, error: error.message });
}

// =========================
// RESPALDOS Y FECHAS
// =========================

const BACKUPS_DIR = path.join(__dirname, "backups");

function respaldarCartera(datos) {
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });

  const marca = new Date().toISOString().replace(/[:.]/g, "-");
  const ruta = path.join(BACKUPS_DIR, `backup-cartera-${marca}.json`);

  fs.writeFileSync(
    ruta,
    JSON.stringify({ fecha: new Date().toISOString(), ...datos }, null, 2),
    "utf8"
  );

  return path.relative(__dirname, ruta);
}

async function limpiarDuplicadosPolizas(sheets) {
  const filas = await leerRango("POLIZAS!A:M", { forzar: true });
  const grupos = new Map();

  filas.slice(1).forEach((fila, indice) => {
    const numero = String(fila[2] || "").trim().toLowerCase();
    if (!numero) return;
    if (!grupos.has(numero)) grupos.set(numero, []);
    grupos.get(numero).push({ fila, indice: indice + 1 });
  });

  const duplicados = [...grupos.values()]
    .filter(grupo => grupo.length > 1)
    .flatMap(grupo => {
      const primera = JSON.stringify(grupo[0].fila);
      return grupo.every(item => JSON.stringify(item.fila) === primera)
        ? grupo.slice(1)
        : [];
    });

  if (!duplicados.length) return 0;

  const hoja = await sheets.spreadsheets.get({
    spreadsheetId: process.env.SPREADSHEET_ID,
    fields: "sheets(properties(sheetId,title))"
  });
  const polizas = hoja.data.sheets.find(
    item => item.properties.title === "POLIZAS"
  );
  if (!polizas) return 0;

  await sheets.spreadsheets.batchUpdate({
    spreadsheetId: process.env.SPREADSHEET_ID,
    requestBody: {
      requests: duplicados
        .sort((a, b) => b.indice - a.indice)
        .map(item => ({
          deleteDimension: {
            range: {
              sheetId: polizas.properties.sheetId,
              dimension: "ROWS",
              startIndex: item.indice,
              endIndex: item.indice + 1
            }
          }
        }))
    }
  });

  invalidarCache("POLIZAS");
  return duplicados.length;
}

// Acepta fechas ISO (2026-12-20) o del portal SIS (20/12/2026).
function normalizarFecha(valor) {
  const texto = String(valor ?? "").trim();
  if (!texto) return "";

  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto;

  const partes = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (partes) {
    return `${partes[3]}-${partes[2].padStart(2, "0")}-${partes[1].padStart(2, "0")}`;
  }

  return texto;
}

function fechaValida(fechaIso) {
  return /^\d{4}-\d{2}-\d{2}$/.test(fechaIso);
}

// El portal SIS entrega el estado "Emitida". También aceptamos los estados
// internos históricos para no romper importaciones viejas.
const ESTADOS_VIGENTES = ["emitida", "activa", "activo"];

function polizaEstaVigente(item, hoyIso) {
  const estado = String(item.estado ?? "").trim().toLowerCase();

  if (estado && !ESTADOS_VIGENTES.includes(estado)) return false;

  const fin = normalizarFecha(item.fin);

  if (!fechaValida(fin)) return true;

  return fin >= hoyIso;
}

async function limpiarHoja(rango) {
  const sheets = await getSheets();

  await sheets.spreadsheets.values.clear({
    spreadsheetId: SPREADSHEET_ID,
    range: rango,
  });
}

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.get("/health", (req, res) => {
  res.json({ ok: true, uptime: process.uptime() });
});

function esConexionHttps(req) {
  return (
    req.secure ||
    String(req.headers["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase() === "https"
  );
}

function cookieSesion(req, token, maxAge) {
  const https = esConexionHttps(req);
  return `segurogest_session=${token}; HttpOnly; SameSite=${
    https ? "None" : "Lax"
  }; Path=/; Max-Age=${maxAge}${https ? "; Secure" : ""}`;
}

app.get("/auth/status", (req, res) => {
  const token = leerTokenSesion(req);
  res.json({
    ok: true,
    autenticado: Boolean(token && sesiones.has(token))
  });
});

app.post("/auth/login", (req, res) => {
  if (!APP_PASSWORD) {
    return res.status(503).json({
      ok: false,
      error: "APP_PASSWORD no está configurada en el servidor"
    });
  }

  const password = String(req.body?.password || "");

  if (
    password.length !== APP_PASSWORD.length ||
    !crypto.timingSafeEqual(Buffer.from(password), Buffer.from(APP_PASSWORD))
  ) {
    return res.status(401).json({
      ok: false,
      error: "Contraseña incorrecta"
    });
  }

  const token = crypto.randomBytes(32).toString("hex");
  sesiones.set(token, Date.now() + 8 * 60 * 60 * 1000);

  res.setHeader("Set-Cookie", cookieSesion(req, token, 28800));

  // La cookie HttpOnly sigue siendo la opción principal. El token permite
  // continuar cuando el navegador bloquea cookies entre dominios.
  res.json({ ok: true, token });
});

app.post("/auth/logout", (req, res) => {
  const token = leerTokenSesion(req);
  if (token) sesiones.delete(token);
  res.setHeader("Set-Cookie", cookieSesion(req, "", 0));
  res.json({ ok: true });
});

// Devuelve toda la información que necesita el frontend en una sola petición.
// Antes cada pantalla hacía entre 3 y 5 llamadas separadas a Google Sheets.
app.get("/resumen", async (req, res) => {
  try {
    const [clientes, polizas, seguimientos, alertas, renovaciones] = await Promise.all([
      leerRango("CLIENTES!A:H"),
      leerRango("POLIZAS!A:M"),
      leerRango("SEGUIMIENTOS!A:G"),
      leerRango("ALERTAS!A:F"),
      leerRango("RENOVACIONES!A:J"),
    ]);

    res.json({ ok: true, clientes, polizas, seguimientos, alertas, renovaciones });
  } catch (error) {
    responderError(res, error, "Error al obtener el resumen:");
  }
});

app.get("/test-sheets", async (req, res) => {
  try {
    const sheets = await getSheets();

    const response = await sheets.spreadsheets.get({
      spreadsheetId: process.env.SPREADSHEET_ID,
    });

    res.json({
      conectado: true,
      nombre: response.data.properties.title,
      hojas: response.data.sheets.map((s) => s.properties.title),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({
      conectado: false,
      error: error.message,
    });
  }
});

// =========================
// CLIENTES
// =========================

app.get("/clientes", async (req, res) => {
  try {
    const clientes = await leerRango("CLIENTES!A:H");

    res.json({
      ok: true,
      clientes,
    });
  } catch (error) {
    responderError(res, error, "Error al obtener clientes:");
  }
});

app.post("/clientes", async (req, res) => {
  try {
    const sheets = await getSheets();

    const {
      nombre_completo,
      dni,
      socio_sis,
      celular_general,
      observaciones,
      correo_electronico
    } = req.body;

    const cliente_id = "CLI-" + Date.now();
    const fecha_creacion = new Date().toISOString().split("T")[0];

    const fila = [
      cliente_id,
      socio_sis || "",
      nombre_completo || "",
      dni || "",
      celular_general || "",
      observaciones || "",
      fecha_creacion,
      correo_electronico || ""
    ];

    await sheets.spreadsheets.values.append({
      spreadsheetId: process.env.SPREADSHEET_ID,
      range: "CLIENTES!A:H",
      valueInputOption: "USER_ENTERED",
      insertDataOption: "INSERT_ROWS",
      requestBody: {
        values: [fila]
      }
    });

    invalidarCache("CLIENTES");

    res.json({
      ok: true,
      cliente: fila
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});

app.put("/clientes/:id", async (req, res) => {
  try {
    const sheets = await getSheets();
    const idBuscado = req.params.id;

    const {
      nombre_completo,
      dni,
      socio_sis,
      celular_general,
      observaciones,
      correo_electronico
    } = req.body;

    const filas = await leerRango("CLIENTES!A:H");
    const indice = filas.findIndex(fila => fila[0] === idBuscado);

    if (indice === -1) {
      return res.status(404).json({
        ok: false,
        error: "Cliente no encontrado"
      });
    }

    const filaActualizada = [
      idBuscado,
      socio_sis || "",
      nombre_completo || "",
      dni || "",
      celular_general || "",
      observaciones || "",
      filas[indice][6] || "",
      correo_electronico || ""
    ];

    await sheets.spreadsheets.values.update({
      spreadsheetId: process.env.SPREADSHEET_ID,
      range: `CLIENTES!A${indice + 1}:H${indice + 1}`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [filaActualizada]
      }
    });

    invalidarCache("CLIENTES");

    res.json({
      ok: true,
      cliente: filaActualizada
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});

function normalizarContactoSIS(contacto) {
  const celular = String(contacto || "").replace(/\D/g, "");
  const correo = String(contacto || "").trim().toLowerCase();
  return { celular, correo };
}

// Informe de calidad de contactos, sin modificar la cartera.
app.get("/contactos/informe", async (req, res) => {
  try {
    const filas = await leerRango("CLIENTES!A:H", { forzar: true });
    const clientes = filas.slice(1);
    const sinCelular = [];
    const sinCorreo = [];
    const correosInvalidos = [];
    const celularesDuplicados = new Map();
    const correosDuplicados = new Map();

    clientes.forEach(fila => {
      const cliente = {
        id: fila[0] || "",
        socio: fila[1] || "",
        nombre: fila[2] || "",
        celular: String(fila[4] || "").trim(),
        correo: String(fila[7] || "").trim()
      };
      if (!cliente.celular) sinCelular.push(cliente);
      if (!cliente.correo) sinCorreo.push(cliente);
      if (cliente.correo && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cliente.correo)) {
        correosInvalidos.push(cliente);
      }
      const celularNormalizado = normalizarContactoSIS(cliente.celular).celular;
      const correoNormalizado = cliente.correo.toLowerCase();
      if (celularNormalizado) {
        if (!celularesDuplicados.has(celularNormalizado)) celularesDuplicados.set(celularNormalizado, []);
        celularesDuplicados.get(celularNormalizado).push(cliente);
      }
      if (correoNormalizado) {
        if (!correosDuplicados.has(correoNormalizado)) correosDuplicados.set(correoNormalizado, []);
        correosDuplicados.get(correoNormalizado).push(cliente);
      }
    });

    res.json({
      ok: true,
      total: clientes.length,
      sinCelular,
      sinCorreo,
      correosInvalidos,
      celularesDuplicados: [...celularesDuplicados.values()].filter(grupo => grupo.length > 1),
      correosDuplicados: [...correosDuplicados.values()].filter(grupo => grupo.length > 1)
    });
  } catch (error) {
    responderError(res, error, "Error al generar el informe de contactos:");
  }
});

// Sincroniza contactos provenientes de SIS sin pisar datos manuales.
app.post("/contactos/sincronizar", async (req, res) => {
  try {
    const contactos = Array.isArray(req.body.contactos)
      ? req.body.contactos
      : [];

    if (!contactos.length) {
      return res.status(400).json({
        ok: false,
        error: "No se recibieron contactos"
      });
    }

    const sheets = await getSheets();
    const filas = await leerRango("CLIENTES!A:H", { forzar: true });
    const porSocio = new Map(
      contactos.map(c => [String(c.socio || "").trim(), c])
    );
    const actualizaciones = [];
    let actualizados = 0;

    filas.slice(1).forEach((fila, indice) => {
      const socio = String(fila[1] || "").trim();
      const contacto = porSocio.get(socio);
      if (!contacto) return;

      const dni = String(fila[3] || "").trim() || String(contacto.dni || "").trim();
      const celularExistente = String(fila[4] || "").trim();
      const celular = celularExistente || normalizarContactoSIS(contacto.celular).celular;
      const observaciones = fila[5] || "";
      const correoExistente = String(fila[7] || "").trim();
      const correo = correoExistente || normalizarContactoSIS(contacto.correo).correo;

      if (dni === String(fila[3] || "").trim() &&
          celular === String(fila[4] || "").trim() &&
          correo === String(fila[7] || "").trim()) return;

      actualizaciones.push({
        range: `CLIENTES!D${indice + 2}:H${indice + 2}`,
        values: [[dni, celular, observaciones, fila[6] || "", correo]]
      });
      actualizados++;
    });

    if (actualizaciones.length) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: process.env.SPREADSHEET_ID,
        requestBody: {
          valueInputOption: "RAW",
          data: actualizaciones
        }
      });
      invalidarCache("CLIENTES");
    }

    res.json({
      ok: true,
      recibidos: contactos.length,
      actualizados
    });
  } catch (error) {
    responderError(res, error, "Error al sincronizar contactos:");
  }
});

app.delete("/clientes/:id", async (req, res) => {
  try {
    const sheets = await getSheets();
    const idBuscado = req.params.id;

    const filas = await leerRango("CLIENTES!A:H");
    const indice = filas.findIndex(fila => fila[0] === idBuscado);

    if (indice === -1) {
      return res.status(404).json({
        ok: false,
        error: "Cliente no encontrado"
      });
    }

    const spreadsheet = await sheets.spreadsheets.get({
      spreadsheetId: process.env.SPREADSHEET_ID
    });

    const hoja = spreadsheet.data.sheets.find(
      s => s.properties.title === "CLIENTES"
    );

    if (!hoja) {
      throw new Error("No se encontró la hoja CLIENTES");
    }

    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: process.env.SPREADSHEET_ID,
      requestBody: {
        requests: [
          {
            deleteDimension: {
              range: {
                sheetId: hoja.properties.sheetId,
                dimension: "ROWS",
                startIndex: indice,
                endIndex: indice + 1
              }
            }
          }
        ]
      }
    });

    invalidarCache("CLIENTES");

    res.json({
      ok: true,
      mensaje: "Cliente eliminado correctamente"
    });

  } catch (error) {
    console.error(error);
    res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});

// =========================
// POLIZAS
// =========================

app.get("/polizas", async (req, res) => {
  try {
    const polizas = await leerRango("POLIZAS!A:M");

    res.json({
      ok: true,
      polizas,
    });
  } catch (error) {
    responderError(res, error, "Error al obtener pólizas:");
  }
});

// GUARDAR NUEVA POLIZA

app.post("/polizas", async (req, res) => {
  try {
    const sheets = await getSheets();

    const {
      cliente_id,
      numero_poliza,
      aseguradora,
      tipo_seguro,
      estado,
      fecha_inicio,
      fecha_vencimiento,
      cuotas,
      descripcion_bien,
      celular_contacto,
      observaciones
    } = req.body;

    if (!cliente_id || !numero_poliza || !aseguradora || !tipo_seguro || !fecha_vencimiento) {
      return res.status(400).json({
        ok: false,
        error: "Faltan campos obligatorios"
      });
    }

    const poliza_id = "POL-" + Date.now();
    const fecha_actualizacion = new Date().toISOString().split("T")[0];

    const fila = [
      poliza_id,
      cliente_id,
      numero_poliza,
      aseguradora,
      tipo_seguro,
      estado || "activa",
      fecha_inicio || "",
      fecha_vencimiento,
      cuotas || "",
      descripcion_bien || "",
      celular_contacto || "",
      observaciones || "",
      fecha_actualizacion
    ];

    await sheets.spreadsheets.values.append({
      spreadsheetId: process.env.SPREADSHEET_ID,
      range: "POLIZAS!A:M",
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: {
        values: [fila]
      }
    });

    invalidarCache("POLIZAS");

    res.json({
      ok: true,
      poliza: fila
    });

  } catch (error) {
    console.error("Error al guardar póliza:", error);
    res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});


// =========================
// IMPORTACIÓN MASIVA DE CARTERA
// =========================

app.post("/importar-cartera", async (req, res) => {
  try {
    const sheets = await getSheets();
    const polizasExcel = req.body.polizas;

    if (!Array.isArray(polizasExcel) || polizasExcel.length === 0) {
      return res.status(400).json({
        ok: false,
        error: "No se recibieron pólizas para importar."
      });
    }

    const reemplazar =
      Boolean(req.body.reemplazar) || req.body.modo === "reemplazar";
    const modo = reemplazar ? "reemplazar" : "actualizar";
    const soloVigentes = req.body.soloVigentes !== false;
    const ahora = new Date();
    const hoyIso =
      `${ahora.getFullYear()}-` +
      `${String(ahora.getMonth() + 1).padStart(2, "0")}-` +
      `${String(ahora.getDate()).padStart(2, "0")}`;

    // En modo reemplazo se guarda un respaldo completo ANTES de borrar nada.
    let respaldo = "";
    let clientes = [];
    let polizasActuales = [];
    let duplicadosEliminados = 0;

    if (reemplazar) {
      const [clientesBackup, polizasBackup, seguimientosBackup, alertasBackup] =
        await Promise.all([
          leerRango("CLIENTES!A:H", { forzar: true }),
          leerRango("POLIZAS!A:M", { forzar: true }),
          leerRango("SEGUIMIENTOS!A:G", { forzar: true }),
          leerRango("ALERTAS!A:F", { forzar: true })
        ]);

      respaldo = respaldarCartera({
        clientes: clientesBackup,
        polizas: polizasBackup,
        seguimientos: seguimientosBackup,
        alertas: alertasBackup
      });

      // Guardamos los clientes actuales solo para rescatar sus datos de
      // contacto (DNI, celular, correo) y volver a asignarlos por socio.
      clientes = clientesBackup;
    } else {
      [clientes, polizasActuales] = await Promise.all([
        leerRango("CLIENTES!A:H"),
        leerRango("POLIZAS!A:M")
      ]);
      duplicadosEliminados = await limpiarDuplicadosPolizas(sheets);
      if (duplicadosEliminados > 0) {
        polizasActuales = await leerRango("POLIZAS!A:M", { forzar: true });
      }
    }

    const normalizar = valor =>
      String(valor || "").trim().toLowerCase();

    // Datos de contacto existentes, indexados por número de socio.
    // El Excel del SIS no trae DNI, celular ni correo, así que los
    // conservamos desde la base actual para no perderlos al reemplazar.
    const contactosPorSocio = new Map();

    clientes.slice(1).forEach(fila => {
      const socio = normalizar(fila[1]);
      if (!socio) return;

      const tieneDatos =
        String(fila[3] || "").trim() ||
        String(fila[4] || "").trim() ||
        String(fila[5] || "").trim() ||
        String(fila[7] || "").trim();

      if (tieneDatos) contactosPorSocio.set(socio, fila);
    });

    // Índice de clientes por número de socio (solo para importaciones
    // que agregan datos sin borrar los existentes).
    const clientesPorSocio = new Map();

    if (!reemplazar) {
      clientes.slice(1).forEach(fila => {
        const socio = normalizar(fila[1]);
        if (socio) clientesPorSocio.set(socio, fila);
      });
    }

    // Índice de pólizas existentes por número (para actualizarlas).
    const polizasPorNumero = new Map();

    polizasActuales.slice(1).forEach((fila, indice) => {
      const numero = normalizar(fila[2]);
      if (numero) polizasPorNumero.set(numero, { fila, indice: indice + 1 });
    });

    // Índice de pólizas existentes
    const polizasExistentes = new Set();

    polizasActuales.slice(1).forEach(fila => {
      const clave = `${normalizar(fila[1])}|${normalizar(fila[2])}`;
      polizasExistentes.add(clave);
    });

    const nuevosClientes = [];
    const nuevasPolizas = [];
    const actualizaciones = [];

    let clientesCreados = 0;
    let polizasDuplicadas = 0;
    let polizasActualizadas = 0;
    let polizasCanceladas = 0;
    let filasSinDatos = 0;
    let filasOmitidas = 0;

    for (const item of polizasExcel) {
      const numeroPoliza = String(item.poliza || "").trim();
      const socioCompleto = String(item.socio || "").trim();

      if (!numeroPoliza || !socioCompleto) {
        filasSinDatos++;
        continue;
      }

      const estadoItem = normalizar(item.estado);

      // Si el export trae la póliza como Anulada o Inhabilitada, la
      // marcamos como cancelada en lugar de borrarla.
      if (
        modo === "actualizar" &&
        estadoItem &&
        !ESTADOS_VIGENTES.includes(estadoItem)
      ) {
        const existente = polizasPorNumero.get(normalizar(numeroPoliza));

        if (existente) {
          const fila = [...existente.fila];
          fila[5] = "cancelada";
          fila[12] = new Date().toISOString().split("T")[0];

          actualizaciones.push({
            range: `POLIZAS!A${existente.indice}:M${existente.indice}`,
            values: [fila]
          });

          polizasCanceladas++;
        }

        filasOmitidas++;
        continue;
      }

      // Solo cargamos pólizas emitidas/activas y no vencidas.
      if (soloVigentes && !polizaEstaVigente(item, hoyIso)) {
        filasOmitidas++;
        continue;
      }

      // Separar número de socio y nombre
      const partes = socioCompleto.match(/^(\d+)\s*[-–]\s*(.*)$/);

      if (!partes) {
        filasSinDatos++;
        continue;
      }

      const socio = partes[1].trim();
      const nombre = partes[2].trim();
      const socioClave = normalizar(socio);

      if (!nombre) {
        filasSinDatos++;
        continue;
      }

      // Buscar o crear cliente
      let cliente = clientesPorSocio.get(socioClave);

      if (!cliente) {
        const clienteId = `CLI-${Date.now()}-${clientesCreados + 1}`;
        const contacto = contactosPorSocio.get(socioClave) || [];

        cliente = [
          clienteId,
          socio,
          nombre,
          contacto[3] || "",
          contacto[4] || "",
          contacto[5] || "",
          contacto[6] || new Date().toISOString().split("T")[0],
          contacto[7] || ""
        ];

        nuevosClientes.push(cliente);
        clientesPorSocio.set(socioClave, cliente);
        clientesCreados++;
      }

      const clienteId = cliente[0];
      const clavePoliza = `${normalizar(clienteId)}|${normalizar(numeroPoliza)}`;

      // En modo actualizar el match se hace por número de póliza más abajo.
      // El control de duplicados solo aplica cuando se agregan datos.
      if (modo !== "actualizar" && polizasExistentes.has(clavePoliza)) {
        polizasDuplicadas++;
        continue;
      }

      // Identificar tipo de seguro por descripción
      const descripcion = String(item.descripcion || "").trim();
      const descripcionNormalizada = normalizar(descripcion);

      let tipoSeguro = "otros";

      if (
        descripcionNormalizada.includes("vehiculo") ||
        descripcionNormalizada.includes("automotor") ||
        descripcionNormalizada.includes("moto")
      ) {
        tipoSeguro = "auto";
      } else if (descripcionNormalizada.includes("hogar")) {
        tipoSeguro = "hogar";
      } else if (descripcionNormalizada.includes("vida")) {
        tipoSeguro = "vida";
      }

      // Modo actualizar: si la póliza ya existe, se actualizan sus datos
      // conservando su ID. Nunca se borra nada.
      const polizaExistente = polizasPorNumero.get(normalizar(numeroPoliza));

      if (modo === "actualizar" && polizaExistente) {
        const anterior = polizaExistente.fila;

        actualizaciones.push({
          range: `POLIZAS!A${polizaExistente.indice}:M${polizaExistente.indice}`,
          values: [[
            anterior[0] || `POL-${Date.now()}-${polizasActualizadas + 1}`,
            clienteId,
            numeroPoliza,
            "rus",
            tipoSeguro,
            "activa",
            normalizarFecha(item.inicio) || anterior[6] || "",
            normalizarFecha(item.fin) || anterior[7] || "",
            item.cuotas || anterior[8] || "",
            descripcion || anterior[9] || "",
            cliente[4] || anterior[10] || "",
            item.productor || anterior[11] || "",
            new Date().toISOString().split("T")[0]
          ]]
        });

        polizasActualizadas++;
        continue;
      }

      const polizaId = `POL-${Date.now()}-${nuevasPolizas.length + 1}`;

      nuevasPolizas.push([
        polizaId,
        clienteId,
        numeroPoliza,
        "rus",
        tipoSeguro,
        "activa",
        normalizarFecha(item.inicio),
        normalizarFecha(item.fin),
        item.cuotas || "",
        descripcion,
        cliente[4] || "",
        item.productor || "",
        new Date().toISOString().split("T")[0]
      ]);

      polizasExistentes.add(clavePoliza);
    }

    // Modo reemplazo: se vacían las hojas (los encabezados se conservan)
    // y recién después se cargan los datos nuevos.
    if (reemplazar) {
      await Promise.all([
        limpiarHoja("CLIENTES!A2:H"),
        limpiarHoja("POLIZAS!A2:M"),
        limpiarHoja("SEGUIMIENTOS!A2:G"),
        limpiarHoja("ALERTAS!A2:F")
      ]);
    }

    // Actualizar pólizas existentes (modo actualizar)
    if (actualizaciones.length > 0) {
      await sheets.spreadsheets.values.batchUpdate({
        spreadsheetId: process.env.SPREADSHEET_ID,
        requestBody: {
          valueInputOption: "RAW",
          data: actualizaciones
        }
      });
    }

    // Guardar clientes nuevos
    if (nuevosClientes.length > 0) {
      await sheets.spreadsheets.values.append({
        spreadsheetId: process.env.SPREADSHEET_ID,
        range: "CLIENTES!A:H",
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: {
          values: nuevosClientes
        }
      });
    }

    // Guardar pólizas nuevas
    if (nuevasPolizas.length > 0) {
      await sheets.spreadsheets.values.append({
        spreadsheetId: process.env.SPREADSHEET_ID,
        range: "POLIZAS!A:M",
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: {
          values: nuevasPolizas
        }
      });
    }

    if (reemplazar) {
      invalidarCache();
    } else {
      if (nuevosClientes.length > 0) invalidarCache("CLIENTES");
      if (nuevasPolizas.length > 0 || actualizaciones.length > 0) {
        invalidarCache("POLIZAS");
      }
    }

    res.json({
      ok: true,
      mensaje: reemplazar
        ? "Cartera reemplazada correctamente."
        : "Cartera actualizada correctamente.",
      modo,
      reemplazo: reemplazar,
      respaldo,
      clientesCreados,
      polizasImportadas: nuevasPolizas.length,
      polizasActualizadas,
      polizasCanceladas,
      polizasDuplicadas,
      duplicadosEliminados,
      filasSinDatos,
      filasOmitidas
    });

  } catch (error) {
    console.error("Error al importar cartera:", error);

    res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});


// EDITAR POLIZA
app.put("/polizas/:id", async (req, res) => {
  try {
    const sheets = await getSheets();
    const idBuscado = req.params.id;

    const filas = await leerRango("POLIZAS!A:M");
    const indice = filas.findIndex(fila => fila[0] === idBuscado);

    if (indice === -1) {
      return res.status(404).json({
        ok: false,
        error: "Póliza no encontrada"
      });
    }

    const datos = req.body;
    const filaAnterior = filas[indice];

    const filaActualizada = [
      idBuscado,
      datos.cliente_id ?? filaAnterior[1] ?? "",
      datos.numero_poliza ?? filaAnterior[2] ?? "",
      datos.aseguradora ?? filaAnterior[3] ?? "",
      datos.tipo_seguro ?? filaAnterior[4] ?? "",
      datos.estado ?? filaAnterior[5] ?? "",
      datos.fecha_inicio ?? filaAnterior[6] ?? "",
      datos.fecha_vencimiento ?? filaAnterior[7] ?? "",
      datos.cuotas ?? filaAnterior[8] ?? "",
      datos.descripcion_bien ?? filaAnterior[9] ?? "",
      datos.celular_contacto ?? filaAnterior[10] ?? "",
      datos.observaciones ?? filaAnterior[11] ?? "",
      new Date().toISOString().split("T")[0]
    ];

    await sheets.spreadsheets.values.update({
      spreadsheetId: process.env.SPREADSHEET_ID,
      range: `POLIZAS!A${indice + 1}:M${indice + 1}`,
      valueInputOption: "RAW",
      requestBody: {
        values: [filaActualizada]
      }
    });

    invalidarCache("POLIZAS");

    res.json({
      ok: true,
      poliza: filaActualizada
    });

  } catch (error) {
    console.error("Error al editar póliza:", error);
    res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});


// ELIMINAR POLIZA
app.delete("/polizas/:id", async (req, res) => {
  try {
    const sheets = await getSheets();
    const idBuscado = req.params.id;

    const filas = await leerRango("POLIZAS!A:M");
    const indice = filas.findIndex(fila => fila[0] === idBuscado);

    if (indice === -1) {
      return res.status(404).json({
        ok: false,
        error: "Póliza no encontrada"
      });
    }

    const spreadsheet = await sheets.spreadsheets.get({
      spreadsheetId: process.env.SPREADSHEET_ID
    });

    const hoja = spreadsheet.data.sheets.find(
      s => s.properties.title === "POLIZAS"
    );

    if (!hoja) {
      throw new Error("No se encontró la hoja POLIZAS");
    }

    await sheets.spreadsheets.batchUpdate({
      spreadsheetId: process.env.SPREADSHEET_ID,
      requestBody: {
        requests: [
          {
            deleteDimension: {
              range: {
                sheetId: hoja.properties.sheetId,
                dimension: "ROWS",
                startIndex: indice,
                endIndex: indice + 1
              }
            }
          }
        ]
      }
    });

    invalidarCache("POLIZAS");

    res.json({
      ok: true,
      mensaje: "Póliza eliminada correctamente"
    });

  } catch (error) {
    console.error("Error al eliminar póliza:", error);
    res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});

// =========================
// SEGUIMIENTOS
// =========================

app.get("/seguimientos", async (req, res) => {
  try {
    const seguimientos = await leerRango("SEGUIMIENTOS!A:G");

    res.json({
      ok: true,
      seguimientos,
    });
  } catch (error) {
    responderError(res, error, "Error al obtener seguimientos:");
  }
});

// =========================
// SEGUIMIENTOS - CREAR
// =========================

app.post('/seguimientos', async (req, res) => {
  try {
    const {
      poliza_id,
      fecha_contacto,
      tipo_contacto,
      estado_seguimiento,
      nota,
      proximo_contacto
    } = req.body;

    if (!poliza_id) {
      return res.status(400).json({
        ok: false,
        error: 'La póliza es obligatoria'
      });
    }

    const sheets = await getSheets();

    const id = 'SEG-' + Date.now();

    await sheets.spreadsheets.values.append({
      spreadsheetId: process.env.SPREADSHEET_ID,
      range: 'SEGUIMIENTOS!A:G',
      valueInputOption: 'USER_ENTERED',
      insertDataOption: 'INSERT_ROWS',
      requestBody: {
        values: [[
          id,
          poliza_id,
          fecha_contacto || "",
          tipo_contacto || "",
          estado_seguimiento || "Pendiente",
          nota || "",
          proximo_contacto || ""
        ]]
      }
    });

    invalidarCache("SEGUIMIENTOS");

    res.json({
      ok: true,
      success: true,
      seguimiento_id: id
    });

  } catch (error) {
    console.error('Error al guardar seguimiento:', error);
    res.status(500).json({
      error: 'Error al guardar seguimiento'
    });
  }
});

// =========================
// RENOVACIONES
// =========================

app.get("/renovaciones", async (req, res) => {
  try {
    const renovaciones = await leerRango("RENOVACIONES!A:J");

    res.json({
      ok: true,
      renovaciones,
    });
  } catch (error) {
    responderError(res, error, "Error al obtener renovaciones:");
  }
});

// Estado comercial manual de una renovación. Se guarda separado del estado
// oficial de la póliza, que siempre lo determina el Excel SIS.
app.put("/renovaciones/:polizaId", async (req, res) => {
  try {
    const sheets = await getSheets();
    const polizaId = req.params.polizaId;
    const estadosPermitidos = [
      "Pendiente",
      "Contactada",
      "Renovada",
      "No renovada"
    ];
    const estado = String(req.body.estado || "").trim();

    if (!estadosPermitidos.includes(estado)) {
      return res.status(400).json({
        ok: false,
        error: "Estado de renovación inválido"
      });
    }

    const filas = await leerRango("RENOVACIONES!A:J", { forzar: true });
    const encabezados = filas[0] || [];
    const filaEncontrada = filas.findIndex(
      fila => String(fila[1] || "") === String(polizaId)
    );
    const ahora = new Date().toISOString();

    // Amplía la hoja existente sin modificar las columnas históricas.
    if (encabezados[8] !== "estado_manual" || encabezados[9] !== "fecha_estado_manual") {
      await sheets.spreadsheets.values.update({
        spreadsheetId: process.env.SPREADSHEET_ID,
        range: "RENOVACIONES!I1:J1",
        valueInputOption: "RAW",
        requestBody: {
          values: [["estado_manual", "fecha_estado_manual"]]
        }
      });
    }

    if (filaEncontrada >= 1) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: process.env.SPREADSHEET_ID,
        range: `RENOVACIONES!I${filaEncontrada + 1}:J${filaEncontrada + 1}`,
        valueInputOption: "RAW",
        requestBody: { values: [[estado, ahora]] }
      });
    } else {
      await sheets.spreadsheets.values.append({
        spreadsheetId: process.env.SPREADSHEET_ID,
        range: "RENOVACIONES!A:J",
        valueInputOption: "RAW",
        insertDataOption: "INSERT_ROWS",
        requestBody: {
          values: [[
            `REN-${Date.now()}`,
            polizaId,
            "",
            ahora.slice(0, 10),
            "",
            "",
            "",
            "Estado comercial cargado desde Renovaciones",
            estado,
            ahora
          ]]
        }
      });
    }

    res.json({ ok: true, estado, fecha: ahora });
  } catch (error) {
    console.error("Error al guardar estado de renovación:", error);
    res.status(500).json({
      ok: false,
      error: "No se pudo guardar el estado de renovación"
    });
  }
});

// =========================
// ALERTAS
// =========================

app.get("/alertas", async (req, res) => {
  try {
    const alertas = await leerRango("ALERTAS!A:F");

    res.json({
      ok: true,
      alertas,
    });
  } catch (error) {
    responderError(res, error, "Error al obtener alertas:");
  }
});

// =========================
// RESOLVER ALERTA
// =========================

app.put("/alertas/:id/resolver", async (req, res) => {
  try {
    const sheets = await getSheets();
    const idBuscado = req.params.id;

    const alertas = await leerRango("ALERTAS!A:F");

    const indice = alertas.findIndex(
      (fila, i) => i > 0 && fila[0] === idBuscado
    );

    if (indice === -1) {
      return res.status(404).json({
        ok: false,
        error: "Alerta no encontrada"
      });
    }

    const fecha = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Argentina/Buenos_Aires",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());

    await sheets.spreadsheets.values.update({
      spreadsheetId: process.env.SPREADSHEET_ID,
      range: `ALERTAS!E${indice + 1}:F${indice + 1}`,
      valueInputOption: "USER_ENTERED",
      requestBody: {
        values: [["Resuelta", fecha]]
      }
    });

    invalidarCache("ALERTAS");

    res.json({
      ok: true,
      mensaje: "Alerta resuelta correctamente"
    });

  } catch (error) {
    console.error("Error al resolver alerta:", error);

    res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});

const SYNC_ALERTAS_MS = Number(process.env.SYNC_ALERTAS_MS) || 30000;

app.post("/alertas/sincronizar", async (req, res) => {
  try {
    // Evita repetir la sincronización cada vez que se abre la pantalla.
    if (
      !req.query.forzar &&
      Date.now() - ultimaSincronizacionAlertas < SYNC_ALERTAS_MS
    ) {
      return res.json({
        ok: true,
        mensaje: "Sincronización reciente, sin cambios",
        nuevas: 0,
        omitida: true
      });
    }

    const sheets = await getSheets();

    const [polizas, alertas] = await Promise.all([
      leerRango("POLIZAS!A:M"),
      leerRango("ALERTAS!A:F")
    ]);

    const hoyTexto = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Argentina/Buenos_Aires",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());

    const [anio, mes, dia] = hoyTexto.split("-").map(Number);
    const hoyUTC = Date.UTC(anio, mes - 1, dia);

    const alertasExistentes = new Set(
      alertas.slice(1).map(a => `${a[1]}_${a[2]}`)
    );

    const nuevasAlertas = [];

    for (const p of polizas.slice(1)) {
      const polizaId = p[0];
      const vencimiento = p[7];
      const estado = String(p[5] || "").trim().toLowerCase();

      if (!polizaId || !vencimiento) continue;

      if (estado && !["activa", "activo"].includes(estado)) continue;

      const [anioV, mesV, diaV] = vencimiento.split("-").map(Number);

      if (!anioV || !mesV || !diaV) continue;

      const vencimientoUTC = Date.UTC(anioV, mesV - 1, diaV);
      const diasRestantes = Math.round(
        (vencimientoUTC - hoyUTC) / 86400000
      );

      let tipoAlerta = "";

      if (diasRestantes < 0) {
        tipoAlerta = "POLIZA_VENCIDA";
      } else if (diasRestantes <= 10) {
        tipoAlerta = "PROXIMO_VENCIMIENTO";
      }

      if (!tipoAlerta) continue;

      const clave = `${polizaId}_${tipoAlerta}`;

      if (alertasExistentes.has(clave)) continue;

      nuevasAlertas.push([
        "ALT-" + Date.now() + "-" + nuevasAlertas.length,
        polizaId,
        tipoAlerta,
        hoyTexto,
        "Pendiente",
        ""
      ]);

      alertasExistentes.add(clave);
    }

    if (nuevasAlertas.length > 0) {
      await sheets.spreadsheets.values.append({
        spreadsheetId: process.env.SPREADSHEET_ID,
        range: "ALERTAS!A:F",
        valueInputOption: "USER_ENTERED",
        insertDataOption: "INSERT_ROWS",
        requestBody: {
          values: nuevasAlertas
        }
      });

      invalidarCache("ALERTAS");
    }

    ultimaSincronizacionAlertas = Date.now();

    res.json({
      ok: true,
      mensaje: "Alertas sincronizadas correctamente",
      nuevas: nuevasAlertas.length
    });

  } catch (error) {
    console.error("Error al sincronizar alertas:", error);

    res.status(500).json({
      ok: false,
      error: error.message
    });
  }
});

// =========================
// CONFIGURACION
// =========================

app.get("/config", async (req, res) => {
  try {
    const config = await leerRango("CONFIG!A:B");

    res.json({
      ok: true,
      config,
    });
  } catch (error) {
    responderError(res, error, "Error al obtener configuración:");
  }
});

app.post("/whatsapp/enviar", async (req, res) => {
  try {
    const { telefono, mensaje } = req.body;

    const respuesta = await fetch(
      `https://graph.facebook.com/v22.0/${process.env.WHATSAPP_PHONE_ID}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: telefono,
          type: "text",
          text: { body: mensaje }
        })
      }
    );

    const datos = await respuesta.json();

    if (!respuesta.ok) {
      return res.status(400).json(datos);
    }

    res.json({ ok: true, datos });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post("/email/enviar", async (req, res) => {
  try {
    const { destinatario, asunto, mensaje } = req.body;

    if (!destinatario || !asunto || !mensaje) {
      return res.status(400).json({
        error: "Faltan datos para enviar el correo"
      });
    }

    await enviarCorreo(destinatario, asunto, mensaje);

    res.json({
      ok: true,
      mensaje: "Correo enviado correctamente"
    });

  } catch (error) {
    console.error("Error enviando correo:", error);

    res.status(500).json({
      error: "No se pudo enviar el correo"
    });
  }
});

// =========================
// SEGUROGEST - AVISOS AUTOMATICOS
// =========================

async function revisarVencimientos() {
  try {
    console.log("Revisando vencimientos...");

    const sheets = await getSheets();

    const [polizas, clientes, seguimientos] = await Promise.all([
      leerRango("POLIZAS!A:M"),
      leerRango("CLIENTES!A:H"),
      leerRango("SEGUIMIENTOS!A:G")
    ]);

    const clientesPorId = new Map(
      clientes.slice(1).map(cliente => [cliente[0], cliente])
    );

    const hoyTexto = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Argentina/Buenos_Aires",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date());

    const [anio, mes, dia] = hoyTexto.split("-").map(Number);
    const hoyUTC = Date.UTC(anio, mes - 1, dia);

    for (const poliza of polizas.slice(1)) {

      const polizaId = poliza[0];
      const clienteId = poliza[1];
      const numeroPoliza = poliza[2];
      const aseguradora = poliza[3];
      const tipoSeguro = poliza[4];
      const estado = poliza[5];
      const vencimiento = poliza[7];
      const descripcionBien = poliza[9] || "";

      if (!polizaId || !vencimiento) continue;

      if (estado && !["activa", "activo"].includes(
        estado.toString().trim().toLowerCase()
      )) {
        continue;
      }

      const [anioV, mesV, diaV] = vencimiento.split("-").map(Number);

      if (!anioV || !mesV || !diaV) continue;

      const vencimientoUTC = Date.UTC(anioV, mesV - 1, diaV);
      const diasRestantes = Math.round(
        (vencimientoUTC - hoyUTC) / 86400000
      );

      if (diasRestantes !== 10 && diasRestantes !== 0) continue;

      const cliente = clientesPorId.get(clienteId);

      if (!cliente) continue;

      const nombreCliente = cliente[2] || "Cliente";
      const correo = cliente[7];

      if (!correo || !correo.trim()) {
        console.log(`Sin correo: ${nombreCliente}`);
        continue;
      }

      const tipoAviso = diasRestantes === 10
        ? "AVISO_10_DIAS"
        : "AVISO_DIA_VENCIMIENTO";

      // Evitar avisos duplicados
      const yaEnviado = seguimientos.some(s =>
        s[1] === polizaId &&
        (s[5] || "").includes(tipoAviso)
      );

      if (yaEnviado) {
        console.log(`Aviso ya registrado: ${polizaId} - ${tipoAviso}`);
        continue;
      }

      const fechaFormateada = `${diaV.toString().padStart(2, "0")}/${mesV.toString().padStart(2, "0")}/${anioV}`;

      const mensajeWhatsApp = encodeURIComponent(
        `Hola Rubén, quiero consultar sobre la renovación de mi póliza ${numeroPoliza}.`
      );

      const enlaceWhatsApp =
        `https://wa.me/5493754415635?text=${mensajeWhatsApp}`;

      let asunto;
      let cuerpo;

      if (diasRestantes === 10) {
        asunto = "Tu póliza está próxima a vencer";

        cuerpo = `
Hola ${nombreCliente},

Te informamos que tu póliza está próxima a vencer.

Detalles de tu póliza:

Tipo de seguro: ${tipoSeguro}
Aseguradora: ${aseguradora}
Número de póliza: ${numeroPoliza}
${descripcionBien ? `Bien asegurado: ${descripcionBien}\n` : ""}
Fecha de vencimiento: ${fechaFormateada}

Te recomendamos contactarnos con anticipación para gestionar la renovación.

Contactanos por WhatsApp:
${enlaceWhatsApp}

Saludos cordiales,
Rubén Da Silva
Asesor de seguros

Este correo fue enviado automáticamente por el sistema SEGUROGEST.
Por favor, utilizá el botón de contacto para comunicarte.
`;
      } else {
        asunto = "Hoy vence tu póliza";

        cuerpo = `
Hola ${nombreCliente},

Te recordamos que HOY vence tu póliza.

Detalles de tu póliza:

Tipo de seguro: ${tipoSeguro}
Aseguradora: ${aseguradora}
Número de póliza: ${numeroPoliza}
${descripcionBien ? `Bien asegurado: ${descripcionBien}\n` : ""}
Fecha de vencimiento: ${fechaFormateada}

Si aún no te has contactado con nosotros para gestionar la renovación, podés hacerlo a través del siguiente enlace:

${enlaceWhatsApp}

Saludos cordiales,
Rubén Da Silva
Asesor de seguros

Este correo fue enviado automáticamente por el sistema SEGUROGEST.
Por favor, utilizá el botón de contacto para comunicarte.
`;
      }

const html = `
<div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;background:#f4f6f4;padding:25px;border-radius:12px;color:#333;">
  <div style="background:#1f2937;padding:20px;text-align:center;border-radius:10px;">
    <h1 style="color:#ffffff;margin:0;">SEGUROGEST</h1>
  </div>

  <div style="background:white;padding:25px;margin-top:20px;border-radius:10px;">
    <h2 style="color:#1f2937;">
      ${diasRestantes === 10 ? "Tu póliza está próxima a vencer" : "Hoy vence tu póliza"}
    </h2>

    <p>Hola <strong>${nombreCliente}</strong>,</p>

    <p>
      ${diasRestantes === 10
        ? "Te informamos que tu póliza está próxima a vencer."
        : "Te recordamos que hoy vence tu póliza."}
    </p>

    <div style="background:#f3f4f6;padding:15px;border-radius:8px;">
      <p><strong>Tipo de seguro:</strong> ${poliza[4]}</p>
      <p><strong>Aseguradora:</strong> ${poliza[3]}</p>
      <p><strong>Número de póliza:</strong> ${poliza[2]}</p>
      <p><strong>Bien asegurado:</strong> ${poliza[9] || "-"}</p>
      <p><strong>Vencimiento:</strong> ${fechaFormateada}</p>
    </div>

    <p style="margin-top:20px;">
      Te recomendamos contactarnos para gestionar la renovación.
    </p>

    <div style="text-align:center;margin:30px 0;">
      <a href="${enlaceWhatsApp}"
         style="background:#25D366;color:white;padding:15px 25px;text-decoration:none;border-radius:8px;font-weight:bold;display:inline-block;">
         CONTACTAR POR WHATSAPP
      </a>
    </div>

    <p>Saludos cordiales,</p>
    <p><strong>Rubén Da Silva</strong><br>Asesor de seguros</p>
  </div>

  <div style="text-align:center;color:#777;font-size:12px;margin-top:20px;">
    Este correo fue enviado automáticamente por el sistema SEGUROGEST.
    <br>Por favor, utilizá el botón de contacto para comunicarte.
  </div>
</div>
`;

await enviarCorreo(correo, asunto, cuerpo, html);

      // Registrar el envío en SEGUIMIENTOS
      const idSeguimiento = "SEG-" + Date.now();

      await sheets.spreadsheets.values.append({
        spreadsheetId: process.env.SPREADSHEET_ID,
        range: "SEGUIMIENTOS!A:G",
        valueInputOption: "USER_ENTERED",
        insertDataOption: "INSERT_ROWS",
        requestBody: {
          values: [[
            idSeguimiento,
            polizaId,
            hoyTexto,
            "Email automático",
            "Enviado",
            `${tipoAviso} - ${asunto}`,
            ""
          ]]
        }
      });

      invalidarCache("SEGUIMIENTOS");

      seguimientos.push([
        idSeguimiento,
        polizaId,
        hoyTexto,
        "Email automático",
        "Enviado",
        `${tipoAviso} - ${asunto}`,
        ""
      ]);

      console.log(`Correo enviado a ${nombreCliente}: ${tipoAviso}`);
    }

    console.log("Revisión finalizada.");

  } catch (error) {
    console.error("Error revisando vencimientos:", error);
  }
}

async function respaldarCarteraAutomaticamente() {
  try {
    const [clientes, polizas, seguimientos, alertas, renovaciones] =
      await Promise.all([
        leerRango("CLIENTES!A:H", { forzar: true }),
        leerRango("POLIZAS!A:M", { forzar: true }),
        leerRango("SEGUIMIENTOS!A:G", { forzar: true }),
        leerRango("ALERTAS!A:F", { forzar: true }),
        leerRango("RENOVACIONES!A:J", { forzar: true })
      ]);

    const ruta = respaldarCartera({
      clientes,
      polizas,
      seguimientos,
      alertas,
      renovaciones
    });

    console.log(`Backup automático creado: ${ruta}`);
  } catch (error) {
    console.error("Error en backup automático:", error.message);
  }
}

// Revisar vencimientos todos los días a las 09:00
cron.schedule("0 9 * * *", () => {
  revisarVencimientos();
});

// Backup diario de toda la cartera y del seguimiento comercial.
cron.schedule("0 2 * * *", () => {
  respaldarCarteraAutomaticamente();
});

app.get("/test-vencimientos", pruebasHabilitadas, async (req, res) => {
  try {
    const polizas = await leerRango("POLIZAS!A:M");

    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);

    const resultados = polizas.slice(1).map(p => {
      const fecha = new Date(p[7] + "T00:00:00");
      const dias = Math.round((fecha - hoy) / 86400000);

      return {
        poliza: p[2],
        vencimiento: p[7],
        dias_restantes: dias,
        aviso: dias === 10
          ? "Aviso 10 días"
          : dias === 0
          ? "Aviso hoy"
          : "Sin aviso"
      };
    });

    res.json(resultados);

  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// =========================
// TEST EMAIL VENCIMIENTO
// =========================

app.post("/test-email-vencimiento", pruebasHabilitadas, async (req, res) => {
  try {
    const polizas = await leerRango("POLIZAS!A:M");
    const poliza = polizas.find(f => f[2] === "6854968469");

    if (!poliza) {
      return res.status(404).send("No se encontró la póliza de prueba.");
    }

    const clientes = await leerRango("CLIENTES!A:H");
    const cliente = clientes.find(c => c[0] === poliza[1]);

    if (!cliente) {
      return res.status(404).send("No se encontró el cliente.");
    }

    const nombreCliente = cliente[2];
    const correo = cliente[7];
    const fechaFormateada = poliza[7];

    if (!correo) {
      return res.status(400).send("El cliente no tiene correo.");
    }

    const mensaje = `Hola ${nombreCliente}, este es un aviso de prueba de SEGUROGEST.`;

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:25px;border:1px solid #ddd;border-radius:12px;">
        <h2 style="color:#1e3a8a;">SEGUROGEST</h2>
        <p>Hola <b>${nombreCliente}</b>,</p>
        <p>Te recordamos que tu póliza tiene un vencimiento programado para el <b>${fechaFormateada}</b>.</p>
        <p>Si necesitás realizar una consulta o renovación, podés comunicarte directamente con tu asesor.</p>
        <a href="https://wa.me/5493754415635"
           style="display:inline-block;padding:12px 20px;background:#25D366;color:white;text-decoration:none;border-radius:8px;">
           Contactar por WhatsApp
        </a>
        <p style="margin-top:25px;">Saludos cordiales,<br><b>Rubén Da Silva</b><br>Asesor de seguros</p>
        <hr>
        <small>Este correo fue enviado automáticamente por el sistema SEGUROGEST.</small>
      </div>
    `;

    await enviarCorreo(
      correo,
      "TEST - Aviso de vencimiento | SEGUROGEST",
      mensaje,
      html
    );

    res.send("Correo de prueba enviado correctamente.");
  } catch (error) {
    console.error(error);
    res.status(500).send("Error enviando correo: " + error.message);
  }
});

// =========================
// PRUEBA AUTOMATICA AISLADA
// =========================

app.post("/test-automatico-poliza", pruebasHabilitadas, async (req, res) => {
  try {
    const sheets = await getSheets();

    const [polizas, clientes, seguimientos] = await Promise.all([
      leerRango("POLIZAS!A:M"),
      leerRango("CLIENTES!A:H"),
      leerRango("SEGUIMIENTOS!A:G")
    ]);

    const poliza = polizas.find(f => f[2] === "6854968469");

    if (!poliza) {
      return res.status(404).send("No se encontró la póliza de prueba.");
    }

    const polizaId = poliza[0];
    const clienteId = poliza[1];

    const cliente = clientes.find(c => c[0] === clienteId);

    if (!cliente) {
      return res.status(404).send("No se encontró el cliente.");
    }

    const nombreCliente = cliente[2] || "Cliente";
    const correo = cliente[7];

    if (!correo || !correo.trim()) {
      return res.status(400).send("El cliente no tiene correo.");
    }

    const tipoAviso = "PRUEBA_AUTOMATICA";

    const yaEnviado = seguimientos.some(s =>
      s[1] === polizaId &&
      (s[5] || "").includes(tipoAviso)
    );

    if (yaEnviado) {
      return res.send("La prueba ya fue enviada anteriormente.");
    }

    const fechaVencimiento = poliza[7];
    const numeroPoliza = poliza[2];
    const aseguradora = poliza[3];
    const tipoSeguro = poliza[4];
    const descripcionBien = poliza[9] || "";

    const mensaje = `
Hola ${nombreCliente},

Este es un correo de prueba del sistema automático SEGUROGEST.

Tipo de seguro: ${tipoSeguro}
Aseguradora: ${aseguradora}
Número de póliza: ${numeroPoliza}
Bien asegurado: ${descripcionBien}
Vencimiento: ${fechaVencimiento}

Saludos cordiales,
Rubén Da Silva
Asesor de seguros
`;

    const html = `
    <div style="font-family:Arial,sans-serif;max-width:600px;margin:auto;padding:25px;border:1px solid #ddd;border-radius:12px;">
      <h2 style="color:#1f2937;">SEGUROGEST - Prueba automática</h2>
      <p>Hola <strong>${nombreCliente}</strong>,</p>
      <p>Este es un correo de prueba del sistema automático.</p>
      <p><strong>Tipo de seguro:</strong> ${tipoSeguro}</p>
      <p><strong>Aseguradora:</strong> ${aseguradora}</p>
      <p><strong>Número de póliza:</strong> ${numeroPoliza}</p>
      <p><strong>Bien asegurado:</strong> ${descripcionBien || "-"}</p>
      <p><strong>Vencimiento:</strong> ${fechaVencimiento}</p>
      <p>Saludos cordiales,<br><strong>Rubén Da Silva</strong><br>Asesor de seguros</p>
    </div>
    `;

    await enviarCorreo(
      correo,
      "PRUEBA AUTOMATICA | SEGUROGEST",
      mensaje,
      html
    );

    await sheets.spreadsheets.values.append({
      spreadsheetId: process.env.SPREADSHEET_ID,
      range: "SEGUIMIENTOS!A:G",
      valueInputOption: "USER_ENTERED",
      insertDataOption: "INSERT_ROWS",
      requestBody: {
        values: [[
          "SEG-" + Date.now(),
          polizaId,
          new Date().toISOString().slice(0, 10),
          "Email automático de prueba",
          "Enviado",
          `${tipoAviso} - Prueba aislada`,
          ""
        ]]
      }
    });

    invalidarCache("SEGUIMIENTOS");

    res.send("Prueba automática enviada y registrada correctamente.");

  } catch (error) {
    console.error(error);
    res.status(500).send("Error: " + error.message);
  }
});

// =========================
// SERVIDOR
// =========================

app.use(
  express.static(path.join(__dirname, "public"), {
    maxAge: 0,
    etag: true,
  })
);

app.use((req, res) => {
  res.status(404).json({ ok: false, error: "Ruta no encontrada" });
});

app.listen(PORT, HOST, () => {
  console.log(`SEGUROGEST funcionando en http://${HOST}:${PORT}`);
});
