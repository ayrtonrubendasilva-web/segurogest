const nodemailer = require("nodemailer");

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS
  },
  tls: {
    rejectUnauthorized: false
  }
});

async function enviarCorreo(destinatario, asunto, mensaje, html = null) {
  return await transporter.sendMail({
    from: `"SEGUROGEST" <${process.env.EMAIL_USER}>`,
    to: destinatario,
    subject: asunto,
    text: mensaje,
    ...(html ? { html } : {})
  });
}

module.exports = { enviarCorreo };