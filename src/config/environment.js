require('dotenv').config();

const { assertProductionEnvironment } = require('./productionConfig');

if (!process.env.JWT_SECRET) {
  throw new Error('JWT_SECRET mancante: imposta JWT_SECRET in .env (vedi .env.example)');
}

// Fail-fast in produzione: segreti deboli/segnaposto o configurazioni
// insicure bloccano l'avvio invece di passare inosservate.
if (process.env.NODE_ENV === 'production') {
  const { warnings } = assertProductionEnvironment(process.env);
  for (const warning of warnings) {
    console.warn(`[config] ${warning}`);
  }
}

module.exports = {
  port: process.env.PORT || 3001,
  jwtSecret: process.env.JWT_SECRET,
  googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY,
  geminiApiKey: process.env.GEMINI_API_KEY,
  textToSpeechCredentials: process.env.GOOGLE_APPLICATION_CREDENTIALS, // Path to Google Cloud TTS credentials JSON file
};
