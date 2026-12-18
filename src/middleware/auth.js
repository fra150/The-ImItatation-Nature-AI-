const { validAccessClaims } = require('../utils/accessClaims');
const jwt = require('jsonwebtoken');
const environment = require('../config/environment');

module.exports = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  if (!authHeader) {
    return res.status(401).json({ message: 'Missing token' });
  }
  const token = /^Bearer +([^\s]+)$/i.exec(authHeader)?.[1];
  if (!token) {
    return res.status(401).json({ message: 'Invalid token format' });
  }
  jwt.verify(token, environment.jwtSecret, (err, decoded) => {
    if (err) {
      if (err.name === 'TokenExpiredError') {
        return res.status(401).json({ message: 'Expired token' });
      }
      return res.status(401).json({ message: 'Token authentication error' });
    }
    if (!validAccessClaims(decoded)) {
      return res.status(401).json({ message: 'Sessione non valida, effettuare nuovamente il login' });
    }
    req.userId = decoded.id;
    req.userRole = decoded.role;
    req.userUsername = decoded.username || null;
    next();
  });
};
