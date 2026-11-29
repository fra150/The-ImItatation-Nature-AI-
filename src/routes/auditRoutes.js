// src/routes/auditRoutes.js
//
// Router "puro": nessuna auth qui. L'orchestratore lo monta su /api/audit
// con `auth` + `requireRole('admin')`, così il RBAC resta in un unico punto.
const express = require('express');
const { getAuditLogs } = require('../controllers/auditController');

const router = express.Router();

router.get('/', getAuditLogs);

module.exports = router;
