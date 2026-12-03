// SEGUROGEST - Frontend

// =========================
// CAPA DE DATOS CON CACHE
// =========================

const API_CACHE_TTL_MS = 15000;
const apiCache = new Map();
const API_BASE = String(window.SEGUROGEST_API_URL || '').replace(/\/$/, '');

function apiUrl(ruta) {
  return `${API_BASE}${ruta}`;
}

function apiFetch(ruta, opciones = {}) {
  const token = localStorage.getItem('segurogest_session_token');
  const headers = new Headers(opciones.headers || {});
  if (token) headers.set('Authorization', `Bearer ${token}`);

  return fetch(apiUrl(ruta), {
    ...opciones,
    headers,
    credentials: 'include'
  });
}

function mostrarLogin() {
  if (document.getElementById('loginSeguroGest')) return;

  const login = document.createElement('div');
  login.id = 'loginSeguroGest';
  login.innerHTML = `
    <div style="position:fixed;inset:0;background:rgba(15,23,42,.72);display:grid;place-items:center;padding:20px;z-index:9999">
      <form id="formLoginSeguroGest" style="width:min(380px,100%);background:white;padding:28px;border-radius:14px;box-shadow:0 20px 50px rgba(0,0,0,.25)">
        <h2 style="margin-bottom:8px">Ingresar a SEGUROGEST</h2>
        <p style="color:#64748b;margin-bottom:18px">La cartera está protegida.</p>
        <input id="passwordSeguroGest" type="password" autocomplete="current-password" placeholder="Contraseña" required style="width:100%;padding:12px;border:1px solid #cbd5e1;border-radius:8px">
        <p id="errorLoginSeguroGest" style="color:#dc2626;margin-top:10px;min-height:20px"></p>
        <button type="submit" class="btn-primary" style="width:100%;margin-top:8px">Ingresar</button>
      </form>
    </div>`;
  document.body.appendChild(login);

  document.getElementById('formLoginSeguroGest').addEventListener('submit', async evento => {
    evento.preventDefault();
    const error = document.getElementById('errorLoginSeguroGest');
    const password = document.getElementById('passwordSeguroGest').value;

    try {
      const respuesta = await apiFetch('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password })
      });
      const resultado = await respuesta.json();
      if (!respuesta.ok || !resultado.ok) throw new Error(resultado.error || 'No se pudo ingresar');
      if (resultado.token) {
        localStorage.setItem('segurogest_session_token', resultado.token);
      }
      login.remove();
      invalidarDatos();
      cargarDashboard();
    } catch (e) {
      error.textContent = e.message;
    }
  });
}

// Evita repetir las mismas consultas al navegar entre secciones.
function apiGet(ruta, forzar = false) {
  const ahora = Date.now();
  const existente = apiCache.get(ruta);

  if (!forzar && existente) {
    if (existente.promesa) return existente.promesa;
    if (existente.expira > ahora) return Promise.resolve(existente.datos);
  }

  const promesa = apiFetch(ruta)
    .then(async respuesta => {
      const datos = await respuesta.json().catch(() => ({}));

      if (respuesta.status === 401) {
        localStorage.removeItem('segurogest_session_token');
        mostrarLogin();
      }

      if (!respuesta.ok || datos.ok === false) {
        throw new Error(datos.error || `Error HTTP ${respuesta.status}`);
      }

      return datos;
    })
    .then(datos => {
      apiCache.set(ruta, { datos, expira: Date.now() + API_CACHE_TTL_MS });
      return datos;
    })
    .catch(error => {
      apiCache.delete(ruta);
      throw error;
    });

  apiCache.set(ruta, { promesa, expira: 0, datos: existente?.datos });
  return promesa;
}

function invalidarDatos() {
  apiCache.clear();
}

function cargarResumen(forzar = false) {
  return apiGet('/resumen', forzar);
}

function normalizarTexto(texto) {
  return String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

function debounce(fn, espera = 180) {
  let temporizador;

  return (...args) => {
    clearTimeout(temporizador);
    temporizador = setTimeout(() => fn(...args), espera);
  };
}

// =========================
// AVISO DE IMPORTACION SIS
// =========================

const DIA_IMPORTACION_SIS = 20;

function actualizarAvisoImportacion() {
  const aviso = document.getElementById('avisoImportacionSIS');
  const texto = document.getElementById('textoImportacionSIS');
  const numero = document.getElementById('diasImportacionSIS');
  const unidad = aviso?.querySelector('.import-alert-days small');

  if (!aviso || !texto || !numero) return;

  const hoy = new Date();
  hoy.setHours(0, 0, 0, 0);

  let objetivo = new Date(
    hoy.getFullYear(),
    hoy.getMonth(),
    DIA_IMPORTACION_SIS
  );

  if (hoy.getDate() > DIA_IMPORTACION_SIS) {
    objetivo = new Date(
      hoy.getFullYear(),
      hoy.getMonth() + 1,
      DIA_IMPORTACION_SIS
    );
  }

  const dias = Math.round((objetivo - hoy) / 86400000);

  const fechaTexto = objetivo.toLocaleDateString('es-AR', {
    day: '2-digit',
    month: 'long'
  });

  aviso.classList.remove('pronto', 'urgente');

  if (dias === 0) {
    numero.textContent = 'HOY';
    if (unidad) unidad.textContent = 'importar';
    texto.textContent =
      `Hoy (${fechaTexto}) toca descargar el Excel del portal SIS e importarlo.`;
    aviso.classList.add('urgente');
    return;
  }

  numero.textContent = dias;

  if (unidad) unidad.textContent = dias === 1 ? 'día' : 'días';

  if (dias === 1) {
    texto.textContent =
      `Mañana (${fechaTexto}) toca importar el Excel del portal SIS.`;
    aviso.classList.add('urgente');
  } else if (dias <= 5) {
    texto.textContent =
      `Faltan ${dias} días para importar el Excel del portal SIS (${fechaTexto}).`;
    aviso.classList.add('urgente');
  } else if (dias <= 10) {
    texto.textContent =
      `Faltan ${dias} días para importar el Excel del portal SIS (${fechaTexto}).`;
    aviso.classList.add('pronto');
  } else {
    texto.textContent =
      `Faltan ${dias} días para importar el Excel del portal SIS (${fechaTexto}).`;
  }
}

async function cargarDashboard() {
  try {
    const datos = await cargarResumen();

    const clientes = (datos.clientes || []).slice(1);
    const polizas = (datos.polizas || []).slice(1);
    const seguimientos = (datos.seguimientos || []).slice(1);
    const renovaciones = (datos.renovaciones || []).slice(1);

    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);

    function calcularDias(fechaTexto) {
      if (!fechaTexto) return null;

      const fecha = new Date(String(fechaTexto).trim() + 'T00:00:00');

      if (Number.isNaN(fecha.getTime())) return null;

      return Math.round((fecha - hoy) / 86400000);
    }

    // Calculamos los días una sola vez por póliza (evita parsear fechas
    // repetidamente en filtros y ordenamientos).
    const diasPolizas = new Map(
      polizas.map(poliza => [poliza, calcularDias(poliza[7])])
    );

    // CLIENTES
    const numeros = document.querySelectorAll('.card-number');

    if (numeros[0]) numeros[0].textContent = clientes.length;

    // POLIZAS ACTIVAS
    const activas = polizas.filter(p =>
      String(p[5] || '').trim().toLowerCase() === 'activa'
    );

    if (numeros[1]) numeros[1].textContent = activas.length;

    // POLIZAS POR VENCER (10 DIAS)
    const porVencer = polizas.filter(p => {
      const dias = diasPolizas.get(p);

      return dias !== null && dias >= 0 && dias <= 10;
    });

    const mapaClientes = Object.fromEntries(
      clientes.map(c => [c[0], c])
    );

    if (numeros[2]) numeros[2].textContent = porVencer.length;

    // SEGUIMIENTOS PENDIENTES
    const pendientes = seguimientos.filter(s =>
      String(s[4] || '').trim().toLowerCase() === 'pendiente'
    );

    if (numeros[3]) numeros[3].textContent = pendientes.length;

    const vencimientosDashboard =
      document.getElementById('dashboard-vencimientos-contenido');

    if (vencimientosDashboard) {
      vencimientosDashboard.innerHTML = porVencer.length
        ? porVencer
            .sort((a, b) => diasPolizas.get(a) - diasPolizas.get(b))
            .map(p => {
              const cliente = mapaClientes[p[1]] || [];
              const dias = diasPolizas.get(p);
              const movil = String(p[9] || '').trim() || 'vehículo asegurado';
              const celular = String(p[10] || cliente[4] || '').replace(/\D/g, '');
              const textoDias = dias === 0
                ? 'vence hoy'
                : `vence en ${dias} días`;
              const mensaje = encodeURIComponent(
                `Hola ${cliente[2] || 'cliente'}, te contacto porque tu póliza ${textoDias} y corresponde al móvil ${movil}. ¿Querés que gestionemos la renovación?`
              );

              return `
                <div style="padding:15px;margin:10px 0;border-left:5px solid #d97706;background:#fffbeb;border-radius:8px;text-align:left">
                  <strong>${escaparHTML(cliente[2] || 'Cliente desconocido')}</strong>
                  <p>Póliza: ${escaparHTML(p[2] || '')}</p>
                  <p>Móvil: ${escaparHTML(movil)}</p>
                  <p>Vencimiento: ${escaparHTML(p[7] || '')}</p>
                  <strong>${dias === 0 ? '¡Vence hoy!' : `Vence en ${dias} días`}</strong>
                  ${
                    celular
                      ? `<br><a href="https://wa.me/${celular}?text=${mensaje}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:10px;background:#16a34a;color:white;padding:8px 12px;border-radius:8px;text-decoration:none">WhatsApp</a>`
                      : ''
                  }
                </div>`;
            })
            .join('')
        : '<p>✅ No hay pólizas próximas a vencer.</p>';
    }

    // POLIZAS VENCIDAS
    const vencidas = polizas.filter(p => {
      const dias = diasPolizas.get(p);

      return dias !== null && dias < 0;
    });

    // SEGUIMIENTOS PARA HOY O ATRASADOS
    const seguimientosPrioritarios = seguimientos.filter(s => {
      const estado = String(s[4] || '').trim().toLowerCase();

      if (estado !== 'pendiente') return false;

      const dias = calcularDias(s[6]);

      return dias !== null && dias <= 0;
    });

    // CREAR PANEL DE PRIORIDADES
    let panel = document.getElementById('dashboard-prioridades');

    if (!panel) {
      panel = document.createElement('div');
      panel.id = 'dashboard-prioridades';

      const dashboard = document.getElementById('dashboard-content');

      if (dashboard) dashboard.appendChild(panel);
    }

    const mapaPolizas = Object.fromEntries(
      polizas.map(p => [p[0], p])
    );
    const estadosComerciales = renovaciones.reduce((resultado, fila) => {
      const estado = String(fila[8] || 'Pendiente').trim() || 'Pendiente';
      resultado[estado] = (resultado[estado] || 0) + 1;
      return resultado;
    }, {});

    panel.innerHTML = `
      <div class="content-card" style="margin-top:25px">
        <h2>🚨 Alertas prioritarias</h2>
        <p>Situaciones que requieren atención.</p>

        <div style="
          display:grid;
          grid-template-columns:repeat(auto-fit,minmax(220px,1fr));
          gap:15px;
          margin:20px 0">

          <div style="background:#fee2e2;padding:20px;border-radius:12px">
            <h3 style="color:#991b1b">Pólizas vencidas</h3>
            <h2 style="font-size:30px;color:#dc2626">${vencidas.length}</h2>
          </div>

          <div style="background:#fef3c7;padding:20px;border-radius:12px">
            <h3 style="color:#92400e">Por vencer</h3>
            <h2 style="font-size:30px;color:#d97706">${porVencer.length}</h2>
          </div>

          <div style="background:#dbeafe;padding:20px;border-radius:12px">
            <h3 style="color:#1e40af">Seguimientos atrasados</h3>
            <h2 style="font-size:30px;color:#2563eb">${seguimientosPrioritarios.length}</h2>
          </div>

        </div>
        <h3>Panel comercial de renovaciones</h3>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:15px 0 25px">
          ${['Pendiente', 'Contactada', 'Renovada', 'No renovada'].map(estado => `
            <div style="padding:15px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0">
              <strong>${escaparHTML(estado)}</strong>
              <div style="font-size:25px;color:#2563eb;margin-top:5px">${estadosComerciales[estado] || 0}</div>
            </div>`).join('')}
        </div>

        <h3 style="color:#dc2626;margin-top:25px">Pólizas vencidas</h3>

        ${
          vencidas.length
            ? vencidas.map(p => {
                const cliente = mapaClientes[p[1]] || [];
                return `
                  <div style="padding:15px;margin:10px 0;border-left:5px solid #dc2626;background:#fef2f2;border-radius:8px">
                    <strong>${escaparHTML(cliente[2] || 'Cliente desconocido')}</strong>
                    <p>Póliza: ${escaparHTML(p[2] || '')}</p>
                    <p>Aseguradora: ${escaparHTML(p[3] || '')}</p>
                    <p>Vencimiento: ${escaparHTML(p[7] || '')}</p>
                  </div>
                `;
              }).join('')
            : '<p>✅ No hay pólizas vencidas.</p>'
        }

        <h3 style="color:#d97706;margin-top:25px">Próximos vencimientos</h3>

        ${
          porVencer.length
            ? porVencer.sort((a,b) => diasPolizas.get(a) - diasPolizas.get(b)).map(p => {
                const cliente = mapaClientes[p[1]] || [];
                const dias = diasPolizas.get(p);

                return `
                  <div style="padding:15px;margin:10px 0;border-left:5px solid #d97706;background:#fffbeb;border-radius:8px">
                    <strong>${escaparHTML(cliente[2] || 'Cliente desconocido')}</strong>
                    <p>Póliza: ${escaparHTML(p[2] || '')}</p>
                    <p>Aseguradora: ${escaparHTML(p[3] || '')}</p>
                    <p>Vencimiento: ${escaparHTML(p[7] || '')}</p>
                    <strong>${dias === 0 ? '¡Vence hoy!' : 'Vence en ' + dias + ' días'}</strong>
                  </div>
                `;
              }).join('')
            : '<p>✅ No hay pólizas próximas a vencer.</p>'
        }

        <h3 style="color:#2563eb;margin-top:25px">Seguimientos pendientes para hoy o atrasados</h3>

        ${
          seguimientosPrioritarios.length
            ? seguimientosPrioritarios.map(s => {
                const poliza = mapaPolizas[s[1]] || [];
                const cliente = mapaClientes[poliza[1]] || [];
                const dias = calcularDias(s[6]);

                return `
                  <div style="padding:15px;margin:10px 0;border-left:5px solid #2563eb;background:#eff6ff;border-radius:8px">
                    <strong>${escaparHTML(cliente[2] || 'Cliente desconocido')}</strong>
                    <p>Póliza: ${escaparHTML(poliza[2] || '')}</p>
                    <p>Nota: ${escaparHTML(s[5] || 'Sin nota')}</p>
                    <p>Fecha de contacto: ${escaparHTML(s[6] || '')}</p>
                    <strong>${dias < 0 ? 'Seguimiento atrasado' : 'Seguimiento para hoy'}</strong>
                  </div>
                `;
              }).join('')
            : '<p>✅ No hay seguimientos pendientes para hoy.</p>'
        }

      </div>
    `;

  } catch (error) {
    console.error('Error al cargar dashboard:', error);
  }
}

function configurarMenu() {
  const toggle = document.getElementById('mobileMenuToggle');
  const backdrop = document.getElementById('sidebarBackdrop');

  function cerrarMenuMovil() {
    document.body.classList.remove('menu-abierto');
    if (toggle) {
      toggle.setAttribute('aria-expanded', 'false');
      toggle.textContent = '☰';
    }
  }

  if (toggle) {
    toggle.addEventListener('click', () => {
      const abierto = document.body.classList.toggle('menu-abierto');
      toggle.setAttribute('aria-expanded', String(abierto));
      toggle.textContent = abierto ? '×' : '☰';
    });
  }

  if (backdrop) backdrop.addEventListener('click', cerrarMenuMovil);

  document.querySelectorAll('.menu-item').forEach(item =>
    item.addEventListener('click', () => {
      document.querySelectorAll('.menu-item').forEach(i => i.classList.remove('active'));
      item.classList.add('active');

      const seccion = item.dataset.section;
      const dashboard = document.getElementById('dashboard-content');
      const secciones = document.getElementById('secciones');

      if (seccion === 'dashboard') {
        dashboard.style.display = 'block';
        secciones.innerHTML = '';
        actualizarAvisoImportacion();
        cargarDashboard();
      } else {
        dashboard.style.display = 'none';
        secciones.style.display = 'block';

        if (seccion === 'clientes') mostrarClientes();
        else if (seccion === 'polizas') mostrarPolizas();
        else if (seccion === 'vencimientos') mostrarVencimientos();
        else if (seccion === 'seguimientos') mostrarSeguimientos();
        else if (seccion === 'renovaciones') mostrarRenovacionesPanel();
        else if (seccion === 'alertas') mostrarAlertas();
        else if (seccion === 'importar') mostrarImportarCartera();
        else if (seccion === 'configuracion') mostrarConfiguracion();
        else mostrarPlaceholder(seccion);
      }

      if (window.matchMedia('(max-width: 750px)').matches) {
        cerrarMenuMovil();
      }
    })
  );
}


let carteraPrevisualizada = [];

function mostrarImportarCartera() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>📥 Importar cartera</h2>
          <p>Importación y actualización de pólizas desde Excel.</p>
        </div>
      </div>

      <div style="background:#eff6ff;padding:20px;border-radius:12px;margin:20px 0">
        <h3>Seleccionar archivo Excel</h3>
        <p>Formatos permitidos: XLSX, XLS y CSV.</p>

        <input
          type="file"
          id="archivoCartera"
          accept=".xlsx,.xls,.csv"
          style="margin:15px 0"
          onchange="analizarArchivoCartera(this)"
        >

        <div id="resultadoImportacion">
          <p>Esperando archivo...</p>
        </div>

        <div style="margin-top:18px;background:#f0fdf4;padding:14px;border-radius:8px;border:1px solid #bbf7d0">
          <label for="modoCartera"><strong>Modo de importación</strong></label>

          <select
            id="modoCartera"
            style="display:block;margin-top:8px;padding:10px;border:1px solid #cbd5e1;border-radius:8px;width:100%;max-width:520px"
          >
            <option value="actualizar" selected>
              Actualizar cartera (recomendado, no borra nada)
            </option>
            <option value="reemplazar">
              Reemplazar todo (borra pólizas, seguimientos y alertas)
            </option>
          </select>

          <p style="margin-top:10px;color:#166534;font-size:13px">
            <strong>Actualizar</strong> conserva los DNI, celulares y correos que cargues,
            y agrega o actualiza las pólizas del Excel. Los clientes que no estén en el
            Excel no se tocan.
          </p>

          <p style="margin-top:6px;color:#991b1b;font-size:13px">
            <strong>Reemplazar</strong> borra la cartera y vuelve a cargarla. Conserva los
            datos de contacto de los clientes que coincidan por número de socio y genera un
            backup antes de borrar.
          </p>
        </div>

        <p style="margin-top:10px;color:#64748b">
          Siempre se descartan las pólizas Anuladas, Inhabilitadas y vencidas.
        </p>
      </div>
    </div>
  `;
}


function analizarArchivoCartera(input) {
  const archivo = input.files[0];
  const resultado = document.getElementById('resultadoImportacion');

  if (!archivo) return;

  if (typeof XLSX === 'undefined') {
    resultado.innerHTML = '<p style="color:red">No se pudo cargar la librería XLSX.</p>';
    return;
  }

  const lector = new FileReader();

  lector.onload = function(e) {
    try {
      const datos = new Uint8Array(e.target.result);
      const libro = XLSX.read(datos, { type: 'array' });

      const nombreHoja = libro.SheetNames.includes('Cartera ordenada')
        ? 'Cartera ordenada'
        : libro.SheetNames[0];

      const hoja = libro.Sheets[nombreHoja];

      const filas = XLSX.utils.sheet_to_json(hoja, {
        header: 1,
        defval: ''
      });

      if (filas.length < 2) {
        throw new Error('El archivo no contiene registros.');
      }

      const normalizar = texto =>
        String(texto || '')
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .trim()
          .toLowerCase();

      const filaEncabezados = filas.findIndex(fila =>
        fila.some(c => normalizar(c) === 'poliza') &&
        fila.some(c => normalizar(c) === 'socio')
      );

      if (filaEncabezados === -1) {
        throw new Error('No se encontraron los encabezados Póliza y Socio.');
      }

      const encabezados = filas[filaEncabezados].map(normalizar);
      console.log('ENCABEZADOS DEL EXCEL:', encabezados); 

      const indice = nombre => encabezados.indexOf(normalizar(nombre));

      const columnas = {
        poliza: indice('Póliza'),
        socio: indice('Socio'),
        productor: indice('Productor / Operador'),
        estado: indice('Estado'),
        inicio: indice('Inicio Vigencia'),
        fin: indice('Fin Vigencia'),
        cuotas: indice('Cuotas'),
        descripcion: indice('Descripción')
      };

      if (columnas.poliza === -1 || columnas.socio === -1) {
        throw new Error('Faltan las columnas obligatorias.');
      }

      function convertirFechaExcel(valor) {
        if (valor === '' || valor == null) return '';

        const dos = numero => String(numero).padStart(2, '0');

        if (valor instanceof Date && !Number.isNaN(valor.getTime())) {
          return `${valor.getFullYear()}-${dos(valor.getMonth() + 1)}-${dos(valor.getDate())}`;
        }

        if (typeof valor === 'number') {
          const fecha = XLSX.SSF.parse_date_code(valor);
          if (!fecha) return '';

          return `${fecha.y}-${dos(fecha.m)}-${dos(fecha.d)}`;
        }

        const texto = String(valor).trim();

        // Fecha serial de Excel que llega como texto (ej. "46537").
        if (/^\d{5}$/.test(texto)) {
          const fecha = XLSX.SSF.parse_date_code(Number(texto));
          if (fecha) return `${fecha.y}-${dos(fecha.m)}-${dos(fecha.d)}`;
        }

        // Formato del portal SIS: 30/05/2027
        const partes = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        if (partes) {
          return `${partes[3]}-${dos(partes[2])}-${dos(partes[1])}`;
        }

        return texto;
      }

      carteraPrevisualizada = filas
        .slice(filaEncabezados + 1)
        .filter(f => f.some(c => String(c).trim() !== ''))
        .map(f => ({
          poliza: String(f[columnas.poliza] || '').trim(),
          socio: String(f[columnas.socio] || '').trim(),
          productor: columnas.productor >= 0 ? String(f[columnas.productor] || '').trim() : '',
          estado: columnas.estado >= 0 ? String(f[columnas.estado] || '').trim() : '',
          inicio: columnas.inicio >= 0 ? convertirFechaExcel(f[columnas.inicio]) : '',
          fin: columnas.fin >= 0 ? convertirFechaExcel(f[columnas.fin]) : '',
          cuotas: columnas.cuotas >= 0 ? String(f[columnas.cuotas] || '').trim() : '',
          descripcion: columnas.descripcion >= 0 ? String(f[columnas.descripcion] || '').trim() : ''
        }))
        .filter(p => p.poliza);

      const aISO = valor => {
        const texto = String(valor || '').trim();
        if (!texto) return '';
        if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return texto;

        const partes = texto.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
        return partes
          ? `${partes[3]}-${partes[2].padStart(2, '0')}-${partes[1].padStart(2, '0')}`
          : '';
      };

      const ahora = new Date();
      const hoyISO =
        `${ahora.getFullYear()}-` +
        `${String(ahora.getMonth() + 1).padStart(2, '0')}-` +
        `${String(ahora.getDate()).padStart(2, '0')}`;

      const esVigente = p => {
        const estado = normalizar(p.estado);
        const estadoOk = !estado || ['emitida', 'activa', 'activo'].includes(estado);
        const fin = aISO(p.fin);
        const fechaOk = !fin || fin >= hoyISO;

        return estadoOk && fechaOk;
      };

      const detectadas = carteraPrevisualizada;
      carteraPrevisualizada = detectadas.filter(esVigente);
      const descartadas = detectadas.length - carteraPrevisualizada.length;

      resultado.innerHTML = `
        <div style="background:#dcfce7;padding:15px;border-radius:8px;margin:15px 0">
          <h3>✓ Archivo analizado correctamente</h3>
          <p><strong>Archivo:</strong> ${escaparHTML(archivo.name)}</p>
          <p><strong>Pestaña:</strong> ${escaparHTML(nombreHoja)}</p>
          <p><strong>Registros detectados:</strong> ${detectadas.length}</p>
          <p><strong>Vigentes (Emitidas y no vencidas):</strong> ${carteraPrevisualizada.length}</p>
          <p><strong>Descartados (anulados, inhabilitados o vencidos):</strong> ${descartadas}</p>
        </div>

        ${
          carteraPrevisualizada.length
            ? ''
            : '<p style="color:#dc2626"><strong>No hay pólizas vigentes para importar.</strong></p>'
        }

        <h3>Vista previa de la cartera vigente</h3>
        <div style="overflow-x:auto">
          <table style="width:100%;border-collapse:collapse">
            <thead>
              <tr>
                <th>Póliza</th>
                <th>Socio</th>
                <th>Estado</th>
                <th>Inicio</th>
                <th>Vencimiento</th>
                <th>Descripción</th>
              </tr>
            </thead>
            <tbody>
              ${carteraPrevisualizada.slice(0, 20).map(p => `
                <tr>
                  <td>${escaparHTML(p.poliza)}</td>
                  <td>${escaparHTML(p.socio)}</td>
                  <td>${escaparHTML(p.estado)}</td>
                  <td>${escaparHTML(p.inicio)}</td>
                  <td>${escaparHTML(p.fin)}</td>
                  <td>${escaparHTML(p.descripcion)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        <p style="margin-top:12px;color:#64748b">
          Se muestran hasta 20 registros de la vista previa.
        </p>
        <div style="margin-top:20px">
          <button
            onclick="importarCartera()"
            style="background:#0f766e;color:white;padding:12px 20px;border:0;border-radius:8px;cursor:pointer;font-weight:bold">
            Importar cartera a SEGUROGEST
          </button>
        </div>
      `;
    } catch (error) {
      console.error(error);
      carteraPrevisualizada = [];
      resultado.innerHTML = `
        <p style="color:#dc2626">
          Error al analizar el archivo: ${escaparHTML(error.message)}
        </p>
      `;
    }
  };

  lector.readAsArrayBuffer(archivo);
}

async function importarCartera() {
  if (!carteraPrevisualizada.length) {
    alert("Primero seleccioná y analizá un archivo Excel.");
    return;
  }

  const modo = document.getElementById('modoCartera')?.value || 'actualizar';
  const reemplazar = modo === 'reemplazar';

  const confirmacion = reemplazar
    ? `¿Reemplazar TODA la cartera?\n\n` +
      `Se borrarán pólizas, seguimientos y alertas actuales.\n` +
      `Se conservarán los datos de contacto (DNI, celular, correo) de los clientes que coincidan por número de socio.\n` +
      `Se cargarán ${carteraPrevisualizada.length} pólizas vigentes.\n\n` +
      `Se guardará un backup automático antes de borrar.`
    : `¿Actualizar la cartera con ${carteraPrevisualizada.length} pólizas?\n\n` +
      `No se borra ningún cliente, póliza, seguimiento ni dato de contacto.`;

  if (!confirm(confirmacion)) return;

  const boton = document.querySelector('#resultadoImportacion button');

  if (boton) {
    boton.disabled = true;
    boton.textContent = 'Importando...';
  }

  try {
    const respuesta = await apiFetch("/importar-cartera", {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        polizas: carteraPrevisualizada,
        modo,
        reemplazar,
        soloVigentes: true
      })
    });

    const resultado = await respuesta.json();

    if (!respuesta.ok || !resultado.ok) {
      throw new Error(resultado.error || "Error al importar.");
    }

    alert(
      `Importación finalizada.\n\n` +
      `Modo: ${resultado.modo === 'reemplazar' ? 'Reemplazo total' : 'Actualizar sin borrar'}\n` +
      `Clientes creados: ${resultado.clientesCreados}\n` +
      `Pólizas nuevas: ${resultado.polizasImportadas}\n` +
      `Pólizas actualizadas: ${resultado.polizasActualizadas}\n` +
      `Pólizas canceladas: ${resultado.polizasCanceladas}\n` +
      `Filas sin datos: ${resultado.filasSinDatos}\n` +
      `Filas descartadas (no vigentes): ${resultado.filasOmitidas}` +
      (resultado.respaldo ? `\n\nBackup: ${resultado.respaldo}` : '')
    );

    invalidarDatos();
    await cargarDashboard();

  } catch (error) {
    console.error(error);
    alert("Error al importar: " + error.message);

    if (boton) {
      boton.disabled = false;
      boton.textContent = 'Importar cartera a SEGUROGEST';
    }
  }
}

async function mostrarRenovacionesPanel() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Renovaciones</h2>
          <p>Organizá los contactos antes del vencimiento de cada póliza.</p>
        </div>
      </div>
      <div id="contenidoRenovaciones">Cargando renovaciones...</div>
    </div>`;

  try {
    const datos = await cargarResumen();
    const clientes = (datos.clientes || []).slice(1);
    const polizas = (datos.polizas || []).slice(1);
    const seguimientos = (datos.seguimientos || []).slice(1);
    const renovacionesRespuesta = await apiFetch('/renovaciones');
    const renovacionesDatos = renovacionesRespuesta.ok
      ? await renovacionesRespuesta.json()
      : { renovaciones: [] };
    const renovaciones = (renovacionesDatos.renovaciones || []).slice(1);
    const mapaClientes = Object.fromEntries(clientes.map(c => [c[0], c]));
    const estadosRenovacion = new Map(
      renovaciones.map(r => [String(r[1]), String(r[8] || 'Pendiente')])
    );
    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);

    const calcularDias = fecha => {
      const fechaValida = new Date(`${String(fecha || '').trim()}T00:00:00`);
      return Number.isNaN(fechaValida.getTime())
        ? null
        : Math.round((fechaValida - hoy) / 86400000);
    };

    const lista = polizas
      .map(poliza => {
        const cliente = mapaClientes[poliza[1]] || [];
        const dias = calcularDias(poliza[7]);
        const contactos = seguimientos.filter(s => String(s[1]) === String(poliza[0]));
        const contactado = contactos.some(s =>
          String(s[4] || '').toLowerCase() === 'realizado' ||
          String(s[4] || '').toLowerCase() === 'enviado'
        );
        return {
          poliza,
          cliente,
          dias,
          contactado,
          estadoRenovacion: estadosRenovacion.get(String(poliza[0])) || 'Pendiente',
          celular: String(poliza[10] || cliente[4] || '').replace(/\D/g, '')
        };
      })
      .filter(item => item.dias !== null && item.dias >= 0 && item.dias <= 30)
      .sort((a, b) => a.dias - b.dias);

    const pendientes = lista.filter(item => !item.contactado).length;
    const contactadas = lista.length - pendientes;
    const contenido = document.getElementById('contenidoRenovaciones');

    contenido.innerHTML = `
      <div class="stats" style="margin-bottom:25px">
        <div class="card"><div class="card-label">Próximas renovaciones</div><div class="card-number">${lista.length}</div><div class="card-description">Dentro de 30 días</div></div>
        <div class="card"><div class="card-label">Pendientes de contacto</div><div class="card-number">${pendientes}</div><div class="card-description">Todavía no gestionadas</div></div>
        <div class="card"><div class="card-label">Contactadas</div><div class="card-number">${contactadas}</div><div class="card-description">Con seguimiento registrado</div></div>
      </div>
      ${
        lista.length
          ? lista.map(item => {
              const p = item.poliza;
              const nombre = item.cliente[2] || 'Cliente desconocido';
              const movil = String(p[9] || '').trim() || 'vehículo asegurado';
              const textoDias = item.dias === 0 ? 'vence hoy' : `vence en ${item.dias} días`;
              const mensaje = encodeURIComponent(
                `Hola ${nombre}, te contacto porque tu póliza ${textoDias} y corresponde al móvil ${movil}. ¿Querés que gestionemos la renovación?`
              );
              return `
                <div style="padding:16px;margin:12px 0;border-left:5px solid ${item.contactado ? '#16a34a' : '#d97706'};background:${item.contactado ? '#f0fdf4' : '#fffbeb'};border-radius:8px">
                  <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap">
                    <div>
                      <strong>${escaparHTML(nombre)}</strong>
                      <p>Póliza: ${escaparHTML(p[2] || '')}</p>
                      <p>Móvil: ${escaparHTML(movil)}</p>
                      <p>Estado oficial SIS: <strong>${escaparHTML(p[5] || 'Sin informar')}</strong></p>
                      <p>Vencimiento: ${escaparHTML(p[7] || '')} · <strong>${textoDias}</strong></p>
                    </div>
                    <label style="display:block;color:#64748b;font-size:12px;margin-bottom:4px">Estado de renovación</label>
                    <select class="estado-renovacion" data-poliza-id="${escaparHTML(p[0])}" style="padding:8px;border:1px solid #cbd5e1;border-radius:7px">
                      ${['Pendiente', 'Contactada', 'Renovada', 'No renovada'].map(estado =>
                        `<option value="${estado}" ${estado === item.estadoRenovacion ? 'selected' : ''}>${estado}</option>`
                      ).join('')}
                    </select>
                  </div>
                  ${
                    item.celular
                      ? `<a href="https://wa.me/${item.celular}?text=${mensaje}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:10px;background:#16a34a;color:white;padding:9px 13px;border-radius:8px;text-decoration:none">WhatsApp</a>`
                      : `<span style="display:inline-block;margin-top:10px;color:#dc2626">Sin celular cargado</span>`
                  }
                </div>`;
            }).join('')
          : '<div class="empty"><div class="empty-icon">✓</div><h3>No hay renovaciones próximas</h3><p>No hay pólizas que venzan dentro de los próximos 30 días.</p></div>'
      }`;

    contenido.querySelectorAll('.estado-renovacion').forEach(select => {
      select.addEventListener('change', async evento => {
        const control = evento.target;
        const estadoAnterior = control.dataset.estadoAnterior || 'Pendiente';
        control.disabled = true;

        try {
          const respuesta = await apiFetch(
            `/renovaciones/${encodeURIComponent(control.dataset.polizaId)}`,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ estado: control.value })
            }
          );
          const resultado = await respuesta.json();
          if (!respuesta.ok || !resultado.ok) {
            throw new Error(resultado.error || 'No se pudo guardar el estado.');
          }
          control.dataset.estadoAnterior = control.value;
        } catch (error) {
          control.value = estadoAnterior;
          alert(error.message);
        } finally {
          control.disabled = false;
        }
      });
    });
  } catch (error) {
    console.error(error);
    document.getElementById('contenidoRenovaciones').innerHTML =
      '<p>Error al cargar las renovaciones.</p>';
  }
}

function mostrarPlaceholder(seccion) {
  const nombres = {
    vencimientos: 'Vencimientos',
    seguimientos: 'Seguimientos',
    renovaciones: 'Renovaciones',
    alertas: 'Alertas',
    importar: 'Importar cartera',
    configuracion: 'Configuración'
  };

  let contenido = '';

  if (seccion === 'alertas') {
    mostrarAlertas();
    return;
  }

  if (seccion === 'renovaciones') {
    mostrarRenovacionesPanel();
    return;
  } else {
    contenido = `
      <div class="content-card">
        <div class="section-header">
          <div>
            <h2>${escaparHTML(nombres[seccion] || seccion)}</h2>
            <p>Esta sección se encuentra en desarrollo.</p>
          </div>
        </div>
      </div>`;
  }

  document.getElementById('secciones').innerHTML = contenido;
}


function escaparHTML(valor) {
  return String(valor ?? '').replace(/[&<>"']/g, caracter => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[caracter]));
}


// =========================
// CLIENTES
// =========================

async function mostrarClientes() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Clientes</h2>
          <p>Administración de la cartera de clientes.</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button id="btnInformeContactos">Informe de contactos</button>
          <button id="btnSincronizarSIS">↻ Contactos SIS</button>
          <button id="btnNuevoCliente" class="btn-primary">+ Nuevo cliente</button>
        </div>
      </div>
      <input type="file" id="archivoContactosSIS" accept=".csv,.json" style="display:none">
      <input type="text" id="buscarCliente" class="search" placeholder="Buscar cliente...">
      <div id="resumenContactos" style="margin-top:12px"></div>
      <div id="tablaClientes" style="margin-top:20px">Cargando clientes...</div>
    </div>`;

  document.getElementById('btnNuevoCliente').onclick = mostrarFormularioCliente;
  document.getElementById('btnSincronizarSIS').onclick = () =>
    document.getElementById('archivoContactosSIS').click();
  document.getElementById('archivoContactosSIS').onchange =
    sincronizarContactosSIS;
  document.getElementById('btnInformeContactos').onclick = mostrarInformeContactos;

  try {
    const datos = await apiGet('/clientes');
    const clientes = (datos.clientes || []).slice(1);
    const tabla = document.getElementById('tablaClientes');
    const resumenContactos = document.getElementById('resumenContactos');

    const sinCelular = clientes.filter(c => !String(c[4] || '').trim()).length;
    const sinCorreo = clientes.filter(c => !String(c[7] || '').trim()).length;

    if (resumenContactos) {
      resumenContactos.innerHTML = `
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <span style="background:${sinCelular ? '#fef3c7' : '#dcfce7'};color:${sinCelular ? '#92400e' : '#166534'};padding:8px 12px;border-radius:8px">
            ${sinCelular ? `⚠️ ${sinCelular} sin celular` : '✅ Todos tienen celular'}
          </span>
          <span style="background:${sinCorreo ? '#fef3c7' : '#dcfce7'};color:${sinCorreo ? '#92400e' : '#166534'};padding:8px 12px;border-radius:8px">
            ${sinCorreo ? `⚠️ ${sinCorreo} sin correo` : '✅ Todos tienen correo'}
          </span>
        </div>`;
    }

    const indicesBusqueda = new Map(
      clientes.map(c => [c, normalizarTexto(c.join(' '))])
    );

    function renderizar(lista) {
      if (!lista.length) {
        tabla.innerHTML = '<p>No hay clientes registrados.</p>';
        return;
      }

      tabla.innerHTML = `
        <table class="mobile-cards-table" style="width:100%;border-collapse:collapse">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid #e2e8f0">
              <th style="padding:12px">Nombre</th>
              <th style="padding:12px">DNI</th>
              <th style="padding:12px">SIS</th>
              <th style="padding:12px">Celular</th>
              <th style="padding:12px">Correo electrónico</th>
                <th style="padding:12px">Acciones</th>
            </tr>
          </thead>
          <tbody>
            ${lista.map(c => `
              <tr style="border-bottom:1px solid #e2e8f0">
                <td data-label="Nombre" style="padding:12px">${escaparHTML(c[2])}</td>
                <td data-label="DNI" style="padding:12px">${escaparHTML(c[3])}</td>
                <td data-label="SIS" style="padding:12px">${escaparHTML(c[1])}</td>
                <td data-label="Celular" style="padding:12px">${escaparHTML(c[4])}</td>
                <td data-label="Correo" style="padding:12px">${escaparHTML(c[7] || '')}</td>
                <td data-label="Acciones" style="padding:12px;white-space:nowrap">
                  <button class="btn-ficha" data-id="${escaparHTML(c[0])}">Ficha</button>
                  <button class="btn-editar" data-id="${escaparHTML(c[0])}">Editar</button>
                  <button class="btn-eliminar" data-id="${escaparHTML(c[0])}"
                    style="background:#dc2626;color:white;border:none;padding:8px 12px;border-radius:6px;cursor:pointer">
                    Eliminar
                  </button>
                </td>
              </tr>`).join('')}
          </tbody>
        </table>`;

      tabla.querySelectorAll('.btn-editar').forEach(b =>
        b.onclick = () => editarCliente(lista.find(c => c[0] === b.dataset.id))
      );

      tabla.querySelectorAll('.btn-ficha').forEach(b =>
        b.onclick = () => mostrarFichaCliente(lista.find(c => c[0] === b.dataset.id))
      );

      tabla.querySelectorAll('.btn-eliminar').forEach(b =>
        b.onclick = () => eliminarCliente(lista.find(c => c[0] === b.dataset.id))
      );
    }

    renderizar(clientes);

    document.getElementById('buscarCliente').addEventListener(
      'input',
      debounce(e => {
        const texto = normalizarTexto(e.target.value);

        renderizar(
          texto
            ? clientes.filter(c => indicesBusqueda.get(c).includes(texto))
            : clientes
        );
      })
    );

  } catch (error) {
    const tabla = document.getElementById('tablaClientes');
    if (tabla) tabla.innerHTML = '<p>Error al cargar clientes.</p>';
    console.error(error);
  }
}

async function mostrarInformeContactos() {
  try {
    const respuesta = await apiFetch('/contactos/informe');
    const informe = await respuesta.json();
    if (!respuesta.ok || !informe.ok) throw new Error(informe.error || 'No se pudo generar el informe.');
    const duplicadosCel = (informe.celularesDuplicados || []).length;
    const duplicadosEmail = (informe.correosDuplicados || []).length;
    const contenido = document.getElementById('secciones');
    contenido.innerHTML = `
      <div class="content-card">
        <div class="section-header">
          <div><h2>Informe de contactos</h2><p>Calidad y datos faltantes de la cartera.</p></div>
          <button id="volverInformeClientes">← Volver a clientes</button>
        </div>
        <div class="stats" style="margin-bottom:25px">
          <div class="card"><div class="card-label">Total</div><div class="card-number">${informe.total}</div></div>
          <div class="card"><div class="card-label">Sin celular</div><div class="card-number">${informe.sinCelular.length}</div></div>
          <div class="card"><div class="card-label">Sin correo</div><div class="card-number">${informe.sinCorreo.length}</div></div>
          <div class="card"><div class="card-label">Emails inválidos</div><div class="card-number">${informe.correosInvalidos.length}</div></div>
        </div>
        <p>Duplicados: ${duplicadosCel} celulares · ${duplicadosEmail} correos.</p>
        <h3>Contactos incompletos</h3>
        <table class="mobile-cards-table" style="width:100%;border-collapse:collapse">
          <thead><tr style="text-align:left;border-bottom:1px solid #e2e8f0">
            <th style="padding:10px">Socio SIS</th><th style="padding:10px">Cliente</th><th style="padding:10px">Celular</th><th style="padding:10px">Correo</th>
          </tr></thead>
          <tbody>${[...new Map([...(informe.sinCelular || []), ...(informe.sinCorreo || []), ...(informe.correosInvalidos || [])].map(c => [c.id, c])).values()]
            .map(c => `<tr style="border-bottom:1px solid #e2e8f0"><td data-label="Socio" style="padding:10px">${escaparHTML(c.socio)}</td><td data-label="Cliente" style="padding:10px">${escaparHTML(c.nombre)}</td><td data-label="Celular" style="padding:10px">${escaparHTML(c.celular || '—')}</td><td data-label="Correo" style="padding:10px">${escaparHTML(c.correo || '—')}</td></tr>`).join('')}</tbody>
        </table>
      </div>`;
    document.getElementById('volverInformeClientes').onclick = mostrarClientes;
  } catch (error) {
    alert('Error al generar informe: ' + error.message);
  }
}

async function sincronizarContactosSIS(evento) {
  const archivo = evento.target.files?.[0];
  if (!archivo) return;

  try {
    const texto = await archivo.text();
    let contactos;

    if (archivo.name.toLowerCase().endsWith('.json')) {
      contactos = JSON.parse(texto);
    } else {
      const filas = texto.split(/\r?\n/).filter(Boolean);
      const encabezados = filas.shift().split(',').map(normalizarTexto);
      contactos = filas.map(fila => {
        const valores = fila.split(',');
        const dato = Object.fromEntries(encabezados.map((h, i) => [h, valores[i] || '']));
        return {
          socio: dato.socio || dato.numero_socio || dato.sis,
          dni: dato.dni || dato.dnicuit || '',
          celular: dato.celular || dato.telefono || '',
          correo: dato.correo || dato.email || ''
        };
      });
    }

    if (!Array.isArray(contactos)) throw new Error('El archivo no contiene una lista de contactos.');

    const respuesta = await apiFetch('/contactos/sincronizar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contactos })
    });
    const resultado = await respuesta.json();
    if (!respuesta.ok || !resultado.ok) throw new Error(resultado.error || 'No se pudo sincronizar.');

    alert(`Sincronización finalizada.\n\nContactos recibidos: ${resultado.recibidos}\nClientes actualizados: ${resultado.actualizados}`);
    invalidarDatos();
    await mostrarClientes();
  } catch (error) {
    alert('Error al sincronizar contactos: ' + error.message);
  } finally {
    evento.target.value = '';
  }
}

function mostrarFormularioCliente() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Nuevo cliente</h2>
          <p>Registrar un nuevo cliente en SEGUROGEST.</p>
        </div>
      </div>
      <form id="formCliente">
        <div class="form-grid">
          <div><label>Nombre completo</label><input type="text" id="nombreCliente" required></div>
          <div><label>DNI</label><input type="text" id="dniCliente"></div>
          <div><label>Número SIS</label><input type="text" id="sisCliente"></div>
          <div><label>Celular</label><input type="text" id="celularCliente"></div>
          <div><label>Correo electrónico</label><input type="email" id="correoCliente"></div>
          <div class="full-width"><label>Observaciones</label><textarea id="observacionesCliente"></textarea></div>
        </div>
        <div style="margin-top:20px">
          <button type="submit" class="btn-primary">Guardar cliente</button>
          <button type="button" id="cancelarCliente">Cancelar</button>
        </div>
      </form>
    </div>`;

  document.getElementById('cancelarCliente').onclick = mostrarClientes;

  document.getElementById('formCliente').addEventListener('submit', async e => {
    e.preventDefault();

    const boton = e.target.querySelector('button[type="submit"]');
    boton.disabled = true;
    boton.textContent = 'Guardando...';

    const cliente = {
      nombre_completo: document.getElementById('nombreCliente').value.trim(),
      dni: document.getElementById('dniCliente').value.trim(),
      socio_sis: document.getElementById('sisCliente').value.trim(),
      celular_general: document.getElementById('celularCliente').value.trim(),
      observaciones: document.getElementById('observacionesCliente').value.trim(),
      correo_electronico: document.getElementById('correoCliente').value.trim()
    };

    try {
      const respuesta = await apiFetch('/clientes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cliente)
      });

      const resultado = await respuesta.json();

      if (!respuesta.ok || !resultado.ok)
        throw new Error(resultado.error || 'No se pudo guardar el cliente.');

      alert('Cliente guardado correctamente.');
      invalidarDatos();
      await mostrarClientes();
      cargarDashboard();

    } catch (error) {
      console.error(error);
      alert('Error al guardar: ' + error.message);
      boton.disabled = false;
      boton.textContent = 'Guardar cliente';
    }
  });
}

async function mostrarFichaCliente(cliente) {
  const contenedor = document.getElementById('secciones');
  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Ficha del cliente</h2>
          <p>Información de contacto, pólizas y actividad comercial.</p>
        </div>
        <button id="volverClientes">← Volver a clientes</button>
      </div>
      <div id="fichaClienteContenido">Cargando ficha...</div>
    </div>`;

  document.getElementById('volverClientes').onclick = mostrarClientes;

  try {
    const datos = await cargarResumen();
    const polizas = (datos.polizas || []).slice(1)
      .filter(p => String(p[1]) === String(cliente[0]));
    const seguimientos = (datos.seguimientos || []).slice(1)
      .filter(s => polizas.some(p => String(p[0]) === String(s[1])));
    const celular = String(cliente[4] || '').replace(/\D/g, '');
    const correo = String(cliente[7] || '').trim();
    const contenido = document.getElementById('fichaClienteContenido');

    contenido.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:15px;margin-bottom:25px">
        <div class="card">
          <div class="card-label">Cliente</div>
          <h2>${escaparHTML(cliente[2] || '')}</h2>
          <p>SIS: ${escaparHTML(cliente[1] || '-')}</p>
          <p>DNI: ${escaparHTML(cliente[3] || '-')}</p>
        </div>
        <div class="card">
          <div class="card-label">Contacto</div>
          <p>Celular: ${escaparHTML(cliente[4] || 'Sin cargar')}</p>
          <p>Email: ${escaparHTML(correo || 'Sin cargar')}</p>
          <div style="margin-top:10px">
            ${celular ? `<a href="https://wa.me/${celular}" target="_blank" rel="noopener noreferrer" style="background:#16a34a;color:white;padding:8px 12px;border-radius:7px;text-decoration:none">WhatsApp</a>` : ''}
            ${correo ? `<a href="mailto:${escaparHTML(correo)}" style="background:#2563eb;color:white;padding:8px 12px;border-radius:7px;text-decoration:none;margin-left:6px">Email</a>` : ''}
          </div>
        </div>
      </div>
      <h3>Pólizas (${polizas.length})</h3>
      ${polizas.length ? `
        <table style="width:100%;border-collapse:collapse;margin-top:10px">
          <thead><tr style="text-align:left;border-bottom:1px solid #e2e8f0">
            <th style="padding:10px">Póliza</th><th style="padding:10px">Vehículo</th><th style="padding:10px">Estado</th><th style="padding:10px">Vencimiento</th>
          </tr></thead>
          <tbody>${polizas.map(p => `<tr style="border-bottom:1px solid #e2e8f0">
            <td style="padding:10px">${escaparHTML(p[2] || '')}</td>
            <td style="padding:10px">${escaparHTML(p[9] || '-')}</td>
            <td style="padding:10px">${escaparHTML(p[5] || '')}</td>
            <td style="padding:10px">${escaparHTML(p[7] || '')}</td>
          </tr>`).join('')}</tbody>
        </table>` : '<p>No tiene pólizas registradas.</p>'}
      <h3 style="margin-top:25px">Historial de contactos (${seguimientos.length})</h3>
      ${seguimientos.length ? seguimientos.slice().reverse().slice(0, 10).map(s => `
        <div style="padding:10px;border-bottom:1px solid #e2e8f0">
          <strong>${escaparHTML(s[3] || 'Contacto')}</strong> · ${escaparHTML(s[4] || '')}
          <p>${escaparHTML(s[5] || '')}</p>
          <small>${escaparHTML(s[2] || '')}</small>
        </div>`).join('') : '<p>No hay contactos registrados.</p>'}
    `;
  } catch (error) {
    console.error(error);
    document.getElementById('fichaClienteContenido').innerHTML =
      '<p>Error al cargar la ficha.</p>';
  }
}

function editarCliente(cliente) {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Editar cliente</h2>
          <p>Modificar los datos del cliente.</p>
        </div>
      </div>
      <form id="formEditarCliente">
        <div class="form-grid">
          <div><label>Nombre completo</label><input type="text" id="editNombre" value="${escaparHTML(cliente[2])}" required></div>
          <div><label>DNI</label><input type="text" id="editDni" value="${escaparHTML(cliente[3])}"></div>
          <div><label>Número SIS</label><input type="text" id="editSis" value="${escaparHTML(cliente[1])}"></div>
          <div><label>Celular</label><input type="text" id="editCelular" value="${escaparHTML(cliente[4])}"></div>
          <div><label>Correo electrónico</label><input type="email" id="editCorreo" value="${escaparHTML(cliente[7] || '')}"></div>
          <div class="full-width"><label>Observaciones</label><textarea id="editObservaciones">${escaparHTML(cliente[5])}</textarea></div>
        </div>
        <div style="margin-top:20px">
          <button type="submit" class="btn-primary">Guardar cambios</button>
          <button type="button" id="cancelarEdicion">Cancelar</button>
        </div>
      </form>
    </div>`;

  document.getElementById('cancelarEdicion').onclick = mostrarClientes;

  document.getElementById('formEditarCliente').addEventListener('submit', async e => {
    e.preventDefault();

    const boton = e.target.querySelector('button[type="submit"]');
    boton.disabled = true;
    boton.textContent = 'Guardando...';

    const datos = {
      nombre_completo: document.getElementById('editNombre').value.trim(),
      dni: document.getElementById('editDni').value.trim(),
      socio_sis: document.getElementById('editSis').value.trim(),
      celular_general: document.getElementById('editCelular').value.trim(),
      correo_electronico: document.getElementById('editCorreo').value.trim(),
      observaciones: document.getElementById('editObservaciones').value.trim()
    };

    try {
      const respuesta = await apiFetch('/clientes/' + encodeURIComponent(cliente[0]), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(datos)
      });

      const resultado = await respuesta.json();

      if (!respuesta.ok || !resultado.ok)
        throw new Error(resultado.error || 'No se pudieron guardar los cambios');

      alert('Cliente actualizado correctamente');
      invalidarDatos();
      await mostrarClientes();
      cargarDashboard();

    } catch (error) {
      console.error(error);
      alert('Error al actualizar: ' + error.message);
      boton.disabled = false;
      boton.textContent = 'Guardar cambios';
    }
  });
}

async function eliminarCliente(cliente) {
  if (!confirm(`¿Seguro que querés eliminar al cliente ${cliente[2]}? Esta acción no se puede deshacer.`))
    return;

  try {
    const respuesta = await apiFetch('/clientes/' + encodeURIComponent(cliente[0]), {
      method: 'DELETE'
    });

    const resultado = await respuesta.json();

    if (!respuesta.ok || !resultado.ok)
      throw new Error(resultado.error || 'No se pudo eliminar el cliente');

    alert('Cliente eliminado correctamente');
    invalidarDatos();
    await mostrarClientes();
    cargarDashboard();

  } catch (error) {
    console.error(error);
    alert('Error al eliminar: ' + error.message);
  }
}



// =========================
// POLIZAS
// =========================

async function mostrarPolizas() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Pólizas</h2>
          <p>Administración de las pólizas de la cartera.</p>
        </div>
        <button id="btnNuevaPoliza" class="btn-primary">+ Nueva póliza</button>
      </div>

      <input id="buscarPoliza" class="search" type="text"
        placeholder="Buscar póliza, cliente o aseguradora...">

      <div id="tablaPolizas" style="margin-top:20px">
        Cargando pólizas...
      </div>
    </div>`;

  document.getElementById('btnNuevaPoliza').onclick =
    mostrarFormularioPoliza;

  try {
    const datos = await cargarResumen();

    const polizas = (datos.polizas || []).slice(1);
    const clientes = (datos.clientes || []).slice(1);

    const tabla = document.getElementById('tablaPolizas');

    const mapaClientes = Object.fromEntries(
      clientes.map(c => [c[0], c[2]])
    );

    const indicesBusqueda = new Map(
      polizas.map(p => [
        p,
        normalizarTexto([
          mapaClientes[p[1]] || '',
          p[2],
          p[3],
          p[4],
          p[5],
          p[9],
          p[10]
        ].join(' '))
      ])
    );

    function render(lista) {
      if (!lista.length) {
        tabla.innerHTML = '<p>No hay pólizas registradas.</p>';
        return;
      }

      tabla.innerHTML = `
        <table class="mobile-cards-table" style="width:100%;border-collapse:collapse">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid #e2e8f0">
              <th style="padding:10px">Cliente</th>
              <th style="padding:10px">N° póliza</th>
              <th style="padding:10px">Aseguradora</th>
              <th style="padding:10px">Tipo</th>
              <th style="padding:10px">Estado</th>
              <th style="padding:10px">Vencimiento</th>
              <th style="padding:10px">Acciones</th>
            </tr>
          </thead>

          <tbody>
            ${lista.map(p => `
              <tr style="border-bottom:1px solid #e2e8f0">
                <td data-label="Cliente" style="padding:10px">
                  ${escaparHTML(mapaClientes[p[1]] || p[1])}
                </td>
                <td data-label="Póliza" style="padding:10px">${escaparHTML(p[2])}</td>
                <td data-label="Aseguradora" style="padding:10px">${escaparHTML(p[3])}</td>
                <td data-label="Tipo" style="padding:10px">${escaparHTML(p[4])}</td>
                <td data-label="Estado" style="padding:10px">${escaparHTML(p[5])}</td>
                <td data-label="Vencimiento" style="padding:10px">${escaparHTML(p[7])}</td>

                <td data-label="Acciones" style="padding:10px;white-space:nowrap">
                  <button class="btn-editar-poliza"
                    data-id="${escaparHTML(p[0])}">
                    Editar
                  </button>

                  <button class="btn-eliminar-poliza"
                    data-id="${escaparHTML(p[0])}"
                    style="background:#dc2626;color:white;border:none;padding:8px 12px;border-radius:6px;cursor:pointer">
                    Eliminar
                  </button>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>`;

      tabla.querySelectorAll('.btn-editar-poliza').forEach(b => {
        b.onclick = () => {
          editarPoliza(
            lista.find(p => p[0] === b.dataset.id),
            clientes
          );
        };
      });

      tabla.querySelectorAll('.btn-eliminar-poliza').forEach(b => {
        b.onclick = () => {
          eliminarPoliza(
            lista.find(p => p[0] === b.dataset.id)
          );
        };
      });
    }

    render(polizas);

    document.getElementById('buscarPoliza')
      .addEventListener(
        'input',
        debounce(e => {
          const termino = normalizarTexto(e.target.value);

          render(
            termino
              ? polizas.filter(p => indicesBusqueda.get(p).includes(termino))
              : polizas
          );
        })
      );

  } catch (error) {
    console.error('Error al cargar pólizas:', error);

    const tabla = document.getElementById('tablaPolizas');

    if (tabla) {
      tabla.innerHTML = `
        <p style="color:#dc2626">
          Error al cargar las pólizas: ${escaparHTML(error.message)}
        </p>`;
    }
  }
}



// FORMULARIO NUEVA POLIZA

async function mostrarFormularioPoliza() {
  await formularioPoliza();
}


// FORMULARIO EDITAR POLIZA

async function editarPoliza(poliza, clientes) {
  await formularioPoliza(poliza, clientes);
}


// FORMULARIO COMPARTIDO

async function formularioPoliza(poliza = null, clientes = null) {
  const contenedor = document.getElementById('secciones');

  if (!clientes) {
    try {
      const datos = await apiGet('/clientes');
      clientes = (datos.clientes || []).slice(1);
    } catch (e) {
      alert('No se pudieron cargar los clientes para el formulario.');
      return;
    }
  }

  const editando = !!poliza;

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>${editando ? 'Editar póliza' : 'Nueva póliza'}</h2>
          <p>${editando ? 'Modificar los datos de la póliza.' : 'Registrar una póliza vinculada a un cliente.'}</p>
        </div>
      </div>

      <form id="formPoliza">
        <div class="form-grid">

          <div>
            <label>Cliente</label>
            <select id="clientePoliza" required>
              <option value="">Seleccionar cliente...</option>
              ${clientes.map(c => `
                <option value="${escaparHTML(c[0])}" ${editando && c[0] === poliza[1] ? 'selected' : ''}>
                  ${escaparHTML(c[2])} — DNI ${escaparHTML(c[3])}
                </option>`).join('')}
            </select>
          </div>

          <div>
            <label>Número de póliza</label>
            <input id="numeroPoliza" required value="${editando ? escaparHTML(poliza[2]) : ''}">
          </div>

          <div>
            <label>Aseguradora</label>
            <input id="aseguradoraPoliza" required value="${editando ? escaparHTML(poliza[3]) : ''}">
          </div>

          <div>
            <label>Tipo de seguro</label>
            <input id="tipoSeguroPoliza" required placeholder="Auto, hogar, vida..."
              value="${editando ? escaparHTML(poliza[4]) : ''}">
          </div>

          <div>
            <label>Estado</label>
            <select id="estadoPoliza">
              <option value="activa" ${editando && poliza[5] === 'activa' ? 'selected' : ''}>Activa</option>
              <option value="pendiente" ${editando && poliza[5] === 'pendiente' ? 'selected' : ''}>Pendiente</option>
              <option value="vencida" ${editando && poliza[5] === 'vencida' ? 'selected' : ''}>Vencida</option>
              <option value="cancelada" ${editando && poliza[5] === 'cancelada' ? 'selected' : ''}>Cancelada</option>
            </select>
          </div>

          <div>
            <label>Fecha de inicio</label>
            <input type="date" id="fechaInicioPoliza" value="${editando ? escaparHTML(poliza[6]) : ''}">
          </div>

          <div>
            <label>Fecha de vencimiento</label>
            <input type="date" id="fechaVencimientoPoliza" required value="${editando ? escaparHTML(poliza[7]) : ''}">
          </div>

          <div>
            <label>Cuotas</label>
            <input type="number" id="cuotasPoliza" min="0" value="${editando ? escaparHTML(poliza[8]) : ''}">
          </div>

          <div>
            <label>Celular de contacto</label>
            <input type="text" id="celularPoliza" value="${editando ? escaparHTML(poliza[10]) : ''}">
          </div>

          <div class="full-width">
            <label>Descripción del bien asegurado</label>
            <textarea id="bienPoliza">${editando ? escaparHTML(poliza[9]) : ''}</textarea>
          </div>

          <div class="full-width">
            <label>Observaciones</label>
            <textarea id="observacionesPoliza">${editando ? escaparHTML(poliza[11]) : ''}</textarea>
          </div>

        </div>

        <div style="margin-top:20px">
          <button type="submit" class="btn-primary">${editando ? 'Guardar cambios' : 'Guardar póliza'}</button>
          <button type="button" id="cancelarPoliza">Cancelar</button>
        </div>
      </form>
    </div>`;

  document.getElementById('cancelarPoliza').onclick = mostrarPolizas;

  document.getElementById('formPoliza').addEventListener('submit', async e => {
    e.preventDefault();

    const boton = e.target.querySelector('button[type="submit"]');
    boton.disabled = true;
    boton.textContent = 'Guardando...';

    const datos = {
      cliente_id: document.getElementById('clientePoliza').value,
      numero_poliza: document.getElementById('numeroPoliza').value.trim(),
      aseguradora: document.getElementById('aseguradoraPoliza').value.trim(),
      tipo_seguro: document.getElementById('tipoSeguroPoliza').value.trim(),
      estado: document.getElementById('estadoPoliza').value,
      fecha_inicio: document.getElementById('fechaInicioPoliza').value,
      fecha_vencimiento: document.getElementById('fechaVencimientoPoliza').value,
      cuotas: document.getElementById('cuotasPoliza').value,
      descripcion_bien: document.getElementById('bienPoliza').value.trim(),
      celular_contacto: document.getElementById('celularPoliza').value.trim(),
      observaciones: document.getElementById('observacionesPoliza').value.trim()
    };

    try {
      const respuesta = await apiFetch(
        editando ? '/polizas/' + encodeURIComponent(poliza[0]) : '/polizas',
        {
          method: editando ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(datos)
        }
      );

      const resultado = await respuesta.json();

      if (!respuesta.ok || !resultado.ok)
        throw new Error(resultado.error || 'No se pudo guardar la póliza.');

      alert(editando ? 'Póliza actualizada correctamente.' : 'Póliza guardada correctamente.');

      invalidarDatos();
      await mostrarPolizas();
      cargarDashboard();

    } catch (error) {
      console.error(error);
      alert('Error al guardar la póliza: ' + error.message);
      boton.disabled = false;
      boton.textContent = editando ? 'Guardar cambios' : 'Guardar póliza';
    }
  });
}


// ELIMINAR POLIZA

async function eliminarPoliza(poliza) {
  if (!confirm(`¿Seguro que querés eliminar la póliza ${poliza[2]}? Esta acción no se puede deshacer.`))
    return;

  try {
      const respuesta = await apiFetch('/polizas/' + encodeURIComponent(poliza[0]), {
      method: 'DELETE'
    });

    const resultado = await respuesta.json();

    if (!respuesta.ok || !resultado.ok)
      throw new Error(resultado.error || 'No se pudo eliminar la póliza.');

    alert('Póliza eliminada correctamente.');

    await mostrarPolizas();
    cargarDashboard();

  } catch (error) {
    console.error(error);
    alert('Error al eliminar la póliza: ' + error.message);
  }
}

// =========================
// MODULO VENCIMIENTOS
// =========================

async function mostrarVencimientos() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Vencimientos</h2>
          <p>Control de pólizas vencidas y próximas a vencer.</p>
        </div>
      </div>
      <div id="contenidoVencimientos">Cargando...</div>
    </div>`;

  try {
    const datos = await cargarResumen();

    const polizas = (datos.polizas || []).slice(1);
    const clientes = (datos.clientes || []).slice(1);

    const mapaClientes = Object.fromEntries(
      clientes.map(c => [c[0], c])
    );

    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);

    const lista = polizas.map(p => {
      const fecha = new Date(String(p[7] || '').trim() + 'T00:00:00');
      const dias = Math.round((fecha - hoy) / 86400000);

      let categoria = 'vigente';

      if (Number.isNaN(fecha.getTime())) {
        categoria = 'sin_fecha';
      } else if (dias < 0) {
        categoria = 'vencida';
      } else if (dias <= 10) {
        categoria = 'por_vencer';
      }

      const cliente = mapaClientes[p[1]] || [];
      const celular = String(p[10] || cliente[4] || '').replace(/\D/g, '');

      return {
        poliza: p,
        cliente: cliente[2] || 'Cliente desconocido',
        celular,
        dias,
        categoria
      };
    });

    const vencidas = lista.filter(x => x.categoria === 'vencida');
    const porVencer = lista.filter(x => x.categoria === 'por_vencer');
    const vigentes = lista.filter(x => x.categoria === 'vigente');

    function tarjeta(item) {
      const p = item.poliza;

      let etiqueta = '';
      let color = '';

      if (item.categoria === 'vencida') {
        etiqueta = 'VENCIDA';
        color = '#dc2626';
      } else if (item.categoria === 'por_vencer') {
        etiqueta = item.dias === 0 ? 'VENCE HOY' : `VENCE EN ${item.dias} DÍAS`;
        color = '#d97706';
      } else {
        etiqueta = 'VIGENTE';
        color = '#16a34a';
      }

      const movil = String(p[9] || '').trim() || 'tu vehículo asegurado';
      let textoDias;

      if (item.dias < 0) {
        const diasVencida = Math.abs(item.dias);
        textoDias = diasVencida === 1
          ? 'venció ayer'
          : `venció hace ${diasVencida} días`;
      } else if (item.dias === 0) {
        textoDias = 'vence hoy';
      } else {
        textoDias = `vence en ${item.dias} días`;
      }

      const mensajeWhatsApp =
        `Hola ${item.cliente}, te contacto porque tu póliza vence ${textoDias} ` +
        `y corresponde al móvil ${movil}. ¿Querés que gestionemos la renovación?`;

      const whatsapp = item.celular
        ? `https://wa.me/${item.celular}?text=${encodeURIComponent(mensajeWhatsApp)}`
        : '';

      return `
        <div style="border:1px solid #e2e8f0;padding:16px;border-radius:10px;margin-bottom:12px">
          <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div>
              <h3 style="margin:0">${escaparHTML(item.cliente)}</h3>
              <p style="margin:6px 0">Póliza: ${escaparHTML(p[2])}</p>
               <p style="margin:6px 0">Aseguradora: ${escaparHTML(p[3])}</p>
               <p style="margin:6px 0">Tipo: ${escaparHTML(p[4])}</p>
               <p style="margin:6px 0">Móvil: ${escaparHTML(movil)}</p>
               <p style="margin:6px 0">Vencimiento: ${escaparHTML(p[7])}</p>
            </div>

            <div>
              <span style="background:${color};color:white;padding:7px 12px;border-radius:20px;font-weight:bold">
                ${etiqueta}
              </span>
            </div>
          </div>

          ${
            whatsapp
              ? `<a href="${whatsapp}" target="_blank" rel="noopener noreferrer"
                  style="display:inline-block;margin-top:12px;background:#16a34a;color:white;padding:10px 14px;border-radius:8px;text-decoration:none">
                  WhatsApp
                </a>`
              : `<p style="color:#dc2626;margin-top:12px">Sin número de contacto</p>`
          }
        </div>`;
    }

    const contenido = document.getElementById('contenidoVencimientos');

    contenido.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:15px;margin-bottom:25px">
        <div style="padding:20px;border-radius:10px;background:#fee2e2">
          <h3>Vencidas</h3>
          <h2>${vencidas.length}</h2>
        </div>

        <div style="padding:20px;border-radius:10px;background:#fef3c7">
          <h3>Por vencer</h3>
          <h2>${porVencer.length}</h2>
        </div>

        <div style="padding:20px;border-radius:10px;background:#dcfce7">
          <h3>Vigentes</h3>
          <h2>${vigentes.length}</h2>
        </div>
      </div>

      <h2 style="color:#dc2626">Vencidas</h2>
      ${vencidas.length ? vencidas.map(tarjeta).join('') : '<p>No hay pólizas vencidas.</p>'}

      <h2 style="color:#d97706;margin-top:30px">Próximas a vencer (10 días)</h2>
      ${porVencer.length ? porVencer.sort((a,b) => a.dias-b.dias).map(tarjeta).join('') : '<p>No hay pólizas próximas a vencer.</p>'}

      <h2 style="color:#16a34a;margin-top:30px">Vigentes</h2>
      ${vigentes.length ? vigentes.sort((a,b) => a.dias-b.dias).map(tarjeta).join('') : '<p>No hay pólizas vigentes.</p>'}
    `;

  } catch (error) {
    console.error(error);
    document.getElementById('contenidoVencimientos').innerHTML =
      '<p>Error al cargar los vencimientos.</p>';
  }
}

// =====================================
// MODULO SEGUIMIENTOS
// =====================================

async function mostrarSeguimientos() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Seguimientos</h2>
          <p>Registro de contactos y próximos seguimientos.</p>
        </div>
      </div>

      <div id="contenidoSeguimientos">Cargando...</div>
    </div>
  `;

  try {
    const datos = await cargarResumen();

    const seguimientos = (datos.seguimientos || []).slice(1);
    const polizas = (datos.polizas || []).slice(1);
    const clientes = (datos.clientes || []).slice(1);

    const mapaClientes = Object.fromEntries(
      clientes.map(c => [c[0], c])
    );

    const mapaPolizas = Object.fromEntries(
      polizas.map(p => [p[0], p])
    );

    const contenido = document.getElementById('contenidoSeguimientos');

    contenido.innerHTML = `
      <button onclick="nuevoSeguimiento()"
        style="background:#2563eb;color:white;padding:12px 18px;border:0;border-radius:8px;cursor:pointer;margin-bottom:20px">
        + Nuevo seguimiento
      </button>

      <div id="formSeguimiento"></div>

      <h3>Historial de seguimientos</h3>

      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse">
          <thead>
            <tr>
              <th style="padding:10px;text-align:left">Cliente</th>
              <th style="padding:10px;text-align:left">Póliza</th>
              <th style="padding:10px;text-align:left">Fecha</th>
              <th style="padding:10px;text-align:left">Contacto</th>
              <th style="padding:10px;text-align:left">Estado</th>
              <th style="padding:10px;text-align:left">Nota</th>
              <th style="padding:10px;text-align:left">Próximo contacto</th>
            </tr>
          </thead>

          <tbody>
            ${
              seguimientos.length
                ? seguimientos.slice().reverse().map(s => {
                    const poliza = mapaPolizas[s[1]] || [];
                    const cliente = mapaClientes[poliza[1]] || [];

                    return `
                      <tr>
                        <td style="padding:10px">${escaparHTML(cliente[2] || 'Desconocido')}</td>
                        <td style="padding:10px">${escaparHTML(poliza[2] || '')}</td>
                        <td style="padding:10px">${escaparHTML(s[2] || '')}</td>
                        <td style="padding:10px">${escaparHTML(s[3] || '')}</td>
                        <td style="padding:10px">${escaparHTML(s[4] || '')}</td>
                        <td style="padding:10px">${escaparHTML(s[5] || '')}</td>
                        <td style="padding:10px">${escaparHTML(s[6] || '')}</td>
                      </tr>
                    `;
                  }).join('')
                : `<tr><td colspan="7" style="padding:20px;text-align:center">Todavía no hay seguimientos registrados.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    `;

    window._seguimientosPolizas = polizas;
    window._seguimientosClientes = mapaClientes;
    window._seguimientosMapaPolizas = mapaPolizas;

  } catch (error) {
    console.error(error);

    document.getElementById('contenidoSeguimientos').innerHTML =
      '<p>Error al cargar los seguimientos.</p>';
  }
}


// =====================================
// NUEVO SEGUIMIENTO
// =====================================

function nuevoSeguimiento() {
  const polizas = window._seguimientosPolizas || [];
  const clientes = window._seguimientosClientes || {};
  const mapaPolizas = window._seguimientosMapaPolizas || {};

  const formulario = document.getElementById('formSeguimiento');

  formulario.innerHTML = `
    <div style="padding:20px;border:1px solid #ddd;border-radius:12px;margin-bottom:25px">

      <h3>Nuevo seguimiento</h3>

      <form id="formNuevoSeguimiento">

        <label>Póliza</label>

        <select id="seguimientoPoliza" required
          style="width:100%;padding:10px;margin:8px 0 15px">
          <option value="">Seleccionar póliza</option>

          ${polizas.map(p => {
            const cliente = clientes[p[1]] || [];

            return `
              <option value="${escaparHTML(p[0])}">
                ${escaparHTML(cliente[2] || 'Cliente')} - 
                ${escaparHTML(p[2] || '')}
              </option>
            `;
          }).join('')}
        </select>

        <label>Fecha de contacto</label>
        <input type="date" id="seguimientoFecha" required
          value="${new Date().toISOString().split('T')[0]}"
          style="width:100%;padding:10px;margin:8px 0 15px">

        <label>Tipo de contacto</label>

        <select id="seguimientoTipo" required
          style="width:100%;padding:10px;margin:8px 0 15px">
          <option value="WhatsApp">WhatsApp</option>
          <option value="Llamada">Llamada</option>
          <option value="Presencial">Presencial</option>
          <option value="Email">Email</option>
          <option value="Otro">Otro</option>
        </select>

        <label>Estado del seguimiento</label>

        <select id="seguimientoEstado" required
          style="width:100%;padding:10px;margin:8px 0 15px">
          <option value="Pendiente">Pendiente</option>
          <option value="Contactado">Contactado</option>
          <option value="No responde">No responde</option>
          <option value="Interesado">Interesado</option>
          <option value="Renovado">Renovado</option>
          <option value="No renovará">No renovará</option>
        </select>

        <label>Nota</label>

        <textarea id="seguimientoNota"
          rows="4"
          style="width:100%;padding:10px;margin:8px 0 15px"
          placeholder="Detalles de la conversación..."></textarea>

        <label>Próximo contacto</label>

        <input type="date" id="seguimientoProximo"
          style="width:100%;padding:10px;margin:8px 0 15px">

        <div style="display:flex;gap:10px;flex-wrap:wrap">

          <button type="submit"
            style="background:#16a34a;color:white;padding:12px 18px;border:0;border-radius:8px;cursor:pointer">
            Guardar seguimiento
          </button>

          <button type="button" onclick="mostrarSeguimientos()"
            style="padding:12px 18px;border:0;border-radius:8px;cursor:pointer">
            Cancelar
          </button>

        </div>
      </form>
    </div>
  `;

  document.getElementById('formNuevoSeguimiento').addEventListener('submit', async e => {
    e.preventDefault();

    const datos = {
      poliza_id: document.getElementById('seguimientoPoliza').value,
      fecha_contacto: document.getElementById('seguimientoFecha').value,
      tipo_contacto: document.getElementById('seguimientoTipo').value,
      estado_seguimiento: document.getElementById('seguimientoEstado').value,
      nota: document.getElementById('seguimientoNota').value,
      proximo_contacto: document.getElementById('seguimientoProximo').value
    };

    if (!datos.poliza_id) {
      alert('Seleccioná una póliza.');
      return;
    }

    try {
      const respuesta = await apiFetch('/seguimientos', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(datos)
      });

      const resultado = await respuesta.json();

      if (!respuesta.ok) {
        throw new Error(resultado.error || 'No se pudo guardar');
      }

      alert('Seguimiento guardado correctamente.');

      invalidarDatos();
      mostrarSeguimientos();

    } catch (error) {
      console.error(error);
      alert('Error al guardar el seguimiento.');
    }
  });
}

async function mostrarAlertas() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>🚨 Alertas</h2>
          <p>Control de situaciones que requieren atención.</p>
        </div>
      </div>
      <div id="contenidoAlertas">Cargando alertas...</div>
    </div>
  `;

  try {
    // Guardar las alertas en Google Sheets antes de mostrarlas.
    // Si la sincronización falla, igual mostramos las alertas ya guardadas.
    let resultadoSync = { nuevas: 0 };

    try {
      const sincronizacion = await apiFetch('/alertas/sincronizar', {
        method: 'POST'
      });

      if (sincronizacion.ok) {
        resultadoSync = await sincronizacion.json();
      } else {
        console.warn('No se pudieron sincronizar las alertas');
      }
    } catch (errorSincronizacion) {
      console.warn('No se pudieron sincronizar las alertas:', errorSincronizacion);
    }

    // Si la sincronización creó alertas nuevas, pedimos datos frescos.
    const datos = await cargarResumen(Boolean(resultadoSync.nuevas));

    const polizas = (datos.polizas || []).slice(1);
    const clientes = (datos.clientes || []).slice(1);
    const seguimientos = (datos.seguimientos || []).slice(1);

    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);

    function calcularDias(fechaTexto) {
      if (!fechaTexto) return null;
      const fecha = new Date(String(fechaTexto).trim() + 'T00:00:00');
      if (Number.isNaN(fecha.getTime())) return null;
      return Math.round((fecha - hoy) / 86400000);
    }

    const mapaClientes = Object.fromEntries(clientes.map(c => [c[0], c]));
    const mapaPolizas = Object.fromEntries(polizas.map(p => [p[0], p]));

    const alertasGuardadas = (datos.alertas || []).slice(1);

    const vencidas = polizas.filter(p => {
      const dias = calcularDias(p[7]);
      return dias !== null && dias < 0;
    });

    const porVencer = polizas.filter(p => {
      const dias = calcularDias(p[7]);
      return dias !== null && dias >= 0 && dias <= 10;
    });

    const seguimientosAtrasados = seguimientos.filter(s => {
      const estado = String(s[4] || '').toLowerCase().trim();
      const dias = calcularDias(s[6]);
      return estado === 'pendiente' && dias !== null && dias <= 0;
    });

    // El servidor registra los correos automáticos en SEGUIMIENTOS:
    // columna D = tipo de contacto, E = estado y F = nota con AVISO_10_DIAS / AVISO_DIA_VENCIMIENTO.
    function correoAutomaticoEnviado(polizaId) {
      return seguimientos.some(s => {
        const mismoPoliza = String(s[1] || '') === String(polizaId || '');
        const tipo = String(s[3] || '').trim().toLowerCase();
        const estado = String(s[4] || '').trim().toLowerCase();
        const nota = String(s[5] || '');
        return mismoPoliza && tipo === 'email automático' && estado === 'enviado' &&
          (nota.includes('AVISO_10_DIAS') || nota.includes('AVISO_DIA_VENCIMIENTO'));
      });
    }

    function tarjetaAlerta(p, colorBorde, fondo, etiqueta) {
      const tipoAlerta = calcularDias(p[7]) < 0
        ? 'POLIZA_VENCIDA'
        : 'PROXIMO_VENCIMIENTO';

      const alertaGuardada = alertasGuardadas.find(a =>
        String(a[1]) === String(p[0]) &&
        a[2] === tipoAlerta &&
        a[4] === 'Pendiente'
      );
      const cliente = mapaClientes[p[1]] || [];
      const nombre = cliente[2] || 'Cliente desconocido';
      // Igual que en Renovaciones: primero celular de la póliza (K), luego celular del cliente (E).
      const celular = String(p[10] || cliente[4] || '').replace(/\D/g, '');
      const whatsapp = celular
        ? `https://wa.me/${celular}?text=${encodeURIComponent(`Hola ${nombre}, te contacto por tu póliza ${p[2] || ''} que vence el ${p[7] || ''}. ¿Podemos gestionar la renovación?`)}`
        : '';
      const enviado = correoAutomaticoEnviado(p[0]);

      return `
        <div style="padding:15px;margin:12px 0;border-left:5px solid ${colorBorde};background:${fondo};border-radius:8px">
          <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">
            <div>
              <strong>${escaparHTML(nombre)}</strong>
              <p>Póliza: ${escaparHTML(p[2] || '')}</p>
              <p>Aseguradora: ${escaparHTML(p[3] || '')}</p>
              <p>Tipo: ${escaparHTML(p[4] || '')}</p>
              <p>Vencimiento: ${escaparHTML(p[7] || '')}</p>
            </div>
            <strong style="align-self:flex-start">${etiqueta}</strong>
          </div>
          <div style="margin-top:10px;padding:9px 12px;border-radius:8px;background:${enviado ? '#dcfce7' : '#fef3c7'};color:${enviado ? '#166534' : '#92400e'};font-weight:600">
            ${enviado ? '✓ Correo automático enviado' : '⏳ Correo automático no figura como enviado'}
          </div>
          ${whatsapp
            ? `<a href="${whatsapp}" target="_blank" rel="noopener noreferrer" style="display:inline-block;margin-top:12px;background:#16a34a;color:white;padding:10px 14px;border-radius:8px;text-decoration:none">Contactar por WhatsApp</a>`
            : `<p style="color:#dc2626;margin-top:12px">Sin número de contacto</p>`}
            ${alertaGuardada
            ? `<button onclick="resolverAlerta('${alertaGuardada[0]}')"
                style="display:inline-block;margin:12px 0 0 8px;background:#2563eb;color:white;padding:10px 14px;border:0;border-radius:8px;cursor:pointer">
                ✓ Marcar como resuelta
              </button>`
            : ''}
        </div>`;
    }

    const contenido = document.getElementById('contenidoAlertas');

    contenido.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:15px;margin-bottom:25px">
        <div style="background:#fee2e2;padding:20px;border-radius:12px">
          <h3>🔴 Pólizas vencidas</h3><h2 style="font-size:32px">${vencidas.length}</h2>
        </div>
        <div style="background:#fef3c7;padding:20px;border-radius:12px">
          <h3>🟠 Próximos vencimientos</h3><h2 style="font-size:32px">${porVencer.length}</h2>
        </div>
        <div style="background:#dbeafe;padding:20px;border-radius:12px">
          <h3>🔵 Seguimientos atrasados</h3><h2 style="font-size:32px">${seguimientosAtrasados.length}</h2>
        </div>
      </div>

      <h2 style="color:#dc2626">Pólizas vencidas</h2>
      ${vencidas.length
        ? vencidas.map(p => tarjetaAlerta(p, '#dc2626', '#fef2f2', 'PÓLIZA VENCIDA')).join('')
        : '<p>✅ No hay pólizas vencidas.</p>'}

      <h2 style="color:#d97706;margin-top:25px">Próximas a vencer</h2>
      ${porVencer.length
        ? porVencer.sort((a, b) => calcularDias(a[7]) - calcularDias(b[7])).map(p => {
            const dias = calcularDias(p[7]);
            const etiqueta = dias === 0 ? '¡VENCE HOY!' : `Vence en ${dias} días`;
            return tarjetaAlerta(p, '#d97706', '#fffbeb', etiqueta);
          }).join('')
        : '<p>✅ No hay pólizas próximas a vencer.</p>'}

      <h2 style="color:#2563eb;margin-top:25px">Seguimientos atrasados o para hoy</h2>
      ${seguimientosAtrasados.length
        ? seguimientosAtrasados.map(s => {
            const poliza = mapaPolizas[s[1]] || [];
            const cliente = mapaClientes[poliza[1]] || [];
            return `
              <div style="padding:15px;margin:12px 0;border-left:5px solid #2563eb;background:#eff6ff;border-radius:8px">
                <strong>${escaparHTML(cliente[2] || 'Cliente desconocido')}</strong>
                <p>Póliza: ${escaparHTML(poliza[2] || '')}</p>
                <p>Nota: ${escaparHTML(s[5] || 'Sin nota')}</p>
                <p>Próximo contacto: ${escaparHTML(s[6] || '')}</p>
              </div>`;
          }).join('')
        : '<p>✅ No hay seguimientos pendientes atrasados.</p>'}
    `;

  } catch (error) {
    console.error(error);
    const contenido = document.getElementById('contenidoAlertas');
    if (contenido) contenido.innerHTML = '<p>Error al cargar las alertas.</p>';
  }
}
async function resolverAlerta(id) {
  if (!confirm('¿Querés marcar esta alerta como resuelta?')) return;

  try {
    const respuesta = await apiFetch(
      `/alertas/${encodeURIComponent(id)}/resolver`,
      { method: 'PUT' }
    );

    const resultado = await respuesta.json();

    if (!respuesta.ok) {
      throw new Error(resultado.error || 'No se pudo resolver la alerta');
    }

    alert('¡Alerta marcada como resuelta!');
    invalidarDatos();
    await mostrarAlertas();

  } catch (error) {
    console.error(error);
    alert('Error al resolver la alerta: ' + error.message);
  }
}



async function mostrarRenovaciones() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Renovaciones</h2>
          <p>Control y gestión de pólizas próximas a renovar.</p>
        </div>
      </div>
      <div id="contenidoRenovaciones">Cargando...</div>
    </div>`;

  try {
    const datos = await cargarResumen();

    const polizas = (datos.polizas || []).slice(1);
    const clientes = (datos.clientes || []).slice(1);

    const mapaClientes = Object.fromEntries(
      clientes.map(c => [c[0], c])
    );

    const hoy = new Date();
    hoy.setHours(0, 0, 0, 0);

    const lista = polizas.map(p => {
      const fecha = new Date(String(p[7] || '').trim() + 'T00:00:00');
      const dias = Math.round((fecha - hoy) / 86400000);
      const cliente = mapaClientes[p[1]] || [];

      return {
        poliza: p,
        cliente: cliente[2] || 'Cliente desconocido',
        celular: String(p[10] || cliente[4] || '').replace(/\D/g, ''),
        dias
      };
    }).filter(x =>
      !Number.isNaN(x.dias) &&
      x.dias >= 0 &&
      x.dias <= 30
    ).sort((a, b) => a.dias - b.dias);

    const pendientes = lista.length;

    const contenido = document.getElementById('contenidoRenovaciones');

    contenido.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:15px;margin-bottom:25px">

        <div style="padding:20px;border-radius:10px;background:#fef3c7">
          <h3>Pendientes</h3>
          <h2>${pendientes}</h2>
          <p>Próximas a vencer (30 días)</p>
        </div>

        <div style="padding:20px;border-radius:10px;background:#dcfce7">
          <h3>Renovadas</h3>
          <h2>--</h2>
          <p>Registro pendiente de implementar</p>
        </div>

        <div style="padding:20px;border-radius:10px;background:#fee2e2">
          <h3>No renovadas</h3>
          <h2>--</h2>
          <p>Registro pendiente de implementar</p>
        </div>
      </div>

      <h2>Próximas a renovar</h2>

      ${
        lista.length
          ? lista.map(item => {
              const p = item.poliza;

              const etiqueta = item.dias === 0
                ? 'VENCE HOY'
                : `VENCE EN ${item.dias} DÍAS`;

              const whatsapp = item.celular
                ? `https://wa.me/${item.celular}`
                : '';

              return `
                <div style="border:1px solid #e2e8f0;padding:16px;border-radius:10px;margin-bottom:12px">

                  <div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap">

                    <div>
                      <h3 style="margin:0">${escaparHTML(item.cliente)}</h3>
                      <p style="margin:6px 0">Póliza: ${escaparHTML(p[2] || '')}</p>
                      <p style="margin:6px 0">Aseguradora: ${escaparHTML(p[3] || '')}</p>
                      <p style="margin:6px 0">Tipo: ${escaparHTML(p[4] || '')}</p>
                      <p style="margin:6px 0">Vencimiento: ${escaparHTML(p[7] || '')}</p>
                    </div>

                    <div>
                      <span style="background:#d97706;color:white;padding:7px 12px;border-radius:20px;font-weight:bold">
                        ${etiqueta}
                      </span>
                    </div>

                  </div>

                  ${
                    whatsapp
                      ? `<a href="${whatsapp}" target="_blank" rel="noopener noreferrer"
                          style="display:inline-block;margin-top:12px;background:#16a34a;color:white;padding:10px 14px;border-radius:8px;text-decoration:none">
                          Contactar por WhatsApp
                        </a>`
                      : `<p style="color:#dc2626;margin-top:12px">Sin número de contacto</p>`
                  }

                </div>`;
            }).join('')
          : '<p>No hay pólizas próximas a renovar dentro de los próximos 30 días.</p>'
      }
    `;

  } catch (error) {
    console.error(error);

    document.getElementById('contenidoRenovaciones').innerHTML =
      '<p>Error al cargar las renovaciones.</p>';
  }
}



// =========================
// CONFIGURACION
// =========================

async function mostrarConfiguracion() {
  const contenedor = document.getElementById('secciones');

  contenedor.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Configuración</h2>
          <p>Parámetros generales del sistema.</p>
        </div>
      </div>
      <div id="contenidoConfig">Cargando...</div>
    </div>`;

  try {
    const datos = await apiGet('/config');
    const filas = (datos.config || [])
      .slice(1)
      .filter(fila => fila[0] || fila[1]);

    const contenido = document.getElementById('contenidoConfig');

    if (!filas.length) {
      contenido.innerHTML =
        '<p>No hay parámetros cargados en la hoja CONFIG.</p>';
      return;
    }

    contenido.innerHTML = `
      <div style="overflow-x:auto">
        <table style="width:100%;border-collapse:collapse">
          <thead>
            <tr style="text-align:left;border-bottom:1px solid #e2e8f0">
              <th style="padding:12px">Parámetro</th>
              <th style="padding:12px">Valor</th>
            </tr>
          </thead>
          <tbody>
            ${filas.map(fila => `
              <tr style="border-bottom:1px solid #e2e8f0">
                <td style="padding:12px">${escaparHTML(fila[0] || '')}</td>
                <td style="padding:12px">${escaparHTML(fila[1] || '')}</td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`;
  } catch (error) {
    console.error(error);
    document.getElementById('contenidoConfig').innerHTML =
      '<p>Error al cargar la configuración.</p>';
  }
}

// =========================
// BUSQUEDA GLOBAL
// =========================

async function ejecutarBusquedaGlobal(texto) {
  const termino = normalizarTexto(texto);

  if (termino.length < 2) return;

  const dashboard = document.getElementById('dashboard-content');
  const secciones = document.getElementById('secciones');

  dashboard.style.display = 'none';
  secciones.style.display = 'block';
  secciones.innerHTML = `
    <div class="content-card">
      <div class="section-header">
        <div>
          <h2>Resultados para "${escaparHTML(texto)}"</h2>
          <p>Coincidencias en clientes y pólizas.</p>
        </div>
      </div>
      <div id="contenidoBusqueda">Buscando...</div>
    </div>`;

  try {
    const datos = await cargarResumen();
    const clientes = (datos.clientes || []).slice(1);
    const polizas = (datos.polizas || []).slice(1);

    const mapaClientes = Object.fromEntries(
      clientes.map(cliente => [cliente[0], cliente])
    );

    const clientesEncontrados = clientes.filter(cliente =>
      normalizarTexto([
        cliente[1], cliente[2], cliente[3], cliente[4], cliente[7]
      ].join(' ')).includes(termino)
    );

    const polizasEncontradas = polizas.filter(poliza => {
      const cliente = mapaClientes[poliza[1]] || [];

      return normalizarTexto([
        cliente[2], poliza[2], poliza[3], poliza[4], poliza[5], poliza[7]
      ].join(' ')).includes(termino);
    });

    const contenido = document.getElementById('contenidoBusqueda');

    if (!clientesEncontrados.length && !polizasEncontradas.length) {
      contenido.innerHTML =
        '<p>No se encontraron coincidencias.</p>';
      return;
    }

    contenido.innerHTML = `
      <h3>Clientes (${clientesEncontrados.length})</h3>
      ${
        clientesEncontrados.length
          ? clientesEncontrados.slice(0, 30).map(cliente => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px;border-bottom:1px solid #e2e8f0">
                <div>
                  <strong>${escaparHTML(cliente[2] || 'Sin nombre')}</strong>
                  <p>DNI: ${escaparHTML(cliente[3] || '-')} · SIS: ${escaparHTML(cliente[1] || '-')}</p>
                </div>
                <button class="btn-editar" data-cliente-id="${escaparHTML(cliente[0])}">Editar</button>
              </div>`).join('')
          : '<p>Sin coincidencias.</p>'
      }

      <h3 style="margin-top:25px">Pólizas (${polizasEncontradas.length})</h3>
      ${
        polizasEncontradas.length
          ? polizasEncontradas.slice(0, 30).map(poliza => {
              const cliente = mapaClientes[poliza[1]] || [];

              return `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:12px;border-bottom:1px solid #e2e8f0">
                  <div>
                    <strong>${escaparHTML(cliente[2] || 'Cliente desconocido')}</strong>
                    <p>Póliza: ${escaparHTML(poliza[2] || '')} · ${escaparHTML(poliza[3] || '')}</p>
                  </div>
                  <button class="btn-editar" data-poliza-id="${escaparHTML(poliza[0])}">Editar</button>
                </div>`;
            }).join('')
          : '<p>Sin coincidencias.</p>'
      }`;

    contenido.querySelectorAll('[data-cliente-id]').forEach(boton => {
      boton.onclick = () => {
        const cliente = clientesEncontrados.find(
          c => c[0] === boton.dataset.clienteId
        );

        if (cliente) editarCliente(cliente);
      };
    });

    contenido.querySelectorAll('[data-poliza-id]').forEach(boton => {
      boton.onclick = () => {
        const poliza = polizasEncontradas.find(
          p => p[0] === boton.dataset.polizaId
        );

        if (poliza) editarPoliza(poliza, clientes);
      };
    });

  } catch (error) {
    console.error(error);
    document.getElementById('contenidoBusqueda').innerHTML =
      '<p>Error al realizar la búsqueda.</p>';
  }
}

function configurarBusquedaGlobal() {
  const input = document.getElementById('busquedaGlobal');

  if (!input) return;

  input.addEventListener('keydown', evento => {
    if (evento.key !== 'Enter') return;

    evento.preventDefault();

    if (input.value.trim().length >= 2) {
      ejecutarBusquedaGlobal(input.value);
    }
  });
}

// INICIO

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/service-worker.js').catch(error => {
      console.warn('No se pudo activar el modo instalable:', error);
    });
  });
}

configurarMenu();
configurarBusquedaGlobal();
actualizarAvisoImportacion();
setInterval(actualizarAvisoImportacion, 60000);
cargarDashboard();
