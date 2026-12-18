const ROLES = ['admin', 'operator', 'viewer'];

function validAccessClaims(payload) {
  return Number.isInteger(payload?.id) && payload.id > 0 && payload.id <= 2147483647 &&
    ROLES.includes(payload.role);
}

module.exports = { ROLES, validAccessClaims };
