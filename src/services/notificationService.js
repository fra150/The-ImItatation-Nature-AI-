// Notifiche email per eventi incendio/alert d'area.
//
// Prima di questa versione il modulo apriva una SECONDA connessione MQTT
// all'import (mai usata: i comandi IoT passano da services/iotGateway.js) e
// creava un transporter Gmail con credenziali anche quando non configurate.
// Ora: niente MQTT duplicato, trasporter lazy e degrado esplicito se EMAIL_*
// non sono impostate.
const nodemailer = require('nodemailer');
const logger = require('../utils/logger');
const { startChatSession } = require('./geminiService');
const validator = require('validator');

let transporter = null;

function isEmailConfigured() {
  return Boolean(process.env.EMAIL_USER && process.env.EMAIL_PASS && process.env.NOTIFICATION_EMAIL_RECIPIENT);
}

function getTransporter() {
  if (!transporter) {
    transporter = nodemailer.createTransport({
      service: process.env.EMAIL_SERVICE || 'gmail',
      auth: {
        user: process.env.EMAIL_USER,
        pass: process.env.EMAIL_PASS,
      },
    });
  }
  return transporter;
}

async function deliverEmail({ to, subject, text }) {
  if (!isEmailConfigured()) {
    logger.warn('Notifica email non inviata: EMAIL_USER/EMAIL_PASS/NOTIFICATION_EMAIL_RECIPIENT non configurate');
    return { skipped: true, reason: 'email-not-configured' };
  }
  if (!validator.isEmail(to)) {
    throw new Error('Invalid email address');
  }
  await getTransporter().sendMail({
    from: process.env.EMAIL_USER,
    to,
    subject,
    text,
  });
  logger.info(`Notification sent to ${to}`);
  return { skipped: false };
}

/**
 * Notifica un incendio con un report Gemini opzionale (best-effort).
 * @param {Object} fireEvent
 */
const sendNotification = async (fireEvent) => {
  try {
    if (!fireEvent || Object.keys(fireEvent).length === 0) {
      throw new Error('Invalid fire event data');
    }
    let geminiNotification = '';
    try {
      geminiNotification = await startChatSession(`Fire event detected: ${JSON.stringify(fireEvent)}`);
    } catch (error) {
      logger.warn(`Gemini non disponibile per la notifica: ${error.message}`);
    }
    const { email, subject, message } = generateNotificationContent(fireEvent, geminiNotification);
    return await deliverEmail({ to: email, subject, text: message });
  } catch (error) {
    logger.error(`Error sending notification: ${error.message}`);
    return { skipped: true, reason: 'error' };
  }
};

/**
 * Alert operativo sintetico (aree/monitoraggio). Non chiama Gemini: deve
 * funzionare anche quando l'AI è spenta.
 */
const sendAlert = async (alert) => {
  try {
    const subject = process.env.NOTIFICATION_EMAIL_SUBJECT || 'Fire Event Notification';
    const text = `Alert: ${alert?.message || JSON.stringify(alert)}\nArea: ${alert?.areaId ?? 'n/a'}\nSeverity: ${alert?.severity ?? 'n/a'}`;
    return await deliverEmail({
      to: process.env.NOTIFICATION_EMAIL_RECIPIENT,
      subject,
      text,
    });
  } catch (error) {
    logger.error(`Error sending alert: ${error.message}`);
    return { skipped: true, reason: 'error' };
  }
};

/**
 * Compone oggetto/corpo email da evento + report AI (esportata per i test).
 */
const generateNotificationContent = (fireEvent, geminiNotification = '') => {
  if (!fireEvent || Object.keys(fireEvent).length === 0) {
    throw new Error('Invalid fire event data');
  }
  return {
    email: process.env.NOTIFICATION_EMAIL_RECIPIENT,
    subject: process.env.NOTIFICATION_EMAIL_SUBJECT || 'Fire Event Notification',
    message: `Fire event details: ${JSON.stringify(fireEvent, null, 2)}

Gemini AI report:
${geminiNotification}`,
  };
};

module.exports = {
  sendNotification,
  sendAlert,
  generateNotificationContent,
  isEmailConfigured,
};
