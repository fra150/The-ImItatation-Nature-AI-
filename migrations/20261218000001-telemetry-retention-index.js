'use strict';

// Indice su drone_data.timestamp per rendere efficienti retention e storico.
async function up(queryInterface, _Sequelize, options = {}) {
  await queryInterface.addIndex('drone_data', ['timestamp'], {
    name: 'drone_data_timestamp',
    transaction: options.transaction,
  });
}

async function down(queryInterface, _Sequelize, options = {}) {
  await queryInterface.removeIndex('drone_data', 'drone_data_timestamp', {
    transaction: options.transaction,
  });
}

module.exports = { up, down };
