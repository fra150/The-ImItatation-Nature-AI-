const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { Op } = require('sequelize');
const { withLockedAccount } = require('../services/accountService');
const User = require('../models/user');
const RefreshToken = require('../models/refreshToken');
const environment = require('../config/environment');
const logger = require('../utils/logger');
const auditService = require('../services/auditService');
const authCookie = require('../utils/authCookie');
const csrf = require('../middleware/csrf');

// Access token: breve (stateless, non revocabile finché non scade). Refresh
// token: lungo ma REVOCABILE (riga a DB) — è lui il vero meccanismo di sessione;
// vedi models/refreshToken.js per il perché si salva solo l'hash.
const ACCESS_TOKEN_TTL = process.env.ACCESS_TOKEN_TTL || '15m';
const REFRESH_TOKEN_TTL_DAYS = Number(process.env.REFRESH_TOKEN_TTL_DAYS || 7);
const REFRESH_TOKEN_TTL_MS = REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;

const hashToken = (raw) => crypto.createHash('sha256').update(raw).digest('hex');

function signAccessToken(user) {
  // `username` nel payload serve solo all'audit log (attore leggibile senza
  // una query per richiesta). I token emessi prima di questo campo restano
  // validi: `req.userUsername` sarà semplicemente undefined.
  return jwt.sign(
    { id: user.id, role: user.role, username: user.username },
    environment.jwtSecret,
    { expiresIn: ACCESS_TOKEN_TTL },
  );
}

async function issueRefreshToken(userId, transaction) {
  const raw = crypto.randomBytes(40).toString('hex');
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000);
  await RefreshToken.create({ tokenHash: hashToken(raw), userId, expiresAt }, { transaction });
  return raw;
}

// Un refresh token revocato che ricompare è un segnale di furto (o di un
// client che non rispetta la rotazione): revochiamo TUTTE le sessioni attive
// dell'utente. Meglio un re-login che una sessione rubata ancora valida.
async function revokeAllUserTokens(userId, transaction) {
  return RefreshToken.update(
    { revokedAt: new Date() },
    { where: { userId, revokedAt: { [Op.is]: null } }, transaction },
  );
}

/**
 * Registra un nuovo utente. La validazione dell'input è applicata come
 * middleware nelle route (vedi authRoutes), quindi qui i dati sono già validi.
 */
const register = async (req, res) => {
  try {
    const { username, password } = req.body;
    const hashedPassword = await bcrypt.hash(password, 10);

    // Registrazione pubblica: FORZA viewer. La promozione a admin/operator
    // avviene solo via POST /api/users (admin-only). Impedisce privilege
    // escalation via POST /auth/register {role:"admin"}.
    const user = await User.create({
      username,
      password: hashedPassword,
      role: 'viewer',
    });

    return res.status(201).json({ id: user.id, username: user.username, role: user.role });
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError') {
      return res.status(409).json({ message: 'Username already exists' });
    }
    logger.error(`Error registering user: ${error.message}`);
    return res.status(500).json({ message: 'Server error' });
  }
};

/**
 * Autentica un utente: JWT di accesso a vita breve + refresh token
 * (revocabile) per rinnovarlo senza richiedere di nuovo la password.
 */
const login = async (req, res) => {
  try {
    const { username, password } = req.body;
    const candidate = await User.findOne({ where: { username } });

    if (!candidate || !(await bcrypt.compare(password, candidate.password))) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    // bcrypt rimane fuori dal lock. Una modifica durante il confronto
    // impedisce di aprire una sessione con le credenziali precedenti.
    const session = await withLockedAccount(candidate.id, async (user, transaction) => {
      if (user.password !== candidate.password || user.username !== candidate.username) return null;
      return { user, token: signAccessToken(user), refreshToken: await issueRefreshToken(user.id, transaction) };
    });
    if (!session) return res.status(401).json({ message: 'Invalid credentials' });
    const { user, token, refreshToken } = session;
    // Il refresh token viaggia in cookie HttpOnly (non leggibile da JS). Il
    // body lo espone solo per retrocompatibilità finché AUTH_REFRESH_IN_BODY
    // non è `false`.
    authCookie.setRefreshCookie(res, refreshToken, REFRESH_TOKEN_TTL_MS);
    // CSRF double-submit: token fresco in cookie leggibile + body, così il
    // frontend può copiarlo nell'header X-CSRF-Token sulle mutazioni cookie.
    const csrfToken = csrf.issueCsrfToken(res, REFRESH_TOKEN_TTL_MS);
    res.set('Cache-Control', 'no-store');

    // Contesto attore per l'audit (la login non passa da middleware/auth).
    req.userId = user.id;
    req.userRole = user.role;
    req.userUsername = user.username;
    await auditService.record({
      req,
      action: 'auth.login',
      entity: 'user',
      entityId: user.id,
      detail: { username: user.username },
    });

    return res.json({
      token,
      ...(authCookie.refreshTokenExposedInBody() ? { refreshToken } : {}),
      csrfToken,
      expiresIn: ACCESS_TOKEN_TTL,
      user: { id: user.id, username: user.username, role: user.role },
    });
  } catch (error) {
    logger.error(`Error logging in user: ${error.message}`);
    return res.status(500).json({ message: 'Failed to login user' });
  }
};

/**
 * Scambia un refresh token valido (non scaduto, non revocato) con una nuova
 * coppia access+refresh. Il refresh token usato viene REVOCATO (rotazione):
 * ogni refresh token è utilizzabile una sola volta, limita il danno di un
 * eventuale furto del token.
 */
const refresh = async (req, res) => {
  try {
    // Cookie HttpOnly come sorgente primaria; body solo per client legacy.
    const refreshToken = authCookie.readRefreshToken(req);
    if (!refreshToken) {
      authCookie.clearRefreshCookie(res);
      return res.status(400).json({ message: 'refreshToken is required' });
    }

    const tokenHash = hashToken(refreshToken);
    const owner = await RefreshToken.findOne({ where: { tokenHash }, attributes: ['userId'] });
    const session = owner && await withLockedAccount(owner.userId, async (user, transaction) => {
      // Stesso ordine di lock usato dal cambio password. Rileggere la riga
      // distingue una revoca per riuso da una sessione rimossa da un admin.
      const record = await RefreshToken.findOne({
        where: { tokenHash, userId: user.id }, transaction, lock: transaction.LOCK.UPDATE,
      });
      if (!record || record.expiresAt <= new Date()) return null;
      if (record.revokedAt) {
        await revokeAllUserTokens(user.id, transaction);
        logger.warn('Refresh token reuse detected for user ' + user.id + ': all active sessions revoked');
        return null;
      }
      await record.update({ revokedAt: new Date() }, { transaction });
      return { user, newToken: signAccessToken(user), newRefreshToken: await issueRefreshToken(user.id, transaction) };
    });
    if (!session) {
      authCookie.clearRefreshCookie(res);
      return res.status(401).json({ message: 'Invalid or expired refresh token' });
    }
    const { user, newToken, newRefreshToken } = session;
    authCookie.setRefreshCookie(res, newRefreshToken, REFRESH_TOKEN_TTL_MS);
    const csrfToken = csrf.issueCsrfToken(res, REFRESH_TOKEN_TTL_MS);
    res.set('Cache-Control', 'no-store');
    return res.json({
      token: newToken,
      ...(authCookie.refreshTokenExposedInBody() ? { refreshToken: newRefreshToken } : {}),
      csrfToken,
      expiresIn: ACCESS_TOKEN_TTL,
      user: { id: user.id, username: user.username, role: user.role },
    });
  } catch (error) {
    logger.error(`Error refreshing token: ${error.message}`);
    return res.status(500).json({ message: 'Failed to refresh token' });
  }
};

/**
 * Logout REALE: revoca il refresh token indicato, impedendo di ottenere
 * nuovi access token con quella sessione. L'access token corrente resta
 * valido fino alla sua breve scadenza naturale (finestra accettata — vedi
 * ACCESS_TOKEN_TTL). Non richiede un access token valido: basta possedere il
 * refresh token, utile anche se l'access token è già scaduto.
 */
const logout = async (req, res) => {
  try {
    const refreshToken = authCookie.readRefreshToken(req);
    // Il cookie va comunque rimosso: un logout locale non deve lasciare una
    // sessione riutilizzabile nel browser.
    authCookie.clearRefreshCookie(res);
    csrf.clearCsrfToken(res);
    let userId = null;
    if (typeof refreshToken === 'string' && refreshToken) {
      const record = await RefreshToken.findOne({ where: { tokenHash: hashToken(refreshToken) } });
      userId = record ? record.userId : null;
      await RefreshToken.update(
        { revokedAt: new Date() },
        { where: { tokenHash: hashToken(refreshToken), revokedAt: { [Op.is]: null } } },
      );
    }
    req.userId = userId;
    await auditService.record({
      req,
      action: 'auth.logout',
      entity: 'user',
      entityId: userId,
      detail: { revoked: Boolean(refreshToken) },
    });
    return res.status(200).json({ message: 'Logout successful.' });
  } catch (error) {
    logger.error(`Error logging out: ${error.message}`);
    return res.status(200).json({ message: 'Logout successful.' });
  }
};

module.exports = {
  register,
  login,
  refresh,
  logout,
};
