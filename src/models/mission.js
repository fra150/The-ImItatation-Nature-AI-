// models/mission.js
//
// Piano di volo di un drone: waypoint ordinati + riferimento al drone e,
// opzionalmente, all'incendio che la missione sta servendo. Le associazioni
// Sequelize sono definite centralmente in models/index.js (come per gli altri
// modelli), così qui non importiamo Drone/FireEvent e non creiamo cicli.
const { DataTypes } = require('sequelize');
const { sequelize } = require('../config/database');

const Mission = sequelize.define(
  'Mission',
  {
    id: {
      type: DataTypes.INTEGER,
      autoIncrement: true,
      primaryKey: true,
      allowNull: false,
    },
    name: {
      type: DataTypes.STRING(255),
      allowNull: true,
    },
    droneId: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },
    fireEventId: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    waypoints: {
      type: DataTypes.JSON, // [{ latitude, longitude, altitude? }]
      allowNull: false,
    },
    status: {
      type: DataTypes.ENUM('planned', 'active', 'completed', 'aborted', 'failed'),
      allowNull: false,
      defaultValue: 'planned',
    },
    notes: {
      type: DataTypes.TEXT,
      allowNull: true,
    },
    createdBy: {
      type: DataTypes.INTEGER,
      allowNull: true,
    },
    startedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
    completedAt: {
      type: DataTypes.DATE,
      allowNull: true,
    },
  },
  {
    sequelize,
    modelName: 'Mission',
    tableName: 'missions',
    timestamps: true,
  },
);

module.exports = Mission;
