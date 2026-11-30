'use strict';

// Migrazione iniziale: rispecchia lo schema creato dai modelli in src/models/*.js
// (Sequelize 6). È compatibile SQLite (default dev/test) e PostgreSQL (prod).
//
// Nomi tabella/colonne reali (attenzione al case):
//   Areas         created_at / updated_at (timestamp custom nel modello Area)
//   Sensors       AreaId (maiuscola, FK -> Areas.id)
//   Drones        areaId, fireEventId
//   FireEvents    areaId, detectedBySensorId
//   WeatherData   areaId
//   users         username/password/role
//   refresh_tokens tokenHash, userId
//   audit_logs    solo createdAt
//   drone_data    snapshot telemetria, nessun timestamp Sequelize
//   missions      droneId, fireEventId
//   ForestData    definita in forestModel.js (non registrata in models/index.js)

const ENUMS = {
  areaRiskLevel: 'enum_Areas_riskLevel',
  sensorType: 'enum_Sensors_type',
  sensorStatus: 'enum_Sensors_status',
  droneStatus: 'enum_Drones_status',
  droneAction: 'enum_Drones_action',
  fireSeverity: 'enum_FireEvents_severity',
  fireStatus: 'enum_FireEvents_status',
  userRole: 'enum_users_role',
  missionStatus: 'enum_missions_status',
};

const createdAt = (Sequelize) => ({
  type: Sequelize.DATE,
  allowNull: false,
});

async function up(queryInterface, Sequelize, options = {}) {
  const { transaction } = options;
  const opts = { transaction };

  // --- Areas -------------------------------------------------------------
  await queryInterface.createTable(
    'Areas',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      name: {
        type: Sequelize.STRING(255),
        allowNull: false,
        unique: true,
      },
      location: {
        type: Sequelize.JSON,
        allowNull: false,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      riskLevel: {
        type: Sequelize.ENUM('low', 'medium', 'high'),
        allowNull: false,
        defaultValue: 'low',
        enumName: ENUMS.areaRiskLevel,
      },
      created_at: createdAt(Sequelize),
      updated_at: createdAt(Sequelize),
    },
    opts,
  );

  // --- users -------------------------------------------------------------
  await queryInterface.createTable(
    'users',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      username: {
        type: Sequelize.STRING(255),
        allowNull: false,
        unique: true,
      },
      password: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      role: {
        type: Sequelize.ENUM('admin', 'operator', 'viewer'),
        allowNull: false,
        defaultValue: 'viewer',
        enumName: ENUMS.userRole,
      },
      createdAt: createdAt(Sequelize),
      updatedAt: createdAt(Sequelize),
    },
    opts,
  );

  // --- Sensors (FK AreaId) ----------------------------------------------
  await queryInterface.createTable(
    'Sensors',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      type: {
        type: Sequelize.ENUM(
          'thermal',
          'smoke',
          'gas',
          'lidar',
          'motion',
          'light',
          'proximity',
          'vibration',
          'position',
          'biometric',
          'level',
          'seismic',
          'magnetic',
        ),
        allowNull: false,
        enumName: ENUMS.sensorType,
      },
      name: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      manufacturer: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      model: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      serialNumber: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      firmwareVersion: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      hardwareVersion: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      softwareVersion: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      location: {
        type: Sequelize.JSON,
        allowNull: false,
      },
      status: {
        type: Sequelize.ENUM('active', 'inactive', 'error'),
        allowNull: false,
        defaultValue: 'active',
        enumName: ENUMS.sensorStatus,
      },
      AreaId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'Areas', key: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      },
      createdAt: createdAt(Sequelize),
      updatedAt: createdAt(Sequelize),
    },
    opts,
  );

  // --- FireEvents (FK areaId -> Areas, detectedBySensorId -> Sensors) ----
  await queryInterface.createTable(
    'FireEvents',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      areaId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Areas', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      location: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      latitude: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      longitude: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      startTime: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      endTime: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      severity: {
        type: Sequelize.ENUM('low', 'medium', 'high'),
        allowNull: false,
        enumName: ENUMS.fireSeverity,
      },
      description: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      status: {
        type: Sequelize.ENUM('detected', 'in_progress', 'extinguished'),
        allowNull: false,
        defaultValue: 'detected',
        enumName: ENUMS.fireStatus,
      },
      detectedAt: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.NOW,
      },
      createdAt: createdAt(Sequelize),
      updatedAt: createdAt(Sequelize),
      detectedBySensorId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'Sensors', key: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      },
    },
    opts,
  );

  await queryInterface.addIndex('FireEvents', ['location'], {
    name: 'fire_events_location',
    transaction,
  });

  // --- Drones (FK areaId -> Areas, fireEventId -> FireEvents) ------------
  await queryInterface.createTable(
    'Drones',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      model: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      status: {
        type: Sequelize.ENUM('available', 'in_use', 'maintenance'),
        allowNull: false,
        defaultValue: 'available',
        enumName: ENUMS.droneStatus,
      },
      batteryLevel: {
        type: Sequelize.INTEGER,
        allowNull: false,
        defaultValue: 100,
      },
      payloadCapacity: {
        type: Sequelize.FLOAT,
        allowNull: false,
        defaultValue: 0,
      },
      location: {
        type: Sequelize.JSON,
        allowNull: true,
      },
      action: {
        type: Sequelize.ENUM('patrol', 'extinguish', 'rescue', 'transport', 'survey'),
        allowNull: false,
        defaultValue: 'patrol',
        enumName: ENUMS.droneAction,
      },
      identifier: {
        type: Sequelize.STRING(255),
        allowNull: true,
        unique: true,
      },
      altitude: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      speed: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      heading: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      lastSeenAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      online: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
        defaultValue: false,
      },
      signalStrength: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      linkQuality: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      latencyMs: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      createdAt: createdAt(Sequelize),
      updatedAt: createdAt(Sequelize),
      areaId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'Areas', key: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      },
      fireEventId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'FireEvents', key: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      },
    },
    opts,
  );

  // --- WeatherData (FK areaId -> Areas) ----------------------------------
  await queryInterface.createTable(
    'WeatherData',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      areaId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Areas', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      date: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      mean_2m_air_temperature: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      total_precipitation: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      dewpoint_2m_temperature: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      mean_sea_level_pressure: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      surface_pressure: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      u_component_of_wind_10m: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      v_component_of_wind_10m: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      createdAt: createdAt(Sequelize),
      updatedAt: createdAt(Sequelize),
    },
    opts,
  );

  // --- refresh_tokens (FK userId -> users) -------------------------------
  await queryInterface.createTable(
    'refresh_tokens',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      tokenHash: {
        type: Sequelize.STRING(64),
        allowNull: false,
        unique: true,
      },
      userId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'users', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      expiresAt: {
        type: Sequelize.DATE,
        allowNull: false,
      },
      revokedAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      createdAt: createdAt(Sequelize),
      updatedAt: createdAt(Sequelize),
    },
    opts,
  );

  // --- audit_logs (updatedAt disattivato nel modello) --------------------
  await queryInterface.createTable(
    'audit_logs',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      actorId: {
        type: Sequelize.INTEGER,
        allowNull: true,
      },
      actorUsername: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      actorRole: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      action: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      entity: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      entityId: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      detail: {
        type: Sequelize.JSON,
        allowNull: true,
      },
      ip: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      userAgent: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      createdAt: createdAt(Sequelize),
    },
    opts,
  );

  // --- drone_data (timestamps Sequelize disattivati) ---------------------
  await queryInterface.createTable(
    'drone_data',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      droneId: {
        type: Sequelize.STRING(255),
        allowNull: false,
      },
      latitude: {
        type: Sequelize.FLOAT,
        allowNull: false,
      },
      longitude: {
        type: Sequelize.FLOAT,
        allowNull: false,
      },
      altitude: {
        type: Sequelize.FLOAT,
        allowNull: false,
      },
      speed: {
        type: Sequelize.FLOAT,
        allowNull: false,
      },
      batteryLevel: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      signalStrength: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      linkQuality: {
        type: Sequelize.FLOAT,
        allowNull: true,
      },
      timestamp: {
        type: Sequelize.DATE,
        allowNull: false,
        defaultValue: Sequelize.NOW,
      },
    },
    opts,
  );

  // --- missions (FK droneId -> Drones, fireEventId -> FireEvents) --------
  await queryInterface.createTable(
    'missions',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      name: {
        type: Sequelize.STRING(255),
        allowNull: true,
      },
      droneId: {
        type: Sequelize.INTEGER,
        allowNull: false,
        references: { model: 'Drones', key: 'id' },
        onDelete: 'CASCADE',
        onUpdate: 'CASCADE',
      },
      fireEventId: {
        type: Sequelize.INTEGER,
        allowNull: true,
        references: { model: 'FireEvents', key: 'id' },
        onDelete: 'SET NULL',
        onUpdate: 'CASCADE',
      },
      waypoints: {
        type: Sequelize.JSON,
        allowNull: false,
      },
      status: {
        type: Sequelize.ENUM('planned', 'active', 'completed', 'aborted', 'failed'),
        allowNull: false,
        defaultValue: 'planned',
        enumName: ENUMS.missionStatus,
      },
      notes: {
        type: Sequelize.TEXT,
        allowNull: true,
      },
      createdBy: {
        type: Sequelize.INTEGER,
        allowNull: true,
      },
      startedAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      completedAt: {
        type: Sequelize.DATE,
        allowNull: true,
      },
      createdAt: createdAt(Sequelize),
      updatedAt: createdAt(Sequelize),
    },
    opts,
  );

  // --- ForestData (src/models/forestModel.js) ----------------------------
  await queryInterface.createTable(
    'ForestData',
    {
      id: {
        type: Sequelize.INTEGER,
        autoIncrement: true,
        primaryKey: true,
        allowNull: false,
      },
      treeCover2000: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      loss: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
      },
      gain: {
        type: Sequelize.BOOLEAN,
        allowNull: false,
      },
      lossYear: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      firstB30: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      firstB40: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      firstB50: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      firstB70: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      lastB30: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      lastB40: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      lastB50: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      lastB70: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      dataMask: {
        type: Sequelize.INTEGER,
        allowNull: false,
      },
      createdAt: createdAt(Sequelize),
      updatedAt: createdAt(Sequelize),
    },
    opts,
  );
}

async function down(queryInterface, Sequelize, options = {}) {
  const { transaction } = options;
  const opts = { transaction };

  // Ordine inverso alle dipendenze FK (Postgres rifiuta il drop di una tabella
  // ancora referenziata). DROP TABLE rimuove anche indici e unique constraint.
  const tables = [
    'ForestData',
    'missions',
    'drone_data',
    'audit_logs',
    'refresh_tokens',
    'Drones',
    'FireEvents',
    'WeatherData',
    'Sensors',
    'users',
    'Areas',
  ];

  for (const table of tables) {
    await queryInterface.dropTable(table, opts);
  }

  // Su PostgreSQL Sequelize crea un tipo ENUM per ogni enumName. Va rimosso
  // esplicitamente, altrimenti un successivo `up` fallisce con
  // "type already exists". Su SQLite/MySQL è un no-op.
  if (queryInterface.sequelize.getDialect() === 'postgres') {
    for (const enumName of Object.values(ENUMS)) {
      await queryInterface.dropEnum(enumName, opts);
    }
  }
}

module.exports = { up, down };
