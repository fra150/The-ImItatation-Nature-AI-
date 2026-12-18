const { writeTransaction } = require('../config/database');
const { User } = require('../models');

// Login, rotazione e modifiche amministrative devono osservare lo stesso
// account prima di bloccare o rimuovere i suoi refresh token.
function withLockedAccount(id, action) {
  return writeTransaction(async transaction => {
    const user = await User.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
    return user ? action(user, transaction) : null;
  });
}

module.exports = { withLockedAccount };
