// src/models/auditLog.js
//
// Registro di audit della console ops. È volutamente "denormalizzato":
// conserva anche username e ruolo dell'attore al momento dell'azione, così
// una riga resta leggibile (e attribuibile) anche se l'utente viene poi
// rinominato o eliminato. Nessuna FK verso users: cancellare un account non
// deve cancellare la storia di ciò che ha fatto. La scrittura è best-effort
// (vedi services/auditService.js): un errore qui non blocca l'operazione.
const { DataTypes, Model } = require('sequelize');
const { sequelize } = require('../config/database');

class AuditLog extends Model {}

AuditLog.init(
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
      allowNull: false,
    },
    actorId: {
      type: DataTypes.INTEGER,
      allowNull: true, // può mancare: azione di sistema o login fallito
    },
    actorUsername: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    actorRole: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    action: {
      type: DataTypes.STRING,
      allowNull: false, // es. 'drone.update', 'auth.login'
    },
    entity: {
      type: DataTypes.STRING,
      allowNull: true, // es. 'drone', 'fire', 'mission'
    },
    entityId: {
      type: DataTypes.STRING, // STRING: gli id possono essere numerici o composti
      allowNull: true,
    },
    detail: {
      type: DataTypes.JSON,
      allowNull: true,
    },
    ip: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    userAgent: {
      type: DataTypes.STRING,
      allowNull: true,
    },
    // Catena di integrità: ogni riga contiene l'hash della precedente e il
    // proprio hash (campi, attore, dettaglio + prevHash). Le righe legacy
    // precedenti alla migrazione possono avere entrambi i campi null.
    prevHash: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
    entryHash: {
      type: DataTypes.STRING(64),
      allowNull: true,
    },
    // createdAt è aggiunto da Sequelize (timestamps sotto); updatedAt è
    // disattivato perché un log di audit non si modifica mai.
  },
  {
    sequelize,
    modelName: 'AuditLog',
    tableName: 'audit_logs',
    timestamps: true,
    updatedAt: false,
  },
);

module.exports = AuditLog;
