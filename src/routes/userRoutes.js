const express = require('express');
const bcrypt = require('bcrypt');
const { validate, validateId } = require('../middleware/validator');
const accountValidation = require('../middleware/accountValidation');
const { User, RefreshToken } = require('../models');
const { withLockedAccount } = require('../services/accountService');
const auditService = require('../services/auditService');
const logger = require('../utils/logger');
const router = express.Router();

function accountError(res, error) {
  if (error.name === 'SequelizeUniqueConstraintError') {
    return res.status(409).json({ message: 'Username already exists' });
  }
  logger.error('Account operation failed: ' + error.name);
  return res.status(500).json({ message: 'Account operation failed' });
}

const publicFields = ['id', 'username', 'role', 'createdAt', 'updatedAt'];
const sanitize = user => Object.fromEntries(publicFields.map(key => [key, user[key]]));

router.get('/', async (req, res) => {
  try {
    res.json(await User.findAll({ attributes: publicFields }));
  } catch (error) {
    accountError(res, error);
  }
});

router.get('/:id', validateId, async (req, res) => {
  try {
    const user = await User.findByPk(req.params.id, { attributes: publicFields });
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json(user);
  } catch (error) {
    accountError(res, error);
  }
});

router.post('/', validate(accountValidation()), async (req, res) => {
  try {
    const { username, role, password } = req.body;
    const user = await User.create({ username, role, password: await bcrypt.hash(password, 10) });
    await auditService.record({
      req, action: 'user.create', entity: 'user', entityId: user.id,
      detail: { username: user.username, role: user.role },
    });
    res.status(201).json(sanitize(user));
  } catch (error) {
    accountError(res, error);
  }
});

router.put('/:id', validateId, validate(accountValidation({ partial: true })), async (req, res) => {
  try {
    const { username, role, password } = req.body;
    const patch = {};
    if (username !== undefined) patch.username = username;
    if (role !== undefined) patch.role = role;
    if (password !== undefined) patch.password = await bcrypt.hash(password, 10);
    if (!Object.keys(patch).length) return res.status(400).json({ message: 'No account fields provided' });

    const user = await withLockedAccount(req.params.id, async (account, transaction) => {
      const roleChanged = role !== undefined && role !== account.role;
      await account.update(patch, { transaction });
      if (password || roleChanged) {
        // Elimina anche i token già ruotati. Un vecchio token non deve
        // attivare la revoca per riuso sulle sessioni successive al reset.
        await RefreshToken.destroy({ where: { userId: account.id }, transaction });
      }
      return account;
    });
    if (!user) return res.status(404).json({ message: 'User not found' });
    await auditService.record({
      req, action: 'user.update', entity: 'user', entityId: user.id,
      detail: { username: user.username, role: user.role, passwordChanged: Boolean(password) },
    });
    res.json(sanitize(user));
  } catch (error) {
    accountError(res, error);
  }
});

router.delete('/:id', validateId, async (req, res) => {
  try {
    const detail = await withLockedAccount(req.params.id, async (user, transaction) => {
      await RefreshToken.destroy({ where: { userId: user.id }, transaction });
      await user.destroy({ transaction });
      return { username: user.username, role: user.role };
    });
    if (!detail) return res.status(404).json({ message: 'User not found' });
    await auditService.record({
      req, action: 'user.delete', entity: 'user', entityId: req.params.id, detail,
    });
    res.json({ message: 'User deleted' });
  } catch (error) {
    accountError(res, error);
  }
});

module.exports = router;
