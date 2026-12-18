// Configuracion de PM2 para mantener SEGUROGEST activo en el servidor.
// Uso: pm2 start ecosystem.config.cjs
module.exports = {
  apps: [
    {
      name: "segurogest",
      script: "./server.js",
      cwd: __dirname,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      max_memory_restart: "512M",
      env: {
        NODE_ENV: "production"
      }
    }
  ]
};
