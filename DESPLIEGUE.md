# Despliegue de SEGUROGEST en servidor propio

El frontend (`public/`) y el backend (`server.js`) se sirven juntos desde Express en **un solo puerto**.
Por defecto queda configurado en el puerto **8080** (archivo `.env`), accesible como:

- Frontend: `http://IP-DEL-SERVIDOR:8080/`
- Backend/API: `http://IP-DEL-SERVIDOR:8080/...`
- Salud: `http://IP-DEL-SERVIDOR:8080/health`

## 1. Archivos que deben estar en el servidor

Subir/copiar todo el proyecto excepto `node_modules/`, `backups/` y `*.jsas`. Ademas, como `.env` y la credencial de Google estan en `.gitignore`, hay que copiarlos manualmente al servidor:

- `.env` (con `PORT=8080`, `HOST=0.0.0.0`, `NODE_ENV=production`, `APP_PASSWORD`, etc.)
- `segurogest-ebce6cce39de.json` (o definir `GOOGLE_SERVICE_ACCOUNT_JSON` en `.env`)

## 2. Instalar y probar (Linux)

```bash
cd /ruta/a/SEGUROGEST
npm ci --omit=dev
npm test
npm start
```

Abrir `http://IP-DEL-SERVIDOR:8080/health` y luego `http://IP-DEL-SERVIDOR:8080/`.
Para dejar de ejecutar la prueba manual: `Ctrl+C`.

## 3. Dejarlo siempre activo con PM2

```bash
sudo npm install -g pm2
pm2 start ecosystem.config.cjs
pm2 save
pm2 startup
# ejecutar el comando que muestre pm2 startup
```

Ver logs: `pm2 logs segurogest`. Reiniciar: `pm2 restart segurogest`.

## 4. Abrir el puerto en el firewall

Linux con UFW:

```bash
sudo ufw allow 8080/tcp
```

En Windows Server (PowerShell como administrador):

```powershell
New-NetFirewallRule -DisplayName "SEGUROGEST 8080" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow
```

Tambien hay que permitir el puerto `8080` en el panel de red/firewall del proveedor del servidor (AWS, Oracle, Azure, etc.).

## 5. Cambiar de puerto

Editar en `.env`:

```
PORT=8080
HOST=0.0.0.0
```

Cambiar `8080` por el puerto deseado y reiniciar (`pm2 restart segurogest` o `npm start`).

## 6. Notas

- No ejecutar con `instances > 1` en PM2: las sesiones y los cron jobs viven en memoria del proceso.
- El frontend usa `public/config.js` con `SEGUROGEST_API_URL = ""` para llamar al backend en el mismo origen/puerto.
- Si el frontend se aloja en otro dominio, completar `SEGUROGEST_API_URL` en `public/config.js` y `FRONTEND_URL` en `.env`.
- Si se usa HTTPS detras de Nginx/Caddy, reenviar el encabezado `X-Forwarded-Proto: https`.
